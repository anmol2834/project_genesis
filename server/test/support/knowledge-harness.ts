// Shared driver for the knowledge integration suite: real sign-in through the
// controlled OIDC issuer, real cookies + CSRF, and the upload grant → PUT →
// finalize path the browser uses.
import { createHash, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { expect } from 'vitest';
import type { OidcTestIssuer, TestIdentity } from './oidc-test-issuer.mjs';
import { MailService } from '../../src/infrastructure/mail/mail.service.js';

export const APP = 'http://localhost:3000';

export interface Browser {
  cookies: Map<string, string>;
  csrf?: string;
  userId?: string;
}

export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export const person = (name: string): TestIdentity => ({
  sub: `sub-${name}-${randomUUID()}`,
  email: `${name}-${randomUUID().slice(0, 6)}@knowledge.test`,
  emailVerified: true,
  name: name[0].toUpperCase() + name.slice(1),
});

export const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
export const key = (prefix = 'k') => `${prefix}-${randomUUID()}`;

export class Driver {
  constructor(
    private readonly app: NestFastifyApplication,
    private readonly issuer: OidcTestIssuer,
  ) {}

  private absorb(browser: Browser, res: { cookies: Array<{ name: string; value: string; maxAge?: number; expires?: Date }> }) {
    for (const cookie of res.cookies) {
      const expired = cookie.value === '' || cookie.maxAge === 0 || (cookie.expires && cookie.expires.getTime() < Date.now());
      if (expired) browser.cookies.delete(cookie.name);
      else browser.cookies.set(cookie.name, cookie.value);
    }
  }

  private cookieHeader(browser: Browser) {
    return [...browser.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async call(browser: Browser, method: Method, url: string, payload?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { cookie: this.cookieHeader(browser), ...extra };
    if (method !== 'GET') {
      headers.origin = APP;
      if (browser.csrf) headers['x-csrf-token'] = browser.csrf;
    }
    const res = await this.app.inject({
      method,
      url,
      headers,
      ...(payload !== undefined ? { payload: payload as never } : {}),
    });
    this.absorb(browser, res);
    return res;
  }

  async signIn(identity: TestIdentity): Promise<Browser> {
    const browser: Browser = { cookies: new Map() };
    this.issuer.setNext(identity);
    const login = await this.app.inject({ method: 'GET', url: '/api/v1/auth/login?returnTo=%2Fapp' });
    this.absorb(browser, login);
    expect(login.statusCode).toBe(302);
    const authorize = await fetch(login.headers.location as string, { redirect: 'manual' });
    const callback = new URL(authorize.headers.get('location')!);
    const done = await this.app.inject({
      method: 'GET',
      url: `${callback.pathname}${callback.search}`,
      headers: { cookie: this.cookieHeader(browser) },
    });
    this.absorb(browser, done);
    expect(done.statusCode).toBe(302);
    await this.refresh(browser);
    return browser;
  }

  /** What a page reload does: re-reads the session (new CSRF) from cookies only. */
  async refresh(browser: Browser) {
    const res = await this.call(browser, 'GET', '/api/v1/auth/session');
    const body = res.json() as { authenticated: boolean; csrfToken?: string; user?: { id: string } };
    browser.csrf = body.csrfToken;
    browser.userId = body.user?.id;
    return body;
  }

  async createWorkspace(browser: Browser, name: string, businessType: 'product' | 'service' | 'hybrid' = 'product') {
    const res = await this.call(browser, 'POST', '/api/v1/workspaces', { name, idempotencyKey: key('ws'), businessType });
    expect([200, 201]).toContain(res.statusCode);
    return (res.json() as { workspace: { id: string; slug: string } }).workspace;
  }

  async join(owner: Browser, workspaceId: string, identity: TestIdentity, role: 'admin' | 'member') {
    const mail = this.app.get(MailService);
    const beforeCount = mail.getTestOutbox(identity.email).length;
    const inv = await this.call(owner, 'POST', `/api/v1/workspaces/${workspaceId}/invitations`, { email: identity.email, role });
    expect(inv.statusCode).toBe(201);
    const invBody = inv.json() as { inviteUrl?: string };
    const sent = mail.getTestOutbox(identity.email).slice(beforeCount).find((m) => m.kind === 'workspace_invitation');
    const inviteUrl = invBody.inviteUrl ?? sent?.inviteUrl;
    expect(inviteUrl).toBeTruthy();
    const token = new URL(inviteUrl!).hash.replace('#token=', '');
    const browser = await this.signIn(identity);
    const accepted = await this.call(browser, 'POST', '/api/v1/invitations/accept', { token });
    expect(accepted.statusCode).toBe(200);
    await this.refresh(browser);
    return browser;
  }

  k(ws: string, path: string) {
    return `/api/v1/workspaces/${ws}/knowledge/${path}`;
  }

  /** grant → PUT bytes → finalize, exactly like the browser adapter. */
  async upload(
    browser: Browser,
    ws: string,
    input: { categorySlug: string; fileName: string; content: Buffer | string; visibility?: string; sourceId?: string; tags?: string[] },
  ) {
    const bytes = Buffer.isBuffer(input.content) ? input.content : Buffer.from(input.content, 'utf8');
    const grant = await this.call(browser, 'POST', this.k(ws, 'uploads'), {
      categorySlug: input.categorySlug,
      fileName: input.fileName,
      sizeBytes: bytes.length,
      sha256: sha256(bytes),
      visibility: input.visibility ?? 'buyer_facing',
      idempotencyKey: key('up'),
      ...(input.sourceId ? { sourceId: input.sourceId } : {}),
      ...(input.tags ? { tags: input.tags } : {}),
    });
    expect(grant.statusCode, grant.body).toBe(201);
    const g = grant.json() as { uploadId: string; uploadPath: string };
    const put = await this.call(browser, 'PUT', `/api${g.uploadPath}`, bytes, { 'content-type': 'application/octet-stream' });
    expect(put.statusCode, put.body).toBe(200);
    const fin = await this.call(browser, 'POST', this.k(ws, `uploads/${g.uploadId}/finalize`));
    expect(fin.statusCode, fin.body).toBe(200);
    return fin.json() as { uploadId: string; sourceId: string; sourceVersionId: string; importId: string };
  }

  async view(browser: Browser, ws: string, importId: string) {
    const res = await this.call(browser, 'GET', this.k(ws, `imports/${importId}`));
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as ImportView;
  }

  async publish(browser: Browser, ws: string, importId: string, body: Record<string, unknown>) {
    return this.call(browser, 'POST', this.k(ws, `imports/${importId}/publish`), body);
  }

  async get<T = Record<string, unknown>>(browser: Browser, ws: string, path: string): Promise<T> {
    const res = await this.call(browser, 'GET', this.k(ws, path));
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as T;
  }
}

export interface ImportView {
  importId: string;
  sourceId: string;
  importState: string;
  reviewState: string;
  indexState: string;
  expectedVersion: number;
  totalRowCount: number;
  rowOutcomes: Record<string, number>;
  publishMode: string;
  currencyConfirmed: boolean;
  errorCode: string | null;
  sheets: Array<{ sheetId: string; sheetName: string; detectedCategorySlug: string; kind: string }>;
  regions: Array<{ regionId: string; key: string; kind: string; outcome: string; reason: string | null }>;
  columns: Array<{
    columnId: string;
    sheetId: string;
    sourceHeader: string;
    proposedTargetField: string | null;
    outcome: string;
    basis: string | null;
    currency: string | null;
    status: string;
    customFieldSpec: { enabled: boolean; fieldKey: string; dataType: string; unit: string };
    sampleRawCells: Array<{ rawDisplay: string }>;
  }>;
  issues: Array<{ issueId: string; code: string; severity: string; title: string; rowCount: number; columnId?: string; resolved: boolean }>;
}

/** Minimal valid PDF: one page per entry; an empty string is a page without a text layer (a "scan"). */
export function buildPdf(pages: string[]): Buffer {
  const objects: string[] = [];
  const pageIds: number[] = [];
  // 1 catalog, 2 pages, 3 font, then (page, content) pairs
  objects[1] = '';
  objects[2] = '';
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let next = 4;
  for (const text of pages) {
    const pageId = next++;
    const contentId = next++;
    pageIds.push(pageId);
    const lines = text.split('\n');
    const ops = lines
      .map((line, i) => `BT /F1 12 Tf 50 ${750 - i * 18} Td (${line.replace(/([()\\])/g, '\\$1')}) Tj ET`)
      .join('\n');
    const stream = text ? ops : '';
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
  }
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id < next; id += 1) {
    offsets[id] = Buffer.byteLength(out);
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${next}\n0000000000 65535 f \n`;
  for (let id = 1; id < next; id += 1) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${next} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

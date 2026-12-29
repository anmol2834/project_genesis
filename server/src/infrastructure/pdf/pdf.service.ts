import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Browser, chromium } from 'playwright';
import { AsyncSemaphore, BoundedLruCache, SingleflightMap } from '../../common/utils/resilience.js';

let cachedLatinFontCss: string | null = null;
let cachedDevanagariFontCss: string | null = null;
const DEVANAGARI_RE = /[\u0900-\u097F]/;

export interface PdfRenderOptions {
  landscape?: boolean;
  format?: 'A4' | 'Letter';
  margin?: { top: string; right: string; bottom: string; left: string };
  headerTemplate?: string;
  footerTemplate?: string;
  displayHeaderFooter?: boolean;
  timeoutMs?: number;
}

export interface PdfRenderResult {
  pdf: Buffer;
  pageCount: number;
  renderMs: number;
  browserReused: boolean;
}

function loadFontFaceCss(files: string[]): string {
  const fontDir = resolve(
    process.cwd(),
    'node_modules',
    '@fontsource',
    'noto-sans',
    'files',
  );
  return files
    .map((fileName) => {
      const weight = fileName.includes('-700-') ? '700' : '400';
      const b64 = readFileSync(resolve(fontDir, fileName)).toString('base64');
      return `@font-face {
  font-family: 'Noto Sans';
  font-style: normal;
  font-weight: ${weight};
  src: url('data:font/woff2;base64,${b64}') format('woff2');
}`;
    })
    .join('\n');
}

export function getBundledFontFaceCss(includeDevanagari = true): string {
  if (cachedLatinFontCss === null) {
    cachedLatinFontCss = loadFontFaceCss([
      'noto-sans-latin-400-normal.woff2',
      'noto-sans-latin-700-normal.woff2',
    ]);
  }
  if (!includeDevanagari) return cachedLatinFontCss;
  if (cachedDevanagariFontCss === null) {
    cachedDevanagariFontCss = loadFontFaceCss([
      'noto-sans-devanagari-400-normal.woff2',
      'noto-sans-devanagari-700-normal.woff2',
    ]);
  }
  return `${cachedLatinFontCss}\n${cachedDevanagariFontCss}`;
}

/** Fast, dependency-free PDF page count extraction from generated Chromium PDF bytes. */
export function countPdfPages(pdf: Buffer): number {
  const latin = pdf.toString('latin1');
  const matches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  return Math.max(1, matches ? matches.length : 1);
}

@Injectable()
export class PdfService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PdfService.name);
  private browser: Browser | null = null;
  private browserLaunchPromise: Promise<Browser> | null = null;
  private rendersSinceLaunch = 0;
  private readonly maxRendersPerBrowser = 40;
  private readonly maxConcurrentPages = 4;
  // Bounded bulkhead prevents unbounded RAM growth / Chromium OOM under 10k concurrent PDF bursts
  private readonly renderBulkhead = new AsyncSemaphore(4, 60, 'pdf-render');
  private readonly pdfCache = new BoundedLruCache<PdfRenderResult>(40, 2 * 60_000);
  private readonly pdfSingleflight = new SingleflightMap<PdfRenderResult>();

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  getMetrics() {
    return {
      bulkhead: this.renderBulkhead.metrics,
      cacheSize: this.pdfCache.size,
      inFlight: this.pdfSingleflight.size,
      rendersSinceLaunch: this.rendersSinceLaunch,
    };
  }

  onApplicationBootstrap(): void {
    // Pre-warm headless Chromium asynchronously after boot so the VERY FIRST PDF render
    // takes ~300-500ms instead of paying a 2-3s cold browser launch during a live user turn.
    if (process.env.VITEST || process.env.NODE_ENV === 'test' || process.env.PROXIPILOT_PREWARM_PDF === 'false') {
      return;
    }
    const timer = setTimeout(() => {
      void this.getSupervisedBrowser()
        .then(() => {
          this.logger.log('Playwright Chromium pre-warmed for fast PDF rendering');
        })
        .catch((err: unknown) => {
          this.logger.warn({ err: err instanceof Error ? err.message : 'unknown' }, 'Chromium pre-warm skipped');
        });
    }, 1500);
    timer.unref?.();
  }

  private async getSupervisedBrowser(): Promise<{ browser: Browser; reused: boolean }> {
    if (this.browser && this.browser.isConnected() && this.rendersSinceLaunch < this.maxRendersPerBrowser) {
      return { browser: this.browser, reused: true };
    }
    // Recycle browser after bounded renders only when no other active pages are using it
    if (
      this.browser &&
      this.rendersSinceLaunch >= this.maxRendersPerBrowser &&
      this.renderBulkhead.metrics.active <= 1
    ) {
      const stale = this.browser;
      this.browser = null;
      this.rendersSinceLaunch = 0;
      await stale.close().catch(() => undefined);
    }
    if (!this.browser || !this.browser.isConnected()) {
      if (!this.browserLaunchPromise) {
        this.browserLaunchPromise = chromium
          .launch({
            headless: true,
            args: [
              '--no-sandbox',
              '--disable-setuid-sandbox',
              '--disable-dev-shm-usage',
              '--disable-gpu',
              '--font-render-hinting=none',
            ],
          })
          .then((b) => {
            b.on('disconnected', () => {
              if (this.browser === b) this.browser = null;
            });
            this.browser = b;
            this.rendersSinceLaunch = 0;
            this.browserLaunchPromise = null;
            return b;
          })
          .catch((err) => {
            this.browserLaunchPromise = null;
            throw err;
          });
      }
      const launched = await this.browserLaunchPromise;
      return { browser: launched, reused: false };
    }
    return { browser: this.browser, reused: true };
  }

  async renderHtmlToPdf(htmlBody: string, options?: PdfRenderOptions): Promise<Buffer> {
    const detailed = await this.renderHtmlToPdfDetailed(htmlBody, options);
    return detailed.pdf;
  }

  async renderHtmlToPdfDetailed(htmlBody: string, options?: PdfRenderOptions): Promise<PdfRenderResult> {
    const startedAt = Date.now();
    const timeoutMs = options?.timeoutMs ?? this.configService.get<number>('ai.pdfRenderTimeoutMs', 20_000);
    const fontCss = getBundledFontFaceCss(DEVANAGARI_RE.test(htmlBody));
    const isFullDoc = /^\s*<!doctype\s+html/i.test(htmlBody) || /^\s*<html/i.test(htmlBody);
    const documentHtml = isFullDoc
      ? htmlBody.replace('</head>', `<style>${fontCss}</style></head>`)
      : `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>
    ${fontCss}
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: 'Noto Sans', sans-serif;
      color: #0f172a;
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
  </style>
</head>
<body>${htmlBody}</body>
</html>`;

    const cacheKey = createHash('sha256')
      .update(
        JSON.stringify({
          html: htmlBody,
          format: options?.format ?? 'A4',
          landscape: Boolean(options?.landscape),
          displayHeaderFooter: Boolean(options?.displayHeaderFooter),
          headerTemplate: options?.headerTemplate ?? '',
          footerTemplate: options?.footerTemplate ?? '',
          margin: options?.margin ?? null,
        }),
      )
      .digest('hex');
    const cached = this.pdfCache.get(cacheKey);
    if (cached) {
      return { ...cached, renderMs: 0, browserReused: true };
    }

    return this.pdfSingleflight.run(cacheKey, () =>
      this.renderBulkhead.run(
        async () => {
          let context: Awaited<ReturnType<Browser['newContext']>> | null = null;
          try {
            const { browser, reused } = await this.getSupervisedBrowser();
            this.rendersSinceLaunch += 1;

            context = await browser.newContext({
              javaScriptEnabled: false,
              offline: true,
              bypassCSP: false,
            });

            // Strict network denial: never allow external asset URLs, fonts, or remote scripts
            await context.route('**/*', (route) => {
              const url = route.request().url();
              if (url.startsWith('data:') || url === 'about:blank') {
                return route.continue();
              }
              return route.abort('blockedbyclient');
            });

            const page = await context.newPage();
            page.setDefaultTimeout(timeoutMs);
            await page.setContent(documentHtml, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
            const pdfBytes = await page.pdf({
              format: options?.format ?? 'A4',
              landscape: Boolean(options?.landscape),
              printBackground: true,
              displayHeaderFooter: Boolean(options?.displayHeaderFooter),
              headerTemplate: options?.headerTemplate ?? '<div></div>',
              footerTemplate: options?.footerTemplate ?? '<div></div>',
              margin: options?.margin ?? { top: '14mm', right: '12mm', bottom: '15mm', left: '12mm' },
            });

            const pdf = Buffer.from(pdfBytes);
            if (pdf.length < 100 || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
              throw new Error('Rendered PDF artifact failed signature validation.');
            }
            const pageCount = countPdfPages(pdf);
            const renderMs = Date.now() - startedAt;
            const result: PdfRenderResult = { pdf, pageCount, renderMs, browserReused: reused };
            this.pdfCache.set(cacheKey, result);
            return result;
          } catch (error) {
            this.logger.error({ err: error }, 'Playwright Chromium PDF render failed');
            throw error;
          } finally {
            if (context) {
              await context.close().catch(() => undefined);
            }
          }
        },
        { timeoutMs: Math.min(timeoutMs, 15_000) },
      ),
    );
  }

  /** Renders the first page of HTML to PNG (used for QA visual inspection & contact sheets). */
  async renderHtmlToPng(htmlBody: string, options?: { landscape?: boolean }): Promise<Buffer> {
    const fontCss = getBundledFontFaceCss();
    const documentHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>
    ${fontCss}
    * { box-sizing: border-box; }
    body { margin: 0; padding: 18px; font-family: 'Noto Sans', sans-serif; color: #0f172a; background: #ffffff; }
  </style>
</head>
<body>${htmlBody}</body>
</html>`;

    return this.renderBulkhead.run(
      async () => {
        let context: Awaited<ReturnType<Browser['newContext']>> | null = null;
        try {
          const { browser } = await this.getSupervisedBrowser();
          context = await browser.newContext({
            javaScriptEnabled: false,
            offline: true,
            viewport: options?.landscape ? { width: 1123, height: 794 } : { width: 794, height: 1123 },
            deviceScaleFactor: 1.5,
          });
          await context.route('**/*', (route) => {
            const url = route.request().url();
            if (url.startsWith('data:') || url === 'about:blank') return route.continue();
            return route.abort('blockedbyclient');
          });
          const page = await context.newPage();
          await page.setContent(documentHtml, { waitUntil: 'load', timeout: 20_000 });
          const png = await page.screenshot({ fullPage: false, type: 'png' });
          return Buffer.from(png);
        } finally {
          if (context) await context.close().catch(() => undefined);
        }
      },
      { timeoutMs: 15_000 },
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
  }
}

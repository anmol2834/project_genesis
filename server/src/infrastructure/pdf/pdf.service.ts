import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Browser, chromium } from 'playwright';

let cachedFontCss: string | null = null;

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

export function getBundledFontFaceCss(): string {
  if (cachedFontCss !== null) {
    return cachedFontCss;
  }

  const fontDir = resolve(
    process.cwd(),
    'node_modules',
    '@fontsource',
    'noto-sans',
    'files',
  );
  const files = [
    'noto-sans-latin-400-normal.woff2',
    'noto-sans-latin-700-normal.woff2',
    'noto-sans-devanagari-400-normal.woff2',
    'noto-sans-devanagari-700-normal.woff2',
  ];

  const blocks = files.map((fileName) => {
    const weight = fileName.includes('-700-') ? '700' : '400';
    const b64 = readFileSync(resolve(fontDir, fileName)).toString('base64');
    return `@font-face {
  font-family: 'Noto Sans';
  font-style: normal;
  font-weight: ${weight};
  src: url('data:font/woff2;base64,${b64}') format('woff2');
}`;
  });

  cachedFontCss = blocks.join('\n');
  return cachedFontCss;
}

/** Fast, dependency-free PDF page count extraction from generated Chromium PDF bytes. */
export function countPdfPages(pdf: Buffer): number {
  const latin = pdf.toString('latin1');
  const matches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  return Math.max(1, matches ? matches.length : 1);
}

@Injectable()
export class PdfService implements OnModuleDestroy {
  private readonly logger = new Logger(PdfService.name);
  private browser: Browser | null = null;
  private browserLaunchPromise: Promise<Browser> | null = null;
  private rendersSinceLaunch = 0;
  private readonly maxRendersPerBrowser = 40;
  private readonly maxConcurrentPages = 3;
  private activePages = 0;
  private readonly waitQueue: Array<() => void> = [];

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  private async acquireSlot(): Promise<void> {
    if (this.activePages < this.maxConcurrentPages) {
      this.activePages += 1;
      return;
    }
    await new Promise<void>((resolveSlot) => {
      this.waitQueue.push(() => {
        this.activePages += 1;
        resolveSlot();
      });
    });
  }

  private releaseSlot(): void {
    this.activePages = Math.max(0, this.activePages - 1);
    const next = this.waitQueue.shift();
    if (next) next();
  }

  private async getSupervisedBrowser(): Promise<{ browser: Browser; reused: boolean }> {
    if (this.browser && this.browser.isConnected() && this.rendersSinceLaunch < this.maxRendersPerBrowser) {
      return { browser: this.browser, reused: true };
    }
    // Recycle browser after bounded renders if no active pages are using it
    if (this.browser && this.rendersSinceLaunch >= this.maxRendersPerBrowser && this.activePages <= 1) {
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
    const fontCss = getBundledFontFaceCss();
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

    await this.acquireSlot();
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
      await page.setContent(documentHtml, { waitUntil: 'load', timeout: timeoutMs });
      // Wait for bundled Latin & Devanagari fonts to finish decoding (using CSS Font Loading API via setTimeout tick since JS is disabled)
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
      return { pdf, pageCount, renderMs, browserReused: reused };
    } catch (error) {
      this.logger.error({ err: error }, 'Playwright Chromium PDF render failed');
      throw error;
    } finally {
      if (context) {
        await context.close().catch(() => undefined);
      }
      this.releaseSlot();
    }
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

    await this.acquireSlot();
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
      this.releaseSlot();
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
  }
}

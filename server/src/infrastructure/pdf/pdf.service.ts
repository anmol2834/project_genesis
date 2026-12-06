import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { chromium } from 'playwright';

let cachedFontCss: string | null = null;

function getBundledFontFaceCss(): string {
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

@Injectable()
export class PdfService {
  private readonly logger = new Logger(PdfService.name);

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  async renderHtmlToPdf(htmlBody: string): Promise<Buffer> {
    const timeoutMs = this.configService.get<number>(
      'ai.pdfRenderTimeoutMs',
      15_000,
    );
    const fontCss = getBundledFontFaceCss();
    const documentHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>
    ${fontCss}
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: 'Noto Sans', sans-serif;
      color: #0f172a;
      background: #ffffff;
    }
  </style>
</head>
<body>${htmlBody}</body>
</html>`;

    const browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(timeoutMs);
      await page.setContent(documentHtml, { waitUntil: 'load' });
      const pdfBytes = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '16mm', right: '14mm', bottom: '16mm', left: '14mm' },
      });
      return Buffer.from(pdfBytes);
    } catch (error) {
      this.logger.error({ err: error }, 'Playwright Chromium PDF render failed');
      throw error;
    } finally {
      await browser.close();
    }
  }
}

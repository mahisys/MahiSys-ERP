import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { existsSync } from 'fs';
import type { Browser } from 'playwright-core';
import { fail } from '../../common/errors';

/** Where Chromium lives: CHROMIUM_PATH, else common install locations (Docker image, Debian, Chrome). */
export function chromiumPath(env = process.env): string | null {
  const candidates = [env.CHROMIUM_PATH, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome'].filter(Boolean) as string[];
  return candidates.find((p) => existsSync(p)) ?? null;
}

/**
 * Server-side HTML → PDF (SPEC §3.2) through headless Chromium. One browser per process,
 * started on first use; each document gets its own short-lived page.
 */
@Injectable()
export class PdfService implements OnModuleDestroy {
  private browser: Promise<Browser> | null = null;

  private async getBrowser(): Promise<Browser> {
    if (!this.browser) {
      const exe = chromiumPath();
      if (!exe) fail('pdf_unavailable', 'PDF printing is not set up on this server (Chromium not found; set CHROMIUM_PATH)');
      const { chromium } = await import('playwright-core');
      this.browser = chromium.launch({ executablePath: exe!, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
      this.browser.catch(() => { this.browser = null; });
    }
    const b = await this.browser;
    if (!b.isConnected()) {
      this.browser = null;
      return this.getBrowser();
    }
    return b;
  }

  async render(html: string, opts: { footerLeft?: string } = {}): Promise<Buffer> {
    const browser = await this.getBrowser();
    const page = await browser.newPage();
    try {
      // External fetches are blocked: templates are self-contained (no tracking pixels, no remote fonts).
      await page.route('**/*', (r) => (r.request().url().startsWith('data:') || r.request().url() === 'about:blank' ? r.continue() : r.abort()));
      await page.setContent(html, { waitUntil: 'load', timeout: 15000 });
      const pdf = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: `<div style="width:100%;font-size:7px;color:#6B7499;padding:0 11mm;display:flex;justify-content:space-between;font-family:Arial"><span>${(opts.footerLeft ?? '').replace(/[<>&"]/g, '')}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
      });
      return Buffer.from(pdf);
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  async onModuleDestroy() {
    if (this.browser) await (await this.browser.catch(() => null))?.close().catch(() => undefined);
  }
}

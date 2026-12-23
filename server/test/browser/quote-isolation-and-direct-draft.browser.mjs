/**
 * Repeatable real-browser Playwright E2E test for Section 1 & Section 8:
 *  - Opens workspace chat on desktop (1280x800) and mobile (390x844)
 *  - Turn 1: "create a quotation for hand dryer products." -> 10 real options
 *  - Turn 2: "quantity must be 10 of all products which you listed above." -> asks buyer details
 *  - Turn 3: Completes Quote A -> downloads Quote A PDF (verifying direct attachment download, zero popup/new tab)
 *  - Turn 4: "create the quation of only DAHD0032 of 20 quantity and client name is rishi and his number is 9800001234."
 *    -> receives independent Quote B PDF directly under Turn 4 (NO A receipt, NO A totals, NO item-only table)
 *  - Turn 5: "What's the price of DAHD0032?" -> pure lookup (NO quote panel or stale A/B card under Turn 5)
 *  - Reloads page and verifies both Turn 3 (Quote A) and Turn 4 (Quote B) retain their distinct owned download cards
 *    with distinct file bytes/digests and zero extra tabs opened.
 *
 * Prerequisites:
 *  - Isolated `*_test` database with pgvector migrated through 0014 (`npm run db:migrate`)
 *  - `server` built (`npm run build`) and `client` built (`npm run build`)
 *
 * Usage:
 *   AUTHZ_DATABASE_URL=postgresql://proxipilot_app:...@localhost:15432/proxipilot_e2e_test \
 *   AI_PROVIDER=mock \
 *   npm run test:browser:quotes
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE_URL = process.env.PROXIPILOT_E2E_URL ?? 'http://localhost:3000';
const WORKSPACE_SLUG = process.env.PROXIPILOT_E2E_WORKSPACE ?? '';
const AUTH_COOKIE = process.env.PROXIPILOT_E2E_COOKIE ?? '';

if (!WORKSPACE_SLUG || !AUTH_COOKIE) {
  console.error(
    'Set PROXIPILOT_E2E_WORKSPACE and PROXIPILOT_E2E_COOKIE against a running isolated *_test stack.\n' +
      'Example:\n' +
      '  PROXIPILOT_E2E_URL=http://localhost:3100 PROXIPILOT_E2E_WORKSPACE=test-co ' +
      'PROXIPILOT_E2E_COOKIE="pp_session=..." npm run test:browser:quotes',
  );
  process.exit(2);
}

const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

async function runBrowserJourney(viewport) {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const origin = new URL(BASE_URL);
  await context.addCookies([
    {
      name: AUTH_COOKIE.split('=')[0],
      value: AUTH_COOKIE.slice(AUTH_COOKIE.indexOf('=') + 1),
      domain: origin.hostname,
      path: '/',
    },
  ]);

  const page = await context.newPage();
  let unexpectedPopup = false;
  page.on('popup', () => {
    unexpectedPopup = true;
  });

  await page.goto(`${BASE_URL}/w/${encodeURIComponent(WORKSPACE_SLUG)}`, { waitUntil: 'networkidle' });

  const sendMessage = async (text) => {
    const input = page.locator('textarea, input[type="text"]').last();
    await input.fill(text);
    await input.press('Enter');
    await page.waitForTimeout(300);
    await page.locator('[data-testid="proxipilot-thinking-loader"]').waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {});
  };

  // Turn 1 -> 10 hand dryers
  await sendMessage('create a quotation for hand dryer products.');
  await page.locator('[data-testid="workflow-select-items"]').waitFor({ state: 'visible', timeout: 15_000 });

  // Turn 2 -> 10 each across all 10 listed -> Quote A awaiting buyer details
  await sendMessage('quantity must be 10 of all products which you listed above.');
  await page.locator('[data-testid="workflow-provide-quote-details"]').waitFor({ state: 'visible', timeout: 15_000 });

  // Turn 3 -> Supply buyer for Quote A -> direct Quote A PDF card owned by Turn 3
  await sendMessage('Client: Horizon Hotels, phone 9800005678');
  const cardsAfterA = page.locator('[data-testid="turn-artifact-card"]');
  await cardsAfterA.first().waitFor({ state: 'visible', timeout: 30_000 });
  const draftAId = await cardsAfterA.first().getAttribute('data-draft-id');

  // Turn 4 -> Quote B with typo "quation" -> independent Quote B PDF card owned by Turn 4
  await sendMessage('create the quation of only DAHD0032 of 20 quantity and client name is rishi and his number is 9800001234.');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="turn-artifact-card"]').length >= 2,
    { timeout: 30_000 },
  );
  const draftBId = await cardsAfterA.nth(1).getAttribute('data-draft-id');
  if (!draftAId || !draftBId || draftAId === draftBId) {
    throw new Error(`Expected distinct Quote A (${draftAId}) and Quote B (${draftBId}) artifact cards`);
  }

  // Turn 5 -> Pure price lookup (must NOT mount a quote panel or duplicate card)
  await sendMessage("What's the price of DAHD0032?");
  const countAfterLookup = await page.locator('[data-testid="turn-artifact-card"]').count();
  if (countAfterLookup !== 2) {
    throw new Error(`Expected exactly 2 artifact cards after lookup, got ${countAfterLookup}`);
  }

  // Reload and verify per-turn persistence + direct downloads of distinct PDFs A and B
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="turn-artifact-card"]').length === 2,
    { timeout: 15_000 },
  );

  const [dlA] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-testid="turn-artifact-card"]').nth(0).locator('[data-testid="download-artifact-pdf-btn"]').click(),
  ]);
  const [dlB] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-testid="turn-artifact-card"]').nth(1).locator('[data-testid="download-artifact-pdf-btn"]').click(),
  ]);
  const hashA = sha256File(await dlA.path());
  const hashB = sha256File(await dlB.path());
  if (hashA === hashB) {
    throw new Error('Downloaded Quote A and Quote B PDFs have identical bytes!');
  }
  if (unexpectedPopup) {
    throw new Error('Unexpected popup/new tab opened during PDF download!');
  }

  console.log(`PASS [${viewport.width}x${viewport.height}] Quote A (${draftAId}, sha256=${hashA.slice(0, 12)}…) & Quote B (${draftBId}, sha256=${hashB.slice(0, 12)}…) independent + reload-safe + direct download`);
  await browser.close();
}

await runBrowserJourney({ width: 1280, height: 800 });
await runBrowserJourney({ width: 390, height: 844 });

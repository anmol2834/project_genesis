import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(clientDir, '..');
const serverRequire = createRequire(path.join(repoRoot, 'server', 'package.json'));

const esbuild = serverRequire('esbuild');
const { chromium } = serverRequire('playwright');

const clientRequire = createRequire(path.join(clientDir, 'package.json'));
const sass = clientRequire('sass');

function makeAliasPlugin() {
  return {
    name: 'client-alias-and-css-modules',
    setup(build) {
      build.onResolve({ filter: /^@\// }, (args) => {
        const sub = args.path.slice(2);
        return build.resolve(path.join(clientDir, sub), {
          kind: args.kind,
          resolveDir: clientDir,
        });
      });

      build.onResolve({ filter: /\.module\.s?css$/ }, (args) => {
        const resolved = path.isAbsolute(args.path)
          ? args.path
          : path.resolve(args.resolveDir, args.path);
        return { path: resolved, namespace: 'css-module' };
      });

      build.onLoad({ filter: /.*/, namespace: 'css-module' }, () => ({
        contents:
          'export default new Proxy({}, { get(_t, prop) { return String(prop); } });',
        loader: 'js',
      }));

      build.onResolve({ filter: /^next\/navigation$/ }, () => ({
        path: 'next-navigation-stub',
        namespace: 'next-nav-stub',
      }));

      build.onLoad({ filter: /.*/, namespace: 'next-nav-stub' }, () => ({
        contents:
          'export function useRouter() { return { push() {}, replace() {}, refresh() {}, back() {} }; } export function usePathname() { return "/w/demo-ws"; } export function useSearchParams() { return new URLSearchParams(); }',
        loader: 'js',
      }));

      build.onResolve({ filter: /\.css$/ }, (args) => ({
        path: args.path,
        namespace: 'stub-css',
      }));

      build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({
        contents: '',
        loader: 'js',
      }));
    },
  };
}

// 1) Pure Node verification of real TypeScript modules (turn-presentation.ts + BrowseCatalogCards.tsx)
const logicOut = await esbuild.build({
  stdin: {
    contents: `
      export * from './components/workspace/turn-presentation.ts';
      export { splitReplyAroundCatalogTable } from './components/workspace/BrowseCatalogCards.tsx';
    `,
    resolveDir: clientDir,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  plugins: [makeAliasPlugin()],
  external: ['react', 'react-dom', 'lucide-react', 'react-markdown', 'remark-gfm', 'rehype-katex', 'katex', 'next/*'],
});

const cjsMod = { exports: {} };
const loadCjs = new Function('require', 'module', 'exports', logicOut.outputFiles[0].text);
loadCjs(clientRequire, cjsMod, cjsMod.exports);
const tp = cjsMod.exports;

const ev1 = '11111111-1111-4111-8111-111111111111';
const ent1 = '22222222-2222-4222-8222-222222222222';
const ent2 = '33333333-3333-4333-8333-333333333333';
const companyEnt = '44444444-4444-4444-8444-444444444444';

function makeTurn(overrides) {
  return {
    id: 'turn-1',
    threadId: 'thread-1',
    turnOrdinal: 1,
    requestId: 'req-1',
    requestedAudience: 'buyer',
    effectiveAudience: 'buyer',
    messageText: 'Hello',
    attachmentIds: [],
    status: 'completed',
    revision: 1,
    answerText: '',
    answerLanguage: 'en',
    displayedEntityIds: [],
    result: null,
    errorCode: null,
    errorMessage: null,
    createdAt: '2026-12-16T10:00:00.000Z',
    completedAt: '2026-12-16T10:00:01.000Z',
    ...overrides,
  };
}

// 1a. formatDefaultAttachmentPrompt distinguishes generic summary vs RFQ
assert.match(
  tp.formatDefaultAttachmentPrompt(['notes.pdf']),
  /Summarize the attached file \(notes\.pdf\) in 3 key points/i,
);
assert.match(
  tp.formatDefaultAttachmentPrompt(['client_rfq_2026.xlsx']),
  /^Process attached RFQ: client_rfq_2026\.xlsx$/,
);

// 1b. Platform help with presentation.catalogMode='none' must produce ZERO browseItems & strip [ev:]
{
  const turn = makeTurn({
    messageText: 'What can proxipilot do across company Q&A, product lookup in spreadsheets, formatted emails, quotes, and schedules?',
    displayedEntityIds: [companyEnt],
    answerText: `ProxiPilot helps with company Q&A and product lookup [ev:${ev1}].\n**Workspace status:** Live catalog active.`,
    result: {
      turnId: 'turn-1',
      status: 'completed',
      answerLanguage: 'en',
      answerText: `ProxiPilot helps with company Q&A and product lookup [ev:${ev1}].`,
      task: 'platform_help',
      displayedEntityIds: [companyEnt],
      browseItems: [
        {
          entityId: companyEnt,
          code: 'company',
          title: 'Dolphy Profile',
          entityKind: 'company_profile',
          unitPriceDisplay: null,
          unitPriceNumeric: null,
          currency: null,
          unit: null,
          basis: null,
          evidenceId: ev1,
          verdict: 'supported',
        },
      ],
      supportedClaims: [
        {
          id: 'c1',
          requirementId: 'r1',
          field: 'company_summary',
          typedValue: 'Dolphy profile',
          verdict: 'supported',
          subjectId: companyEnt,
          entityKind: 'company_profile',
          evidenceRefs: [{ evidenceId: ev1, entityId: companyEnt, sourceId: 's1', snippet: 'profile' }],
        },
      ],
      conditionalClaims: [],
      unsupportedClaims: [],
      unresolvedRequirements: [],
      disclaimers: [],
      presentation: {
        version: 1,
        task: 'platform_help',
        language: 'en',
        catalogMode: 'none',
        blocks: [
          { type: 'paragraph', markdown: `I can help your team across uploaded company knowledge [ev:${ev1}].` },
          {
            type: 'bullet_list',
            title: 'Capabilities',
            items: ['Company Q&A (Ready)', 'Email drafting (Copy-ready; auto-send not connected yet)'],
          },
        ],
      },
    },
  });
  const msgs = tp.persistedTurnToMessages(turn);
  assert.equal(msgs.length, 2);
  const assistant = msgs[1];
  assert.equal(assistant.browseItems, undefined, 'platform_help must never surface interactive browseItems');
  assert.ok(!assistant.text.includes('[ev:'), 'must strip [ev:] tags from display text');
}

// 1c. Rishi Raj email draft strips [ev:], suppresses Matched Options, and maps editable copyText
{
  const turn = makeTurn({
    id: 'turn-email',
    messageText: 'generate a email for my client rishi raj to buy our products.',
    answerText: `Subject: Product Introduction [ev:${ev1}]\n\nDear Rishi Raj,\nPlease explore our models.`,
    result: {
      turnId: 'turn-email',
      status: 'completed',
      answerLanguage: 'en',
      answerText: `Subject: Product Introduction [ev:${ev1}]`,
      task: 'compose_email',
      displayedEntityIds: [ent1, ent2],
      browseItems: [
        {
          entityId: ent1,
          code: 'DAHD001',
          title: 'Jet Hand Dryer',
          entityKind: 'product_variant',
          unitPriceDisplay: '₹9,500',
          unitPriceNumeric: 9500,
          currency: 'INR',
          unit: 'unit',
          basis: 'per_unit',
          evidenceId: ev1,
          verdict: 'supported',
        },
      ],
      supportedClaims: [],
      conditionalClaims: [],
      unsupportedClaims: [],
      unresolvedRequirements: [],
      disclaimers: [],
      presentation: {
        version: 1,
        task: 'compose_email',
        language: 'en',
        catalogMode: 'none',
        blocks: [
          {
            type: 'email_draft',
            recipient: 'Rishi Raj',
            subject: 'Product Proposal for Rishi Raj [ev:' + ev1 + ']',
            toneLabel: 'Customer Email Draft',
            greeting: 'Dear Rishi Raj,',
            paragraphs: [`Here are our recommended commercial models [ev:${ev1}].`],
            inlineTable: {
              headers: ['Product', 'Code', 'Rate'],
              rows: [['Jet Hand Dryer', 'DAHD001', '₹9,500']],
            },
            closing: 'Warm regards,',
            signOff: 'Sales Team',
            copyText: `Subject: Product Proposal for Rishi Raj [ev:${ev1}]\n\nDear Rishi Raj,\n\nHere are our recommended commercial models.`,
          },
        ],
      },
    },
  });
  const msgs = tp.persistedTurnToMessages(turn);
  const assistant = msgs[1];
  assert.equal(assistant.browseItems, undefined, 'email compose must keep catalogMode=none with zero Matched Options');
  assert.ok(assistant.emailDraft, 'emailDraft should be populated from presentation block');
  assert.equal(assistant.emailDraft.to, 'Rishi Raj');
  assert.ok(!assistant.emailDraft.copyText.includes('[ev:'), 'copyText must have zero [ev:] tokens');
  assert.equal(assistant.emailDraft.inlineTable.rows.length, 1);
}

// 1d. Compare options keeps browseItems (read_only) and filters out non-selectable company_profile
{
  const turn = makeTurn({
    id: 'turn-compare',
    messageText: 'Compare AMC-VISIT and AMC-HR',
    result: {
      turnId: 'turn-compare',
      status: 'completed',
      answerLanguage: 'en',
      answerText: 'Comparison below:',
      task: 'compare_options',
      displayedEntityIds: [ent1, ent2, companyEnt],
      browseItems: [
        {
          entityId: companyEnt,
          code: 'company',
          title: 'Company Profile',
          entityKind: 'company_profile',
          unitPriceDisplay: null,
          unitPriceNumeric: null,
          currency: null,
          unit: null,
          basis: null,
          evidenceId: ev1,
          verdict: 'supported',
        },
        {
          entityId: ent1,
          code: 'AMC-VISIT',
          title: 'On-Site Preventive Maintenance',
          entityKind: 'service_offering',
          unitPriceDisplay: '₹2,400',
          unitPriceNumeric: 2400,
          currency: 'INR',
          unit: 'visit',
          basis: 'per_visit',
          evidenceId: ev1,
          verdict: 'supported',
        },
        {
          entityId: ent2,
          code: 'AMC-HR',
          title: 'Emergency Repair Engineering',
          entityKind: 'service_offering',
          unitPriceDisplay: '₹1,200',
          unitPriceNumeric: 1200,
          currency: 'INR',
          unit: 'hour',
          basis: 'hourly',
          evidenceId: ev1,
          verdict: 'supported',
        },
      ],
      supportedClaims: [],
      conditionalClaims: [],
      unsupportedClaims: [],
      unresolvedRequirements: [],
      disclaimers: [],
      presentation: {
        version: 1,
        task: 'compare_options',
        language: 'en',
        catalogMode: 'read_only',
        blocks: [
          { type: 'catalog_reference', mode: 'read_only', entityIds: [ent1, ent2] },
        ],
      },
    },
  });
  const msgs = tp.persistedTurnToMessages(turn);
  const assistant = msgs[1];
  assert.equal(assistant.browseItems?.length, 2, 'company_profile must be filtered out leaving 2 service offerings');
  assert.ok(assistant.browseItems?.every((i) => i.entityKind === 'service_offering'));
}

// 1e. Legacy guard: email prose without presentation must NOT hijack into Matched Options
{
  const turn = makeTurn({
    id: 'turn-legacy-email',
    messageText: 'Write an email about our products',
    answerText: `Subject: Offer for You\n\nDear Client,\n1. Jet Dryer ₹9,500 [ev:${ev1}]\n2. Sensor Tap ₹4,200\n\nRegards,\nTeam`,
    displayedEntityIds: [],
    result: {
      turnId: 'turn-legacy-email',
      status: 'completed',
      answerLanguage: 'en',
      answerText: `Subject: Offer for You\n\nDear Client,\n1. Jet Dryer\n\nRegards,\nTeam`,
      displayedEntityIds: [],
      supportedClaims: [
        {
          id: 'c1',
          requirementId: 'r1',
          field: 'price',
          typedValue: '₹9,500',
          verdict: 'supported',
          subjectId: ent1,
          subjectCode: 'DAHD001',
          subjectTitle: 'Jet Dryer',
          entityKind: 'product_variant',
          evidenceRefs: [{ evidenceId: ev1, entityId: ent1, sourceId: 's1', snippet: 'p' }],
        },
        {
          id: 'c2',
          requirementId: 'r1',
          field: 'price',
          typedValue: '₹4,200',
          verdict: 'supported',
          subjectId: ent2,
          subjectCode: 'ST002',
          subjectTitle: 'Sensor Tap',
          entityKind: 'product_variant',
          evidenceRefs: [{ evidenceId: ev1, entityId: ent2, sourceId: 's1', snippet: 'p2' }],
        },
      ],
      conditionalClaims: [],
      unsupportedClaims: [],
      unresolvedRequirements: [],
      disclaimers: [],
    },
  });
  const msgs = tp.persistedTurnToMessages(turn);
  assert.equal(msgs[1].browseItems, undefined, 'legacy email prose must NOT turn into Matched Options');
}

// 1f. Iterative edit_draft (Hindi translation) preserves emailDraft & strips [ev:]
{
  const turn = makeTurn({
    id: 'turn-hindi-edit',
    messageText: 'Translate it to Hindi',
    result: {
      turnId: 'turn-hindi-edit',
      status: 'completed',
      answerLanguage: 'hi',
      answerText: 'Subject: ऋषि राज के लिए उत्पाद प्रस्ताव',
      task: 'edit_draft',
      displayedEntityIds: [],
      supportedClaims: [],
      conditionalClaims: [],
      unsupportedClaims: [],
      unresolvedRequirements: [],
      disclaimers: [],
      presentation: {
        version: 1,
        task: 'edit_draft',
        language: 'hi',
        catalogMode: 'none',
        blocks: [
          {
            type: 'email_draft',
            recipient: 'Rishi Raj',
            subject: 'ऋषि राज के लिए उत्पाद प्रस्ताव',
            toneLabel: 'Hindi Email Draft',
            greeting: 'प्रिय ऋषि राज जी,',
            paragraphs: ['कृपया हमारे सत्यापित हैंड ड्रायर विकल्प देखें।'],
            closing: 'सादर,',
            signOff: 'सेल्स टीम',
            copyText: 'Subject: ऋषि राज के लिए उत्पाद प्रस्ताव\n\nप्रिय ऋषि राज जी,\n\nकृपया हमारे सत्यापित हैंड ड्रायर विकल्प देखें।',
          },
        ],
      },
    },
  });
  const msgs = tp.persistedTurnToMessages(turn);
  assert.equal(msgs[1].browseItems, undefined);
  assert.equal(msgs[1].emailDraft?.to, 'Rishi Raj');
  assert.match(msgs[1].emailDraft?.bodyLines[0] ?? '', /प्रिय ऋषि राज/);
}

// 1g. splitReplyAroundCatalogTable preserves inline tables inside formatted emails
{
  const emailMd = [
    'Subject: Proposal for Rishi Raj',
    '',
    'Dear Rishi Raj,',
    '',
    '| Product | Code | Rate |',
    '| --- | --- | ---: |',
    '| Jet Dryer | DAHD001 | ₹9,500 |',
    '',
    'Warm regards,',
    'Sales Team',
  ].join('\n');
  const items = [
    {
      entityId: ent1,
      code: 'DAHD001',
      title: 'Jet Dryer',
      entityKind: 'product_variant',
      unitPriceDisplay: '₹9,500',
      unitPriceNumeric: 9500,
      currency: 'INR',
      unit: 'unit',
      basis: 'per_unit',
      evidenceId: ev1,
      verdict: 'supported',
    },
  ];
  const split = tp.splitReplyAroundCatalogTable(emailMd, items);
  assert.match(split.beforeText, /\|\s*Product\s*\|\s*Code\s*\|\s*Rate\s*\|/, 'email inline table must stay intact in beforeText');

  const catalogMd = [
    'Verified Options',
    '',
    '| Item | Code | Price | Warranty |',
    '| --- | --- | ---: | --- |',
    '| Jet Dryer | DAHD001 | ₹9,500 | 2 Years |',
    '',
    'Say "show more" to inspect additional models.',
  ].join('\n');
  const catalogSplit = tp.splitReplyAroundCatalogTable(catalogMd, items);
  assert.ok(!catalogSplit.beforeText.includes('| DAHD001 |'), 'duplicate catalog table should collapse into unified card');
  assert.equal(catalogSplit.extraCellsByEntityId[ent1]?.Warranty, '2 Years');
  assert.match(catalogSplit.afterText, /show more/i);
}

// 2) Playwright Chromium real React DOM & responsive layout verification
const uiBundle = await esbuild.build({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { MarkdownMessageRenderer } from './components/workspace/MarkdownMessageRenderer.tsx';
      import { FormattedEmailCard } from './components/workspace/WorkspaceDomainCards.tsx';
      import { BrowseCatalogCards } from './components/workspace/BrowseCatalogCards.tsx';
      import { WorkspaceAccessProvider } from './components/workspace/WorkspaceAccessContext.tsx';
      import { WorkspaceRouteSkeleton } from './components/workspace/WorkspaceRouteSkeleton.tsx';
      import dashStyles from './components/workspace/WorkspaceDashboard.module.scss';
      import { persistedTurnToMessages, emailBlockToDraftView, stripEvidenceTags, serializePresentationTableMarkdown } from './components/workspace/turn-presentation.ts';

      window.__clipboardCopied = [];
      try {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async (text) => {
              window.__clipboardCopied.push(text);
            },
          },
        });
      } catch {
        navigator.clipboard = {
          writeText: async (text) => {
            window.__clipboardCopied.push(text);
          },
        };
      }

      const emailBlock = {
        type: 'email_draft',
        recipient: 'Rishi Raj',
        subject: 'Recommended Hand Dryers for Your Project',
        toneLabel: 'Customer Email Draft',
        greeting: 'Dear Rishi Raj,',
        paragraphs: ['Please review our verified hand dryer options tailored to your site requirement.'],
        inlineTable: {
          headers: ['Product', 'Code', 'Unit Rate'],
          rows: [
            ['Dolphy Jet Dryer 1000W', 'DAHD0039', '₹12,500'],
            ['Automatic Mini Jet Dryer', 'DAHD0047', '₹13,545'],
          ],
        },
        closing: 'Warm regards,',
        signOff: 'Sales Desk',
        copyText: 'Subject: Recommended Hand Dryers for Your Project\\n\\nDear Rishi Raj,\\n\\nPlease review our verified hand dryer options.',
      };
      const emailDraft = emailBlockToDraftView('em-dom-1', emailBlock);

      const compareItems = [
        {
          entityId: '${ent1}',
          code: 'AMC-VISIT',
          title: 'On-Site Preventive Maintenance',
          entityKind: 'service_offering',
          unitPriceDisplay: '₹2,400',
          unitPriceNumeric: 2400,
          currency: 'INR',
          unit: 'visit',
          basis: 'per_visit',
          evidenceId: '${ev1}',
          verdict: 'supported',
          brand: 'Dolphy Care',
          itemType: 'Service',
          availability: 'Available',
          details: 'Covers quarterly visit inspection',
        },
        {
          entityId: '${ent2}',
          code: 'AMC-HR',
          title: 'Emergency Repair Engineering',
          entityKind: 'service_offering',
          unitPriceDisplay: '₹1,200',
          unitPriceNumeric: 1200,
          currency: 'INR',
          unit: 'hour',
          basis: 'hourly',
          evidenceId: '${ev1}',
          verdict: 'supported',
          brand: 'Dolphy Care',
          itemType: 'Service',
          availability: 'Available',
          details: 'On-demand engineer dispatch',
        },
      ];

      function HarnessApp() {
        const [copiedLog, setCopiedLog] = React.useState('');
        const helpMd = [
          '### Capabilities',
          '- **Company Q&A:** Ready (verified profile loaded)',
          '- **Email Drafts:** Editable & copy-ready (auto-send not connected yet)',
          '',
          serializePresentationTableMarkdown(['Area', 'Status'], [
            ['Catalog Lookup', 'Ready'],
            ['Quotation Review', 'Active'],
          ]),
        ].join('\\n');

        return React.createElement(
          React.Fragment,
          null,
          React.createElement(
            'div',
            { style: { maxWidth: '880px', margin: '0 auto', padding: '16px', fontFamily: 'sans-serif' } },
          React.createElement('section', { id: 'help-section' },
            React.createElement(MarkdownMessageRenderer, { text: stripEvidenceTags(helpMd), animate: false })
          ),
          React.createElement('section', { id: 'email-section' },
            React.createElement(FormattedEmailCard, {
              draft: emailDraft,
              onCopyEmail: (plain) => {
                navigator.clipboard.writeText(plain);
                setCopiedLog(plain);
              },
            }),
            React.createElement('pre', { id: 'copied-log' }, copiedLog)
          ),
          React.createElement('section', { id: 'readonly-catalog-section' },
            React.createElement(BrowseCatalogCards, {
              workspaceId: 'ws-1',
              threadId: 'thread-1',
              audience: 'buyer',
              items: compareItems,
              readOnly: true,
              onQuoteStarted: () => {},
              onInspectEvidence: () => {},
            })
          ),
          React.createElement('section', { id: 'selectable-catalog-section' },
            React.createElement(BrowseCatalogCards, {
              workspaceId: 'ws-1',
              threadId: 'thread-1',
              audience: 'buyer',
              items: compareItems,
              readOnly: false,
              onQuoteStarted: () => {},
              onInspectEvidence: () => {},
            })
          )
          ),
          React.createElement('section', { id: 'shell-skeleton-probe', className: dashStyles.workspaceBackdrop },
            React.createElement('aside', { id: 'probe-left', className: dashStyles.leftSidebarCard }, 'Sidebar'),
            React.createElement('div', { id: 'probe-slot', className: dashStyles.shellCenterSlot },
              React.createElement(WorkspaceRouteSkeleton, { label: 'Loading isolated conversation…' })
            ),
            React.createElement('aside', { id: 'probe-right', className: dashStyles.rightInspectorCard }, 'Inspector')
          ),
          React.createElement('section', { id: 'shell-bare-probe', className: dashStyles.workspaceBackdrop },
            React.createElement('aside', { id: 'bare-left', className: dashStyles.leftSidebarCard }, 'Sidebar'),
            React.createElement('div', { id: 'bare-slot', className: dashStyles.shellCenterSlot },
              React.createElement('div', null, 'Loading…')
            ),
            React.createElement('aside', { id: 'bare-right', className: dashStyles.rightInspectorCard }, 'Inspector')
          )
        );
      }

      const workspaceCtx = {
        workspace: {
          id: 'ws-1',
          slug: 'demo-ws',
          name: 'Demo Corp',
          businessType: 'hybrid',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        membership: { role: 'owner', joinedAt: '2026-01-01T00:00:00.000Z' },
        capabilities: ['workspace.read', 'knowledge.read', 'quotes.review'],
        user: { id: 'u-1', email: 'owner@demo.test', emailVerified: true, displayName: 'Owner' },
      };

      createRoot(document.getElementById('root')).render(
        React.createElement(WorkspaceAccessProvider, { value: workspaceCtx }, React.createElement(HarnessApp))
      );
    `,
    resolveDir: clientDir,
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  plugins: [makeAliasPlugin()],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
});

function collectBuiltCss(dir) {
  if (!fs.existsSync(dir)) return '';
  let out = '';
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out += collectBuiltCss(full);
    else if (entry.name.endsWith('.css')) out += fs.readFileSync(full, 'utf8') + '\n';
  }
  return out;
}

const builtCss = collectBuiltCss(path.join(clientDir, '.next', 'static'));
const workspaceDashboardCss = sass.compile(
  path.join(clientDir, 'components', 'workspace', 'WorkspaceDashboard.module.scss'),
  { loadPaths: [clientDir] },
).css;
const browserJs = uiBundle.outputFiles[0].text;
const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ProxiPilot Presentation DOM Verification</title>
  <style>${builtCss}</style>
  <style>${workspaceDashboardCss}</style>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 0; background: #fff; color: #111; }
    table { width: 100%; border-collapse: collapse; }
  </style>
</head>
<body>
  <div id="root"></div>
  <script>window.process = { env: { NODE_ENV: 'production' } };</script>
  <script>${browserJs.replace(/<\/script>/gi, '<\\/script>')}</script>
</body>
</html>`;

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});

let browser;
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/`;

  browser = await chromium.launch();
  const pageErrors = [];
  const consoleErrors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
    console.error('[browser pageerror]', err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
      console.error('[browser console.error]', msg.text());
    }
  });

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  try {
    await page.waitForSelector('#help-section', { timeout: 10_000 });
    await page.waitForSelector('#help-section h3', { timeout: 10_000 });
  } catch (err) {
    const htmlSnap = await page.evaluate(() => document.getElementById('root')?.innerHTML ?? '<empty>');
    console.error('[DOM snapshot on timeout]', htmlSnap.slice(0, 1200));
    console.error('[pageErrors]', pageErrors, '[consoleErrors]', consoleErrors);
    throw err;
  }

  // Verify Markdown headings, bullets, comparison table, and zero [ev:] leakage
  const helpHeading = await page.textContent('#help-section h3');
  assert.equal(helpHeading?.trim(), 'Capabilities');
  const helpBullets = await page.locator('#help-section ul li').count();
  assert.equal(helpBullets, 2);
  const helpTableRows = await page.locator('#help-section table tbody tr').count();
  assert.equal(helpTableRows, 2);
  const renderedRootText = (await page.locator('#root').textContent()) ?? '';
  assert.ok(!renderedRootText.includes('[ev:'), 'Rendered #root DOM must contain zero [ev:] tokens');
  assert.ok(!/Queue via Gmail/i.test(renderedRootText), 'Simulated Gmail action must be removed');

  // Verify Editable FormattedEmailCard: click Edit Draft, edit Subject + Body, copy edited draft + inline table
  await page.locator('#email-section button', { hasText: /Edit Draft/i }).click();
  const subjectInput = page.locator('#email-section input').nth(1);
  await subjectInput.fill('Updated Proposal for Rishi Raj');
  const bodyArea = page.locator('#email-section textarea');
  await bodyArea.fill('Dear Rishi Raj,\n\nPlease find our updated concise proposal below.');
  await page.locator('#email-section [data-testid="copy-email-draft-btn"]').click();
  const copiedText = (await page.textContent('#copied-log')) ?? '';
  assert.match(copiedText, /Subject:\s*Updated Proposal for Rishi Raj/);
  assert.match(copiedText, /updated concise proposal below/i);
  assert.match(copiedText, /DAHD0039/);

  // Verify Read-Only BrowseCatalogCards: ZERO selection controls & ZERO "Start quote" button
  const readOnlyCheckboxes = await page
    .locator('#readonly-catalog-section input[type="checkbox"], #readonly-catalog-section button[aria-label*="for quotation"], #readonly-catalog-section button[aria-label*="Select all options"]')
    .count();
  assert.equal(readOnlyCheckboxes, 0, 'readOnly catalog reference must render zero selection controls');
  const readOnlyStartButtons = await page.locator('#readonly-catalog-section button', { hasText: /Start quote/i }).count();
  assert.equal(readOnlyStartButtons, 0, 'readOnly catalog reference must render zero Start quote buttons');
  const readOnlyRows = await page.locator('#readonly-catalog-section tbody tr').count();
  assert.equal(readOnlyRows, 2, 'readOnly catalog reference must still render all service rows');

  // Verify Interactive select_for_quote BrowseCatalogCards: checkboxes & disabled->enabled Start quote
  const selectRowBtns = page.locator('#selectable-catalog-section tbody button[aria-label*="for quotation"]');
  const selectCheckboxes = await selectRowBtns.count();
  assert.equal(selectCheckboxes, 2, 'select_for_quote catalog must render 2 row selection buttons');
  const startBtn = page.locator('#selectable-catalog-section button', { hasText: /Start quote/i });
  assert.equal(await startBtn.count(), 1);
  assert.equal(await startBtn.isDisabled(), true, 'Start quote starts disabled until rows are selected');
  await selectRowBtns.first().click();
  assert.equal(await startBtn.isDisabled(), false, 'Start quote enables after selecting a catalog item');
  assert.match((await startBtn.textContent()) ?? '', /Start quote \(1\)/);

  // Desktop viewport overflow + 3-column shell alignment check during Suspense fallback
  const shellGeometry = await page.evaluate(() => {
    const left = document.getElementById('probe-left')?.getBoundingClientRect();
    const slot = document.getElementById('probe-slot')?.getBoundingClientRect();
    const main = document.querySelector('#probe-slot main')?.getBoundingClientRect();
    const right = document.getElementById('probe-right')?.getBoundingClientRect();
    const bareSlot = document.getElementById('bare-slot')?.getBoundingClientRect();
    const bareRight = document.getElementById('bare-right')?.getBoundingClientRect();
    return {
      leftW: left?.width ?? 0,
      slotW: slot?.width ?? 0,
      mainW: main?.width ?? 0,
      mainH: main?.height ?? 0,
      rightW: right?.width ?? 0,
      rightRight: right?.right ?? 0,
      bareSlotW: bareSlot?.width ?? 0,
      bareRightRight: bareRight?.right ?? 0,
    };
  });
  assert.ok(shellGeometry.slotW >= 800, `shellCenterSlot must fill middle column, got ${shellGeometry.slotW}`);
  assert.ok(shellGeometry.mainW >= 800, `WorkspaceRouteSkeleton must fill full center width, got ${shellGeometry.mainW}`);
  assert.ok(shellGeometry.mainH <= 900, `WorkspaceRouteSkeleton must not overflow 100dvh, got ${shellGeometry.mainH}`);
  assert.ok(shellGeometry.rightRight >= 1400, `Right Inspector must stay pinned to right edge, got ${shellGeometry.rightRight}`);
  assert.ok(shellGeometry.bareSlotW >= 800, `Even unflexed fallback must not squeeze right inspector, got ${shellGeometry.bareSlotW}`);
  assert.ok(shellGeometry.bareRightRight >= 1400, `Right Inspector pinned with unflexed child, got ${shellGeometry.bareRightRight}`);

  const desktopOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 2,
  );
  assert.equal(desktopOverflow, true, 'Desktop layout must not overflow horizontally');

  // Mobile responsive viewport check (390x844)
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileShellMainW = await page.evaluate(
    () => document.querySelector('#probe-slot main')?.getBoundingClientRect().width ?? 0,
  );
  assert.ok(mobileShellMainW >= 360, `Mobile skeleton should span full viewport card width, got ${mobileShellMainW}`);
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 2,
  );
  assert.equal(mobileOverflow, true, 'Mobile 390px layout must not overflow horizontally');

  assert.deepEqual(pageErrors, [], `Unexpected browser page errors: ${pageErrors.join('; ')}`);

  console.log(
    JSON.stringify(
      {
        status: 'PASSED',
        unitAssertions: ['formatDefaultAttachmentPrompt', 'platform_help_no_browse', 'email_editable_copy', 'compare_readonly_filter_company_profile', 'legacy_email_prose_guard'],
        domChecks: {
          helpHeading: helpHeading?.trim(),
          helpBullets,
          helpTableRows,
          copiedIncludesUpdatedSubjectAndInlineTable: true,
          gmailFakeActionPresent: false,
          readOnlyCheckboxes,
          readOnlyStartButtons,
          selectCheckboxes,
          desktopNoHorizontalOverflow: desktopOverflow,
          mobileNoHorizontalOverflow: mobileOverflow,
        },
      },
      null,
      2,
    ),
  );
} finally {
  if (browser) await browser.close();
  server.close();
}

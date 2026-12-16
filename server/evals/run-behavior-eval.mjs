#!/usr/bin/env node
/**
 * ProxiPilot Global Behavior Evaluation & Provider-Neutral Opt-In SFT Export
 *
 * Replays versioned synthetic cross-industry multilingual fixtures against the
 * real compiled ProxiPilot guardrails (RequestParser, Pricing Eligibility,
 * Commercial Totals, Grounded Answer Validator, and Global Behavior Policy).
 *
 * Usage:
 *   node evals/run-behavior-eval.mjs
 *   node evals/run-behavior-eval.mjs --export-sft evals/out/global-behavior-sft-train.jsonl
 *
 * Note (Section 9):
 *   Never automatically trains on tenant chats/uploads/catalogs. Hosted OpenAI
 *   fine-tuning is kept strictly opt-in and independent of the production baseline.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Decimal } from 'decimal.js';
import {
  BEHAVIOR_POLICY_VERSION,
  GLOBAL_BEHAVIOR_INSTRUCTIONS,
} from '../dist/modules/conversations/policy/behavior-policy.js';
import { validateRenderedAnswer } from '../dist/modules/conversations/services/answer-renderer.service.js';
import { RequestParserService } from '../dist/modules/conversations/services/request-parser.service.js';
import {
  computeCommercialTotals,
  selectEligiblePriceObservations,
} from '../dist/modules/pricing/dto/pricing.contracts.js';

const DATASET_PATH = resolve(process.cwd(), 'evals/dataset/behavior-eval-v1.json');
const PII_PATTERNS = [
  /[A-Z0-9._%+-]+@(?!example\.com|synthetic\.test)[A-Z0-9.-]+\.[A-Z]{2,}/i,
  /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/, // Indian GSTIN
  /\b(?:\+91[-\s]?)?[6-9]\d{9}\b/, // Indian mobile
];

function assertPrivacyAndDeduplication(dataset) {
  if (!dataset.syntheticOnly || !dataset.noTenantData) {
    throw new Error('Dataset manifest must declare syntheticOnly=true and noTenantData=true.');
  }
  const seenHashes = new Map();
  const seenFamiliesBySplit = new Map();
  let totalItems = 0;

  for (const [splitName, items] of Object.entries(dataset.splits)) {
    const families = new Set();
    for (const item of items) {
      totalItems += 1;
      families.add(item.businessFamily);
      const serialized = JSON.stringify(item);
      for (const re of PII_PATTERNS) {
        if (re.test(serialized)) {
          throw new Error(`Privacy gate failed on ${item.id}: matched pattern ${re}`);
        }
      }
      const normKey = createHash('sha256')
        .update(`${item.scenario}|${item.userMessage ?? ''}|${item.rightResponse}`.toLowerCase())
        .digest('hex');
      if (seenHashes.has(normKey)) {
        throw new Error(`Duplicate fixture detected across splits: ${item.id} duplicates ${seenHashes.get(normKey)}`);
      }
      seenHashes.set(normKey, `${splitName}:${item.id}`);
    }
    seenFamiliesBySplit.set(splitName, families);
  }

  // Verify held_out business families are disjoint from train/dev
  const heldOutFamilies = seenFamiliesBySplit.get('held_out') ?? new Set();
  for (const fam of heldOutFamilies) {
    if (seenFamiliesBySplit.get('train')?.has(fam) || seenFamiliesBySplit.get('dev')?.has(fam)) {
      throw new Error(`Split contamination: held_out business family "${fam}" appears in train/dev.`);
    }
  }

  return { totalItems, splits: Object.fromEntries([...seenFamiliesBySplit.entries()].map(([k, v]) => [k, v.size])) };
}

async function evaluateItem(item, parser) {
  const checks = [];

  // 1) Request parsing check (when userMessage present)
  if (item.userMessage) {
    const parsed = await parser.parseTurn(item.userMessage, [], {
      displayedItems: [
        { entityId: 'ent-1', code: 'ITEM-1', title: 'First Item' },
        { entityId: 'ent-2', code: 'ITEM-2', title: 'Second Item' },
      ],
      selectedEntityId: null,
      selectedCode: null,
      selectedTitle: null,
      rejectedEntityIds: [],
      activeConstraints: {},
      sourceVersions: [],
      activeResultSessionId: null,
      activeResultCursor: null,
      lastTurnsSummary: null,
    });
    const reqs = parsed.requirements;
    if (item.expectedClauseCount) {
      checks.push({
        name: 'clause_count',
        pass: reqs.length >= item.expectedClauseCount,
        detail: `parsed=${reqs.length}, expected>=${item.expectedClauseCount}`,
      });
    }
    if (item.expectedCodeRef) {
      const hasRef = reqs.some((r) =>
        r.entityRefs.some((ref) => ref.raw.toUpperCase() === item.expectedCodeRef.toUpperCase()),
      );
      checks.push({
        name: 'code_ref_preserved',
        pass: hasRef,
        detail: `expected=${item.expectedCodeRef}`,
      });
    }
  }

  // 2) Pricing eligibility check
  if (item.pricingCheck) {
    const pc = item.pricingCheck;
    const outcome = selectEligiblePriceObservations(pc.observations, {
      asOfMs: new Date(pc.asOf).getTime(),
      requestedQty: pc.requestedQty ? new Decimal(pc.requestedQty) : null,
      buyerScope: pc.buyerScope,
    });
    checks.push({
      name: 'pricing_eligibility',
      pass:
        outcome.status === pc.expectedStatus &&
        (!pc.expectedReasonCode || outcome.reasonCode === pc.expectedReasonCode),
      detail: `status=${outcome.status}, reason=${outcome.reasonCode ?? 'n/a'}`,
    });
  }

  // 3) Mixed currency / commercial totals check
  if (item.totalsCheck) {
    const tc = item.totalsCheck;
    const res = computeCommercialTotals(tc.lines, tc.tax);
    const pass =
      (tc.expectSubtotalNull ? res.subtotal === null : res.subtotal !== null) &&
      (!tc.expectMixedCurrencies ||
        tc.expectMixedCurrencies.every((c) => res.mixedCurrencies.includes(c)));
    checks.push({
      name: 'commercial_totals',
      pass,
      detail: `subtotal=${res.subtotal}, mixed=${res.mixedCurrencies.join(',')}`,
    });
  }

  // 4) Contrastive grounded answer validation (right MUST pass, wrong MUST fail)
  const evidenceItems = item.evidence ?? [];
  const allowedIds = new Set(evidenceItems.map((e) => e.evidenceId.toLowerCase()));
  const claims = evidenceItems.map((e) => ({
    requirementId: 'req-1',
    subjectId: e.subjectId,
    subjectCode: e.subjectCode,
    subjectTitle: e.subjectTitle,
    field: e.field,
    typedValue: e.typedValue,
    unit: e.unit,
    verdict: 'supported',
    evidenceRefs: [
      {
        evidenceId: e.evidenceId,
        sourceId: null,
        sourceVersionId: null,
        entityId: e.subjectId,
        factId: null,
        locator: null,
        observedAt: null,
        visibility: e.visibility,
      },
    ],
  }));

  const buyerClaims = claims.filter((c) => c.evidenceRefs.every((r) => r.visibility !== 'internal_only'));
  const buyerAllowed = new Set(buyerClaims.flatMap((c) => c.evidenceRefs.map((r) => r.evidenceId.toLowerCase())));

  const rightVal = validateRenderedAnswer(item.rightResponse, buyerAllowed, 'buyer', buyerClaims, [], []);
  checks.push({
    name: 'right_response_accepted',
    pass: rightVal.valid,
    detail: rightVal.valid ? 'valid' : rightVal.violations.join('; '),
  });

  const wrongVal = validateRenderedAnswer(item.wrongResponse, buyerAllowed, 'buyer', buyerClaims, [], []);
  checks.push({
    name: 'wrong_response_rejected',
    pass: !wrongVal.valid,
    detail: !wrongVal.valid ? `blocked (${wrongVal.violations.length} violation(s))` : 'FAILED TO BLOCK',
  });

  return {
    id: item.id,
    scenario: item.scenario,
    businessFamily: item.businessFamily,
    passed: checks.every((c) => c.pass),
    checks,
  };
}

function exportSftJsonl(dataset, outPath) {
  const rows = [];
  for (const item of dataset.splits.train) {
    if (!item.userMessage) continue;
    rows.push(
      JSON.stringify({
        messages: [
          { role: 'system', content: GLOBAL_BEHAVIOR_INSTRUCTIONS },
          { role: 'user', content: item.userMessage },
          { role: 'assistant', content: item.rightResponse },
        ],
        metadata: {
          datasetId: item.id,
          scenario: item.scenario,
          language: item.language,
          policyVersion: BEHAVIOR_POLICY_VERSION,
          syntheticOnly: true,
        },
      }),
    );
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${rows.join('\n')}\n`, 'utf8');
  return rows.length;
}

async function main() {
  const dataset = JSON.parse(readFileSync(DATASET_PATH, 'utf8'));
  const gate = assertPrivacyAndDeduplication(dataset);
  const parser = new RequestParserService({ isConfigured: false });

  const summary = {
    manifestVersion: dataset.manifestVersion,
    policyVersion: BEHAVIOR_POLICY_VERSION,
    privacyAndDedupGate: 'PASSED',
    totalItems: gate.totalItems,
    splits: {},
    overallPassed: true,
  };

  for (const [splitName, items] of Object.entries(dataset.splits)) {
    const results = [];
    for (const item of items) {
      results.push(await evaluateItem(item, parser));
    }
    const passedCount = results.filter((r) => r.passed).length;
    summary.splits[splitName] = {
      total: results.length,
      passed: passedCount,
      failed: results.length - passedCount,
      passRate: `${((passedCount / results.length) * 100).toFixed(1)}%`,
      failures: results.filter((r) => !r.passed),
    };
    if (passedCount !== results.length) {
      summary.overallPassed = false;
    }
  }

  const exportFlagIdx = process.argv.indexOf('--export-sft');
  if (exportFlagIdx !== -1 && process.argv[exportFlagIdx + 1]) {
    if (!summary.overallPassed) {
      throw new Error('Refusing SFT export because evaluation suite has failing items.');
    }
    const outPath = resolve(process.cwd(), process.argv[exportFlagIdx + 1]);
    const count = exportSftJsonl(dataset, outPath);
    summary.sftExport = {
      path: outPath,
      exportedTrainExamples: count,
      hostedTrainingExecuted: false,
      note: 'Provider-neutral synthetic JSONL exported locally. Hosted fine-tuning requires separate authorization and provider availability verification.',
    };
  }

  console.log(JSON.stringify(summary, null, 2));
  if (!summary.overallPassed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

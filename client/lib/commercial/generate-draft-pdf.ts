import type { Audience } from "@/lib/conversations/api";
import {
  confirmQuoteDraft,
  prepareQuoteConfirmation,
  type ConfirmDraftResponse,
  type PrepareConfirmationResponse,
  type QuoteReviewDetail,
} from "./api";

export interface VisibleQuoteSnapshot {
  buyerName: string;
  buyerPhone: string;
  includedLineCount: number;
  excludedLineCount: number;
  subtotal: string | null;
  grandTotal: string | null;
  freightAmount: string | null;
  currency: string | null;
}

export interface SnapshotDriftItem {
  field: string;
  expected: string;
  actual: string;
}

export type GenerateDraftPdfResult =
  | {
      status: "confirmed";
      response: ConfirmDraftResponse;
      challenge: PrepareConfirmationResponse;
    }
  | {
      status: "snapshot_changed";
      diffs: SnapshotDriftItem[];
      challenge: PrepareConfirmationResponse;
    };

function normMoney(val: string | number | null | undefined): string {
  if (val === null || val === undefined || val === "") return "";
  const n = Number(String(val).replace(/,/g, ""));
  if (Number.isFinite(n)) return n.toFixed(2);
  return String(val).trim();
}

export function extractVisibleSnapshot(
  review: QuoteReviewDetail,
  overrides?: { buyerName?: string; buyerPhone?: string }
): VisibleQuoteSnapshot {
  const bd = (review.buyerDetails ?? {}) as Record<string, string | null | undefined>;
  const includedLineCount = review.lines.filter((l) => !l.excluded).length;
  const excludedLineCount = review.lines.filter((l) => l.excluded).length;
  const totals = review.totals as QuoteReviewDetail["totals"] & {
    freightAmount?: string | null;
  };
  return {
    buyerName: (overrides?.buyerName ?? review.buyerName ?? "").trim(),
    buyerPhone: (overrides?.buyerPhone ?? String(bd.phone ?? "")).trim(),
    includedLineCount,
    excludedLineCount,
    subtotal: totals.subtotal ?? null,
    grandTotal: totals.grandTotal ?? totals.subtotal ?? null,
    freightAmount: totals.freightAmount ?? null,
    currency: review.currency ?? totals.currency ?? null,
  };
}

export function compareVisibleToPreparedSnapshot(
  visible: VisibleQuoteSnapshot,
  prep: PrepareConfirmationResponse
): SnapshotDriftItem[] {
  const diffs: SnapshotDriftItem[] = [];
  const snap = prep.snapshot;

  const prepBuyer = (snap.buyerName ?? "").trim();
  if (visible.buyerName !== prepBuyer) {
    diffs.push({
      field: "Client name",
      expected: visible.buyerName || "—",
      actual: prepBuyer || "—",
    });
  }
  if (visible.includedLineCount !== snap.includedLines.length) {
    diffs.push({
      field: "Included lines",
      expected: String(visible.includedLineCount),
      actual: String(snap.includedLines.length),
    });
  }
  if (visible.excludedLineCount !== snap.excludedLines.length) {
    diffs.push({
      field: "Excluded lines",
      expected: String(visible.excludedLineCount),
      actual: String(snap.excludedLines.length),
    });
  }
  if (normMoney(visible.subtotal) !== normMoney(snap.totals.subtotal)) {
    diffs.push({
      field: "Subtotal",
      expected: visible.subtotal ?? "—",
      actual: snap.totals.subtotal ?? "—",
    });
  }
  const prepGrand = snap.totals.grandTotal ?? snap.totals.subtotal ?? null;
  if (normMoney(visible.grandTotal) !== normMoney(prepGrand)) {
    diffs.push({
      field: "Total",
      expected: visible.grandTotal ?? "—",
      actual: prepGrand ?? "—",
    });
  }
  const prepCurrency = (snap.currency ?? snap.totals.currency ?? "").toUpperCase();
  const visCurrency = (visible.currency ?? "").toUpperCase();
  if (visCurrency && prepCurrency && visCurrency !== prepCurrency) {
    diffs.push({
      field: "Currency",
      expected: visCurrency,
      actual: prepCurrency,
    });
  }
  return diffs;
}

/**
 * Shared 1-click safe "Generate draft PDF" flow across Chat and Quotation Workspace:
 *  1. Flushes valid dirty edits and awaits the saved revision.
 *  2. Calls prepareQuoteConfirmation with that exact revision.
 *  3. Verifies visible values against the server-prepared snapshot; if anything material
 *     changed (e.g. a price/tax changed on the server), stops and surfaces the exact diff.
 *  4. Immediately calls confirmQuoteDraft with the same actor, revision, challenge, digest,
 *     and a deterministic idempotency key that is reused on retry after network ambiguity.
 */
export async function generateDraftPdfSafely(params: {
  workspaceId: string;
  review: QuoteReviewDetail;
  audience: Audience;
  visibleSnapshot: VisibleQuoteSnapshot;
  hasDirtyEdits?: boolean;
  flushDirtyEdits?: () => Promise<number | null>;
  /** Set true ONLY when user explicitly accepted a reported snapshot diff or exclusions */
  acceptPreparedDiff?: boolean;
  acknowledgeUnresolvedExclusions?: boolean;
  /** Reuse a prior challenge when user explicitly clicks "Accept updated totals & Generate" */
  reusedChallenge?: PrepareConfirmationResponse | null;
}): Promise<GenerateDraftPdfResult> {
  const { workspaceId, review, audience } = params;

  let challenge = params.reusedChallenge ?? null;
  if (!challenge) {
    let targetRevision = review.revision;
    if (params.hasDirtyEdits && params.flushDirtyEdits) {
      const nextRev = await params.flushDirtyEdits();
      if (nextRev === null) {
        throw new Error("Could not save pending changes before generating draft PDF.");
      }
      targetRevision = nextRev;
    }

    // Never silently acknowledge unacknowledged exclusions unless explicitly confirmed by the user
    const allExclusionsAlreadyAcked = review.lines.every((l) => !l.excluded || l.excludedAcknowledged);
    challenge = await prepareQuoteConfirmation(workspaceId, review.id, {
      expectedRevision: targetRevision,
      audience,
      acknowledgeUnresolvedExclusions: Boolean(params.acknowledgeUnresolvedExclusions) || allExclusionsAlreadyAcked,
    });

    if (!params.acceptPreparedDiff) {
      const diffs = compareVisibleToPreparedSnapshot(params.visibleSnapshot, challenge);
      if (diffs.length > 0) {
        return { status: "snapshot_changed", diffs, challenge };
      }
    }
  }

  // Deterministic idempotency key bound to (reviewId, revision, snapshotDigest) so retrying after network ambiguity is safe
  const stableIdempotencyKey = `qdraft_${review.id.slice(0, 8)}_r${challenge.expectedRevision}_${challenge.snapshotDigest.slice(0, 16)}`;

  const response = await confirmQuoteDraft(workspaceId, challenge.reviewId, {
    challengeId: challenge.challengeId,
    expectedRevision: challenge.expectedRevision,
    snapshotDigest: challenge.snapshotDigest,
    idempotencyKey: stableIdempotencyKey,
    audience,
  });

  return { status: "confirmed", response, challenge };
}

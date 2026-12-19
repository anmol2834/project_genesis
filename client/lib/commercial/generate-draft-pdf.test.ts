import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compareVisibleToPreparedSnapshot,
  extractVisibleSnapshot,
} from "./generate-draft-pdf";
import type { PrepareConfirmationResponse, QuoteReviewDetail } from "./api";

function makeReview(overrides: Partial<QuoteReviewDetail> = {}): QuoteReviewDetail {
  return {
    id: "rev-1111-2222-3333-4444",
    threadId: "thread-1",
    rfqJobId: null,
    buyerName: "Acme incorporation",
    buyerScope: null,
    effectiveAudience: "buyer",
    currency: "INR",
    status: "READY_FOR_REVIEW",
    revision: 2,
    buyerDetails: { phone: "+91 98765 43210" },
    terms: {},
    unresolvedDecisions: [],
    totals: {
      currency: "INR",
      subtotal: "27800",
      grossSubtotal: "27800",
      discountTotal: "0",
      taxConfirmed: false,
      taxInclusive: false,
      taxLabel: "Tax",
      taxRate: null,
      taxAmount: null,
      grandTotal: "28300",
      mixedCurrencies: [],
      unconfirmedReasons: ["tax_unconfirmed"],
    },
    lines: [
      {
        id: "line-1",
        ordinal: 1,
        requirementText: "DAST0015-B 2 qty",
        rfqLineId: null,
        entityId: "ent-1",
        itemCode: "DAST0015-B",
        itemTitle: "Automatic Sensor Tap",
        itemKind: "product_variant",
        requestedQuantity: "2",
        quotedQuantity: "2",
        unit: "units",
        billingBasis: "per_unit",
        unitPrice: "13900",
        currency: "INR",
        discountPct: "0",
        lineSubtotal: "27800",
        stockStatus: "unverified",
        stockObservationId: null,
        priceEvidenceId: "ev-1",
        sourceVersionId: null,
        excluded: false,
        excludedAcknowledged: false,
        overrideReason: null,
        gapReason: null,
        status: "conditional",
      },
    ],
    drafts: [],
    createdAt: "2026-12-19T10:00:00.000Z",
    updatedAt: "2026-12-19T10:00:00.000Z",
    ...overrides,
  };
}

function makePrep(grandTotal = "28300", buyerName = "Acme incorporation"): PrepareConfirmationResponse {
  return {
    challengeId: "chal-1",
    reviewId: "rev-1111-2222-3333-4444",
    expectedRevision: 2,
    snapshotDigest: "deadbeef1234567890abcdef",
    expiresAt: "2026-12-19T11:00:00.000Z",
    requiresExplicitConfirmation: true,
    approvalPolicy: { required: false, reason: "" },
    warnings: [],
    snapshot: {
      reviewId: "rev-1111-2222-3333-4444",
      revision: 2,
      buyerName,
      effectiveAudience: "buyer",
      currency: "INR",
      includedLines: [
        {
          id: "line-1",
          ordinal: 1,
          itemCode: "DAST0015-B",
          itemTitle: "Automatic Sensor Tap",
          requirementText: "DAST0015-B 2 qty",
          quotedQuantity: "2",
          unit: "units",
          unitPrice: "13900",
          discountPct: "0",
          lineSubtotal: "27800",
          stockStatus: "unverified",
        },
      ],
      excludedLines: [],
      totals: {
        currency: "INR",
        subtotal: "27800",
        grossSubtotal: "27800",
        discountTotal: "0",
        taxConfirmed: false,
        taxInclusive: false,
        taxLabel: "Tax",
        taxRate: null,
        taxAmount: null,
        grandTotal,
        mixedCurrencies: [],
        unconfirmedReasons: ["tax_unconfirmed"],
      },
    },
  };
}

describe("1-click safe Generate draft PDF snapshot verification", () => {
  it("passes with zero diffs when visible review matches server-prepared snapshot", () => {
    const rev = makeReview();
    const visible = extractVisibleSnapshot(rev);
    const diffs = compareVisibleToPreparedSnapshot(visible, makePrep("28300", "Acme incorporation"));
    assert.deepEqual(diffs, []);
  });

  it("stops and reports exact diffs when server total or buyer changed before confirmation", () => {
    const rev = makeReview();
    const visible = extractVisibleSnapshot(rev);
    const diffs = compareVisibleToPreparedSnapshot(visible, makePrep("29500", "Different Buyer"));
    assert.equal(diffs.length, 2);
    assert.deepEqual(
      diffs.map((d) => d.field),
      ["Client name", "Total"]
    );
  });
});

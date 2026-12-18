import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { derivePipelineState } from "../ingestion-progress";
import { persistedTurnToMessages } from "../../../components/workspace/turn-presentation";

describe("P0 client reproductions: field label humanization & false directComplete guard", () => {
  it("never exposes raw dotted keys like Details.Specs, Order.Lead Time Days, Order.Moq", () => {
    const msgs = persistedTurnToMessages({
      id: "t-1",
      threadId: "th-1",
      parentTurnId: null,
      turnOrdinal: 1,
      requestId: "req-1",
      channel: "workspace_chat",
      requestedAudience: "buyer",
      effectiveAudience: "buyer",
      messageText: "hand dryers",
      attachmentIds: [],
      status: "completed",
      revision: 1,
      answerText: "Here is the matching item.",
      answerLanguage: "en",
      displayedEntityIds: ["11111111-1111-4111-8111-111111111111"],
      errorCode: null,
      errorMessage: null,
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      result: {
        revision: 1,
        status: "completed",
        answerText: "Here is the matching item.",
        answerLanguage: "en",
        presentation: {
          version: 1,
          task: "catalog_browse",
          language: "en",
          catalogMode: "select_for_quote",
          blocks: [],
        },
        branchOutcomes: [],
        supportedClaims: [
          {
            requirementId: "r-1",
            subjectId: "11111111-1111-4111-8111-111111111111",
            subjectCode: "DLP-SAN-001",
            subjectTitle: "Auto Hand Dryer",
            entityKind: "product_variant",
            field: "price",
            typedValue: "INR 4100",
            unit: null,
            verdict: "supported",
            evidenceRefs: [],
          },
          {
            requirementId: "r-1",
            subjectId: "11111111-1111-4111-8111-111111111111",
            subjectCode: "DLP-SAN-001",
            subjectTitle: "Auto Hand Dryer",
            entityKind: "product_variant",
            field: "details.specs",
            typedValue: "ABS Body",
            unit: null,
            verdict: "supported",
            evidenceRefs: [],
          },
          {
            requirementId: "r-1",
            subjectId: "11111111-1111-4111-8111-111111111111",
            subjectCode: "DLP-SAN-001",
            subjectTitle: "Auto Hand Dryer",
            entityKind: "product_variant",
            field: "order.lead_time_days",
            typedValue: "5",
            unit: "days",
            verdict: "supported",
            evidenceRefs: [],
          },
          {
            requirementId: "r-1",
            subjectId: "11111111-1111-4111-8111-111111111111",
            subjectCode: "DLP-SAN-001",
            subjectTitle: "Auto Hand Dryer",
            entityKind: "product_variant",
            field: "order.moq",
            typedValue: "10",
            unit: "pcs",
            verdict: "supported",
            evidenceRefs: [],
          },
        ],
        conditionalClaims: [],
        gaps: [],
        clarification: null,
        actions: [],
        coverage: { totalRequirements: 1, verifiedRequirements: 1, partialRequirements: 0, failedRequirements: 0, degraded: false },
        displayedEntityIds: ["11111111-1111-4111-8111-111111111111"],
        browseItems: [
          {
            entityId: "11111111-1111-4111-8111-111111111111",
            code: "DLP-SAN-001",
            title: "Auto Hand Dryer",
            entityKind: "product_variant",
            unitPriceDisplay: "INR 4100",
            unitPriceNumeric: 4100,
            currency: "INR",
            unit: "unit",
            basis: "per_unit",
            evidenceId: null,
            verdict: "supported",
          },
        ],
        rfqJobId: null,
        sourceVersions: [],
      },
    });

    const assistantMsg = msgs.find((m) => m.role === "assistant");
    const serialized = JSON.stringify(assistantMsg ?? {});
    assert.ok(!serialized.includes("Details.Specs"));
    assert.ok(!serialized.includes("Order.Lead Time Days"));
    assert.ok(!serialized.includes("Order.Moq"));
    assert.ok(serialized.includes("Specifications"));
    assert.ok(serialized.includes("Lead time"));
    assert.ok(serialized.includes("Minimum order quantity"));
  });

  it("never marks an async upload with null run or zero published rows as complete / publishedRows=totalRowCount", () => {
    const pendingLookup = derivePipelineState({
      run: null,
      importId: "imp-async-1",
      sourceId: "src-1",
      directComplete: false,
      uploadPct: 100,
      uploadError: null,
      fileName: "catalog.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/ws/knowledge",
    });
    assert.equal(pendingLookup.isPublished, false);
    assert.equal(pendingLookup.isSearchReady, false);
    assert.equal(pendingLookup.shouldAutoRedirect, false);

    const zeroPublished = derivePipelineState({
      run: {
        importId: "imp-async-2",
        sourceId: "src-2",
        sourceName: "bad.xlsx",
        primaryCategorySlug: "products-services",
        importState: "failed",
        indexState: "not_indexed",
        sourceCurrency: "INR",
        totalRowCount: 500,
        rowOutcomes: { invalid: 500, published: 0 },
        expectedVersion: 1,
        serverVersion: 1,
        uploadProgressPct: 100,
        processingProgressPct: 100,
        indexingProgressPct: 0,
        publishMode: "incremental_merge",
        errorMessage: "Failed",
        sheets: [],
        columns: [],
        issues: [],
        lastUpdatedAt: new Date().toISOString(),
      },
      importId: "imp-async-2",
      sourceId: "src-2",
      directComplete: false,
      uploadPct: 100,
      uploadError: null,
      fileName: "bad.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/ws/knowledge",
    });
    assert.equal(zeroPublished.publishedRows, 0);

    const erroredLookup = derivePipelineState({
      run: null,
      importId: "imp-async-3",
      sourceId: "src-3",
      directComplete: false,
      uploadPct: 100,
      uploadError: null,
      statusFetchError: "Temporary gateway error",
      fileName: "catalog.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/ws/knowledge",
    });
    assert.equal(erroredLookup.statusUnknown, true);
    assert.equal(erroredLookup.isPublished, false);
    assert.equal(erroredLookup.isSearchReady, false);
    assert.equal(erroredLookup.headlineText, "Checking status paused");
  });
});

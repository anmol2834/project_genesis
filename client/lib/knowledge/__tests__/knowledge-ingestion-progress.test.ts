import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { derivePipelineState } from "../ingestion-progress";
import type { ImportRunDetail } from "../contracts";

function baseRun(overrides: Partial<ImportRunDetail> = {}): ImportRunDetail {
  return {
    importId: "imp-1",
    sourceId: "src-1",
    sourceName: "dolphy_product.xlsx",
    primaryCategorySlug: "products-services",
    importState: "processing",
    importStage: "inventory",
    reviewState: "processing",
    indexState: "not_indexed",
    sourceCurrency: "INR",
    expectedVersion: 1,
    serverVersion: 1,
    uploadProgressPct: 100,
    processingProgressPct: 10,
    indexingProgressPct: 0,
    expectedChunks: 0,
    embeddedChunks: 0,
    blockingIssueCount: 0,
    publishMode: "incremental_merge",
    errorMessage: null,
    sheets: [
      {
        sheetId: "sh-1",
        sheetName: "Products",
        rowCount: 5104,
        detectedCategorySlug: "products-services",
      },
    ],
    columns: [],
    issues: [],
    lastUpdatedAt: "2026-12-12T00:00:00Z",
    totalRowCount: 5104,
    ...overrides,
  };
}

describe("derivePipelineState", () => {
  it("tracks monotonic upload bytes before importRun exists", () => {
    const midUpload = derivePipelineState({
      fileName: "dolphy_product.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/anmol-enterprise/knowledge",
      uploadPct: 60,
      importId: null,
      run: null,
    });
    assert.equal(midUpload.step1Status, "active");
    assert.equal(midUpload.step2Status, "pending");
    assert.equal(midUpload.compositePct, 9);
    assert.equal(midUpload.shouldAutoRedirect, false);
  });

  it("tracks parsing, auto-mapping, and logical DB publication smoothly", () => {
    const mapping = derivePipelineState({
      fileName: "dolphy_product.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/anmol-enterprise/knowledge",
      uploadPct: 100,
      importId: "imp-1",
      run: baseRun({ importStage: "mapping", processingProgressPct: 40 }),
    });
    assert.equal(mapping.step1Status, "done");
    assert.equal(mapping.step2Status, "active");
    assert.equal(mapping.step3Status, "pending");
    assert.equal(mapping.compositePct, 31);

    const publishing = derivePipelineState({
      fileName: "dolphy_product.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/anmol-enterprise/knowledge",
      uploadPct: 100,
      importId: "imp-1",
      run: baseRun({ importStage: "publishing", processingProgressPct: 85 }),
    });
    assert.equal(publishing.step2Status, "done");
    assert.equal(publishing.step3Status, "active");
    assert.equal(publishing.step4Status, "pending");
    assert.equal(publishing.compositePct, 56);
    assert.equal(publishing.shouldAutoRedirect, false);
  });

  it("tracks real-time vector embedding chunks and redirects directly on search_ready", () => {
    const indexing = derivePipelineState({
      fileName: "dolphy_product.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/anmol-enterprise/knowledge",
      uploadPct: 100,
      importId: "imp-1",
      run: baseRun({
        importState: "published",
        importStage: "published",
        reviewState: "published",
        indexState: "indexing",
        processingProgressPct: 100,
        indexingProgressPct: 50,
        expectedChunks: 5101,
        embeddedChunks: 2550,
      }),
    });
    assert.equal(indexing.step3Status, "done");
    assert.equal(indexing.step4Status, "active");
    assert.equal(indexing.compositePct, 82);
    assert.equal(indexing.shouldAutoRedirect, false);

    const ready = derivePipelineState({
      fileName: "dolphy_product.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/anmol-enterprise/knowledge",
      uploadPct: 100,
      importId: "imp-1",
      run: baseRun({
        importState: "published",
        importStage: "published",
        reviewState: "published",
        indexState: "search_ready",
        processingProgressPct: 100,
        indexingProgressPct: 100,
        expectedChunks: 5101,
        embeddedChunks: 5101,
      }),
    });
    assert.equal(ready.step4Status, "done");
    assert.equal(ready.compositePct, 100);
    assert.equal(ready.terminalStop, true);
    assert.equal(ready.shouldAutoRedirect, true);
    assert.equal(
      ready.targetListHref,
      "/w/anmol-enterprise/knowledge/products-services?sourceId=src-1",
    );
  });

  it("stops safely when indexing fails or member approval is required", () => {
    const staleIndex = derivePipelineState({
      fileName: "dolphy_product.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/anmol-enterprise/knowledge",
      uploadPct: 100,
      importId: "imp-1",
      run: baseRun({
        importState: "published",
        indexState: "stale",
        indexError: "Embedding timeout",
      }),
    });
    assert.equal(staleIndex.terminalStop, true);
    assert.equal(staleIndex.step4Status, "warning");
    assert.equal(staleIndex.shouldAutoRedirect, false);

    const memberHold = derivePipelineState({
      fileName: "dolphy_product.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/anmol-enterprise/knowledge",
      uploadPct: 100,
      importId: "imp-1",
      run: baseRun({
        importState: "needs_review",
        blockingIssueCount: 0,
      }),
    });
    assert.equal(memberHold.terminalStop, true);
    assert.equal(memberHold.step3Status, "warning");
    assert.equal(memberHold.shouldAutoRedirect, false);

    // Defense in depth: publishing stage must NEVER show Pending Approval or stop polling.
    const publishingGuard = derivePipelineState({
      fileName: "dolphy_product.xlsx",
      categorySlug: "products-services",
      baseKnowledgePath: "/w/anmol-enterprise/knowledge",
      uploadPct: 100,
      importId: "imp-1",
      run: baseRun({
        importState: "needs_review",
        importStage: "publishing",
        blockingIssueCount: 0,
      }),
    });
    assert.equal(publishingGuard.isNeedsReview, false);
    assert.equal(publishingGuard.terminalStop, false);
    assert.equal(publishingGuard.step3Status, "active");
  });
});

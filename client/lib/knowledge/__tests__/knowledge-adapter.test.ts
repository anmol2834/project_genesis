import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createWorkspaceKnowledgeAdapter,
  type KnowledgeScope,
} from "../adapter";

const scopeA: KnowledgeScope = {
  userId: "user-1",
  workspaceId: "ws-alpha",
  workspaceSlug: "alpha",
  companyName: "Alpha Industrial",
  businessType: null,
  capabilities: ["workspace.read", "workspace.update"],
};

const scopeB: KnowledgeScope = {
  userId: "user-2",
  workspaceId: "ws-beta",
  workspaceSlug: "beta",
  companyName: "Beta Engineering",
  businessType: null,
  capabilities: ["workspace.read", "workspace.update"],
};

describe("Workspace Knowledge adapter (zero mock data)", () => {
  it("starts completely empty with zero mock sources", async () => {
    const adapter = createWorkspaceKnowledgeAdapter();
    const overview = await adapter.getOverview(scopeA);

    assert.equal(overview.totalSources, 0);
    assert.equal(overview.totalPendingReview, 0);
    assert.equal(overview.companyInfoCompleted, false);
    assert.equal(overview.productsOrServicesCompleted, false);
    assert.equal(overview.categories.length, 6);
    assert.ok(overview.categories.every((c) => c.sourceCount === 0));
  });

  it("supports service offerings preserving ₹0.00 vs null and isolates tenants", async () => {
    const adapter = createWorkspaceKnowledgeAdapter();
    await adapter.setServiceOnlyMode(scopeA, true);

    await adapter.submitServiceOrProduct(scopeA, {
      kind: "service",
      serviceCode: "SRV-01",
      serviceName: "Preventive AMC Visit",
      scopeSummary: "Full valve torque & pressure inspection",
      exclusions: "Spares excluded",
      billingBasis: "per_visit",
      durationMinutes: 240,
      serviceAreas: "Pune & PCMC",
      requiredSkill: "Senior Engineer",
      rateAmount: 0,
      rateExplicitZero: true,
      currency: "INR",
      dailyCapacitySlots: null,
      visibility: "buyer_facing",
    });

    const overviewA = await adapter.getOverview(scopeA);
    const overviewB = await adapter.getOverview(scopeB);

    assert.equal(overviewA.totalSources, 1);
    assert.equal(overviewA.productsOrServicesCompleted, true);
    assert.equal(overviewB.totalSources, 0);
    assert.equal(overviewB.serviceCatalogMode, "mixed");

    const list = await adapter.listCategorySources(scopeA, {
      categorySlug: "products-services",
    });
    const detail = await adapter.getSourceDetail(scopeA, {
      sourceId: list.items[0].sourceId,
    });
    assert.equal(detail?.records[0].commercialPrice?.kind, "zero");
    assert.equal(detail?.records[0].stockOrCapacity?.kind, "unknown");
    assert.equal(detail?.records[0].stockOrCapacity?.available, null);
  });

  it("parses real uploaded CSV headers and handles column disambiguation cleanly", async () => {
    const adapter = createWorkspaceKnowledgeAdapter();
    // A bare "Rate" on a product price list may be MRP or dealer net: the user must confirm it.
    const productScope: KnowledgeScope = { ...scopeA, businessType: "product" };
    const staged = await adapter.stageFile(productScope, {
      categorySlug: "products-services",
      fileName: "catalog.csv",
      fileSizeBytes: 1024,
      extension: ".csv",
      tags: ["Q4"],
      visibility: "buyer_facing",
      csvText: "SKU,Name,Rate,Stock\nVLV-01,Ball Valve,4500,25",
    });

    assert.ok(staged.importRun);
    const rateCol = staged.importRun.columns.find(
      (c) => c.sourceHeader === "Rate"
    );
    assert.equal(rateCol?.status, "needs_confirmation");

    const mapped = await adapter.updateColumnMapping(productScope, {
      importId: staged.importRun.importId,
      columnId: rateCol!.columnId,
      targetField: "price.dealer_net",
    });
    assert.equal(
      mapped.columns.find((c) => c.sourceHeader === "Rate")?.status,
      "resolved"
    );
  });
});

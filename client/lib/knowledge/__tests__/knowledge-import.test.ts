import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createWorkspaceKnowledgeAdapter, type KnowledgeScope } from "../adapter";
import { parseCsv } from "../csv";
import {
  allowedCatalogKinds,
  proposeMappings,
  requiredFieldGroups,
  targetFieldsFor,
} from "../field-schema";
import { catalogTemplate, routeFile } from "../smart-routing";
import type { BusinessType } from "@/lib/api/client";

const scope = (businessType: BusinessType | null, id: string): KnowledgeScope => ({
  userId: `user-${id}`,
  workspaceId: `ws-${id}`,
  workspaceSlug: id,
  companyName: `Company ${id}`,
  businessType,
  capabilities: ["workspace.read", "workspace.update"],
});

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, embedded newlines, BOM and CRLF", () => {
    const parsed = parseCsv('﻿name,notes\r\n"Valve, 50mm","He said ""ok""\nline 2"\r\n\r\nPump,\r\n');
    assert.deepEqual(parsed.headers, ["name", "notes"]);
    assert.deepEqual(parsed.rows[0], ["Valve, 50mm", 'He said "ok"\nline 2']);
    assert.deepEqual(parsed.rows[1], ["Pump", ""]);
    assert.equal(parsed.totalRows, 2);
    assert.equal(parsed.delimiter, ",");
  });

  it("sniffs semicolon and tab delimiters", () => {
    assert.equal(parseCsv("a;b;c\n1;2;3").delimiter, ";");
    assert.deepEqual(parseCsv("a\tb\n1\t2").rows[0], ["1", "2"]);
  });

  it("caps preview rows but counts every row", () => {
    const body = Array.from({ length: 500 }, (_, i) => `${i},x`).join("\n");
    const parsed = parseCsv(`id,v\n${body}`, 50);
    assert.equal(parsed.rows.length, 50);
    assert.equal(parsed.totalRows, 500);
  });
});

describe("business-type isolation", () => {
  it("allows only the matching catalog kind", () => {
    assert.deepEqual([...allowedCatalogKinds("product")], ["product"]);
    assert.deepEqual([...allowedCatalogKinds("service")], ["service"]);
    assert.deepEqual([...allowedCatalogKinds("hybrid")].sort(), ["product", "service"]);
  });

  it("offers no service fields to a product catalog and vice versa", () => {
    const productKeys = targetFieldsFor("products-services", "product").map((f) => f.key);
    const serviceKeys = targetFieldsFor("products-services", "service").map((f) => f.key);
    assert.ok(productKeys.every((k) => !k.startsWith("service.")));
    assert.ok(serviceKeys.every((k) => !k.startsWith("product.") && !k.startsWith("stock.")));
  });

  for (const type of ["product", "service", "hybrid"] as const) {
    it(`auto-maps every column of the ${type} template`, () => {
      const { csv } = catalogTemplate(type);
      const { headers } = parseCsv(csv);
      const proposals = proposeMappings(headers, targetFieldsFor("products-services", type));
      const unmapped = headers.filter((_, i) => !proposals[i].targetField);
      assert.deepEqual(unmapped, []);
      const keys = proposals.map((p) => p.targetField);
      assert.equal(new Set(keys).size, keys.length, "no two columns share a field");
    });
  }

  it("routes a rate card to the catalog for service businesses only", () => {
    assert.equal(routeFile("rate-card.csv", "service").categorySlug, "products-services");
    assert.equal(routeFile("price-list.xlsx", "product").categorySlug, "products-services");
    assert.equal(routeFile("random-notes.pdf", "service").categorySlug, null);
  });

  it("sends tax files to the Tax & GST menu and never guesses a category", () => {
    for (const name of ["GST_HSN_matrix.csv", "tax-rules.pdf"]) {
      const route = routeFile(name, "product");
      assert.equal(route.categorySlug, null);
      assert.match(route.reason, /Tax & GST menu/);
    }
    assert.equal(routeFile("company-profile.pdf", "service").categorySlug, "brand-collateral");
  });

  it("rejects a product submission in a service workspace", async () => {
    const adapter = createWorkspaceKnowledgeAdapter();
    await assert.rejects(
      adapter.submitServiceOrProduct(scope("service", "svc"), {
        kind: "product",
      } as Parameters<typeof adapter.submitServiceOrProduct>[1]),
      /service-based/
    );
  });
});

describe("import review", () => {
  it("blocks publishing when the required name/code column is missing", async () => {
    const adapter = createWorkspaceKnowledgeAdapter();
    const s = scope("service", "imp");
    assert.deepEqual(requiredFieldGroups("products-services", "service"), [["service.name", "service.code"]]);
    const staged = await adapter.stageFile(s, {
      categorySlug: "products-services",
      fileName: "rates.csv",
      fileSizeBytes: 100,
      extension: ".csv",
      tags: [],
      visibility: "buyer_facing",
      csvText: "rate,currency\n3500,INR",
    });
    const blocking = staged.importRun?.issues.filter((i) => i.severity === "blocking_error") ?? [];
    assert.equal(blocking.length, 1);
  });

  it("keeps each workspace's sources separate", async () => {
    const adapter = createWorkspaceKnowledgeAdapter();
    const a = scope("product", "a");
    await adapter.stageFile(a, {
      categorySlug: "products-services",
      fileName: "catalog.csv",
      fileSizeBytes: 100,
      extension: ".csv",
      tags: [],
      visibility: "buyer_facing",
      csvText: "sku,product_name\nV-1,Valve",
    });
    assert.equal((await adapter.listAllSources(a)).length, 1);
    assert.equal((await adapter.listAllSources(scope("service", "b"))).length, 0);
  });
});

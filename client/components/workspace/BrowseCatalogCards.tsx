"use client";

import * as React from "react";
import { Eye } from "lucide-react";
import type { Audience, BrowseCatalogItemView, WorkflowInteractionContract } from "@/lib/conversations/api";
import type { QuoteReviewDetail } from "@/lib/commercial/api";

export interface UnifiedCatalogMarkdownData {
  beforeText: string;
  afterText: string;
  /** Additional custom columns synthesized in Markdown (e.g. Wattage, Capacity) keyed cleanly by entityId */
  extraHeaders: string[];
  extraCellsByEntityId: Record<string, Record<string, string>>;
}

function stripMdCellFormatting(raw: string): string {
  return raw
    .replace(/\[ev:[0-9a-f-]{36}\]/gi, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/((?:₹|INR\s*|USD\s*|\$|€|£)\s*\d[\d,]*)\.0{2,4}\b/gi, "$1")
    .trim();
}

function splitGfmCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => stripMdCellFormatting(c));
}

function isGfmSep(line: string): boolean {
  const t = line.trim();
  return /^\|?[\s:-]+\|[\s|:-]*$/.test(t) && t.includes("-");
}

function isGfmRow(line: string): boolean {
  const t = line.trim();
  return t.includes("|") && t.length >= 3;
}

const STANDARD_CATALOG_HEADERS = new Set([
  "#",
  "no",
  "sr",
  "item",
  "product",
  "service",
  "option",
  "name",
  "code",
  "sku",
  "model",
  "brand",
  "type",
  "category",
  "product type",
  "availability",
  "stock",
  "price",
  "rate",
  "unit price",
  "details",
  "notes",
]);

/**
 * Detects GFM Markdown catalog tables in the reply that duplicate `browseItems` so the UI
 * renders ONE unified interactive table instead of two stacked tables of the same products/services.
 * Non-catalog Markdown tables (e.g. comparisons or policies when no browseItems match) are preserved.
 */
const EMAIL_OPENING_RE =
  /^(?:\*\*Subject:\*\*|Subject:|\*\*To:\*\*|To:)|(?:^|\n)\s*(?:Dear|Hi|Hello|Namaste|प्रिय)\s+[^\n,]{1,60}[,।]/im;
const EMAIL_SIGNOFF_RE =
  /\b(?:warm\s+regards|best\s+regards|kind\s+regards|regards,|sincerely,|yours\s+sincerely|thank\s+you,|thanks,|सादर|धन्यवाद)\b/i;

export function splitReplyAroundCatalogTable(
  markdown: string,
  items: readonly BrowseCatalogItemView[],
): UnifiedCatalogMarkdownData {
  if (
    !markdown ||
    items.length === 0 ||
    (EMAIL_OPENING_RE.test(markdown) && EMAIL_SIGNOFF_RE.test(markdown))
  ) {
    return { beforeText: markdown, afterText: "", extraHeaders: [], extraCellsByEntityId: {} };
  }

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const codeSet = new Set(items.map((i) => i.code.trim().toLowerCase()).filter(Boolean));
  const titleList = items.map((i) => ({ entityId: i.entityId, code: i.code.trim().toLowerCase(), title: i.title.trim().toLowerCase() }));

  const extraHeaders: string[] = [];
  const extraCellsByEntityId: Record<string, Record<string, string>> = {};

  interface TableSpan {
    startLine: number;
    endLine: number;
  }
  const matchedSpans: TableSpan[] = [];

  let i = 0;
  while (i < lines.length) {
    if (i + 1 < lines.length && isGfmRow(lines[i]) && isGfmSep(lines[i + 1])) {
      const startLine = i;
      const headers = splitGfmCells(lines[i]);
      const headerLow = headers.map((h) => h.toLowerCase());
      const bodyRows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && isGfmRow(lines[i])) {
        bodyRows.push(splitGfmCells(lines[i]));
        i += 1;
      }
      const endLine = i; // exclusive

      let matchedRowCount = 0;
      const rowMatchedIds: Array<string | null> = [];

      for (const cells of bodyRows) {
        const joinedLow = cells.join(" ").toLowerCase();
        let foundEntityId: string | null = null;
        for (const it of titleList) {
          if (it.code && (codeSet.has(it.code) && joinedLow.includes(it.code))) {
            foundEntityId = it.entityId;
            break;
          }
          if (it.title && it.title.length >= 4 && joinedLow.includes(it.title)) {
            foundEntityId = it.entityId;
            break;
          }
        }
        if (foundEntityId) matchedRowCount += 1;
        rowMatchedIds.push(foundEntityId);
      }

      const looksLikeCatalogHeader =
        headerLow.some((h) => /\b(item|product|service|option|name)\b/.test(h)) &&
        headerLow.some((h) => /\b(code|sku|price|rate|brand|availability)\b/.test(h));

      const isDuplicateCatalogTable =
        bodyRows.length > 0 &&
        (matchedRowCount >= Math.min(2, bodyRows.length) ||
          (looksLikeCatalogHeader && matchedRowCount >= 1));

      if (isDuplicateCatalogTable) {
        matchedSpans.push({ startLine, endLine });

        // Capture any non-standard columns (or brand/type/availability/details if populated)
        for (let rIdx = 0; rIdx < bodyRows.length; rIdx += 1) {
          const eid = rowMatchedIds[rIdx];
          if (!eid) continue;
          const cells = bodyRows[rIdx];
          for (let cIdx = 0; cIdx < headers.length; cIdx += 1) {
            const h = headers[cIdx];
            const hLow = h.toLowerCase();
            const val = cells[cIdx]?.trim();
            if (!val || val === "—" || val === "-") continue;
            if (!STANDARD_CATALOG_HEADERS.has(hLow)) {
              if (!extraHeaders.includes(h)) extraHeaders.push(h);
              if (!extraCellsByEntityId[eid]) extraCellsByEntityId[eid] = {};
              extraCellsByEntityId[eid][h] = val;
            } else {
              if (!extraCellsByEntityId[eid]) extraCellsByEntityId[eid] = {};
              if (hLow === "brand" && !extraCellsByEntityId[eid].__brand) extraCellsByEntityId[eid].__brand = val;
              else if ((hLow === "type" || hLow === "category" || hLow === "product type") && !extraCellsByEntityId[eid].__itemType) extraCellsByEntityId[eid].__itemType = val;
              else if ((hLow === "availability" || hLow === "stock") && !extraCellsByEntityId[eid].__availability) extraCellsByEntityId[eid].__availability = val;
              else if ((hLow === "details" || hLow === "notes") && !extraCellsByEntityId[eid].__details) extraCellsByEntityId[eid].__details = val;
            }
          }
        }
      }
      continue;
    }
    i += 1;
  }

  if (matchedSpans.length === 0) {
    return { beforeText: markdown, afterText: "", extraHeaders: [], extraCellsByEntityId: {} };
  }

  // Also omit bare duplicate section headers immediately preceding a matched table
  const removeLine = new Array<boolean>(lines.length).fill(false);
  for (const sp of matchedSpans) {
    for (let k = sp.startLine; k < sp.endLine; k += 1) {
      removeLine[k] = true;
    }
    // Check up to 2 blank/heading lines immediately before sp.startLine
    let probe = sp.startLine - 1;
    while (probe >= 0 && lines[probe].trim() === "") probe -= 1;
    if (probe >= 0 && /^#{1,4}\s+(Verified Answers|Conditional \/ Partial Options|Verified Facts|Verified Options)$/i.test(lines[probe].trim())) {
      removeLine[probe] = true;
    }
  }

  const firstTableLine = matchedSpans[0].startLine;
  const beforeLines: string[] = [];
  const afterLines: string[] = [];

  for (let k = 0; k < lines.length; k += 1) {
    if (removeLine[k]) continue;
    if (k < firstTableLine) beforeLines.push(lines[k]);
    else afterLines.push(lines[k]);
  }

  return {
    beforeText: beforeLines.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
    afterText: afterLines.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
    extraHeaders,
    extraCellsByEntityId,
  };
}

interface BrowseCatalogCardsProps {
  workspaceId: string;
  threadId: string | null;
  audience: Audience;
  items: readonly BrowseCatalogItemView[];
  /** Custom extra columns extracted from a deduplicated Markdown catalog table */
  extraHeaders?: readonly string[];
  extraCellsByEntityId?: Record<string, Record<string, string>>;
  disabled?: boolean;
  readOnly?: boolean;
  onQuoteStarted: (review: QuoteReviewDetail, workflow: WorkflowInteractionContract) => void;
  onInspectEvidence?: (evidenceId: string) => void;
  onToast: (msg: string) => void;
  /** Notifies the chat view to show the step-transition loader and scroll to it */
  onPendingAction?: (status: { label: string; sublabel?: string } | null) => void;
}

function formatCleanPriceParts(item: BrowseCatalogItemView): { amount: string; unitSuffix: string | null } {
  const rawBasis = item.basis ? item.basis.replace(/_/g, " ") : null;
  if (item.unitPriceNumeric !== null && Number.isFinite(item.unitPriceNumeric)) {
    const isWhole = Math.abs(item.unitPriceNumeric - Math.round(item.unitPriceNumeric)) < 1e-6;
    const code = (item.currency || "").trim().toUpperCase();
    const locale = code === "INR" ? "en-IN" : "en-US";
    const formatted = new Intl.NumberFormat(locale, {
      minimumFractionDigits: isWhole ? 0 : 2,
      maximumFractionDigits: isWhole ? 0 : 2,
    }).format(item.unitPriceNumeric);
    const amount = code === "INR" ? `₹${formatted}` : code ? `${code} ${formatted}` : formatted;
    return { amount, unitSuffix: rawBasis };
  }
  const cleanDisplay = item.unitPriceDisplay ? item.unitPriceDisplay.replace(/(\d)\.0{2,4}\b/g, "$1") : null;
  return { amount: cleanDisplay || "Price unverified", unitSuffix: cleanDisplay ? null : rawBasis };
}

/**
 * Read-only catalog table for ProxiPilot chat replies.
 * Presents verified options with source evidence inspection and zero manual
 * checkboxes or quote-selection controls (all quotation requests flow in chat).
 */
export function BrowseCatalogCards({
  items,
  extraHeaders = [],
  extraCellsByEntityId = {},
  onInspectEvidence,
}: BrowseCatalogCardsProps) {
  if (items.length === 0) return null;

  const hasCode = items.some((i) => Boolean(i.code && i.code !== i.title));
  const hasBrand = items.some((i) => Boolean(i.brand || extraCellsByEntityId[i.entityId]?.__brand));
  const hasType = items.some((i) => Boolean(i.itemType || extraCellsByEntityId[i.entityId]?.__itemType));
  const hasAvail = items.some((i) => Boolean(i.availability || extraCellsByEntityId[i.entityId]?.__availability));
  const hasDetails = items.some((i) => Boolean(i.details || extraCellsByEntityId[i.entityId]?.__details));
  const hasSource = Boolean(onInspectEvidence && items.some((i) => Boolean(i.evidenceId)));

  return (
    <section
      data-testid="browse-catalog-cards"
      aria-label="Catalogue items table"
      className="my-2.5 w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[0_1px_3px_rgba(15,23,42,0.05)]"
    >
      {/* Read-Only Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--surface-sheet-header)] px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
            Catalogue Items ({items.length})
          </span>
          <span className="text-[11px] text-[var(--text-tertiary)]">
            Ask in chat to prepare or update a quotation
          </span>
        </div>
      </div>

      {/* Read-Only Data Table */}
      <div className="w-full overflow-x-auto">
        <table className="w-full border-collapse text-left text-[0.81rem] leading-[1.45]">
          <thead className="border-b border-[var(--border-default)] bg-[var(--surface-sheet-header)] text-[0.7rem] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            <tr>
              <th className="w-9 px-2.5 py-2 text-right font-semibold text-[var(--text-tertiary)]">#</th>
              <th className="min-w-[190px] px-3 py-2">Item</th>
              {hasCode ? <th className="whitespace-nowrap px-3 py-2">Code</th> : null}
              {hasBrand ? <th className="whitespace-nowrap px-3 py-2">Brand</th> : null}
              {hasType ? <th className="whitespace-nowrap px-3 py-2">Type</th> : null}
              {hasAvail ? <th className="whitespace-nowrap px-3 py-2">Availability</th> : null}
              {extraHeaders.map((h) => (
                <th key={h} className="whitespace-nowrap px-3 py-2">
                  {h}
                </th>
              ))}
              {hasDetails ? <th className="min-w-[140px] px-3 py-2">Details</th> : null}
              <th className="whitespace-nowrap px-3 py-2 text-right">Price</th>
              {hasSource ? <th className="w-16 whitespace-nowrap px-3 py-2 text-right">Source</th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {items.map((item, idx) => {
              const price = formatCleanPriceParts(item);
              const extraMap = extraCellsByEntityId[item.entityId] ?? {};
              const brandText = item.brand || extraMap.__brand || null;
              const typeText = item.itemType || extraMap.__itemType || null;
              const availText = item.availability || extraMap.__availability || null;
              const detailText = item.details || extraMap.__details || null;

              return (
                <tr
                  key={item.entityId}
                  className="transition-colors hover:bg-[var(--surface-card-subtle,rgba(15,23,42,0.03))]"
                >
                  <td className="px-2.5 py-2.5 text-right font-mono text-[11px] text-[var(--text-tertiary)] tabular-nums">
                    {idx + 1}
                  </td>

                  <td className="px-3 py-2.5 align-top">
                    <div className="font-medium text-[var(--text-primary)]" title={item.title}>
                      {item.title}
                    </div>
                    {item.verdict === "conditional" ? (
                      <span className="mt-1 inline-block rounded-full bg-amber-500/12 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                        Conditional
                      </span>
                    ) : null}
                  </td>

                  {hasCode ? (
                    <td className="whitespace-nowrap px-3 py-2.5 align-top">
                      {item.code && item.code !== item.title ? (
                        <code className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-sheet-muted,rgba(15,23,42,0.04))] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-secondary)]">
                          {item.code}
                        </code>
                      ) : (
                        <span className="text-[var(--text-tertiary)]">—</span>
                      )}
                    </td>
                  ) : null}

                  {hasBrand ? (
                    <td className="px-3 py-2.5 align-top text-[12px] text-[var(--text-secondary)]">
                      {brandText || "—"}
                    </td>
                  ) : null}

                  {hasType ? (
                    <td className="px-3 py-2.5 align-top text-[12px] text-[var(--text-secondary)]">
                      {typeText || "—"}
                    </td>
                  ) : null}

                  {hasAvail ? (
                    <td className="whitespace-nowrap px-3 py-2.5 align-top text-[12px] text-[var(--text-secondary)]">
                      {availText || "—"}
                    </td>
                  ) : null}

                  {extraHeaders.map((h) => (
                    <td key={h} className="px-3 py-2.5 align-top text-[12px] text-[var(--text-secondary)]">
                      {extraMap[h] || "—"}
                    </td>
                  ))}

                  {hasDetails ? (
                    <td className="px-3 py-2.5 align-top text-[11.5px] text-[var(--text-secondary)]">
                      {detailText || "—"}
                    </td>
                  ) : null}

                  <td className="whitespace-nowrap px-3 py-2.5 text-right align-top">
                    <div className="font-mono text-[12.5px] font-semibold text-[var(--text-primary)] tabular-nums">
                      {price.amount}
                    </div>
                    {price.unitSuffix ? (
                      <div className="text-[10px] text-[var(--text-tertiary)]">{price.unitSuffix}</div>
                    ) : null}
                  </td>

                  {hasSource ? (
                    <td className="whitespace-nowrap px-3 py-2.5 text-right align-top">
                      {item.evidenceId ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onInspectEvidence?.(item.evidenceId!);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-indigo-400 hover:text-[var(--text-primary)]"
                        >
                          <Eye size={10} aria-hidden="true" />
                          <span>Source</span>
                        </button>
                      ) : (
                        <span className="text-[var(--text-tertiary)]">—</span>
                      )}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

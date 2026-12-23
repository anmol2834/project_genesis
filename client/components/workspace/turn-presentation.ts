import type {
  BrowseCatalogItemView,
  PersistedTurn,
  PresentationBlock,
  PresentationTableData,
} from "@/lib/conversations/api";
import type {
  FormattedEmailDraft,
  SchedulePresentationBlock,
  WorkspaceMessage,
} from "./workspace-data";
import { humanizeFieldKey } from "@/lib/knowledge/field-schema";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SELECTABLE_KINDS = new Set([
  "product_variant",
  "service_offering",
  "product_family",
  "offer",
  "product",
]);

export function parseNumericPrice(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = raw.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

export function cleanTrailingMoneyDecimals(text: string): string {
  return text.replace(
    /((?:₹|INR\s*|USD\s*|\$|€|£)\s*\d[\d,]*)\.0{2,4}\b/gi,
    "$1"
  );
}

export function stripEvidenceTags(text: string): string {
  return cleanTrailingMoneyDecimals(
    text
      .replace(/\s*\[ev:[0-9a-f-]{36}\]/gi, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

export function serializePresentationTableMarkdown(
  headers: readonly string[],
  rows: readonly (readonly string[])[]
): string {
  if (headers.length === 0) return "";
  const aligns = headers.map((h) =>
    /^(#|price|rate|qty|amount|total)$/i.test(h.trim()) ? "---:" : "---"
  );
  const esc = (raw: string) =>
    stripEvidenceTags(raw).replace(/\|/g, "\\|").replace(/\r?\n+/g, " ").trim() || "—";
  return [
    `| ${headers.map(esc).join(" | ")} |`,
    `| ${aligns.join(" | ")} |`,
    ...rows.map((r) => `| ${r.map(esc).join(" | ")} |`),
  ].join("\n");
}

export function emailBlockToDraftView(
  id: string,
  block: Extract<PresentationBlock, { type: "email_draft" }>
): FormattedEmailDraft {
  const inlineTable: PresentationTableData | null = block.inlineTable ?? null;
  return {
    id,
    to: block.recipient ?? "",
    subject: block.subject,
    toneLabel: block.toneLabel ?? "Email Draft",
    bodyLines: [
      block.greeting,
      ...block.paragraphs.map((p) => stripEvidenceTags(p)),
      [block.closing, block.signOff].filter(Boolean).join("\n"),
    ].filter((s) => Boolean(s && s.trim())),
    inlineTable,
    copyText: stripEvidenceTags(block.copyText),
  };
}

export function formatDefaultAttachmentPrompt(fileNames: readonly string[]): string {
  const joined = fileNames.join(", ");
  const looksLikeRfq = fileNames.some((n) =>
    /(?:^|[^a-z])(rfq|boq|quote|qoute|indent|requisition|enquir(?:y|ies)?|inquir(?:y|ies)?|price[\s_-]*request)(?:[^a-z]|$)/i.test(n)
  );
  if (looksLikeRfq) {
    return `Process attached RFQ: ${joined}`;
  }
  return `Summarize the attached file (${joined}) in 3 key points and tell me whether you want me to match items as an RFQ.`;
}

function isLegacyEmailOrProseOnly(text: string): boolean {
  const low = text.trim();
  if (/^\*\*Subject:\*\*|^Subject:|^To:/im.test(low) && /\b(regards|sincerely|thanks,|thank you)\b/i.test(low)) {
    return true;
  }
  return false;
}

export function persistedTurnToMessages(turn: PersistedTurn): WorkspaceMessage[] {
  const timeStr = new Date(turn.createdAt).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
  });
  const res = turn.result;
  const pres = res?.presentation;
  const rawAnswer = turn.answerText ?? turn.errorMessage ?? "";
  const citedInText = new Set<string>(
    [...rawAnswer.matchAll(/\[ev:([0-9a-f-]{36})\]/gi)].map((m) => m[1].toLowerCase())
  );

  const allClaims = [...(res?.supportedClaims ?? []), ...(res?.conditionalClaims ?? [])];
  const displayedEntitySet = new Set<string>(
    [...(turn.displayedEntityIds ?? []), ...(res?.displayedEntityIds ?? [])].map((id) =>
      id.toLowerCase()
    )
  );
  const catalogByEntity = new Map<
    string,
    { item: BrowseCatalogItemView; cited: boolean; hasPrice: boolean }
  >();
  const richMetaByEntity = new Map<
    string,
    {
      brand: string | null;
      itemType: string | null;
      availability: string | null;
      extraSpecs: string[];
    }
  >();
  const evIds: string[] = [];

  const COMMERCIAL_ITEM_FIELDS = new Set([
    "price",
    "service_rate",
    "unit_price",
    "availability",
    "availability_on_hand",
    "service_labour_subtotal",
    "capability",
  ]);

  for (const claim of allClaims) {
    const primaryRef = claim.evidenceRefs?.[0];
    if (primaryRef?.evidenceId && !evIds.includes(primaryRef.evidenceId)) {
      evIds.push(primaryRef.evidenceId);
    }

    const entityId = claim.subjectId || primaryRef?.entityId || null;
    if (!entityId || !UUID_RE.test(entityId)) continue;

    // Exclude non-item entities (company_profile, policies, FAQs, passages, family aggregates)
    if (
      claim.field === "passage" ||
      claim.field === "variant_count" ||
      claim.field.startsWith("policy") ||
      claim.field.startsWith("company") ||
      (claim.entityKind && !SELECTABLE_KINDS.has(claim.entityKind))
    ) {
      continue;
    }

    const fieldLow = claim.field.toLowerCase();
    const val = cleanTrailingMoneyDecimals(claim.typedValue.trim());
    let rich = richMetaByEntity.get(entityId);
    if (!rich) {
      rich = { brand: null, itemType: null, availability: null, extraSpecs: [] };
      richMetaByEntity.set(entityId, rich);
    }
    if (fieldLow === "attr.brand" || fieldLow === "brand") {
      if (!rich.brand && val) rich.brand = val;
    } else if (
      fieldLow === "attr.product_type" ||
      fieldLow === "product_type" ||
      fieldLow === "category" ||
      fieldLow === "attr.category"
    ) {
      if (!rich.itemType && val) rich.itemType = val;
    } else if (fieldLow === "availability" || fieldLow === "availability_on_hand" || fieldLow === "stock") {
      if (!rich.availability && val) rich.availability = val;
    } else if (
      val &&
      fieldLow !== "price" &&
      fieldLow !== "service_rate" &&
      fieldLow !== "unit_price" &&
      fieldLow !== "capability" &&
      !/mrp|list_price|price_list/i.test(fieldLow)
    ) {
      const cleanLabel = humanizeFieldKey(fieldLow);
      const entry = `${cleanLabel}: ${val}`;
      if (!rich.extraSpecs.includes(entry) && rich.extraSpecs.length < 3) {
        rich.extraSpecs.push(entry);
      }
    }

    const isPrice =
      claim.field === "price" ||
      claim.field === "service_rate" ||
      claim.field === "unit_price";
    const isCommercialItem =
      COMMERCIAL_ITEM_FIELDS.has(claim.field) ||
      displayedEntitySet.has(entityId.toLowerCase());
    if (!isCommercialItem) continue;
    const isCited = claim.evidenceRefs.some((r) =>
      citedInText.has(r.evidenceId.toLowerCase())
    );
    const code = claim.subjectCode?.trim() || "";
    const title = claim.subjectTitle?.trim() || code || "Catalog item";
    const parsedPrice = isPrice ? parseNumericPrice(claim.typedValue) : null;
    const existing = catalogByEntity.get(entityId);

    if (!existing) {
      catalogByEntity.set(entityId, {
        cited: isCited,
        hasPrice: isPrice,
        item: {
          entityId,
          code,
          title,
          entityKind: claim.entityKind ?? "product_variant",
          unitPriceDisplay: isPrice ? cleanTrailingMoneyDecimals(claim.typedValue) : null,
          unitPriceNumeric: parsedPrice,
          currency: claim.currency ?? (claim.typedValue.includes("₹") ? "INR" : null),
          unit: claim.unit ?? null,
          basis: claim.basis ?? null,
          evidenceId: primaryRef?.evidenceId ?? null,
          verdict: claim.verdict === "conditional" ? "conditional" : "supported",
        },
      });
    } else {
      if (isCited) existing.cited = true;
      if (isPrice && !existing.hasPrice) {
        existing.hasPrice = true;
        existing.item = {
          ...existing.item,
          unitPriceDisplay: cleanTrailingMoneyDecimals(claim.typedValue),
          unitPriceNumeric: parsedPrice,
          currency: claim.currency ?? existing.item.currency ?? (claim.typedValue.includes("₹") ? "INR" : null),
          unit: claim.unit ?? existing.item.unit,
          basis: claim.basis ?? existing.item.basis,
          evidenceId: primaryRef?.evidenceId ?? existing.item.evidenceId,
        };
      }
    }
  }

  // Strictly obey server TurnPresentation when present:
  //  - catalogMode === 'none' or missing catalog_reference -> ZERO interactive browseItems!
  //  - Never reconstruct pickers from plain prose or company_profile claims when presentation says 'none'!
  const serverBrowseItems = (res?.browseItems ?? []).filter((it) => SELECTABLE_KINDS.has(it.entityKind));
  const derivedBrowseItems = [...catalogByEntity.values()]
    .sort((a, b) => Number(b.cited) - Number(a.cited) || Number(b.hasPrice) - Number(a.hasPrice))
    .map((entry) => entry.item);

  let rawBrowseItems: BrowseCatalogItemView[] = [];
  if (pres?.version === 1) {
    const isScheduleOnlyTask =
      pres.task === "schedule_action" || pres.task === "schedule_read";
    if (!isScheduleOnlyTask && pres.catalogMode !== "none" && !res?.workflow?.nextAction) {
      rawBrowseItems = serverBrowseItems;
    }
  } else {
    // Legacy turn fallback without presentation: conservative guard against hijacking greetings, emails, or non-catalog prose
    const isSocialOnly = /^(?:hi+|hello+|hey+|namaste|namaskar|thanks|thank you|ok|okay|got it)[.!?,\s]*$/i.test(
      turn.messageText.trim()
    );
    rawBrowseItems =
      isSocialOnly
        ? []
        : serverBrowseItems.length > 0
          ? serverBrowseItems
          : !res?.workflow?.nextAction &&
              !isLegacyEmailOrProseOnly(rawAnswer) &&
              derivedBrowseItems.length > 0 &&
              (derivedBrowseItems.length >= 2 || displayedEntitySet.size > 0)
            ? derivedBrowseItems
            : [];
  }

  const browseItems: BrowseCatalogItemView[] = rawBrowseItems.map((it) => {
    const meta = richMetaByEntity.get(it.entityId);
    if (!meta) return it;
    return {
      ...it,
      brand: it.brand ?? meta.brand,
      itemType: it.itemType ?? meta.itemType,
      availability: it.availability ?? meta.availability,
      details: it.details ?? (meta.extraSpecs.length > 0 ? meta.extraSpecs.join(" · ") : null),
    };
  });

  const emailBlock = pres?.blocks.find(
    (b): b is Extract<PresentationBlock, { type: "email_draft" }> => b.type === "email_draft"
  );
  const emailDraft = emailBlock ? emailBlockToDraftView(`email-${turn.id}`, emailBlock) : undefined;
  const scheduleBlocks = (pres?.blocks ?? []).filter(
    (b): b is SchedulePresentationBlock =>
      b.type === "schedule_receipt" ||
      b.type === "schedule_proposal" ||
      b.type === "schedule_agenda" ||
      b.type === "schedule_clarification" ||
      b.type === "schedule_conflict"
  );
  const cleanDisplayText = stripEvidenceTags(rawAnswer);

  const rawArtifacts = turn.artifacts ?? res?.artifacts ?? [];
  const dedupedArtifacts = rawArtifacts.filter(
    (art, idx, arr) => arr.findIndex((x) => x.draftVersionId === art.draftVersionId) === idx
  );

  return [
    {
      id: `user-${turn.id}`,
      role: "user",
      timestamp: timeStr,
      text: turn.messageText,
      turnId: turn.id,
      clientRequestId: turn.requestId,
      threadId: turn.threadId,
      effectiveAudience: turn.effectiveAudience,
    },
    {
      id: `assistant-${turn.id}`,
      role: "assistant",
      timestamp: timeStr,
      text:
        cleanDisplayText ||
        (turn.status === "running"
          ? "Analyzing…"
          : "No verified answer returned."),
      streamPhase:
        turn.status === "running" || turn.status === "queued" ? "thinking" : "done",
      turnId: turn.id,
      clientRequestId: turn.requestId,
      threadId: turn.threadId,
      turnStatus: turn.status,
      effectiveAudience: turn.effectiveAudience,
      rfqJobId: res?.rfqJobId ?? null,
      evidenceIds: evIds,
      browseItems: browseItems.length > 0 ? browseItems : undefined,
      emailDraft,
      scheduleBlocks: scheduleBlocks.length > 0 ? scheduleBlocks : undefined,
      presentation: pres,
      workflow: res?.workflow ?? null,
      artifacts: dedupedArtifacts.length > 0 ? dedupedArtifacts : undefined,
      errorMessage: turn.errorMessage,
      retryable:
        turn.status === "failed" || Boolean(res?.gaps?.some((g) => g.retryable)),
    },
  ];
}

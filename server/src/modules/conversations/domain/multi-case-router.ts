/**
 * Multi-Case Durable Ledger Router, Shared Missing-Field Resolver,
 * Scoped EN/HI/Hinglish Natural-Language Edit Parser, and Read-Only Simulator.
 *
 * Design invariants (Sections 4 & 5):
 *  - Separates foreground focus (`focusedCaseId`) from per-case lifecycle (`cases[]`).
 *  - Every case carries its own immutable `openedAt` + fixed 24-hour UTC `expiresAt`
 *    (never extended by reads, edits, or background jobs).
 *  - Domain-agnostic: never hardcodes buyer names, cities, SKUs, or prices.
 *  - Hypothetical ("Agar 15 karun toh?") and status queries ("Royal mein kya baaki hai?",
 *    "Sunrise ka net kitna tha?") are strictly read-only with ZERO DB writes.
 */
import { Decimal } from 'decimal.js';
import type { ThreadCasePointer } from '../dto/conversation.contracts.js';
import { isWithinRolling24Hours } from '../services/working-context.service.js';

export interface ReviewLineLike {
  id: string;
  ordinal: number;
  entityId?: string | null;
  requirementText: string;
  itemCode: string | null;
  itemTitle: string | null;
  quotedQuantity: string | null;
  requestedQuantity?: string | null;
  unit: string | null;
  unitPrice: string | null;
  currency: string | null;
  discountPct: number | string;
  lineSubtotal?: string | null;
  excluded: boolean;
}

export interface ReviewLike {
  id: string;
  revision: number;
  buyerName: string | null;
  buyerDetails?: Record<string, unknown> | null;
  lines: ReviewLineLike[];
  freightCharge?: {
    mode?: string;
    amount?: string | null;
    currency?: string | null;
  } | null;
  totals?: {
    currency?: string | null;
    subtotal?: string | null;
    discountTotal?: string | null;
    freightTotal?: string | null;
    taxTotal?: string | null;
    grandTotal?: string | null;
    taxConfirmed?: boolean;
  } | null;
}

export interface CaseRoutingMatch {
  matchKind: 'explicit_live' | 'focused_live' | 'expired' | 'none';
  casePointer: ThreadCasePointer | null;
  explicitlyNamed: boolean;
}

const STOP_CASE_TOKENS = new Set([
  'pvt', 'ltd', 'private', 'limited', 'llp', 'inc', 'corp', 'corporation', 'company', 'co',
  'india', 'the', 'and', 'for', 'of', 'in', 'at', 'to', 'quote', 'quotation', 'wali', 'wala',
  'mein', 'me', 'ka', 'ki', 'ke', 'se', 'ko', 'par', 'pe', 'karo', 'kar', 'do', 'continue',
  'hospitality', 'infrastructure', 'interiors', 'enterprises', 'industries', 'services', 'solutions',
]);

function tokenizeCaseWord(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3);
}

function singular(w: string): string {
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith('es') && (w.endsWith('shes') || w.endsWith('ches') || w.endsWith('xes') || w.endsWith('ses'))) {
    return w.slice(0, -2);
  }
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/**
 * Resolves which QuoteCase (if any) a user turn references, strictly enforcing
 * each case's independent 24-hour UTC window.
 */
export function resolveTargetCase(
  message: string,
  cases: readonly ThreadCasePointer[],
  focusedCaseId: string | null | undefined,
  nowUtc: Date,
): CaseRoutingMatch {
  if (!cases.length) {
    return { matchKind: 'none', casePointer: null, explicitlyNamed: false };
  }

  const msgLow = message.toLowerCase();
  const msgTokens = new Set(tokenizeCaseWord(message));

  const isLive = (c: ThreadCasePointer): boolean =>
    c.status !== 'expired' && isWithinRolling24Hours(c.openedAt, nowUtc, c.expiresAt);

  // 1) Explicit draft/quote reference code (e.g. QT-...)
  const refMatch = /\b(QTN?-[A-Z0-9-]{3,})\b/i.exec(message);
  if (refMatch?.[1]) {
    const refUpper = refMatch[1].toUpperCase();
    const hit = [...cases].reverse().find((c) => c.draftCode?.toUpperCase() === refUpper);
    if (hit) {
      return {
        matchKind: isLive(hit) ? 'explicit_live' : 'expired',
        casePointer: hit,
        explicitlyNamed: true,
      };
    }
  }

  // 2) Explicit buyer name or city/location match (scored by distinctive tokens — never hardcoded!)
  let bestExplicit: { c: ThreadCasePointer; score: number } | null = null;
  for (const c of cases) {
    let score = 0;
    const buyerTokens = tokenizeCaseWord(c.buyerName ?? '').filter((t) => !STOP_CASE_TOKENS.has(t));
    for (const bt of buyerTokens) {
      if (msgTokens.has(bt)) score += 3;
    }
    const cityTokens = tokenizeCaseWord(c.buyerCity ?? '').filter((t) => !STOP_CASE_TOKENS.has(t));
    for (const ct of cityTokens) {
      if (msgTokens.has(ct)) score += 2;
    }
    // Check city inside billing/delivery address too (e.g. "Pune wali")
    if (score === 0 && (c.billingAddress || c.deliveryAddress)) {
      const addrTokens = tokenizeCaseWord(`${c.billingAddress ?? ''} ${c.deliveryAddress ?? ''}`).filter(
        (t) => t.length >= 4 && !STOP_CASE_TOKENS.has(t) && !/^\d+$/.test(t) && !/^(?:road|street|main|floor|plot|block|area|warehouse|industrial|square|nagar|business)$/.test(t),
      );
      for (const at of addrTokens) {
        if (msgTokens.has(at) && new RegExp(`\\b${at}\\s+(?:wali|wala|quote|quotation|order|case)\\b`, 'i').test(msgLow)) {
          score += 2;
        }
      }
    }
    if (score > 0 && (!bestExplicit || score > bestExplicit.score)) {
      bestExplicit = { c, score };
    }
  }

  if (bestExplicit) {
    return {
      matchKind: isLive(bestExplicit.c) ? 'explicit_live' : 'expired',
      casePointer: bestExplicit.c,
      explicitlyNamed: true,
    };
  }

  // 3) Fall back to the currently focused live case
  if (focusedCaseId) {
    const focused = cases.find((c) => c.caseId === focusedCaseId) ?? null;
    if (focused) {
      return {
        matchKind: isLive(focused) ? 'focused_live' : 'expired',
        casePointer: focused,
        explicitlyNamed: false,
      };
    }
  }

  // 4) Most recently opened live case
  const latestLive = [...cases].reverse().find(isLive) ?? null;
  if (latestLive) {
    return { matchKind: 'focused_live', casePointer: latestLive, explicitlyNamed: false };
  }

  return { matchKind: 'expired', casePointer: cases[cases.length - 1], explicitlyNamed: false };
}

/** Matches a natural-language item phrase or SKU code against review lines. */
export function matchLineByPhrase(
  phrase: string,
  lines: readonly ReviewLineLike[],
): ReviewLineLike | null {
  const rawLow = phrase.trim().toLowerCase();
  if (!rawLow) return null;

  // Priority 1: Exact SKU / itemCode match (case-insensitive word boundary)
  for (const line of lines) {
    if (line.excluded || !line.itemCode) continue;
    const code = line.itemCode.trim().toLowerCase();
    if (code.length >= 3 && new RegExp(`(?:^|[^a-z0-9])${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`, 'i').test(rawLow)) {
      return line;
    }
  }

  const phraseTokens = tokenizeCaseWord(phrase)
    .map(singular)
    .filter((t) => !/^(?:only|sirf|bas|please|pls|the|all|for|from|this|that|quote|quotation|qty|quantity|nos|pcs|units?|kar|karo|do|se|ko|hatao|remove|delete|drop|change|update|override|set|make|add|more)$/.test(t));
  if (phraseTokens.length === 0) return null;

  let best: { line: ReviewLineLike; score: number } | null = null;
  for (const line of lines) {
    if (line.excluded) continue;
    const hay = `${line.requirementText} ${line.itemTitle ?? ''} ${line.itemCode ?? ''}`;
    const hayTokens = new Set(tokenizeCaseWord(hay).map(singular));
    let matched = 0;
    for (const pt of phraseTokens) {
      if (hayTokens.has(pt) || hay.toLowerCase().includes(pt)) matched += 1;
    }
    if (matched === 0) continue;
    const coverage = matched / phraseTokens.length;
    const score = matched * 2 + coverage;
    if (!best || score > best.score) {
      best = { line, score };
    }
  }
  return best && best.score >= 2 ? best.line : null;
}

export interface ParsedMissingQtyReply {
  kind: 'ordered_list' | 'named_partial' | 'remaining_bulk' | 'count_mismatch' | 'none';
  updates: Array<{ lineId: string; ordinal: number; label: string; quantity: string }>;
  suppliedCount?: number;
  expectedCount?: number;
}

/**
 * Shared Missing-Field Resolver (Section 5.2):
 *  - Accepts ordered bare numeric lists ("15, 10, 12, 6, 5" or "15, 6, 5")
 *  - Accepts named partial replies ("kits 12, paper towel dispensers 10",
 *    "Royal wali continue karo. Kits 12 aur paper towel dispensers 10.")
 *  - Accepts remaining-only bulk fill ("baaki 5 each", "rest 5 each")
 * Never overwrites already-known quantities.
 */
export function parseMissingQuantityReply(
  message: string,
  missingLines: readonly ReviewLineLike[],
): ParsedMissingQtyReply {
  if (missingLines.length === 0) return { kind: 'none', updates: [] };

  // Strip optional case-resume preamble ("Royal wali continue karo. ...") before parsing qty answers
  const cleaned = message
    .trim()
    .replace(/^[^.\n!?]*\b(?:continue|resume)\s+(?:karo|kar\s+do|kardo|please|pls)?\s*[.!:\-–—]?\s*/i, '')
    .trim();
  if (!cleaned) return { kind: 'none', updates: [] };

  // 1) Remaining-only bulk fill ("baaki 5 each", "baaki sab 5", "rest 5 each", "remaining 5 each")
  const remBulkRe =
    /\b(?:baaki(?:\s+sab)?|baki(?:\s+sab)?|rest(?:\s+of\s+them)?|remaining(?:\s+items?)?|others?)\s*(?:ko|all|sab)?\s*(\d+(?:\.\d+)?)\s*(?:each|pcs|pieces?|units?|nos?\.?|qty|quantities?)?\b/i;
  const remM = remBulkRe.exec(cleaned);
  if (remM?.[1] && Number(remM[1]) > 0) {
    return {
      kind: 'remaining_bulk',
      updates: missingLines.map((l) => ({
        lineId: l.id,
        ordinal: l.ordinal,
        label: l.itemTitle || l.requirementText,
        quantity: remM[1],
      })),
    };
  }

  // 2) Ordered bare numeric list ("15, 10, 12, 6, 5" / "15, 6, 5" / "15 10 12 6 5")
  const bareListClean = cleaned.replace(/\b(?:and|aur)\b/gi, ',').replace(/[.!?\s]+$/, '');
  if (/^\d+(?:\.\d+)?(?:\s*[,\s]\s*\d+(?:\.\d+)?)+$/.test(bareListClean) || (missingLines.length === 1 && /^\d+(?:\.\d+)?$/.test(bareListClean))) {
    const nums = bareListClean.match(/\d+(?:\.\d+)?/g) ?? [];
    if (nums.length === missingLines.length) {
      return {
        kind: 'ordered_list',
        updates: missingLines.map((l, idx) => ({
          lineId: l.id,
          ordinal: l.ordinal,
          label: l.itemTitle || l.requirementText,
          quantity: nums[idx],
        })),
      };
    }
    return {
      kind: 'count_mismatch',
      updates: [],
      suppliedCount: nums.length,
      expectedCount: missingLines.length,
    };
  }

  // 3) Named partial answers ("kits 12, paper towel dispensers 10", "12 kits and 10 paper towel dispensers")
  const segments = cleaned
    .split(/\s*(?:,|;|\n|\band\b|\baur\b)\s*/i)
    .map((s) => s.replace(/[.!?]+$/, '').trim())
    .filter(Boolean);
  const updates: Array<{ lineId: string; ordinal: number; label: string; quantity: string }> = [];
  const usedIds = new Set<string>();
  for (const seg of segments) {
    // Pattern A: "<phrase> <qty>" ("kits 12", "paper towel dispensers 10", "basin faucets: 15")
    let phrase: string | null = null;
    let qty: string | null = null;
    const trailM = /^([A-Za-z][A-Za-z0-9\s-]{1,60}?)\s*(?:[:=-]|ko|ke|ki)?\s*(\d+(?:\.\d+)?)\s*(?:pcs|pieces?|units?|nos?\.?|qty|quantities?)?$/i.exec(
      seg,
    );
    const leadM = /^(\d+(?:\.\d+)?)\s*(?:pcs|pieces?|units?|nos?\.?|qty|quantities?)?\s+([A-Za-z][A-Za-z0-9\s-]{1,60})$/i.exec(
      seg,
    );
    if (trailM?.[1] && trailM[2]) {
      phrase = trailM[1].trim();
      qty = trailM[2];
    } else if (leadM?.[1] && leadM[2]) {
      qty = leadM[1];
      phrase = leadM[2].trim();
    }
    if (!phrase || !qty || Number(qty) <= 0) continue;
    const hit = matchLineByPhrase(phrase, missingLines.filter((l) => !usedIds.has(l.id)));
    if (hit) {
      usedIds.add(hit.id);
      updates.push({
        lineId: hit.id,
        ordinal: hit.ordinal,
        label: hit.itemTitle || hit.requirementText,
        quantity: qty,
      });
    }
  }
  if (updates.length > 0) {
    return { kind: 'named_partial', updates };
  }

  return { kind: 'none', updates: [] };
}

export interface ScopedQuoteEditPlan {
  kind:
    | 'status_query'
    | 'hypothetical_simulate'
    | 'undo_last_change'
    | 'resume_only'
    | 'drop_unresolved_and_finalize'
    | 'confirm_preview'
    | 'scoped_edit'
    | 'none';
  /** Specific unresolved line IDs to skip/exclude when kind === 'drop_unresolved_and_finalize'. */
  skipTargetLineIds?: string[];
  quantityEdits: Array<{
    lineId: string;
    ordinal: number;
    label: string;
    mode: 'set' | 'delta';
    value: string;
    previousQty: string | null;
  }>;
  priceEdits?: Array<{
    lineId: string;
    ordinal: number;
    label: string;
    unitPrice: string;
  }>;
  removals: Array<{ lineId: string; ordinal: number; label: string }>;
  buyerName?: string | null;
  buyerContactName?: string | null;
  buyerPhone?: string | null;
  buyerEmail?: string | null;
  buyerTaxId?: string | null;
  deliveryAddress?: string | null;
  billingAddress?: string | null;
  discountPct?: number | null;
  discountScope?: 'per_line' | 'order_total' | 'remove' | null;
  lineDiscountOverrides?: Array<{ lineId: string; ordinal: number; discountPct: number }>;
  paymentTerms?: string | null;
  validityDays?: number | null;
  deliveryTerms?: string | null;
  warrantyTerms?: string | null;
  notes?: string | null;
  freightCharge?: { mode: 'chargeable' | 'included' | 'waived' | 'inapplicable'; amount?: string; label?: string } | null;
  taxOverride?: { enabled: boolean; label?: string; ratePct?: number; inclusive?: boolean } | null;
  customFieldsToAdd?: Array<{
    id: string;
    label: string;
    value: string;
    placement: 'header' | 'buyer' | 'summary' | 'footer';
  }>;
  hiddenSectionsPatch?: Record<string, boolean>;
  documentTitle?: string | null;
  greetingText?: string | null;
  quoteOnlyCustomLine?: {
    title: string;
    quantity: string;
    unitPrice: string;
    currency: string;
    note: string | null;
  } | null;
  hypotheticalQty?: string | null;
  hypotheticalLineId?: string | null;
  keepBillingSame?: boolean;
}

function findActiveLineByDisplayedOrdinal(activeLines: ReviewLineLike[], ord: number): ReviewLineLike | null {
  if (!Number.isInteger(ord) || ord < 1) return null;
  return activeLines[ord - 1] ?? activeLines.find((l) => l.ordinal === ord) ?? null;
}

/** True when the user tells the assistant to skip/drop/ignore unresolved item(s) and proceed with verified items. */
export function isSkipUnresolvedCommand(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 260) return false;
  // Never hijack messages that introduce new quantities/products (e.g. "add 10 hand dryers")
  if (
    /\b\d+(?:\.\d+)?\s*(?:units?|pcs?|pieces?|nos?|qty|quantity)\b/i.test(t) &&
    !/\b(?:only|with|those|the|remaining)\s+\d+/i.test(t)
  ) {
    return false;
  }
  return (
    // Bare or compound "skip", "skip it", "skip and create the pdf", "skip & proceed", "leave it out and proceed"
    /^(?:please\s+|pls\s+|ok(?:ay)?[,\s]+|fine[,\s]+|no[,\s]+|nahi[,\s]+|yes[,\s]+|haan[,\s]+)?(?:skip|drop|ignore|omit|leave\s+(?:(?:it|this|that|them)\s+)?out|exclude)\b(?:\s+(?:it|this|that|them|the\s+(?:missing|remaining|rest|other|unmatched|unverified|unresolved|unavailable|blank)\b[^.!?\n]{0,60}|[^.!?\n]{0,60}?))?(?:\s*(?:,|&|\band\b|\baur\b|\bthen\b|\bnow\b|\bplease\b)?\s*(?:just\s+|only\s+)?(?:create|make|prepare|generate|draft|finalize|build|show|open|proceed|continue|go\s+ahead|banao|bana\s+do|banado)\b[^.!?\n]{0,80})?[.!\s]*$/i.test(
      t,
    ) ||
    // "proceed/go ahead/create pdf without it / without the missing item" or "continue with the verified/matched/available items"
    /\b(?:(?:proceed|continue|go\s+ahead|create|generate|make|prepare|draft|finalize|build)\b[^.!?\n]{0,50}\b(?:without\s+(?:it|this|that|them|the\s+(?:missing|unmatched|unavailable|unresolved|other|remaining))|with\s+(?:only\s+)?(?:the\s+)?(?:verified|matched|available|valid|found|listed|remaining)\b)|only\s+(?:the\s+)?(?:verified|matched|available|valid|found)\s+(?:items?|products?|lines?|ones?)|nothing(?:\s+else)?(?:\s+is)?\s+(?:left|remaining|pending|more|needed)|that'?s\s+(?:all|it)\b|no\s+(?:more|other)\s+(?:items?|products?|lines?))\b/i.test(
      t,
    ) ||
    // Hindi / Hinglish: "chhod do", "isse chhod do aur pdf bana do", "rehne do, quote bana do", "baki ka bana do", "bas itna hi"
    /\b(?:(?:isse|ise|usko|use|isko|wo|woh)?\s*(?:chhod\s*do|chod\s*do|chhodo|chodo|rehne\s*do|rahne\s*do|hata\s*do|hatado)|chhod\s*kar\s+(?:bana|create|generate|quote|pdf)|(?:baki|baaki)\s+(?:sab\s+)?ka\s+(?:quote|quotation|pdf|bana)|jo\s+(?:mila|mile|available|matched)\s+(?:hai|hain)?\s*(?:unka|uska|unke)\s+(?:quote|quotation|pdf|bana)|bas\s+itna\s+hi|aur\s+kuch\s+nahi|kuch\s+baki\s+nahi)\b/i.test(
      t,
    ) ||
    // "no, just create the quotation / pdf"
    /^\s*(?:no|nope|nah|nahi|nahin)\s*[,;.-]+\s*(?:just|only|please|pls|bas)?\s*(?:create|make|prepare|generate|draft|finalize|proceed|go\s+ahead|banao|bana\s+do)\b/i.test(
      t,
    )
  );
}

/** True when the user sends a short bare affirmative reply ("yes", "yeah", "haan", "ok", "do it") that must NEVER trigger a catalog search. */
export function isBareAffirmativeReply(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 60) return false;
  return /^(?:yes|yeah|yep|yup|ya|sure|ok|okay|k|alright|haan|han|ha|ji|ji\s+haan|correct|right|exactly|go\s+ahead|do\s+it|please\s+do|kar\s+do|kardo|kar\s+dijiye|thik\s+hai|theek\s+hai|sahi\s+hai)(?:[\s,!]+(?:please|pls|go\s+ahead|do\s+it|kar\s+do|kardo|add\s+it|update\s+it))?[.!\s]*$/i.test(
    t,
  );
}

/** True when the user explicitly confirms the draft preview to generate the final downloadable PDF. */
export function isExplicitConfirmPdfCommand(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 160) return false;
  return /^(?:please\s+|pls\s+|ok(?:ay)?[,\s]+|looks?\s+good[,\s]+|all\s+good[,\s]+|yes[,\s]+|haan[,\s]+|thik\s+hai[,\s]+|theek\s+hai[,\s]+)?(?:confirm(?:\s+(?:this|the|draft|preview|quot(?:e|ation)))?(?:\s+(?:and|&)\s+(?:generate|create|export|make|download)\s+(?:the\s+)?(?:final\s+|draft\s+)?pdf)?|(?:generate|create|export|finalize|issue)\s+(?:the\s+)?(?:final\s+)?(?:quot(?:e|ation)\s+)?pdf(?:\s+now)?|confirm\s+pdf|pdf\s+(?:bana\s+do|banado|generate\s+karo|confirm\s+karo))[.!\s]*$/i.test(
    t,
  );
}

/**
 * Parses read-only status/hypothetical queries, undo requests, and single/compound
 * scoped EN/HI/Hinglish edits against a known target review.
 */
export function parseScopedCaseCommand(
  message: string,
  review: ReviewLike | null,
  lastEditedLineId?: string | null,
): ScopedQuoteEditPlan {
  const trimmed = message.trim();
  const empty: ScopedQuoteEditPlan = { kind: 'none', quantityEdits: [], removals: [] };
  if (!trimmed || !review) return empty;

  const activeLines = review.lines.filter((l) => !l.excluded);

  // 1) Read-only status / math query ("Royal mein kya baaki hai?", "Sunrise ka net kitna tha?", "what's pending?")
  const isStatusQuery =
    /\b(?:kya\s+baaki\s+hai|kya\s+baki\s+hai|what(?:'s|\s+is)\s+(?:pending|left|missing|remaining)|net\s+kitna|total\s+kitna|kitna\s+(?:tha|hai|hua|banta)|what\s+(?:was|is)\s+(?:the\s+)?(?:net|total|subtotal))\b/i.test(
      trimmed,
    );
  if (isStatusQuery && !/\b(?:kar\s+do|kardo|karo|change|update|set|remove|hatao|undo|continue)\b/i.test(trimmed)) {
    return { ...empty, kind: 'status_query' };
  }

  // 2) Read-only hypothetical simulation ("Agar 15 karun toh?", "What if I make it 15?", "15 karne pe kitna hoga?")
  const isHypothetical =
    /\b(?:agar\b.*\b(?:toh|to|kitna)|what\s+if\b|suppose\b|hypothetically\b|\bkarne\s+(?:pe|par)\s+kitna)\b/i.test(
      trimmed,
    );
  if (isHypothetical) {
    const qtyM = /\b(\d+(?:\.\d+)?)\b/.exec(trimmed);
    if (qtyM?.[1]) {
      const namedHit = matchLineByPhrase(trimmed, activeLines);
      const targetLine =
        namedHit ??
        (lastEditedLineId ? activeLines.find((l) => l.id === lastEditedLineId) : null) ??
        (activeLines.length === 1 ? activeLines[0] : activeLines[activeLines.length - 1] ?? null);
      return {
        ...empty,
        kind: 'hypothetical_simulate',
        hypotheticalQty: qtyM[1],
        hypotheticalLineId: targetLine?.id ?? null,
      };
    }
  }

  // 3) Undo last change ("Royal ka last change undo karo", "undo last change", "revert last edit")
  if (/\b(?:undo|revert|roll\s*back|pichla\s+(?:change|edit)\s+(?:wapas|undo|hatao))\b/i.test(trimmed)) {
    return { ...empty, kind: 'undo_last_change' };
  }

  // 3a) Skip/drop unresolved items and proceed ("skip", "skip and create the pdf", "leave it out", "rehne do, bana do")
  //     Must run BEFORE confirm_preview and BEFORE scoped_edit removals when the active review has unresolved/unmatched lines!
  const unresolvedActiveLines = activeLines.filter(
    (l) =>
      (!l.entityId && !l.unitPrice) ||
      !l.quotedQuantity ||
      !Number.isFinite(Number(l.quotedQuantity)) ||
      Number(l.quotedQuantity) <= 0,
  );
  if (unresolvedActiveLines.length > 0 && isSkipUnresolvedCommand(trimmed)) {
    const namedUnresolved = matchLineByPhrase(trimmed, unresolvedActiveLines);
    const skipTargetLineIds = namedUnresolved
      ? [namedUnresolved.id]
      : unresolvedActiveLines.map((l) => l.id);
    return {
      ...empty,
      kind: 'drop_unresolved_and_finalize',
      skipTargetLineIds,
    };
  }

  // 3b) Explicit confirmation of draft preview ("confirm", "confirm and generate pdf", "looks good, generate pdf")
  if (isExplicitConfirmPdfCommand(trimmed)) {
    return { ...empty, kind: 'confirm_preview' };
  }

  // 3c) Simple active-quotation display/re-open requests ("Give me the quotation", "Show me the quotation",
  //     "Open the quotation", "Send me the quote") when a quotation is already open in this thread!
  if (
    /^(?:please\s+|pls\s+)?(?:give|show|send|share|open|view|display|get)\s+(?:me\s+|us\s+)?(?:the\s+|my\s+|this\s+|latest\s+|current\s+)?(?:draft\s+)?(?:quot(?:e|ation)|qout(?:e|ation)|quation|qutation|preview)(?:\s+(?:now|please|pls))?[.!?\s]*$/i.test(
      trimmed,
    )
  ) {
    return { ...empty, kind: 'status_query' };
  }

  // 5) Compound / single scoped edits!
  const quantityEdits: ScopedQuoteEditPlan['quantityEdits'] = [];
  const priceEdits: NonNullable<ScopedQuoteEditPlan['priceEdits']> = [];
  const removals: ScopedQuoteEditPlan['removals'] = [];
  const lineDiscountOverrides: NonNullable<ScopedQuoteEditPlan['lineDiscountOverrides']> = [];
  const customFieldsToAdd: NonNullable<ScopedQuoteEditPlan['customFieldsToAdd']> = [];
  const hiddenSectionsPatch: Record<string, boolean> = {};
  let quoteOnlyCustomLine: ScopedQuoteEditPlan['quoteOnlyCustomLine'] = null;
  let buyerName: string | null = null;
  let buyerContactName: string | null = null;
  let buyerPhone: string | null = null;
  let buyerEmail: string | null = null;
  let buyerTaxId: string | null = null;
  let deliveryAddress: string | null = null;
  let billingAddress: string | null = null;
  let discountPct: number | null = null;
  let discountScope: 'per_line' | 'order_total' | 'remove' | null = null;
  let paymentTerms: string | null = null;
  let validityDays: number | null = null;
  let deliveryTerms: string | null = null;
  let warrantyTerms: string | null = null;
  let notes: string | null = null;
  let freightCharge: ScopedQuoteEditPlan['freightCharge'] = null;
  let taxOverride: ScopedQuoteEditPlan['taxOverride'] = null;
  let documentTitle: string | null = null;
  let greetingText: string | null = null;
  const keepBillingSame = /\bbilling\s+(?:same|unchanged|mat\s+badlo)\b/i.test(trimmed);

  // Check whole-message order-level vs per-line discount mode instructions BEFORE clause splitting
  // (e.g., "do not add 10% discount on all each product, only apply the 10% discount on total sum of those products.",
  //  "remove per-item discount and apply 10% on total", "sirf total pe 10% discount lagao", "remove discount").
  const wantsOrderTotalDiscount =
    /\b(?:discount|off)\b/i.test(trimmed) &&
    (/\b(?:on|to|over|pe|par)\s+(?:the\s+)?(?:total(?:\s+sum|\s+amount|\s+price|\s+value|\s+bill|\s+order)?|grand\s+total|sub[\s-]?total|sum(?:\s+of\b)?|overall(?:\s+total|\s+amount)?|whole\s+(?:order|quote|quotation)|entire\s+(?:order|quote|quotation)|final\s+(?:total|amount))\b/i.test(
      trimmed,
    ) ||
      /\b(?:overall|order[\s-]?level|flat|lump[\s-]?sum)\s+\d*(?:\.\d+)?%?\s*discount\b/i.test(trimmed) ||
      (/\b(?:do\s+not|don'?t|mat|no)\b[^.;\n]{0,60}\b(?:each|every|per[\s-]?(?:product|item|line)|individual)\b/i.test(trimmed) &&
        /\b(?:total|sum|overall|subtotal)\b/i.test(trimmed)));

  const wantsRemoveDiscount =
    !wantsOrderTotalDiscount &&
    (/\b(?:remove|clear|delete|drop|hatao|hata\s+do|hatado|no)\s+(?:the\s+|all\s+)?(?:overall\s+|line\s+|per[\s-]?(?:item|product)\s+)?discounts?\b/i.test(
      trimmed,
    ) ||
      /\bdiscount\s+(?:ko\s+)?(?:hatao|hata\s+do|hatado|remove|0\s*%)\b/i.test(trimmed)) &&
    !/\b(?:only\s+apply|instead\s+apply|apply\s+(?:the\s+)?\d+(?:\.\d+)?\s*%)\b/i.test(trimmed);

  if (wantsOrderTotalDiscount) {
    // Prefer the percentage explicitly paired with "only apply ... on total", falling back to any percentage in the message
    const positiveTotalPctM =
      /\b(?:only\s+apply|apply|add|give|put|set)\b[^.;\n]{0,40}?(\d+(?:\.\d+)?)\s*%\s*(?:off|discount)?/i.exec(trimmed) ??
      /\b(\d+(?:\.\d+)?)\s*%\s*(?:off|discount)\b/i.exec(trimmed) ??
      /\bdiscount\s*(?:of|to|:|=)?\s*(\d+(?:\.\d+)?)\s*%/i.exec(trimmed);
    const parsedPct = positiveTotalPctM?.[1] ? Number(positiveTotalPctM[1]) : null;
    if (parsedPct !== null && Number.isFinite(parsedPct) && parsedPct >= 0 && parsedPct <= 100) {
      discountPct = parsedPct;
      discountScope = parsedPct === 0 ? 'remove' : 'order_total';
    } else {
      // User said "move discount to total" without repeating the percentage -> inherit current active line discount
      const existingPct = activeLines.map((l) => Number(l.discountPct ?? 0)).find((p) => p > 0) ?? null;
      if (existingPct !== null) {
        discountPct = existingPct;
        discountScope = 'order_total';
      }
    }
  } else if (wantsRemoveDiscount) {
    discountPct = 0;
    discountScope = 'remove';
  }

  // 5-pre) Dedicated whole-message / multi-line shipping or billing address update BEFORE newline clause splitting!
  //        Handles pasted multi-line addresses such as:
  //          "Add this shipping address also\nACE DESIGNERS LIMITED\nAttn: Stores Department\nPlot No. 45, 3rd Main Road, Ambattur Industrial Estate, Ambattur, Chennai – 600058, Tamil Nadu, India"
  //        AND inline forms:
  //          "Add this shipping address also ACE DESIGNERS LIMITED Attn: Stores Department Plot No. 45, ..."
  //        NEVER captures bare filler words ("also", "too", "here", "below") as the address!
  const ADDRESS_FILLER_ONLY_RE =
    /^(?:also|too|as\s+well|here|below|above|this|that|same|unchanged|please|pls|kindly|too\s+please|also\s+please)$/i;
  const cleanCapturedAddress = (raw: string): string | null => {
    const collapsed = raw
      .split(/\r?\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join(', ')
      .replace(/^(?:(?:also|too|as\s+well|here|below|as|to|is|ko|for|in|at)\b[\s:=-]*)+/i, '')
      .replace(/\s+(?:kar\s+do|kardo|karo|rakh\s+do|set\s+karo|kar\s+dijiye|please|pls|too|also)\s*$/i, '')
      .replace(/^[,;:\-–—\s]+|[,;\s]+$/g, '')
      .trim();
    if (collapsed.length < 4 || ADDRESS_FILLER_ONLY_RE.test(collapsed)) return null;
    if (/^\d+(?:\.\d+)?$/.test(collapsed)) return null;
    return collapsed;
  };

  const wholeShipAddrM =
    /^(?:please\s+|pls\s+)?(?:(?:add|set|update|change|put|include|use|save|make)\s+)?(?:this\s+|the\s+|a\s+|new\s+|their\s+|our\s+)?(?:delivery|shipping|ship[\s-]?to|dispatch)\s+address\b(?:\s+(?:also|too|as\s+well|to|is|as|ko|here|below|[:=-]))*[\s:=-]*([\s\S]+)$/i.exec(
      trimmed,
    );
  const wholeBillAddrM =
    !wholeShipAddrM
      ? /^(?:please\s+|pls\s+)?(?:(?:add|set|update|change|put|include|use|save|make)\s+)?(?:this\s+|the\s+|a\s+|new\s+|their\s+|our\s+)?billing\s+address\b(?:\s+(?:also|too|as\s+well|to|is|as|ko|here|below|[:=-]))*[\s:=-]*([\s\S]+)$/i.exec(
          trimmed,
        )
      : null;

  // Only consume as a single whole-message address update if it does NOT also contain a separate billing/shipping/discount/tax/qty edit clause
  if (
    wholeShipAddrM?.[1] &&
    !/\b(?:billing\s+address|discount|gst|tax|freight\s+charge|shipping\s+charge|payment\s+terms|qty|quantity)\b/i.test(
      wholeShipAddrM[1],
    )
  ) {
    const cleaned = cleanCapturedAddress(wholeShipAddrM[1]);
    if (cleaned) {
      deliveryAddress = cleaned;
    }
  } else if (
    wholeBillAddrM?.[1] &&
    !/\b(?:shipping\s+address|delivery\s+address|ship[\s-]?to|discount|gst|tax|freight\s+charge|payment\s+terms|qty|quantity)\b/i.test(
      wholeBillAddrM[1],
    )
  ) {
    const cleaned = cleanCapturedAddress(wholeBillAddrM[1]);
    if (cleaned) {
      billingAddress = cleaned;
    }
  }

  // Strip leading meta-opener ("Update this quotation:" / "Edit this quote:") and split cleanly across
  // numbered steps ("1. ... 2. ..."), newlines, semicolons, and coordinated clauses while keeping "Pvt. Ltd." intact!
  const normalizedForClauses = trimmed
    .replace(/^(?:please\s+|pls\s+)?(?:update|edit|modify|revise|change)\s+(?:this|the|my|current)\s+(?:quot(?:e|ation)|draft)\s*[:\-–—]?\s*/i, '')
    .replace(/(?:^|\s)(\d{1,2})\.\s+(?=[A-Za-z])/g, '\n');

  const clauses =
    deliveryAddress || billingAddress
      ? []
      : normalizedForClauses
          .split(
            /\s*(?:(?:(?<!\b(?:pvt|ltd|inc|corp|co|no|mr|mrs|ms|dr|st|rd|sr|jr))\.(?=\s|$))|[;\n]+|\s+\band\b\s+|\s+\baur\b\s+|,\s+(?=(?:add|set|change|update|override|hide|show|remove|omit|waive|apply|include|enable|disable|rename|make|keep|don'?t\s+show)\b))\s*/i,
          )
          .map((c) => c.replace(/^(?:\d{1,2}[.)]\s*|[-•*]\s*)/, '').trim())
          .filter((c) => c.length >= 2 && !/^\d+$/.test(c));

  for (const clause of clauses) {
    if (/^(?:baaki\s+same|baki\s+same|rest\s+same|billing\s+same|others?\s+same)$/i.test(clause)) {
      continue;
    }

    // 5a) Shipping / delivery address edit ("delivery address Warehouse 9 kar do", "change delivery address to Warehouse 9")
    const delAddrM =
      /\b(?:delivery|shipping|ship[\s-]?to)\s+address\s*(?:(?:also|too|as\s+well|ko|to|is|as|=|:)\s*)*([^\n.;]+?)(?:\s+(?:kar\s+do|kardo|karo|rakh\s+do|set\s+karo|kar\s+dijiye))?$/i.exec(
        clause,
      );
    if (delAddrM?.[1]) {
      const cleanedAddr = cleanCapturedAddress(delAddrM[1]);
      if (cleanedAddr) {
        deliveryAddress = cleanedAddr;
        continue;
      }
    }

    // 5b) Billing address edit
    const billAddrM =
      /\bbilling\s+address\s*(?:(?:also|too|as\s+well|ko|to|is|as|=|:)\s*)*([^\n.;]+?)(?:\s+(?:kar\s+do|kardo|karo|rakh\s+do|set\s+karo))?$/i.exec(
        clause,
      );
    if (billAddrM?.[1] && !/^same$/i.test(billAddrM[1].trim())) {
      const cleanedAddr = cleanCapturedAddress(billAddrM[1]);
      if (cleanedAddr) {
        billingAddress = cleanedAddr;
        continue;
      }
    }

    // 5b-ii) Section visibility toggle ("hide ship to address", "remove greeting", "hide sku codes", "show stock column", "hide footer", "remove notes section")
    const visM =
      /\b(hide|remove|omit|don'?t\s+show|show|enable|display|include)\s+(?:the\s+)?(seller\s+header|header|greeting|salutation|buyer(?:\s+(?:block|details|info))?|sku(?:\s+codes?)?|item\s+codes?|stock(?:\s+column)?|discount(?:\s+column)?|ship[\s-]?to(?:\s+address)?|delivery\s+address|terms(?:\s+(?:&|and)\s+conditions)?|notes?(?:\s+section)?|signatory|signature|footer)\b/i.exec(
        clause,
      );
    if (visM?.[1] && visM?.[2] && !/\b(?:change|set|update)\s+(?:delivery|shipping)\s+address\b/i.test(clause)) {
      const hide = /^(?:hide|remove|omit|don'?t)/i.test(visM[1]);
      const sec = visM[2].toLowerCase();
      if (/seller\s+header|^header$/.test(sec)) hiddenSectionsPatch.sellerHeader = hide;
      else if (/greeting|salutation/.test(sec)) hiddenSectionsPatch.greeting = hide;
      else if (/buyer/.test(sec)) hiddenSectionsPatch.buyerBlock = hide;
      else if (/sku|item\s+code/.test(sec)) hiddenSectionsPatch.skuCodes = hide;
      else if (/stock/.test(sec)) hiddenSectionsPatch.stockColumn = hide;
      else if (/discount/.test(sec)) hiddenSectionsPatch.discountColumn = hide;
      else if (/ship|delivery/.test(sec)) hiddenSectionsPatch.shipTo = hide;
      else if (/terms/.test(sec)) hiddenSectionsPatch.terms = hide;
      else if (/notes?/.test(sec)) hiddenSectionsPatch.notes = hide;
      else if (/signat/.test(sec)) hiddenSectionsPatch.signatory = hide;
      else if (/footer/.test(sec)) hiddenSectionsPatch.footer = hide;
      continue;
    }

    // 5b-iii) Add custom field ("add custom field PO Number: PO-998", "add field Project: Tower B")
    const cfM =
      /\badd\s+(?:a\s+)?(?:custom\s+)?field\s+(?:in\s+(header|buyer|summary|footer)\s+)?([^:=-]{2,60}?)\s*[:=-]\s*(.+)$/i.exec(
        clause,
      );
    if (cfM?.[2] && cfM?.[3]) {
      const placement = (cfM[1]?.toLowerCase() as 'header' | 'buyer' | 'summary' | 'footer') || 'summary';
      customFieldsToAdd.push({
        id: `cf_${Date.now()}_${customFieldsToAdd.length + 1}`,
        label: cfM[2].trim(),
        value: cfM[3].trim(),
        placement,
      });
      continue;
    }

    // 5b-iv) Tax / GST override ("18% gst also", "18% gst", "add 18% GST", "apply 18% tax", "set GST to 12%", "plus 18% igst", "remove tax", "no GST")
    const taxAddM =
      /\b(?:(?:add|apply|set|include|enable|charge|plus|with)\s+(?:a\s+)?)?(\d+(?:\.\d+)?)\s*%\s*(gst|igst|cgst|sgst|vat|tax)\b/i.exec(
        clause,
      ) ??
      /\b(gst|igst|cgst|sgst|vat|tax)\s*(?:rate|to|is|of|at|=|:)?\s*(\d+(?:\.\d+)?)\s*%/i.exec(clause);
    if (taxAddM && !/\b(?:remove|disable|no|without|exclude)\s+(?:the\s+)?(?:gst|igst|vat|tax)\b/i.test(clause)) {
      const pct = Number(taxAddM[1] && /^\d/.test(taxAddM[1]) ? taxAddM[1] : taxAddM[2]);
      const lbl = (taxAddM[1] && !/^\d/.test(taxAddM[1]) ? taxAddM[1] : taxAddM[2]).toUpperCase();
      if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
        taxOverride = {
          enabled: pct > 0,
          label: `${lbl} (${pct}%)`,
          ratePct: pct,
          inclusive: /\binclusive\b/i.test(clause),
        };
        continue;
      }
    }
    if (/\b(?:remove|disable|no|without|exclude)\s+(?:the\s+)?(?:gst|tax|vat)\b/i.test(clause)) {
      taxOverride = { enabled: false, label: 'Tax excluded', ratePct: 0, inclusive: false };
      continue;
    }

    // 5b-v) Shipping / freight edit ("add ₹1500 shipping", "set delivery charges to 500", "waive shipping")
    const freightAmtM =
      /\b(?:add|set|change|update|make|charge)\s+(?:(?:shipping|freight|delivery|transport)\s*(?:charges?|cost|fee)?\s*(?:to|of|as|=|:)?\s*)?(?:₹|rs\.?|inr|\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:shipping|freight|delivery|transport)\b|\b(?:shipping|freight|delivery|transport)\s*(?:charges?|cost|fee)?\s*(?:to|is|of|=|:)?\s*(?:₹|rs\.?|inr|\$)?\s*(\d[\d,]*(?:\.\d+)?)\b/i.exec(
        clause,
      );
    if (freightAmtM && /\b(?:shipping|freight|delivery|transport)\b/i.test(clause) && !/\baddress\b/i.test(clause)) {
      const amt = (freightAmtM[1] ?? freightAmtM[2] ?? '').replace(/,/g, '');
      if (amt && Number(amt) >= 0) {
        freightCharge = Number(amt) === 0 ? { mode: 'waived', amount: '0' } : { mode: 'chargeable', amount: amt };
        continue;
      }
    }
    if (/\b(?:waive|remove|free)\s+(?:the\s+)?(?:shipping|freight|delivery)\b/i.test(clause)) {
      freightCharge = { mode: 'waived', amount: '0' };
      continue;
    }

    // 5b-vi) Buyer metadata, contact person, title, greeting, validity, delivery/warranty terms, notes
    // Priority 1: Explicit "change/update/rename/replace company name FROM <old> TO/WITH <new>" -> capture ONLY <new>!
    const buyerFromToM =
      /\b(?:change|update|rename|replace|correct|fix)\s+(?:the\s+)?(?:buyer|client|customer|company|party)(?:'?s)?\s+name\s+from\s+.+?\s+(?:to|with|into|as)\s+([A-Za-z][^\n;]{1,120})$/i.exec(
        clause,
      ) ??
      /\b(?:replace|change)\s+(?:the\s+)?(?:buyer|client|company)?\s*.+?\s+(?:with|to)\s+([A-Za-z][^\n;]{1,120})\s+(?:in|as)\s+(?:the\s+)?(?:bill\s+to|billing|buyer|client|company\s+name)\b/i.exec(
        clause,
      );
    const buyerNameM =
      buyerFromToM ??
      /\b(?:change|set|update|rename|add|put|include|mention|write)\s+(?:the\s+)?(?:buyer|client|customer|company|party)(?:'?s)?\s+name\s*(?:(?:in|into|to|under|on)\s+(?:the\s+)?(?:bill(?:ing)?(?:\s+(?:to|address|section|block))?|buyer|client|quotation|quote|pdf)(?:\s+section)?\s*)?(?:to|as|is|=|:)?\s*(?!from\b)([A-Za-z][^\n;]{1,120})$/i.exec(
        clause,
      ) ??
      /\b(?:didn'?t|did\s+not|forgot\s+to|haven'?t)\s+add(?:ed)?\s+(?:the\s+)?(?:buyer|client|customer|company)\s+name(?:\s+(?:which|with|that)?\s*(?:is|=|:))?\s+([A-Za-z][^\n;]{1,120})$/i.exec(
        clause,
      ) ??
      /\b(?:add|put|include|set)\s+([A-Za-z][A-Za-z0-9&.,'\- ]{2,100}?)\s+(?:as|in|into|under|to)\s+(?:the\s+)?(?:bill\s+to(?:\s+section)?|billing\s+(?:address|section|name)|buyer(?:\s+name)?|client(?:\s+name)?|company\s+name)\b/i.exec(
        clause,
      ) ??
      /\bbill\s+to(?:\s+(?:company|name|section))?\s*[:=-]\s*([A-Za-z][^\n;]{1,120})$/i.exec(clause);
    if (buyerNameM?.[1]) {
      const cleanedBuyer = buyerNameM[1]
        .trim()
        .replace(/^from\s+.+?\s+(?:to|with|into)\s+/i, '')
        .replace(/^(?:to|as|is|=|:|which\s+is|with\s+is|named)\s+/i, '')
        .replace(/\s+(?:in\s+(?:the\s+)?(?:bill\s+to|billing|quote|quotation)|kar\s+do|kardo|please|pls)$/i, '')
        .trim();
      if (cleanedBuyer.length >= 2 && !/^(?:it|this|that|there|here|also|only|too)$/i.test(cleanedBuyer)) {
        buyerName = cleanedBuyer;
        continue;
      }
    }
    const contactNameM =
      /\b(?:change|set|update|add)\s+(?:the\s+)?(?:contact\s+person|contact\s+name|attn\.?)\s*(?:to|as|is|=|:)\s*([A-Za-z][A-Za-z.\s'-]{1,70})$/i.exec(
        clause,
      );
    if (contactNameM?.[1]) {
      buyerContactName = contactNameM[1].trim();
      continue;
    }
    const buyerEmailM = /\b(?:change|set|update|add)\s+(?:the\s+)?(?:buyer|client)?\s*e-?mail\s*(?:to|is|=|:)\s*([^\s,;]+@[^\s,;]+)/i.exec(clause);
    if (buyerEmailM?.[1]) {
      buyerEmail = buyerEmailM[1].trim().toLowerCase();
      continue;
    }
    const buyerPhoneM = /\b(?:change|set|update|add)\s+(?:the\s+)?(?:buyer|client)?\s*(?:phone|mobile|contact)\s*(?:number|no\.?)?\s*(?:to|is|=|:)\s*(\+?\d[\d\s\-()]{6,18}\d)/i.exec(clause);
    if (buyerPhoneM?.[1]) {
      buyerPhone = buyerPhoneM[1].trim();
      continue;
    }
    const buyerGstM = /\b(?:change|set|update|add)\s+(?:the\s+)?(?:buyer|client)?\s*(?:gstin|gst\s*(?:no\.?|number)?|tax\s*id)\s*(?:to|is|=|:)\s*([A-Za-z0-9\-]{6,24})/i.exec(clause);
    if (buyerGstM?.[1]) {
      buyerTaxId = buyerGstM[1].trim().toUpperCase();
      continue;
    }
    const titleM = /\b(?:change|set|update)\s+(?:the\s+)?(?:document|quotation|quote)\s+title\s*(?:to|as|=|:)\s*(.+)$/i.exec(clause);
    if (titleM?.[1]) {
      documentTitle = titleM[1].trim();
      continue;
    }
    const greetM = /\b(?:change|set|update)\s+(?:the\s+)?(?:greeting|intro|letter)\s*(?:text)?\s*(?:to|as|=|:)\s*(.+)$/i.exec(clause);
    if (greetM?.[1]) {
      greetingText = greetM[1].trim();
      continue;
    }
    const valDaysM = /\bvalidity\s*(?:to|is|of|=|:)?\s*(\d{1,3})\s*days?\b/i.exec(clause);
    if (valDaysM?.[1]) {
      validityDays = Number(valDaysM[1]);
      continue;
    }
    const delTermsM = /\b(?:delivery\s+(?:terms?|time|timeline|schedule)|lead\s+time)\s*(?:to|is|=|:)\s*(.+)$/i.exec(clause);
    if (delTermsM?.[1]) {
      deliveryTerms = delTermsM[1].trim();
      continue;
    }
    const warTermsM = /\bwarranty(?:\s+terms?)?\s*(?:to|is|=|:)\s*(.+)$/i.exec(clause);
    if (warTermsM?.[1]) {
      warrantyTerms = warTermsM[1].trim();
      continue;
    }
    const noteM = /\b(?:add|set|change|update)\s+(?:a\s+)?notes?\s*(?:to|that|as|=|:)\s*(.+)$/i.exec(clause);
    if (noteM?.[1]) {
      notes = noteM[1].trim();
      continue;
    }

    // 5b-vii) Unit price / rate edit on a line ("change price of item 2 to 2000", "override unit price of DAHD0043 to ₹15,500 for this quote only")
    if (/\b(?:price|rate|unit\s+price|unit\s+rate|cost)\b/i.test(clause)) {
      const ordPriceM =
        /\b(?:price|rate|unit\s+price|unit\s+rate|cost)\s+(?:of|for)\s+(?:line|item|#)\s*(\d+)\s*(?:from\s+(?:₹|rs\.?|inr|\$)?\s*\d[\d,]*(?:\.\d+)?\s+)?(?:to|as|at|=|:)?\s*(?:₹|rs\.?|inr|\$)?\s*(\d[\d,]*(?:\.\d+)?)\b/i.exec(
          clause,
        ) ??
        /\b(?:line|item|#)\s*(\d+)\s*(?:price|rate|unit\s+price|unit\s+rate)\s*(?:from\s+(?:₹|rs\.?|inr|\$)?\s*\d[\d,]*(?:\.\d+)?\s+)?(?:to|as|at|=|:)?\s*(?:₹|rs\.?|inr|\$)?\s*(\d[\d,]*(?:\.\d+)?)\b/i.exec(
          clause,
        );
      if (ordPriceM?.[1] && ordPriceM?.[2]) {
        const hit = findActiveLineByDisplayedOrdinal(activeLines, Number(ordPriceM[1]));
        if (hit) {
          priceEdits.push({
            lineId: hit.id,
            ordinal: hit.ordinal,
            label: hit.itemTitle || hit.requirementText,
            unitPrice: ordPriceM[2].replace(/,/g, ''),
          });
          continue;
        }
      }
      const namedPriceM =
        /\b(?:override|change|set|update|make|revise|modify|edit|adjust)\s+(?:the\s+)?(?:unit\s+)?(?:price|rate)\s+(?:of|for)\s+(.+?)\s+(?:from\s+(?:₹|rs\.?|inr|\$)?\s*\d[\d,]*(?:\.\d+)?\s+)?(?:to|as|at|=)\s*(?:₹|rs\.?|inr|\$)?\s*(\d[\d,]*(?:\.\d+)?)\b/i.exec(
          clause,
        );
      if (namedPriceM?.[1] && namedPriceM?.[2]) {
        const hit = matchLineByPhrase(namedPriceM[1].trim(), activeLines);
        if (hit) {
          priceEdits.push({
            lineId: hit.id,
            ordinal: hit.ordinal,
            label: hit.itemTitle || hit.requirementText,
            unitPrice: namedPriceM[2].replace(/,/g, ''),
          });
          continue;
        }
      }
    }

    // 5b-viii) Quote-only unavailable custom item ("12 mounting kits, ₹450 each, for model X, sirf is quote mein")
    //          Runs PER CLAUSE strictly after price overrides, with strict word boundary + stopword guards so
    //          existing SKU overrides ("Override unit price of DAHD0043 to ₹15,500 for this quote only") NEVER
    //          create phantom items like "43 pcs of to @ ₹15"!
    const clauseIsQuoteOnlyCustom =
      /\b(?:sirf\s+(?:is|iss)\s+quote\s+mein|only\s+(?:for|in)\s+this\s+quote|for\s+this\s+quote\s+only|quote[\s-]?only|don'?t\s+add\s+to\s+catalog)\b/i.test(
        clause,
      ) && !/\b(?:override|change|update|set|revise)\s+(?:the\s+)?(?:unit\s+)?(?:price|rate)\b/i.test(clause);
    if (clauseIsQuoteOnlyCustom && !quoteOnlyCustomLine) {
      const customM =
        /(?:^|\b(?:add|include)\s+|\b)(\d+(?:\.\d+)?)\s+(?:(?:pcs|pieces?|units?|nos?\.?|sets?)\s+(?:of\s+)?)?([A-Za-z][A-Za-z0-9\s-]{2,60}?)\s*(?:,|at|@)\s*(?:₹|rs\.?|inr|\$|usd)?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:each|per\s+unit|\/-)?(?:\s*,\s*([^,]+?))?(?:\s*,?\s*(?:sirf\s+(?:is|iss)\s+quote|only\s+(?:for|in)\s+this\s+quote|for\s+this\s+quote\s+only|quote[\s-]?only))/i.exec(
          clause,
        );
      const rawCustomTitle = customM?.[2]?.trim() ?? '';
      const STOP_CUSTOM_TITLE_RE = /^(?:to|for|of|in|at|on|by|from|with|as|only|this|that|quote|quotation|price|rate|unit|item|product)$/i;
      if (
        customM?.[1] &&
        rawCustomTitle.length >= 3 &&
        /[A-Za-z]{3,}/.test(rawCustomTitle) &&
        !STOP_CUSTOM_TITLE_RE.test(rawCustomTitle) &&
        customM[3] &&
        !matchLineByPhrase(rawCustomTitle, activeLines)
      ) {
        quoteOnlyCustomLine = {
          quantity: customM[1],
          title: rawCustomTitle,
          unitPrice: customM[3].replace(/,/g, ''),
          currency: /\$|\busd\b/i.test(clause) ? 'USD' : 'INR',
          note: customM[4]?.trim() || null,
        };
        continue;
      }
    }

    // 5c) Remove / exclude line ("Royal se waste bins hatao", "remove waste bins", "drop line 4")
    const isRemoval = /\b(?:remove|delete|drop|exclude|hatao|hata\s+do|hatado|nikal\s+do|nikalo)\b/i.test(clause);
    if (isRemoval) {
      const ordM = /\b(?:line|item|#)\s*(\d+)\b/i.exec(clause);
      let targetLine: ReviewLineLike | null = null;
      if (ordM?.[1]) {
        targetLine = findActiveLineByDisplayedOrdinal(activeLines, Number(ordM[1]));
      } else {
        // Strip leading "<CaseName> se " before matching line phrase
        const strippedForRemove = clause
          .replace(/^.*?\bse\s+/i, '')
          .replace(/\b(?:remove|delete|drop|exclude|hatao|hata\s+do|hatado|nikal\s+do|nikalo)\b/gi, ' ')
          .trim();
        targetLine = matchLineByPhrase(strippedForRemove, activeLines);
      }
      if (targetLine && !removals.some((r) => r.lineId === targetLine!.id)) {
        removals.push({
          lineId: targetLine.id,
          ordinal: targetLine.ordinal,
          label: targetLine.itemTitle || targetLine.requirementText,
        });
        continue;
      }
    }

    // 5d) Line-level discount override ("give 5% discount on line 1", "line 2 pe 10% discount")
    const lineDiscM =
      /\b(?:line|item|#)\s*(\d+)\b[^%]{0,30}?(\d+(?:\.\d+)?)\s*%|\b(\d+(?:\.\d+)?)\s*%\s*(?:off|discount)?\s*(?:on|for|pe|par)\s*(?:line|item|#)\s*(\d+)\b/i.exec(
        clause,
      );
    if (lineDiscM) {
      const ord = Number(lineDiscM[1] ?? lineDiscM[4]);
      const pct = Number(lineDiscM[2] ?? lineDiscM[3]);
      const hit = findActiveLineByDisplayedOrdinal(activeLines, ord);
      if (hit && Number.isFinite(pct) && pct >= 0 && pct <= 100) {
        lineDiscountOverrides.push({ lineId: hit.id, ordinal: hit.ordinal, discountPct: pct });
        continue;
      }
    }

    // 5e) Global discount override (skip if whole-message order_total/remove discount already parsed)
    if (discountScope === null) {
      const globDiscM = /\b(\d+(?:\.\d+)?)\s*%\s*(?:off|discount)\b|\bdiscount\s*(?:to|of|:|=)?\s*(\d+(?:\.\d+)?)\s*%/i.exec(
        clause,
      );
      if (globDiscM) {
        const pct = Number(globDiscM[1] ?? globDiscM[2]);
        if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
          discountPct = pct;
          discountScope = pct === 0 ? 'remove' : 'per_line';
          continue;
        }
      }
    }

    // 5f) Payment terms edit
    const payM = /\bpayment\s+terms?\s*(?:to|is|=|:)?\s*([^\n.;]+)$/i.exec(clause);
    if (payM?.[1]) {
      paymentTerms = payM[1].trim();
      continue;
    }

    // 5g) Scoped quantity edit by ordinal OR by product/item name!
    //     - "Sirf sensor faucets 12 kar do, baaki same."
    //     - "Sunrise mein line 3 ko 12 karo."
    //     - "increase sensor faucets by 4" / "add 3 more to line 2"
    const hasEditVerb =
      /\b(?:kar\s+do|kardo|karo|kar\s+dijiye|rakh\s+do|badal|change|update|set|make|modify|increase|decrease|raise|reduce|add\s+\d+\s+more|aur\s+badha|badha\s+do|kam\s+kar)\b/i.test(
        clause,
      );
    if (hasEditVerb) {
      const isDeltaAdd = /\b(?:add\s+\d+(?:\.\d+)?\s+more|increase\b.*\bby\b|\baur\s+badha|\bbadha\s+do)\b/i.test(clause);
      const isDeltaSub = /\b(?:decrease\b.*\bby\b|reduce\b.*\bby\b|\bkam\s+kar)\b/i.test(clause);

      // Ordinal target ("line 3 ko 12 karo", "#3 to 12", "Sirf second item 12 kar do", "first product to 15")
      const WORD_ORDINALS: Record<string, number> = {
        first: 1, '1st': 1, pehla: 1, pehli: 1, pehle: 1,
        second: 2, '2nd': 2, dusra: 2, dusri: 2, doosra: 2, doosri: 2,
        third: 3, '3rd': 3, tisra: 3, tisri: 3, teesra: 3, teesri: 3,
        fourth: 4, '4th': 4, chautha: 4, chauthi: 4,
        fifth: 5, '5th': 5, paanchva: 5, panchva: 5,
        sixth: 6, '6th': 6,
        seventh: 7, '7th': 7,
        eighth: 8, '8th': 8,
        ninth: 9, '9th': 9,
        tenth: 10, '10th': 10,
      };
      const cleanedItemClause = clause
        .replace(/^.*?\b(?:mein|me)\s+/i, '')
        .replace(/^(?:sirf|only|just|bas|please|pls)\s+/i, '')
        .replace(/,?\s*(?:baaki\s+same|baki\s+same|rest\s+same).*$/i, '')
        .trim();

      const wordOrdQtyM =
        /^(?:(?:change|update|set|make|increase|decrease|reduce|modify)\s+)?(?:the\s+)?(first|1st|pehla|pehli|pehle|second|2nd|dusra|dusri|doosra|doosri|third|3rd|tisra|tisri|teesra|teesri|fourth|4th|chautha|chauthi|fifth|5th|paanchva|panchva|sixth|6th|seventh|7th|eighth|8th|ninth|9th|tenth|10th)\s+(?:item|product|line|model|one)?\s*(?:ko|ki\s+qty|ki\s+quantity|quantity|qty|to|=|by)?\s+(\d+(?:\.\d+)?)\s*(?:pcs|pieces?|units?|nos?\.?|qty|quantities?)?\s*(?:kar\s+do|kardo|karo|kar\s+dijiye|rakh\s+do|badha\s+do|kam\s+kar)?$/i.exec(
          cleanedItemClause,
        );
      if (wordOrdQtyM?.[1] && wordOrdQtyM[2]) {
        const ordNum = WORD_ORDINALS[wordOrdQtyM[1].toLowerCase()];
        const hit = ordNum ? findActiveLineByDisplayedOrdinal(activeLines, ordNum) : null;
        if (hit && !quantityEdits.some((q) => q.lineId === hit.id)) {
          const val = isDeltaSub ? `-${wordOrdQtyM[2]}` : wordOrdQtyM[2];
          quantityEdits.push({
            lineId: hit.id,
            ordinal: hit.ordinal,
            label: hit.itemTitle || hit.requirementText,
            mode: isDeltaAdd || isDeltaSub ? 'delta' : 'set',
            value: val,
            previousQty: hit.quotedQuantity,
          });
          continue;
        }
      }

      const ordQtyM =
        /\b(?:line|item|#)\s*(\d+)\s+(?:ko|ki\s+qty|ki\s+quantity|quantity|qty|to|=|by)?\s*(?:to|by|ko)?\s*(\d+(?:\.\d+)?)\b/i.exec(
          clause,
        ) ??
        /#(\d+)\s*(?:ko|to|=|:)\s*(\d+(?:\.\d+)?)\b/i.exec(clause);
      if (ordQtyM?.[1] && ordQtyM[2]) {
        const hit = findActiveLineByDisplayedOrdinal(activeLines, Number(ordQtyM[1]));
        if (hit && !quantityEdits.some((q) => q.lineId === hit.id)) {
          const val = isDeltaSub ? `-${ordQtyM[2]}` : ordQtyM[2];
          quantityEdits.push({
            lineId: hit.id,
            ordinal: hit.ordinal,
            label: hit.itemTitle || hit.requirementText,
            mode: isDeltaAdd || isDeltaSub ? 'delta' : 'set',
            value: val,
            previousQty: hit.quotedQuantity,
          });
          continue;
        }
      }

      // Explicit "change/update/set quantity of <SKU or item name> [from X] to Y"
      const qtyOfItemM =
        /\b(?:change|update|set|make|modify|revise|adjust|increase|decrease|reduce)\s+(?:the\s+)?(?:qty|quantity)\s+(?:of|for)\s+([A-Za-z0-9][A-Za-z0-9\s\-_/]{1,60}?)\s+(?:from\s+\d+(?:\.\d+)?\s+)?(?:to|by|as|=)\s*(\d+(?:\.\d+)?)\b/i.exec(
          cleanedItemClause,
        );
      if (qtyOfItemM?.[1] && qtyOfItemM?.[2]) {
        const hit = matchLineByPhrase(qtyOfItemM[1].trim(), activeLines);
        if (hit && !quantityEdits.some((q) => q.lineId === hit.id)) {
          const val = isDeltaSub ? `-${qtyOfItemM[2]}` : qtyOfItemM[2];
          quantityEdits.push({
            lineId: hit.id,
            ordinal: hit.ordinal,
            label: hit.itemTitle || hit.requirementText,
            mode: isDeltaAdd || isDeltaSub ? 'delta' : 'set',
            value: val,
            previousQty: hit.quotedQuantity,
          });
          continue;
        }
      }

      // Named item or SKU target ("Sirf sensor faucets 12 kar do", "change DAHD0081 from 8 to 12")
      // Mandatory whitespace before quantity prevents splitting "12" into "1" + "2"!
      const namedQtyM =
        /^([A-Za-z][A-Za-z0-9\s\-_/]{2,60}?)\s+(?:(?:ko|ki\s+qty|ki\s+quantity|qty|quantity|to|by|=)\s+)?(\d+(?:\.\d+)?)\s*(?:pcs|pieces?|units?|nos?\.?|qty|quantities?)?\s*(?:kar\s+do|kardo|karo|kar\s+dijiye|rakh\s+do|badha\s+do|kam\s+kar)?$/i.exec(
          cleanedItemClause,
        ) ??
        /\b(?:change|update|set|make|increase|decrease|reduce)\s+([A-Za-z][A-Za-z0-9\s\-_/]{1,60}?)\s+(?:(?:qty|quantity)\s+)?(?:from\s+\d+(?:\.\d+)?\s+)?(?:to|by|=)\s+(\d+(?:\.\d+)?)\b/i.exec(
          cleanedItemClause,
        );
      if (namedQtyM?.[1] && namedQtyM[2]) {
        const candidatePhrase = namedQtyM[1].trim();
        if (!/^(?:it|this|that|item|product|line|first|second|third|fourth|fifth)$/i.test(candidatePhrase)) {
          const hit = matchLineByPhrase(candidatePhrase, activeLines);
          if (hit && !quantityEdits.some((q) => q.lineId === hit.id)) {
            const val = isDeltaSub ? `-${namedQtyM[2]}` : namedQtyM[2];
            quantityEdits.push({
              lineId: hit.id,
              ordinal: hit.ordinal,
              label: hit.itemTitle || hit.requirementText,
              mode: isDeltaAdd || isDeltaSub ? 'delta' : 'set',
              value: val,
              previousQty: hit.quotedQuantity,
            });
            continue;
          }
        }
      }
    }
  }

  const hasAnyEdit =
    quantityEdits.length > 0 ||
    priceEdits.length > 0 ||
    removals.length > 0 ||
    Boolean(quoteOnlyCustomLine) ||
    Boolean(buyerName) ||
    Boolean(buyerContactName) ||
    Boolean(buyerPhone) ||
    Boolean(buyerEmail) ||
    Boolean(buyerTaxId) ||
    Boolean(deliveryAddress) ||
    Boolean(billingAddress) ||
    discountPct !== null ||
    discountScope !== null ||
    lineDiscountOverrides.length > 0 ||
    Boolean(paymentTerms) ||
    validityDays !== null ||
    Boolean(deliveryTerms) ||
    Boolean(warrantyTerms) ||
    Boolean(notes) ||
    Boolean(freightCharge) ||
    Boolean(taxOverride) ||
    customFieldsToAdd.length > 0 ||
    Object.keys(hiddenSectionsPatch).length > 0 ||
    Boolean(documentTitle) ||
    Boolean(greetingText);

  if (hasAnyEdit) {
    return {
      kind: 'scoped_edit',
      quantityEdits,
      priceEdits,
      removals,
      buyerName,
      buyerContactName,
      buyerPhone,
      buyerEmail,
      buyerTaxId,
      deliveryAddress,
      billingAddress,
      discountPct,
      discountScope,
      lineDiscountOverrides,
      paymentTerms,
      validityDays,
      deliveryTerms,
      warrantyTerms,
      notes,
      freightCharge,
      taxOverride,
      customFieldsToAdd,
      hiddenSectionsPatch: Object.keys(hiddenSectionsPatch).length > 0 ? hiddenSectionsPatch : undefined,
      documentTitle,
      greetingText,
      quoteOnlyCustomLine,
      keepBillingSame,
    };
  }

  // Pure resume command ("Royal wali continue karo", "continue Sunrise")
  if (/\b(?:continue|resume|open|back\s+to)\b/i.test(trimmed)) {
    return { ...empty, kind: 'resume_only' };
  }

  return empty;
}

/**
 * Pure read-only simulation of changing one line's quantity on a review (ZERO DB writes!).
 */
export function simulateLineQuantityChange(
  review: ReviewLike,
  targetLineId: string,
  newQuantity: string,
): {
  lineLabel: string;
  previousQty: string;
  simulatedQty: string;
  currency: string;
  currentSubtotal: string;
  currentDiscount: string;
  currentNet: string;
  simulatedSubtotal: string;
  simulatedDiscount: string;
  simulatedNet: string;
  netDelta: string;
} | null {
  const target = review.lines.find((l) => l.id === targetLineId && !l.excluded);
  if (!target) return null;
  const active = review.lines.filter((l) => !l.excluded);
  const currency = review.totals?.currency ?? target.currency ?? 'INR';

  const calc = (overrideQty?: string) => {
    let subtotal = new Decimal(0);
    let discountTotal = new Decimal(0);
    for (const l of active) {
      const qVal = overrideQty && l.id === targetLineId ? overrideQty : l.quotedQuantity;
      if (!qVal || !l.unitPrice) continue;
      const lineGross = new Decimal(l.unitPrice).times(new Decimal(qVal));
      const disc = lineGross.times(new Decimal(Number(l.discountPct ?? 0))).dividedBy(100);
      subtotal = subtotal.plus(lineGross);
      discountTotal = discountTotal.plus(disc);
    }
    const freight =
      review.freightCharge?.mode === 'chargeable' && review.freightCharge.amount
        ? new Decimal(review.freightCharge.amount)
        : new Decimal(0);
    const net = subtotal.minus(discountTotal).plus(freight);
    return { subtotal, discountTotal, net };
  };

  const cur = calc();
  const sim = calc(newQuantity);
  const delta = sim.net.minus(cur.net);

  return {
    lineLabel: target.itemTitle || target.itemCode || target.requirementText,
    previousQty: target.quotedQuantity ?? '0',
    simulatedQty: newQuantity,
    currency,
    currentSubtotal: cur.subtotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    currentDiscount: cur.discountTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    currentNet: cur.net.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    simulatedSubtotal: sim.subtotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    simulatedDiscount: sim.discountTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    simulatedNet: sim.net.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    netDelta: delta.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
  };
}

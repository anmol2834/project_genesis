/**
 * Pure, deterministic parser for conversational catalog learning replies.
 *
 * When a requested product/service genuinely does not exist in a workspace's
 * catalog or pgvector index, the assistant asks the user for its unit price,
 * description/specifications, and optional SKU/category. This parser extracts
 * those structured commercial details cleanly from natural English, Hindi, or
 * Hinglish replies while strictly honoring "quote only" / "sirf is quote mein"
 * exclusions so temporary items never pollute the shared catalog.
 */
import { createHash } from 'node:crypto';
import { Decimal } from 'decimal.js';

export interface UnresolvedCatalogCandidate {
  lineId?: string | null;
  ordinal?: number | null;
  title: string;
  quantity?: string | null;
  unit?: string | null;
}

export interface ParsedCatalogIntakeItem {
  targetLineId: string | null;
  targetOrdinal: number | null;
  productName: string;
  sku: string;
  skuWasExplicit: boolean;
  unitPrice: string;
  currency: string;
  unit: string;
  description: string;
  variant: string;
  onHandQty: number | null;
  quantity: string | null;
  saveToCatalog: boolean;
  explicitSaveIntent: boolean;
}

const QUOTE_ONLY_RE =
  /\b(?:quote[\s-]?only|only\s+(?:for|in)\s+this\s+(?:quote|quotation)|just\s+(?:for|in)\s+this\s+(?:quote|quotation)|don'?t\s+(?:save|add|store)\s+(?:it\s+)?(?:to|in)\s+(?:the\s+)?(?:catalog|catalogue|db|database|knowledge)|do\s+not\s+(?:save|add|store)\s+(?:it\s+)?(?:to|in)\s+(?:the\s+)?(?:catalog|catalogue|db|database|knowledge)|sirf\s+(?:is|iss|yeh)\s+(?:quote|quotation)\s+(?:mein|me|ke\s+liye)|catalog\s+(?:mein|me)\s+(?:mat|nahi)\s+(?:add|save|dalo))\b/i;

const EXPLICIT_SAVE_RE =
  /\b(?:save\s+(?:it\s+|this\s+)?(?:to|in)\s+(?:the\s+)?(?:catalog|catalogue|knowledge|db|database|vector|pgvector)|add\s+(?:it\s+|this\s+)?(?:to|in)\s+(?:the\s+)?(?:catalog|catalogue|knowledge|db|database)|store\s+(?:it\s+|this\s+)?(?:in|to)\s+(?:the\s+)?(?:catalog|catalogue|knowledge|db|pgvector)|catalog\s+(?:mein|me)\s+(?:save|add|store)\s+(?:kar|karo|kar\s+do|kardo))\b/i;

const QUESTION_OR_NON_INTAKE_RE =
  /^\s*(?:what|why|how|which|where|when|who|show|list|compare|find|search|create\s+a\s+new\s+quot|write\s+(?:an?\s+)?email|draft\s+(?:an?\s+)?email|send\s+(?:an?\s+)?email|remind\s+me|schedule)\b/i;

function normalizeTokenSet(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2),
  );
}

/** Generates a clean, deterministic, workspace-safe SKU when the user does not specify one. */
export function generateCatalogSku(productName: string, workspaceSalt = ''): string {
  const words = productName
    .toUpperCase()
    .replace(/[^A-Z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const acronym = words
    .map((w) => (/^\d/.test(w) ? w.slice(0, 4) : w[0]))
    .join('')
    .slice(0, 8) || 'ITEM';
  const digest = createHash('sha256')
    .update(`${workspaceSalt}|${productName.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 4)
    .toUpperCase();
  return `CAT-${acronym}-${digest}`;
}

function detectCurrency(text: string): string {
  if (/\$|\busd\b|\bdollars?\b/i.test(text)) return 'USD';
  if (/€|\beur\b|\beuros?\b/i.test(text)) return 'EUR';
  if (/£|\bgbp\b|\bpounds?\b/i.test(text)) return 'GBP';
  if (/\baed\b|\bdirhams?\b/i.test(text)) return 'AED';
  return 'INR';
}

function pickBestTargetCandidate(
  message: string,
  candidates: UnresolvedCatalogCandidate[],
): UnresolvedCatalogCandidate | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  // Check explicit line number ("line 5", "#5", "item 5")
  const ordM = /\b(?:line|item|row|#)\s*(\d+)\b/i.exec(message);
  if (ordM?.[1]) {
    const ord = Number(ordM[1]);
    const byOrd = candidates.find((c) => c.ordinal === ord);
    if (byOrd) return byOrd;
  }

  // Score token overlap against unresolved candidates
  const msgTokens = normalizeTokenSet(message);
  let best: UnresolvedCatalogCandidate | null = null;
  let bestScore = 0;
  for (const cand of candidates) {
    const candTokens = normalizeTokenSet(cand.title);
    let overlap = 0;
    for (const tok of candTokens) {
      if (msgTokens.has(tok)) overlap += 1;
    }
    const ratio = candTokens.size > 0 ? overlap / candTokens.size : 0;
    if (overlap >= 2 && ratio > bestScore) {
      bestScore = ratio;
      best = cand;
    }
  }
  return best ?? candidates[0];
}

/**
 * Attempts to parse a user's follow-up message providing price + description/specs
 * (+ optional SKU/stock/unit) for an unresolved/missing catalog item.
 *
 * Returns `null` if the message does not clearly supply a unit price for an
 * unresolved catalog item (so normal chat, edits, and questions are never hijacked).
 */
export function parseConversationalCatalogIntake(
  message: string,
  unresolvedCandidates: UnresolvedCatalogCandidate[],
  workspaceSalt = '',
): ParsedCatalogIntakeItem | null {
  const norm = message.normalize('NFKC').trim();
  if (!norm || norm.length > 1500 || unresolvedCandidates.length === 0) return null;
  if (QUESTION_OR_NON_INTAKE_RE.test(norm)) return null;

  // Reject pure discount / shipping / quantity-only / finalization edits
  if (
    /^\s*(?:apply|give|set|change|update|remove|make)\s+(?:a\s+)?\d+(?:\.\d+)?\s*%\s*discount/i.test(norm) ||
    /^\s*(?:shipping|freight|delivery)\s+(?:charges?)?\s*(?:is|to|=|:)?\s*(?:₹|rs\.?|inr|\$)?\s*\d/i.test(norm) ||
    /^\s*(?:no|skip|drop|nothing\s+is\s+left|that'?s\s+all)\b/i.test(norm)
  ) {
    return null;
  }

  // 1) Extract unit price (MUST be explicitly signaled as a price/rate/currency amount so quantities or pincodes are never misread!)
  const pricePatterns: Array<{ re: RegExp; group: number }> = [
    // Explicit price/rate label: "price is 2450", "unit price: ₹2,400", "rate 2400", "cost: Rs 2400", "price = 2400"
    {
      re: /\b(?:unit\s+price|price|rate|mrp|cost|amount|kimat|daam)\s*(?:is|will\s+be|should\s+be|per\s+(?:unit|pc|piece|item))?\s*(?:is|:|=|-|of)?\s*(?:₹|rs\.?|inr|\$|usd|€|eur|£|gbp|aed)?\s*(\d[\d,]*(?:\.\d{1,2})?)(?:\s*(?:\/-|per\s+(?:unit|pc|piece|pcs|item|nos?)|each))?\b/i,
      group: 1,
    },
    // Currency symbol + amount: "₹2,400", "Rs. 2400", "INR 2400", "$45"
    {
      re: /(?:₹|rs\.?\s*|inr\s+|\$|usd\s+|€|eur\s+|£|gbp\s+|aed\s+)(\d[\d,]*(?:\.\d{1,2})?)(?:\s*(?:\/-|each|per\s+(?:unit|pc|piece|pcs|item|nos?)))?/i,
      group: 1,
    },
    // Amount + "each" / "per unit" / "per piece" / "rs" / "rupees" / "/-": "2400 each", "2400/-", "2400 rs", "2400 per unit"
    {
      re: /\b(\d[\d,]*(?:\.\d{1,2})?)\s*(?:\/-|\s*(?:rs\.?|inr|rupees?)\b|\s*(?:per\s+(?:unit|pc|piece|pcs|item|nos?)|each\s+price))\b/i,
      group: 1,
    },
  ];

  let priceMatch: RegExpExecArray | null = null;
  let rawPrice: string | null = null;
  for (const { re, group } of pricePatterns) {
    const m = re.exec(norm);
    if (m?.[group]) {
      const cleaned = m[group].replace(/,/g, '');
      try {
        const d = new Decimal(cleaned);
        if (d.isFinite() && d.greaterThan(0) && d.lessThan(1e9)) {
          priceMatch = m;
          rawPrice = d.toString();
          break;
        }
      } catch {
        // continue
      }
    }
  }
  if (!rawPrice || !priceMatch) return null;

  // Guard: ignore freight/shipping amounts if the ONLY price-like token is right next to shipping/freight
  const beforePrice = norm.slice(Math.max(0, priceMatch.index - 24), priceMatch.index);
  if (/\b(?:shipping|freight|delivery\s+charge|transport)\s*(?:charges?|cost|fee)?\s*[:=-]?\s*$/i.test(beforePrice)) {
    return null;
  }

  const target = pickBestTargetCandidate(norm, unresolvedCandidates);
  if (!target) return null;

  const isQuoteOnly = QUOTE_ONLY_RE.test(norm);
  const explicitSaveIntent = !isQuoteOnly && EXPLICIT_SAVE_RE.test(norm);

  // 2) Extract explicit SKU / code if supplied ("SKU: DSDR-RECT-1100", "code is ABC-123")
  let sku: string | null = null;
  let skuWasExplicit = false;
  const skuM =
    /\b(?:sku|item\s*code|product\s*code|model\s*(?:no\.?|number|code)?|code)\s*(?:is|:|=|-)\s*([A-Za-z0-9][A-Za-z0-9\-_/]{2,39})\b/i.exec(
      norm,
    );
  if (skuM?.[1]) {
    sku = skuM[1].trim().toUpperCase();
    skuWasExplicit = true;
  }

  // 3) Extract explicit stock / on-hand qty if supplied ("stock: 50", "50 in stock", "on hand 25")
  let onHandQty: number | null = null;
  const stockM =
    /\b(?:stock|on[\s-]?hand|inventory|available\s+stock)\s*(?:is|:|=|-)?\s*(\d[\d,]*)\b/i.exec(norm) ??
    /\b(\d[\d,]*)\s*(?:units?|pcs?|pieces?)?\s+in\s+stock\b/i.exec(norm);
  if (stockM?.[1]) {
    const n = Number(stockM[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n >= 0 && n <= 1e9) onHandQty = n;
  }

  // 4) Extract explicit unit if supplied ("per box", "unit: set", "per kg")
  const unitM =
    /\b(?:unit|uom)\s*(?:is|:|=|-)\s*(pcs?|pieces?|units?|nos?|sets?|boxes?|packs?|pairs?|rolls?|kg|liters?|litres?|meters?|metres?|ft|sqft|hours?|visits?)\b/i.exec(
      norm,
    ) ??
    /\bper\s+(pc|piece|unit|set|box|pack|pair|roll|kg|liter|litre|meter|metre|ft|sqft|hour|visit)\b/i.exec(norm);
  const unit = unitM?.[1]?.toLowerCase() || target.unit || 'pcs';

  // 5) Extract explicit variant/finish if labeled ("variant: Matte Silver", "finish: Brushed Steel")
  const variantM =
    /\b(?:variant|finish|color|colour)\s*(?:is|:|=|-)\s*([^,;.\n]{2,60})/i.exec(norm);
  const variant = variantM?.[1]?.trim() ?? '';

  // 6) Extract explicit product name override if labeled ("name: ...", "product: ..."), else keep target title
  const nameM =
    /\b(?:product\s+name|item\s+name|title|name)\s*(?:is|:|=|-)\s*([^,;.\n]{2,120})/i.exec(norm);
  const productName = (nameM?.[1]?.trim() || target.title).trim();

  // 7) Extract description / specifications cleanly
  let description = '';
  const explicitDescM =
    /\b(?:description|desc|specs?|specifications?|details?|features?|about)\s*(?:is|:|=|-)\s*([^\n]+)$/i.exec(norm);
  if (explicitDescM?.[1]) {
    description = explicitDescM[1]
      .replace(QUOTE_ONLY_RE, '')
      .replace(EXPLICIT_SAVE_RE, '')
      .replace(/\b(?:sku|item\s*code|product\s*code|code)\s*(?:is|:|=|-)\s*[A-Za-z0-9\-_/]+/gi, '')
      .replace(/\b(?:unit\s+price|price|rate|mrp|cost)\s*(?:is|:|=|-)?\s*(?:₹|rs\.?|inr|\$|usd|€|eur|£|gbp)?\s*\d[\d,]*(?:\.\d{1,2})?(?:\s*(?:\/-|each|per\s+\w+))?/gi, '')
      .replace(/\b(?:and\s+)?(?:add|save|store|update|generate|create)\s+(?:it|this|the\s+quot(?:e|ation)|the\s+pdf).*$/i, '')
      .replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '')
      .trim();
  }
  if (!description) {
    // Strip matched price, SKU, stock, quote-only/save-to-catalog boilerplate, and target title repetition
    let remainder = norm
      .replace(priceMatch[0], ' ')
      .replace(skuM?.[0] ?? '', ' ')
      .replace(stockM?.[0] ?? '', ' ')
      .replace(QUOTE_ONLY_RE, ' ')
      .replace(EXPLICIT_SAVE_RE, ' ')
      .replace(/\b(?:please\s+|pls\s+)?(?:add|save|store|put|use|update|create|generate)\s+(?:it|this|that)?\s*(?:for\s+this\s+quote|to\s+quote|and\s+(?:create|generate|update)\s+(?:the\s+)?quot(?:e|ation|pdf))?\b/gi, ' ')
      .replace(/\b(?:for|of)\s+(?:the\s+)?(?:missing|remaining|unmatched)\s+(?:item|product|line)\b/gi, ' ');
    // Remove target title prefix if user repeated it verbatim at start
    const escTitle = productName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    remainder = remainder.replace(new RegExp(`^\\s*(?:for\\s+)?${escTitle}\\s*[:,-]?\\s*`, 'i'), ' ');
    remainder = remainder.replace(/\s+/g, ' ').replace(/^[\s,.;:–—-]+|[\s,.;:–—-]+$/g, '').trim();
    description = remainder;
  }

  // Decide whether to persist to catalog:
  // - NEVER persist when user said "quote only" / "sirf is quote mein" / "don't add to catalog"
  // - Persist when user explicitly asked to save/add to catalog OR supplied a price + meaningful specs/SKU (or answered our catalog-intake prompt!)
  const saveToCatalog = !isQuoteOnly;

  return {
    targetLineId: target.lineId ?? null,
    targetOrdinal: target.ordinal ?? null,
    productName,
    sku: sku ?? generateCatalogSku(productName, workspaceSalt),
    skuWasExplicit,
    unitPrice: rawPrice,
    currency: detectCurrency(norm),
    unit,
    description: description || productName,
    variant,
    onHandQty,
    quantity: target.quantity ?? null,
    saveToCatalog,
    explicitSaveIntent,
  };
}

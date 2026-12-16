import { createHash } from 'node:crypto';
import { z } from 'zod';

const uuid = z.string().uuid();
const nonNegDecimal = z.string().regex(/^\d+(\.\d+)?$/, 'Must be a non-negative number');

export const audienceSchema = z.enum(['buyer', 'internal']).default('buyer');

export const quoteTemplateIdSchema = z.enum([
  '01-executive-letter',
  '02-precision-ledger',
  '03-product-spotlight',
  '04-technical-schedule',
  '05-service-scope',
  '06-milestone-proposal',
  '07-recurring-plans',
  '08-maintenance-coverage',
  '09-supply-install',
  '10-rfq-compliance',
  '11-multiple-sites',
  '12-quantity-tiers',
  '13-comparison-brief',
  '14-time-materials',
  '15-rental-schedule',
  '16-dispatch-plan',
  '17-tax-breakdown',
  '18-international-offer',
  '19-studio-proposal',
  '20-tender-dossier',
]);

export const buyerDetailsSchema = z
  .object({
    contactName: z.string().trim().max(200).nullable().optional(),
    email: z.string().trim().max(200).nullable().optional(),
    phone: z.string().trim().max(60).nullable().optional(),
    address: z.string().trim().max(500).nullable().optional(),
    cityStateZip: z.string().trim().max(200).nullable().optional(),
    country: z.string().trim().max(120).nullable().optional(),
    taxId: z.string().trim().max(80).nullable().optional(),
    referenceNumber: z.string().trim().max(120).nullable().optional(),
    projectTitle: z.string().trim().max(240).nullable().optional(),
    shipToName: z.string().trim().max(200).nullable().optional(),
    shipToAddress: z.string().trim().max(500).nullable().optional(),
    signatoryName: z.string().trim().max(200).nullable().optional(),
    signatoryTitle: z.string().trim().max(200).nullable().optional(),
  })
  .optional();

export const quoteReviewLineInputSchema = z.object({
  id: uuid.optional(),
  requirementText: z.string().trim().min(1).max(1000),
  rfqLineId: uuid.nullable().optional(),
  entityId: uuid.nullable().optional(),
  itemCode: z.string().trim().max(160).nullable().optional(),
  itemTitle: z.string().trim().max(300).nullable().optional(),
  itemKind: z.enum(['product_variant', 'service_offering', 'custom_item']).default('product_variant'),
  requestedQuantity: nonNegDecimal.nullable().optional(),
  quotedQuantity: nonNegDecimal.nullable().optional(),
  unit: z.string().trim().max(40).nullable().optional(),
  billingBasis: z.string().trim().max(80).nullable().optional(),
  location: z.string().trim().max(120).default('default'),
  siteName: z.string().trim().max(200).nullable().optional(),
  discountPct: z.coerce.number().min(0).max(100).default(0),
  excluded: z.boolean().default(false),
  excludedAcknowledged: z.boolean().default(false),
  shortfallResolution: z.enum(['partial', 'alternative', 'other_location', 'lead_time', 'defer']).nullable().optional(),
  overrideReason: z.string().trim().max(400).nullable().optional(),
});

export const createQuoteReviewSchema = z.object({
  threadId: uuid.nullable().optional(),
  rfqJobId: uuid.nullable().optional(),
  buyerName: z.string().trim().max(240).nullable().optional(),
  buyerScope: z.string().trim().max(120).nullable().optional(),
  buyerDetails: buyerDetailsSchema,
  audience: audienceSchema,
  currency: z.string().trim().min(3).max(8).nullable().optional(),
  templateId: quoteTemplateIdSchema.optional(),
  locale: z.string().trim().max(20).optional(),
  terms: z
    .object({
      validityDays: z.number().int().min(1).max(365).optional(),
      paymentTerms: z.string().trim().max(400).optional(),
      deliveryTerms: z.string().trim().max(400).optional(),
      warrantyTerms: z.string().trim().max(400).optional(),
      notes: z.string().trim().max(2000).optional(),
    })
    .optional(),
  lines: z.array(quoteReviewLineInputSchema).max(2000).optional(),
});

export const patchQuoteReviewSchema = z.object({
  expectedRevision: z.number().int().min(1),
  audience: audienceSchema,
  buyerName: z.string().trim().max(240).nullable().optional(),
  buyerScope: z.string().trim().max(120).nullable().optional(),
  buyerDetails: buyerDetailsSchema,
  currency: z.string().trim().min(3).max(8).nullable().optional(),
  templateId: quoteTemplateIdSchema.optional(),
  sellerLogoSkipped: z.boolean().optional(),
  sellerLogoAssetId: uuid.nullable().optional(),
  locale: z.string().trim().max(20).optional(),
  cancel: z.boolean().optional(),
  terms: z
    .object({
      validityDays: z.number().int().min(1).max(365).optional(),
      paymentTerms: z.string().trim().max(400).optional(),
      deliveryTerms: z.string().trim().max(400).optional(),
      warrantyTerms: z.string().trim().max(400).optional(),
      notes: z.string().trim().max(2000).optional(),
    })
    .optional(),
  lineUpdates: z
    .array(
      z.object({
        lineId: uuid,
        entityId: uuid.nullable().optional(),
        quotedQuantity: nonNegDecimal.nullable().optional(),
        unit: z.string().trim().max(40).nullable().optional(),
        location: z.string().trim().max(120).optional(),
        siteName: z.string().trim().max(200).nullable().optional(),
        discountPct: z.coerce.number().min(0).max(100).optional(),
        excluded: z.boolean().optional(),
        excludedAcknowledged: z.boolean().optional(),
        shortfallResolution: z.enum(['partial', 'alternative', 'other_location', 'lead_time', 'defer']).nullable().optional(),
        overrideReason: z.string().trim().max(400).nullable().optional(),
      }),
    )
    .max(1000)
    .optional(),
  addLines: z.array(quoteReviewLineInputSchema).max(500).optional(),
});

export const prepareConfirmationSchema = z.object({
  expectedRevision: z.number().int().min(1),
  audience: audienceSchema,
  acknowledgeUnresolvedExclusions: z.boolean().default(false),
});

export const confirmDraftGenerationSchema = z.object({
  challengeId: uuid,
  expectedRevision: z.number().int().min(1),
  snapshotDigest: z.string().min(32).max(128),
  idempotencyKey: z.string().trim().min(8).max(128),
  explicitConfirmation: z.literal(true),
  audience: audienceSchema,
});

export type QuoteReviewStatus =
  | 'INTAKE'
  | 'REVIEWING'
  | 'AWAITING_DECISIONS'
  | 'READY_FOR_REVIEW'
  | 'AWAITING_EXPLICIT_CONFIRMATION'
  | 'DRAFT_CREATED'
  | 'CANCELLED';

export type QuoteLineStatus = 'verified' | 'conditional' | 'needs_decision' | 'excluded' | 'unresolved';

export interface UnresolvedDecisionItem {
  lineId: string;
  ordinal: number;
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
}

export interface DependencyChangeDiff {
  kind: 'price' | 'stock' | 'tax' | 'visibility' | 'template' | 'branding';
  lineId?: string;
  itemCode?: string | null;
  field: string;
  previous: unknown;
  current: unknown;
  message: string;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = canonicalize((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

export function computeSnapshotDigest(payload: unknown): string {
  const canonical = JSON.stringify(canonicalize(payload));
  return createHash('sha256').update(canonical).digest('hex');
}

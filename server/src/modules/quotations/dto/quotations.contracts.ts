import { createHash } from 'node:crypto';
import { z } from 'zod';

const uuid = z.string().uuid();
const nonNegDecimal = z.string().regex(/^\d+(\.\d+)?$/, 'Must be a non-negative number');

export const audienceSchema = z.enum(['buyer', 'internal']).default('buyer');

const LEGACY_TEMPLATE_IDS = new Set([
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

export const quoteTemplateIdSchema = z
  .string()
  .trim()
  .min(3)
  .max(96)
  .refine(
    (v) =>
      LEGACY_TEMPLATE_IDS.has(v) ||
      /^prod-(?:00[1-9]|0[1-9]\d|100)$/.test(v) ||
      /^serv-(?:00[1-9]|0[1-9]\d|100)$/.test(v) ||
      /^custom-[a-z0-9_-]{3,80}$/i.test(v),
    'Invalid quotation template ID',
  );

export const buyerDetailsSchema = z
  .object({
    contactName: z.string().trim().max(200).nullable().optional(),
    email: z.string().trim().max(200).nullable().optional(),
    phone: z.string().trim().max(60).nullable().optional(),
    address: z.string().trim().max(500).nullable().optional(),
    city: z.string().trim().max(120).nullable().optional(),
    state: z.string().trim().max(120).nullable().optional(),
    stateCode: z.string().trim().max(10).nullable().optional(),
    postalCode: z.string().trim().max(30).nullable().optional(),
    cityStateZip: z.string().trim().max(200).nullable().optional(),
    country: z.string().trim().max(120).nullable().optional(),
    taxId: z.string().trim().max(80).nullable().optional(),
    referenceNumber: z.string().trim().max(120).nullable().optional(),
    projectTitle: z.string().trim().max(240).nullable().optional(),
    shipToName: z.string().trim().max(200).nullable().optional(),
    shipToContactName: z.string().trim().max(200).nullable().optional(),
    shipToPhone: z.string().trim().max(60).nullable().optional(),
    shipToTaxId: z.string().trim().max(80).nullable().optional(),
    shipToAddress: z.string().trim().max(500).nullable().optional(),
    shipToCity: z.string().trim().max(120).nullable().optional(),
    shipToState: z.string().trim().max(120).nullable().optional(),
    shipToStateCode: z.string().trim().max(10).nullable().optional(),
    shipToPostalCode: z.string().trim().max(30).nullable().optional(),
    shipToCountry: z.string().trim().max(120).nullable().optional(),
    signatoryName: z.string().trim().max(200).nullable().optional(),
    signatoryTitle: z.string().trim().max(200).nullable().optional(),
  })
  .optional();

export const additionalChargeSchema = z.object({
  id: z.string().trim().min(1).max(80),
  category: z.enum(['shipping', 'freight', 'packaging', 'handling', 'installation', 'custom']).default('custom'),
  label: z.string().trim().min(1).max(160),
  amount: nonNegDecimal,
  currency: z.string().trim().min(3).max(8).nullable().optional(),
  taxable: z.boolean().default(true),
  taxRatePct: z.coerce.number().min(0).max(100).nullable().optional(),
});

export const bankDetailsSchema = z.object({
  bankName: z.string().trim().max(160).nullable().optional(),
  accountName: z.string().trim().max(200).nullable().optional(),
  accountNumber: z.string().trim().max(80).nullable().optional(),
  ifscCode: z.string().trim().max(40).nullable().optional(),
  branchName: z.string().trim().max(160).nullable().optional(),
  swiftCode: z.string().trim().max(40).nullable().optional(),
  upiId: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(400).nullable().optional(),
});

export const freightChargeSchema = z
  .object({
    mode: z.enum(['included', 'chargeable', 'waived', 'inapplicable', 'unresolved']).default('inapplicable'),
    amount: nonNegDecimal.nullable().optional(),
    currency: z.string().trim().min(3).max(8).nullable().optional(),
    taxable: z.boolean().default(false),
    payer: z.enum(['buyer', 'seller', 'shared']).optional(),
    scope: z.string().trim().max(240).nullable().optional(),
    reason: z.string().trim().max(400).nullable().optional(),
    evidenceId: uuid.nullable().optional(),
  })
  .optional();

export const proposedCandidateSchema = z.object({
  entityId: uuid,
  code: z.string().trim().max(160),
  title: z.string().trim().max(300),
  score: z.number().optional(),
  route: z.string().trim().max(80).optional(),
  reason: z.string().trim().max(400).optional(),
});

export const substitutionAcceptanceSchema = z.object({
  proposedEntityId: uuid,
  reason: z.string().trim().max(400).optional(),
  sourceLineRevision: z.number().int().min(1).optional(),
});

export const requiredSpecConstraintSchema = z.object({
  fieldKey: z.string().trim().min(1).max(120),
  label: z.string().trim().max(160).optional(),
  operator: z.enum(['>=', '<=', '=', 'contains']).default('>='),
  valueNumeric: z.number().optional(),
  valueText: z.string().trim().max(200).optional(),
  unit: z.string().trim().max(40).nullable().optional(),
});

export const quoteReviewLineInputSchema = z.object({
  id: uuid.optional(),
  requirementText: z.string().trim().min(1).max(1000),
  rfqLineId: uuid.nullable().optional(),
  entityId: uuid.nullable().optional(),
  requestedCode: z.string().trim().max(160).nullable().optional(),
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
  discountAmount: nonNegDecimal.nullable().optional(),
  taxRatePct: z.coerce.number().min(0).max(100).nullable().optional(),
  hsnSacCode: z.string().trim().max(32).nullable().optional(),
  unitPriceOverride: nonNegDecimal.nullable().optional(),
  currencyOverride: z.string().trim().min(3).max(8).nullable().optional(),
  excluded: z.boolean().default(false),
  excludedAcknowledged: z.boolean().default(false),
  shortfallResolution: z.enum(['partial', 'alternative', 'other_location', 'lead_time', 'defer']).nullable().optional(),
  overrideReason: z.string().trim().max(400).nullable().optional(),
  proposedCandidates: z.array(proposedCandidateSchema).max(10).optional(),
  acceptSubstitution: substitutionAcceptanceSchema.optional(),
  requiredSpecs: z.array(requiredSpecConstraintSchema).max(10).optional(),
  acknowledgeSpecVariance: z.boolean().optional(),
});

export const orderDiscountSchema = z
  .object({
    mode: z.enum(['none', 'percent', 'fixed']),
    value: z.union([z.coerce.number().min(0), z.string().trim()]),
    label: z.string().trim().max(120).nullable().optional(),
  })
  .nullable()
  .optional();

export const createQuoteReviewSchema = z.object({
  threadId: uuid.nullable().optional(),
  caseId: uuid.nullable().optional(),
  rfqJobId: uuid.nullable().optional(),
  customerId: uuid.nullable().optional(),
  buyerName: z.string().trim().max(240).nullable().optional(),
  buyerScope: z.string().trim().max(120).nullable().optional(),
  buyerDetails: buyerDetailsSchema,
  audience: audienceSchema,
  currency: z.string().trim().min(3).max(8).nullable().optional(),
  templateId: quoteTemplateIdSchema.optional(),
  locale: z.string().trim().max(20).optional(),
  freightCharge: freightChargeSchema,
  additionalCharges: z.array(additionalChargeSchema).max(50).optional(),
  orderDiscount: orderDiscountSchema,
  bankDetails: bankDetailsSchema.nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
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

export const quoteDocumentConfigSchema = z
  .object({
    documentTitle: z.string().trim().max(180).nullable().optional(),
    greetingText: z.string().trim().max(1500).nullable().optional(),
    quoteDate: z.string().trim().max(40).nullable().optional(),
    referenceCode: z.string().trim().max(120).nullable().optional(),
    sellerOverrides: z
      .object({
        legalName: z.string().trim().max(240).nullable().optional(),
        address: z.string().trim().max(600).nullable().optional(),
        email: z.string().trim().max(200).nullable().optional(),
        phone: z.string().trim().max(80).nullable().optional(),
        website: z.string().trim().max(240).nullable().optional(),
        taxId: z.string().trim().max(80).nullable().optional(),
      })
      .nullable()
      .optional(),
    taxOverride: z
      .object({
        enabled: z.boolean().optional(),
        label: z.string().trim().max(80).nullable().optional(),
        ratePct: z.coerce.number().min(0).max(100).nullable().optional(),
        inclusive: z.boolean().optional(),
      })
      .nullable()
      .optional(),
    customFields: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(64),
          label: z.string().trim().min(1).max(120),
          value: z.string().trim().max(600),
          placement: z.enum(['header', 'buyer', 'summary', 'footer']),
        }),
      )
      .max(40)
      .optional(),
    hiddenSections: z
      .object({
        sellerHeader: z.boolean().optional(),
        greeting: z.boolean().optional(),
        buyerBlock: z.boolean().optional(),
        skuCodes: z.boolean().optional(),
        stockColumn: z.boolean().optional(),
        discountColumn: z.boolean().optional(),
        shipTo: z.boolean().optional(),
        terms: z.boolean().optional(),
        notes: z.boolean().optional(),
        signatory: z.boolean().optional(),
        footer: z.boolean().optional(),
      })
      .optional(),
  })
  .nullable()
  .optional();

export const patchQuoteReviewSchema = z.object({
  expectedRevision: z.number().int().min(1),
  audience: audienceSchema,
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
  customerId: uuid.nullable().optional(),
  buyerName: z.string().trim().max(240).nullable().optional(),
  buyerScope: z.string().trim().max(120).nullable().optional(),
  buyerDetails: buyerDetailsSchema,
  currency: z.string().trim().min(3).max(8).nullable().optional(),
  templateId: quoteTemplateIdSchema.optional(),
  sellerLogoSkipped: z.boolean().optional(),
  sellerLogoAssetId: uuid.nullable().optional(),
  locale: z.string().trim().max(20).optional(),
  freightCharge: freightChargeSchema,
  additionalCharges: z.array(additionalChargeSchema).max(50).optional(),
  orderDiscount: orderDiscountSchema,
  bankDetails: bankDetailsSchema.nullable().optional(),
  documentConfig: quoteDocumentConfigSchema,
  editSource: z.enum(['ai', 'manual']).optional(),
  cancel: z.boolean().optional(),
  terms: z
    .object({
      validityDays: z.number().int().min(1).max(365).optional(),
      paymentTerms: z.string().trim().max(400).optional(),
      deliveryTerms: z.string().trim().max(400).optional(),
      warrantyTerms: z.string().trim().max(400).optional(),
      notes: z.string().trim().max(2000).optional(),
      documentConfig: quoteDocumentConfigSchema,
    })
    .optional(),
  lineUpdates: z
    .array(
      z.object({
        lineId: uuid,
        entityId: uuid.nullable().optional(),
        ordinal: z.number().int().min(1).max(10000).optional(),
        itemTitle: z.string().trim().min(1).max(300).optional(),
        itemCode: z.string().trim().max(80).nullable().optional(),
        description: z.string().trim().max(600).nullable().optional(),
        quotedQuantity: nonNegDecimal.nullable().optional(),
        unit: z.string().trim().max(40).nullable().optional(),
        unitPriceOverride: nonNegDecimal.nullable().optional(),
        currencyOverride: z.string().trim().min(3).max(8).nullable().optional(),
        stockStatus: z.string().trim().max(40).optional(),
        location: z.string().trim().max(120).optional(),
        siteName: z.string().trim().max(200).nullable().optional(),
        discountPct: z.coerce.number().min(0).max(100).optional(),
        discountAmount: nonNegDecimal.nullable().optional(),
        taxRatePct: z.coerce.number().min(0).max(100).nullable().optional(),
        hsnSacCode: z.string().trim().max(32).nullable().optional(),
        excluded: z.boolean().optional(),
        excludedAcknowledged: z.boolean().optional(),
        shortfallResolution: z.enum(['partial', 'alternative', 'other_location', 'lead_time', 'defer']).nullable().optional(),
        overrideReason: z.string().trim().max(400).nullable().optional(),
        acceptSubstitution: substitutionAcceptanceSchema.optional(),
        acknowledgeSpecVariance: z.boolean().optional(),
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
  ownerTurnId: uuid.nullable().optional(),
  caseId: uuid.nullable().optional(),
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

export const quoteTypedCommandSchema = z.object({
  expectedRevision: z.number().int().min(1),
  audience: audienceSchema,
  idempotencyKey: z.string().trim().min(6).max(160).optional(),
  command: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('update_quantity'),
      lineId: uuid.optional(),
      ordinal: z.number().int().min(1).optional(),
      quotedQuantity: z.string().regex(/^\d+(\.\d+)?$/),
      unit: z.string().trim().max(40).nullable().optional(),
    }),
    z.object({
      kind: z.literal('apply_discount'),
      lineId: uuid.optional(),
      discountPct: z.number().min(0).max(100),
    }),
    z.object({
      kind: z.literal('replace_item'),
      lineId: uuid,
      entityId: uuid,
      itemCode: z.string().trim().max(160).nullable().optional(),
      itemTitle: z.string().trim().max(300).nullable().optional(),
      requestedCode: z.string().trim().max(160).nullable().optional(),
      reason: z.string().trim().max(300).optional(),
    }),
    z.object({
      kind: z.literal('update_terms'),
      validityDays: z.number().int().min(1).max(365).optional(),
      paymentTerms: z.string().trim().max(400).optional(),
      deliveryTerms: z.string().trim().max(400).optional(),
      warrantyTerms: z.string().trim().max(400).optional(),
      notes: z.string().trim().max(1000).optional(),
    }),
    z.object({
      kind: z.literal('update_freight'),
      freightCharge: freightChargeSchema,
    }),
    z.object({
      kind: z.literal('update_buyer'),
      customerId: uuid.nullable().optional(),
      buyerName: z.string().trim().max(240).nullable().optional(),
      buyerDetails: buyerDetailsSchema.optional(),
    }),
    z.object({
      kind: z.literal('update_template'),
      templateId: quoteTemplateIdSchema,
    }),
    z.object({
      kind: z.literal('exclude_line'),
      lineId: uuid,
      excluded: z.boolean(),
      reason: z.string().trim().max(300).optional(),
    }),
    z.object({
      kind: z.literal('override_price'),
      lineId: uuid,
      unitPrice: nonNegDecimal,
      reason: z.string().trim().max(300).optional(),
    }),
    z.object({
      kind: z.literal('update_additional_charges'),
      additionalCharges: z.array(additionalChargeSchema).max(50),
    }),
    z.object({
      kind: z.literal('update_order_discount'),
      orderDiscount: orderDiscountSchema,
    }),
    z.object({
      kind: z.literal('add_line'),
      line: quoteReviewLineInputSchema,
    }),
  ]),
});

export const issueDraftSchema = z.object({
  audience: audienceSchema,
  idempotencyKey: z.string().trim().min(6).max(160).optional(),
  approveAndIssue: z.boolean().optional().default(false),
});

export const reviseQuoteSchema = z.object({
  audience: audienceSchema,
  reason: z.string().trim().max(400).optional(),
});

export const createQuoteNoteSchema = z.object({
  body: z.string().trim().min(1).max(2000),
  visibility: z.enum(['internal_only', 'team']).default('internal_only'),
  draftId: uuid.nullable().optional(),
});

export const createLinkedDocumentSchema = z.object({
  documentRole: z.enum([
    'rfq_source',
    'quote_draft_pdf',
    'quote_issued_pdf',
    'purchase_order',
    'proforma',
    'invoice',
    'supporting',
  ]),
  title: z.string().trim().min(1).max(240),
  fileName: z.string().trim().max(240).nullable().optional(),
  versionLabel: z.string().trim().max(60).nullable().optional(),
  audience: z.enum(['buyer', 'internal']).default('internal'),
  sourceRefId: uuid.nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

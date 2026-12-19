import { z } from 'zod';
import { isPlaceholderTaxId } from '../../conversations/services/request-parser.service.js';

export const customerTypeSchema = z.enum(['organization', 'individual']).default('organization');

export const createCustomerSchema = z.object({
  customerType: customerTypeSchema,
  legalName: z.string().trim().min(1).max(240),
  tradingName: z.string().trim().max(240).nullable().optional(),
  contactName: z.string().trim().max(200).nullable().optional(),
  email: z.string().trim().email().max(200).nullable().optional().or(z.literal('')),
  phone: z.string().trim().max(60).nullable().optional(),
  billingAddress: z.string().trim().max(600).nullable().optional(),
  shippingAddress: z.string().trim().max(600).nullable().optional(),
  serviceAddress: z.string().trim().max(600).nullable().optional(),
  stateName: z.string().trim().max(120).nullable().optional(),
  stateCode: z.string().trim().max(10).nullable().optional(),
  country: z.string().trim().max(120).default('India'),
  taxId: z.string().trim().max(80).nullable().optional(),
  eligiblePriceScope: z.string().trim().max(80).nullable().optional(),
  contractRef: z.string().trim().max(120).nullable().optional(),
  isReusable: z.boolean().default(true),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updateCustomerSchema = createCustomerSchema.partial();

export const resolveCustomerSchema = z.object({
  legalName: z.string().trim().max(240).optional(),
  taxId: z.string().trim().max(80).optional(),
  email: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(60).optional(),
});

export interface CustomerRecord {
  id: string;
  workspaceId: string;
  customerType: 'organization' | 'individual';
  legalName: string;
  tradingName: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  billingAddress: string | null;
  shippingAddress: string | null;
  serviceAddress: string | null;
  stateName: string | null;
  stateCode: string | null;
  country: string;
  taxId: string | null;
  taxIdVerified: boolean;
  eligiblePriceScope: string | null;
  contractRef: string | null;
  isReusable: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * Indian GST state/UT codes (2-digit GSTIN prefix) and Union Territories that levy UTGST instead of SGST.
 */
const INDIAN_UT_CODES = new Set(['04', '26', '31', '35', '38']); // Chandigarh, DNH&DD, Lakshadweep, A&N, Ladakh
const INDIAN_STATE_NAME_TO_CODE: Record<string, string> = {
  'jammu and kashmir': '01',
  'himachal pradesh': '02',
  punjab: '03',
  chandigarh: '04',
  uttarakhand: '05',
  haryana: '06',
  delhi: '07',
  rajasthan: '08',
  'uttar pradesh': '09',
  bihar: '10',
  sikkim: '11',
  'arunachal pradesh': '12',
  nagaland: '13',
  manipur: '14',
  mizoram: '15',
  tripura: '16',
  meghalaya: '17',
  assam: '18',
  'west bengal': '19',
  jharkhand: '20',
  odisha: '21',
  chhattisgarh: '22',
  'madhya pradesh': '23',
  gujarat: '24',
  'dadra and nagar haveli and daman and diu': '26',
  maharashtra: '27',
  karnataka: '29',
  goa: '30',
  lakshadweep: '31',
  kerala: '32',
  'tamil nadu': '33',
  puducherry: '34',
  'andaman and nicobar islands': '35',
  telangana: '36',
  'andhra pradesh': '37',
  ladakh: '38',
};

export function extractIndianStateCode(input: {
  taxId?: string | null;
  stateCode?: string | null;
  stateName?: string | null;
  address?: string | null;
}): string | null {
  if (input.stateCode && /^\d{2}$/.test(input.stateCode.trim())) {
    return input.stateCode.trim();
  }
  const cleanTax = input.taxId?.trim().toUpperCase() ?? '';
  if (cleanTax && !isPlaceholderTaxId(cleanTax) && /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(cleanTax)) {
    return cleanTax.slice(0, 2);
  }
  const haystack = `${input.stateName ?? ''} ${input.address ?? ''}`.toLowerCase();
  for (const [name, code] of Object.entries(INDIAN_STATE_NAME_TO_CODE)) {
    if (haystack.includes(name)) return code;
  }
  return null;
}

/**
 * Deterministic Indian GST place-of-supply resolution (Phase 5):
 * - Same state → intra_state (CGST + SGST)
 * - Same UT without legislature → intra_ut (CGST + UTGST)
 * - Different states → inter_state (IGST)
 * - Missing seller/buyer jurisdiction → standard (no guessed statutory split!)
 */
export function resolveGstSupplyType(input: {
  sellerTaxId?: string | null;
  sellerStateCode?: string | null;
  sellerStateName?: string | null;
  sellerAddress?: string | null;
  buyerTaxId?: string | null;
  buyerStateCode?: string | null;
  buyerStateName?: string | null;
  buyerAddress?: string | null;
  country?: string | null;
}): 'intra_state' | 'intra_ut' | 'inter_state' | 'standard' {
  if (input.country && !/india/i.test(input.country)) return 'standard';
  const sellerCode = extractIndianStateCode({
    taxId: input.sellerTaxId,
    stateCode: input.sellerStateCode,
    stateName: input.sellerStateName,
    address: input.sellerAddress,
  });
  const buyerCode = extractIndianStateCode({
    taxId: input.buyerTaxId,
    stateCode: input.buyerStateCode,
    stateName: input.buyerStateName,
    address: input.buyerAddress,
  });
  if (!sellerCode || !buyerCode) return 'standard';
  if (sellerCode === buyerCode) {
    return INDIAN_UT_CODES.has(sellerCode) ? 'intra_ut' : 'intra_state';
  }
  return 'inter_state';
}

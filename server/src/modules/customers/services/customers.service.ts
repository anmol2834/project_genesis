import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { apiError } from '../../../common/utils/api-error.js';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { isPlaceholderTaxId } from '../../conversations/services/request-parser.service.js';
import { audit, jsonb, one, q } from '../../knowledge/knowledge.db.js';
import type {
  createCustomerSchema,
  CustomerRecord,
  resolveCustomerSchema,
  updateCustomerSchema,
} from '../dto/customers.contracts.js';
import type { z } from 'zod';

interface CustomerRow {
  id: string;
  workspace_id: string;
  customer_type: 'organization' | 'individual';
  legal_name: string;
  trading_name: string | null;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  billing_address: string | null;
  shipping_address: string | null;
  service_address: string | null;
  state_name: string | null;
  state_code: string | null;
  country: string;
  tax_id: string | null;
  tax_id_verified: boolean;
  eligible_price_scope: string | null;
  contract_ref: string | null;
  is_reusable: boolean;
  created_at: string;
  updated_at: string;
}

@Injectable()
export class CustomersService {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  private toView(row: CustomerRow): CustomerRecord {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      customerType: row.customer_type,
      legalName: row.legal_name,
      tradingName: row.trading_name,
      contactName: row.contact_name,
      email: row.email,
      phone: row.phone,
      billingAddress: row.billing_address,
      shippingAddress: row.shipping_address,
      serviceAddress: row.service_address,
      stateName: row.state_name,
      stateCode: row.state_code,
      country: row.country,
      taxId: row.tax_id,
      taxIdVerified: row.tax_id_verified,
      eligiblePriceScope: row.eligible_price_scope,
      contractRef: row.contract_ref,
      isReusable: row.is_reusable,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async create(
    ws: string,
    userId: string,
    input: z.infer<typeof createCustomerSchema>,
    opts?: { canAssignRestrictedScope?: boolean },
  ): Promise<CustomerRecord> {
    const rawTax = input.taxId?.trim() || null;
    if (rawTax && isPlaceholderTaxId(rawTax)) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'placeholder_tax_id_rejected',
        `Tax ID "${rawTax}" appears to be a placeholder and cannot be saved as a verified customer Tax ID.`,
      );
    }
    const eligibleScope =
      input.eligiblePriceScope && opts?.canAssignRestrictedScope ? input.eligiblePriceScope.trim() : null;
    const cleanEmail = input.email?.trim() || null;

    return this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<CustomerRow>(
          tx,
          sql`INSERT INTO customers (
                workspace_id, customer_type, legal_name, trading_name, contact_name, email, phone,
                billing_address, shipping_address, service_address, state_name, state_code, country,
                tax_id, tax_id_verified, eligible_price_scope, contract_ref, is_reusable, metadata_json,
                created_by, updated_by
              ) VALUES (
                ${ws}, ${input.customerType}, ${input.legalName}, ${input.tradingName ?? null},
                ${input.contactName ?? null}, ${cleanEmail}, ${input.phone ?? null},
                ${input.billingAddress ?? null}, ${input.shippingAddress ?? null}, ${input.serviceAddress ?? null},
                ${input.stateName ?? null}, ${input.stateCode ?? null}, ${input.country ?? 'India'},
                ${rawTax ? rawTax.toUpperCase() : null}, ${Boolean(rawTax)},
                ${eligibleScope}, ${input.contractRef ?? null}, ${input.isReusable},
                ${jsonb(input.metadata ?? {})}, ${userId}, ${userId}
              )
              RETURNING id, workspace_id, customer_type, legal_name, trading_name, contact_name, email, phone,
                        billing_address, shipping_address, service_address, state_name, state_code, country,
                        tax_id, tax_id_verified, eligible_price_scope, contract_ref, is_reusable, created_at, updated_at`,
        );
        await audit(tx, {
          workspaceId: ws,
          userId,
          action: 'customer.created',
          targetType: 'customer',
          targetId: row!.id,
          metadata: {
            customerType: input.customerType,
            isReusable: input.isReusable,
            hasRestrictedScope: Boolean(eligibleScope),
          },
        });
        return this.toView(row!);
      },
      { userId },
    );
  }

  async list(ws: string, queryText?: string, limit = 50): Promise<CustomerRecord[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const pattern = queryText?.trim() ? `%${queryText.trim()}%` : null;
    const rows = await this.database.withTenant(ws, (tx) =>
      q<CustomerRow>(
        tx,
        sql`SELECT id, workspace_id, customer_type, legal_name, trading_name, contact_name, email, phone,
                   billing_address, shipping_address, service_address, state_name, state_code, country,
                   tax_id, tax_id_verified, eligible_price_scope, contract_ref, is_reusable, created_at, updated_at
            FROM customers
            WHERE workspace_id = ${ws} AND archived_at IS NULL AND is_reusable = true
              ${
                pattern
                  ? sql`AND (legal_name ILIKE ${pattern} OR COALESCE(tax_id,'') ILIKE ${pattern} OR COALESCE(email,'') ILIKE ${pattern} OR COALESCE(phone,'') ILIKE ${pattern})`
                  : sql``
              }
            ORDER BY updated_at DESC
            LIMIT ${safeLimit}`,
      ),
    );
    return rows.map((r) => this.toView(r));
  }

  async getById(ws: string, customerId: string): Promise<CustomerRecord | null> {
    const row = await this.database.withTenant(ws, (tx) =>
      one<CustomerRow>(
        tx,
        sql`SELECT id, workspace_id, customer_type, legal_name, trading_name, contact_name, email, phone,
                   billing_address, shipping_address, service_address, state_name, state_code, country,
                   tax_id, tax_id_verified, eligible_price_scope, contract_ref, is_reusable, created_at, updated_at
            FROM customers
            WHERE workspace_id = ${ws} AND id = ${customerId} AND archived_at IS NULL`,
      ),
    );
    return row ? this.toView(row) : null;
  }

  async update(
    ws: string,
    userId: string,
    customerId: string,
    input: z.infer<typeof updateCustomerSchema>,
    opts?: { canAssignRestrictedScope?: boolean },
  ): Promise<CustomerRecord> {
    const existing = await this.getById(ws, customerId);
    if (!existing) {
      throw apiError(HttpStatus.NOT_FOUND, 'customer_not_found', 'Customer record not found.');
    }
    const rawTax = input.taxId !== undefined ? input.taxId?.trim() || null : existing.taxId;
    if (rawTax && isPlaceholderTaxId(rawTax)) {
      throw apiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'placeholder_tax_id_rejected',
        `Tax ID "${rawTax}" appears to be a placeholder and cannot be saved as a verified customer Tax ID.`,
      );
    }
    const nextScope =
      input.eligiblePriceScope !== undefined
        ? opts?.canAssignRestrictedScope
          ? input.eligiblePriceScope?.trim() || null
          : existing.eligiblePriceScope
        : existing.eligiblePriceScope;

    return this.database.withTenant(
      ws,
      async (tx) => {
        const row = await one<CustomerRow>(
          tx,
          sql`UPDATE customers
              SET customer_type = ${input.customerType ?? existing.customerType},
                  legal_name = ${input.legalName ?? existing.legalName},
                  trading_name = ${input.tradingName !== undefined ? input.tradingName : existing.tradingName},
                  contact_name = ${input.contactName !== undefined ? input.contactName : existing.contactName},
                  email = ${input.email !== undefined ? input.email?.trim() || null : existing.email},
                  phone = ${input.phone !== undefined ? input.phone : existing.phone},
                  billing_address = ${input.billingAddress !== undefined ? input.billingAddress : existing.billingAddress},
                  shipping_address = ${input.shippingAddress !== undefined ? input.shippingAddress : existing.shippingAddress},
                  service_address = ${input.serviceAddress !== undefined ? input.serviceAddress : existing.serviceAddress},
                  state_name = ${input.stateName !== undefined ? input.stateName : existing.stateName},
                  state_code = ${input.stateCode !== undefined ? input.stateCode : existing.stateCode},
                  country = ${input.country ?? existing.country},
                  tax_id = ${rawTax ? rawTax.toUpperCase() : null},
                  tax_id_verified = ${Boolean(rawTax)},
                  eligible_price_scope = ${nextScope},
                  contract_ref = ${input.contractRef !== undefined ? input.contractRef : existing.contractRef},
                  is_reusable = ${input.isReusable ?? existing.isReusable},
                  updated_by = ${userId},
                  updated_at = now()
              WHERE workspace_id = ${ws} AND id = ${customerId}
              RETURNING id, workspace_id, customer_type, legal_name, trading_name, contact_name, email, phone,
                        billing_address, shipping_address, service_address, state_name, state_code, country,
                        tax_id, tax_id_verified, eligible_price_scope, contract_ref, is_reusable, created_at, updated_at`,
        );
        return this.toView(row!);
      },
      { userId },
    );
  }

  /**
   * Resolves a customer strictly by strong identifiers first (verified Tax ID -> email -> phone),
   * then surfaces plausible name matches WITHOUT ever auto-merging ambiguous records!
   */
  async resolve(
    ws: string,
    input: z.infer<typeof resolveCustomerSchema>,
  ): Promise<{
    matchStatus: 'exact' | 'ambiguous' | 'not_found';
    matchedBy: 'tax_id' | 'email' | 'phone' | 'legal_name' | null;
    customer: CustomerRecord | null;
    candidates: CustomerRecord[];
    taxIdPlaceholderRejected: boolean;
  }> {
    const cleanTax = input.taxId?.trim() || null;
    const taxIdPlaceholderRejected = Boolean(cleanTax && isPlaceholderTaxId(cleanTax));
    const verifiedTax = cleanTax && !taxIdPlaceholderRejected ? cleanTax.toUpperCase() : null;
    const cleanEmail = input.email?.trim().toLowerCase() || null;
    const cleanPhone = input.phone?.replace(/[^\d+]/g, '') || null;
    const cleanName = input.legalName?.trim() || null;

    return this.database.withTenant(ws, async (tx) => {
      if (verifiedTax) {
        const byTax = await q<CustomerRow>(
          tx,
          sql`SELECT id, workspace_id, customer_type, legal_name, trading_name, contact_name, email, phone,
                     billing_address, shipping_address, service_address, state_name, state_code, country,
                     tax_id, tax_id_verified, eligible_price_scope, contract_ref, is_reusable, created_at, updated_at
              FROM customers
              WHERE workspace_id = ${ws} AND archived_at IS NULL AND upper(tax_id) = ${verifiedTax}
              LIMIT 5`,
        );
        if (byTax.length === 1) {
          return {
            matchStatus: 'exact',
            matchedBy: 'tax_id',
            customer: this.toView(byTax[0]),
            candidates: [],
            taxIdPlaceholderRejected,
          };
        }
        if (byTax.length > 1) {
          return {
            matchStatus: 'ambiguous',
            matchedBy: 'tax_id',
            customer: null,
            candidates: byTax.map((r) => this.toView(r)),
            taxIdPlaceholderRejected,
          };
        }
      }

      if (cleanEmail) {
        const byEmail = await q<CustomerRow>(
          tx,
          sql`SELECT id, workspace_id, customer_type, legal_name, trading_name, contact_name, email, phone,
                     billing_address, shipping_address, service_address, state_name, state_code, country,
                     tax_id, tax_id_verified, eligible_price_scope, contract_ref, is_reusable, created_at, updated_at
              FROM customers
              WHERE workspace_id = ${ws} AND archived_at IS NULL AND lower(email) = ${cleanEmail}
              LIMIT 5`,
        );
        if (byEmail.length === 1) {
          return {
            matchStatus: 'exact',
            matchedBy: 'email',
            customer: this.toView(byEmail[0]),
            candidates: [],
            taxIdPlaceholderRejected,
          };
        }
        if (byEmail.length > 1) {
          return {
            matchStatus: 'ambiguous',
            matchedBy: 'email',
            customer: null,
            candidates: byEmail.map((r) => this.toView(r)),
            taxIdPlaceholderRejected,
          };
        }
      }

      if (cleanPhone && cleanPhone.length >= 7) {
        const byPhone = await q<CustomerRow>(
          tx,
          sql`SELECT id, workspace_id, customer_type, legal_name, trading_name, contact_name, email, phone,
                     billing_address, shipping_address, service_address, state_name, state_code, country,
                     tax_id, tax_id_verified, eligible_price_scope, contract_ref, is_reusable, created_at, updated_at
              FROM customers
              WHERE workspace_id = ${ws} AND archived_at IS NULL AND regexp_replace(COALESCE(phone,''), '[^0-9+]', '', 'g') = ${cleanPhone}
              LIMIT 5`,
        );
        if (byPhone.length === 1) {
          return {
            matchStatus: 'exact',
            matchedBy: 'phone',
            customer: this.toView(byPhone[0]),
            candidates: [],
            taxIdPlaceholderRejected,
          };
        }
      }

      if (cleanName) {
        const byName = await q<CustomerRow>(
          tx,
          sql`SELECT id, workspace_id, customer_type, legal_name, trading_name, contact_name, email, phone,
                     billing_address, shipping_address, service_address, state_name, state_code, country,
                     tax_id, tax_id_verified, eligible_price_scope, contract_ref, is_reusable, created_at, updated_at
              FROM customers
              WHERE workspace_id = ${ws} AND archived_at IS NULL AND is_reusable = true
                AND (lower(legal_name) = ${cleanName.toLowerCase()} OR legal_name ILIKE ${`%${cleanName}%`})
              ORDER BY (lower(legal_name) = ${cleanName.toLowerCase()}) DESC, updated_at DESC
              LIMIT 5`,
        );
        if (byName.length > 0) {
          // Never auto-merge ambiguous name matches; even a single fuzzy name match is surfaced for confirmation unless exact!
          const exactSingle = byName.length === 1 && byName[0].legal_name.toLowerCase() === cleanName.toLowerCase();
          return {
            matchStatus: exactSingle ? 'exact' : 'ambiguous',
            matchedBy: 'legal_name',
            customer: exactSingle ? this.toView(byName[0]) : null,
            candidates: byName.map((r) => this.toView(r)),
            taxIdPlaceholderRejected,
          };
        }
      }

      return {
        matchStatus: 'not_found',
        matchedBy: null,
        customer: null,
        candidates: [],
        taxIdPlaceholderRejected,
      };
    });
  }

  /**
   * Authoritative server-side buyer price scope check (Phase 5):
   * Restricted scopes (e.g. partner_dealer, contract_*, or dual-tier dealer_net)
   * are ONLY granted when bound to a verified workspace customer record.
   */
  async resolveProvenBuyerScope(ws: string, customerId: string | null | undefined): Promise<string | null> {
    if (!customerId) return null;
    const customer = await this.getById(ws, customerId);
    return customer?.eligiblePriceScope ?? null;
  }
}

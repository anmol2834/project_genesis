"use client";

import { useQuery } from "@tanstack/react-query";
import type { Audience } from "@/lib/conversations/api";
import {
  getQuoteReview,
  getStockSnapshot,
  getWorkspaceTaxSettings,
  listQuotationLibrary,
  listQuoteApprovals,
  listQuoteDrafts,
  listQuoteReviews,
  listRfqLibrary,
  type QuotationLibraryFilterParams,
  type RfqLibraryFilterParams,
} from "./api";

export function commercialQueryKeys(userId: string, workspaceId: string) {
  const root = ["u", userId, "workspace", workspaceId, "commercial"] as const;
  return {
    root,
    taxSettings: () => [...root, "tax-settings"] as const,
    stock: (entityId: string, location: string) => [...root, "stock", entityId, location] as const,
    reviews: (audience: Audience) => [...root, "reviews", audience] as const,
    review: (reviewId: string, audience: Audience) => [...root, "review", reviewId, audience] as const,
    drafts: (audience: Audience) => [...root, "drafts", audience] as const,
    approvals: (status?: string) => [...root, "approvals", status ?? "all"] as const,
    rfqLibrary: (params: RfqLibraryFilterParams) =>
      [...root, "rfq-library", params] as const,
    quotationLibrary: (params: QuotationLibraryFilterParams) =>
      [...root, "quotation-library", params] as const,
  };
}

export function useWorkspaceTaxSettings(userId: string, workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: commercialQueryKeys(userId, workspaceId).taxSettings(),
    queryFn: () => getWorkspaceTaxSettings(workspaceId),
    enabled: Boolean(userId && workspaceId && enabled),
    staleTime: 30_000,
  });
}

export function useStockSnapshot(
  userId: string,
  workspaceId: string,
  entityId: string | null,
  params?: { location?: string; requestedQuantity?: string | null; projection?: Audience },
) {
  return useQuery({
    queryKey: commercialQueryKeys(userId, workspaceId).stock(entityId ?? "none", params?.location ?? "default"),
    queryFn: () => getStockSnapshot(workspaceId, entityId!, params),
    enabled: Boolean(userId && workspaceId && entityId),
  });
}

export function useQuoteReviews(userId: string, workspaceId: string, audience: Audience, enabled = true) {
  return useQuery({
    queryKey: commercialQueryKeys(userId, workspaceId).reviews(audience),
    queryFn: () => listQuoteReviews(workspaceId, audience),
    enabled: Boolean(userId && workspaceId && enabled),
  });
}

export function useQuoteReview(
  userId: string,
  workspaceId: string,
  reviewId: string | null,
  audience: Audience,
) {
  return useQuery({
    queryKey: commercialQueryKeys(userId, workspaceId).review(reviewId ?? "none", audience),
    queryFn: () => getQuoteReview(workspaceId, reviewId!, audience),
    enabled: Boolean(userId && workspaceId && reviewId),
  });
}

export function useQuoteDrafts(userId: string, workspaceId: string, audience: Audience, enabled = true) {
  return useQuery({
    queryKey: commercialQueryKeys(userId, workspaceId).drafts(audience),
    queryFn: () => listQuoteDrafts(workspaceId, audience),
    enabled: Boolean(userId && workspaceId && enabled),
  });
}

export function useQuoteApprovals(userId: string, workspaceId: string, status?: string, enabled = true) {
  return useQuery({
    queryKey: commercialQueryKeys(userId, workspaceId).approvals(status),
    queryFn: () => listQuoteApprovals(workspaceId, status),
    enabled: Boolean(userId && workspaceId && enabled),
  });
}

export function useRfqLibrary(
  userId: string,
  workspaceId: string,
  params: RfqLibraryFilterParams,
  enabled = true,
) {
  return useQuery({
    queryKey: commercialQueryKeys(userId, workspaceId).rfqLibrary(params),
    queryFn: () => listRfqLibrary(workspaceId, params),
    enabled: Boolean(userId && workspaceId && enabled),
    placeholderData: (prev) => prev,
  });
}

export function useQuotationLibrary(
  userId: string,
  workspaceId: string,
  params: QuotationLibraryFilterParams,
  enabled = true,
) {
  return useQuery({
    queryKey: commercialQueryKeys(userId, workspaceId).quotationLibrary(params),
    queryFn: () => listQuotationLibrary(workspaceId, params),
    enabled: Boolean(userId && workspaceId && enabled),
    placeholderData: (prev) => prev,
  });
}

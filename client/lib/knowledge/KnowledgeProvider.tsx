"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useWorkspaceAccess } from "@/components/workspace/WorkspaceAccessContext";
import type { KnowledgeDataProvider, KnowledgeScope } from "./adapter";
import { createKnowledgeApiAdapter } from "./api-adapter";

export interface KnowledgePermissions {
  canView: boolean;
  canManage: boolean;
  canEditDrafts: boolean;
  canPublishAndApprove: boolean;
  canViewInternalOnly: boolean;
}

export interface KnowledgeContextValue {
  scope: KnowledgeScope;
  provider: KnowledgeDataProvider;
  permissions: KnowledgePermissions;
}

const KnowledgeContext = React.createContext<KnowledgeContextValue | null>(null);

export function useKnowledgeContext(): KnowledgeContextValue {
  const ctx = React.useContext(KnowledgeContext);
  if (!ctx) {
    throw new Error("useKnowledgeContext must be used inside KnowledgeProvider");
  }
  return ctx;
}

export function KnowledgeProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const access = useWorkspaceAccess();
  const queryClient = useQueryClient();

  // Server-backed: published knowledge survives refreshes and is shared with teammates.
  const provider = React.useMemo(() => createKnowledgeApiAdapter(), []);

  const scope = React.useMemo<KnowledgeScope>(
    () => ({
      userId: access.user.id,
      workspaceId: access.workspace.id,
      workspaceSlug: access.workspace.slug,
      companyName: access.workspace.name,
      businessType: access.workspace.businessType ?? null,
      capabilities: access.capabilities,
    }),
    [
      access.user.id,
      access.workspace.id,
      access.workspace.slug,
      access.workspace.name,
      access.workspace.businessType,
      access.capabilities,
    ]
  );

  // Business type decides the catalog shape: refresh derived knowledge views.
  const firstBusinessType = React.useRef(scope.businessType);
  React.useEffect(() => {
    if (firstBusinessType.current === scope.businessType) return;
    firstBusinessType.current = scope.businessType;
    void queryClient.invalidateQueries({
      queryKey: ["u", scope.userId, "workspace", scope.workspaceId, "knowledge"],
    });
  }, [queryClient, scope.businessType, scope.userId, scope.workspaceId]);

  React.useEffect(() => {
    return () => {
      void queryClient.cancelQueries({
        queryKey: ["u", scope.userId, "workspace", scope.workspaceId, "knowledge"],
      });
    };
  }, [queryClient, scope.userId, scope.workspaceId]);

  // Mirrors the server's capability checks; the server enforces them regardless.
  const permissions = React.useMemo<KnowledgePermissions>(() => {
    const caps = access.capabilities as readonly string[];
    return {
      canView: caps.includes("knowledge.read"),
      canManage: caps.includes("knowledge.manage"),
      canEditDrafts: caps.includes("knowledge.import"),
      canPublishAndApprove: caps.includes("knowledge.publish"),
      canViewInternalOnly: caps.includes("knowledge.publish"),
    };
  }, [access.capabilities]);

  const value = React.useMemo<KnowledgeContextValue>(
    () => ({
      scope,
      provider,
      permissions,
    }),
    [scope, provider, permissions]
  );

  return (
    <KnowledgeContext.Provider value={value}>
      {children}
    </KnowledgeContext.Provider>
  );
}

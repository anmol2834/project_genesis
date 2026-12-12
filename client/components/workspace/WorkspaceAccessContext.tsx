"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  updateWorkspace,
  type BusinessType,
  type WorkspaceCapability,
  type WorkspaceContext,
} from "@/lib/api/client";
import { businessProfile, type BusinessTypeProfile } from "@/lib/business-type";

const WorkspaceAccessReactContext = React.createContext<WorkspaceContext | null>(null);

interface BusinessTypeControl {
  businessType: BusinessType | null;
  profile: BusinessTypeProfile;
  /** Owners and admins (workspace.update) may change it. */
  canChange: boolean;
  isSaving: boolean;
  change: (next: BusinessType) => Promise<void>;
}

const BusinessTypeReactContext = React.createContext<BusinessTypeControl | null>(null);

/**
 * Server-verified workspace, membership, capabilities and user for this page.
 * The business type can be changed in place: the new value is shown at once,
 * saved through the API (which re-checks the role), and the server context is
 * then refreshed so every consumer reads the stored value again.
 */
export function WorkspaceAccessProvider({
  value,
  children,
}: {
  value: WorkspaceContext;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [override, setOverride] = React.useState<{ base: BusinessType | null; value: BusinessType } | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const serverType = value.workspace.businessType ?? null;
  // An override only applies while the server value it was made against is current.
  const businessType = override && override.base === serverType ? override.value : serverType;

  const merged = React.useMemo<WorkspaceContext>(
    () =>
      businessType === serverType ? value : { ...value, workspace: { ...value.workspace, businessType } },
    [value, businessType, serverType],
  );

  const workspaceId = value.workspace.id;
  const canChange = value.capabilities.includes("workspace.update");
  const change = React.useCallback(
    async (next: BusinessType) => {
      if (!canChange) throw new Error("Only owners and admins can change the business type.");
      setOverride({ base: serverType, value: next });
      setIsSaving(true);
      try {
        await updateWorkspace(workspaceId, { businessType: next });
        router.refresh();
      } catch (error) {
        setOverride(null);
        throw error;
      } finally {
        setIsSaving(false);
      }
    },
    [canChange, router, serverType, workspaceId],
  );

  const control = React.useMemo<BusinessTypeControl>(
    () => ({ businessType, profile: businessProfile(businessType), canChange, isSaving, change }),
    [businessType, canChange, isSaving, change],
  );

  return (
    <WorkspaceAccessReactContext.Provider value={merged}>
      <BusinessTypeReactContext.Provider value={control}>{children}</BusinessTypeReactContext.Provider>
    </WorkspaceAccessReactContext.Provider>
  );
}

export function useWorkspaceAccess(): WorkspaceContext {
  const value = React.useContext(WorkspaceAccessReactContext);
  if (!value) {
    throw new Error("useWorkspaceAccess must be used inside WorkspaceAccessProvider");
  }
  return value;
}

export function useCan(capability: WorkspaceCapability): boolean {
  return useWorkspaceAccess().capabilities.includes(capability);
}

/** The workspace's business type, its display profile and (for admins) a setter. */
export function useBusinessType(): BusinessTypeControl {
  const value = React.useContext(BusinessTypeReactContext);
  if (!value) {
    throw new Error("useBusinessType must be used inside WorkspaceAccessProvider");
  }
  return value;
}

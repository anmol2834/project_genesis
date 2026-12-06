"use client";

import * as React from "react";
import type { WorkspaceCapability, WorkspaceContext } from "@/lib/api/client";

const WorkspaceAccessReactContext = React.createContext<WorkspaceContext | null>(null);

/** Server-verified workspace, membership, capabilities and user for this page. */
export function WorkspaceAccessProvider({
  value,
  children,
}: {
  value: WorkspaceContext;
  children: React.ReactNode;
}) {
  return (
    <WorkspaceAccessReactContext.Provider value={value}>{children}</WorkspaceAccessReactContext.Provider>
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

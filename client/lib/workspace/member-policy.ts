import type { MemberView, WorkspaceRole } from "@/lib/api/client";

export interface MemberActions {
  changeRole: boolean;
  transfer: boolean;
  remove: boolean;
  leave: boolean;
}

/**
 * Mirrors the server's member policy (server/src/modules/workspaces/capabilities.ts)
 * so people only see actions they can take: owners change roles, transfer
 * ownership and remove anyone; admins remove members; everyone may leave.
 * The server re-checks every action and keeps at least one owner, so this is
 * guidance for the UI, never the guard.
 */
export function memberActions(actor: WorkspaceRole, target: Pick<MemberView, "role" | "isYou">): MemberActions {
  if (target.isYou) return { changeRole: false, transfer: false, remove: false, leave: true };
  return {
    changeRole: actor === "owner" && target.role !== "owner",
    transfer: actor === "owner" && target.role !== "owner",
    remove: actor === "owner" || (actor === "admin" && target.role === "member"),
    leave: false,
  };
}

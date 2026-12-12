"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Crown, LogOut, UserMinus } from "lucide-react";
import {
  changeMemberRole,
  removeMember,
  transferOwnership,
  type MemberView,
  type WorkspaceRole,
} from "@/lib/api/client";
import { describeApiError } from "@/lib/api/errors";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import { memberActions } from "@/lib/workspace/member-policy";
import { useWorkspaceAccess } from "./WorkspaceAccessContext";
import styles from "./WorkspaceDashboard.module.scss";

type Pending =
  | { kind: "remove"; member: MemberView }
  | { kind: "leave"; member: MemberView }
  | { kind: "transfer"; member: MemberView };

const roleLabel = (role: WorkspaceRole) => role.charAt(0).toUpperCase() + role.slice(1);

export function TeamMemberList({
  members,
  isLoading,
  isError,
  onToast,
}: {
  members: MemberView[];
  isLoading: boolean;
  isError: boolean;
  onToast: (message: string) => void;
}) {
  const access = useWorkspaceAccess();
  const router = useRouter();
  const queryClient = useQueryClient();
  const workspaceId = access.workspace.id;
  const userId = access.user.id;
  const actorRole = access.membership.role;
  const membersKey = workspaceQueryKeys.members(userId, workspaceId);
  const [pending, setPending] = React.useState<Pending | null>(null);

  const afterChange = (next?: MemberView[]) => {
    if (next) queryClient.setQueryData(membersKey, next);
    else void queryClient.invalidateQueries({ queryKey: membersKey });
    void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.auditEvents(userId, workspaceId) });
  };

  const roleMutation = useMutation({
    mutationFn: (input: { member: MemberView; role: WorkspaceRole }) =>
      changeMemberRole(workspaceId, input.member.userId, input.role),
    onSuccess: (next, input) => {
      afterChange(next);
      onToast(`${input.member.displayName || input.member.email || "Member"} is now ${roleLabel(input.role).toLowerCase()}`);
    },
    onError: (error) => {
      afterChange();
      onToast(describeApiError(error, "Could not change the role"));
    },
  });

  const removeMutation = useMutation({
    mutationFn: (member: MemberView) => removeMember(workspaceId, member.userId),
    onSuccess: (result, member) => {
      setPending(null);
      if (result.left) {
        // This workspace is no longer ours: drop every cached read of it before leaving.
        queryClient.removeQueries({ queryKey: workspaceQueryKeys.scope(userId, workspaceId) });
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.myWorkspaces(userId) });
        router.replace("/app");
        return;
      }
      afterChange();
      onToast(`${member.displayName || member.email || "Member"} was removed`);
    },
    onError: (error) => {
      setPending(null);
      afterChange();
      onToast(describeApiError(error, "Could not remove this member"));
    },
  });

  const transferMutation = useMutation({
    mutationFn: (member: MemberView) => transferOwnership(workspaceId, member.userId),
    onSuccess: (next, member) => {
      setPending(null);
      afterChange(next);
      onToast(`${member.displayName || member.email || "Member"} now owns this workspace. You are an admin.`);
      // Our own capabilities changed: re-read the server-verified context.
      router.refresh();
    },
    onError: (error) => {
      setPending(null);
      onToast(describeApiError(error, "Could not transfer ownership"));
    },
  });

  const busy = roleMutation.isPending || removeMutation.isPending || transferMutation.isPending;

  const confirm = () => {
    if (!pending) return;
    if (pending.kind === "transfer") transferMutation.mutate(pending.member);
    else removeMutation.mutate(pending.member);
  };

  const confirmText = (p: Pending) => {
    const name = p.member.displayName || p.member.email || "this member";
    if (p.kind === "leave") return "Leave this workspace? You'll need a new invitation to come back.";
    if (p.kind === "transfer") return `Make ${name} the owner? You'll become an admin and can't undo this yourself.`;
    return `Remove ${name}? They lose access immediately.`;
  };

  return (
    <div
      style={{
        borderTop: "1px solid var(--border-subtle)",
        paddingTop: "10px",
        display: "flex",
        flexDirection: "column",
        gap: "6px",
      }}
    >
      <span className={styles.messageMetaTime}>
        {isLoading ? "Loading members…" : isError ? "Could not load members" : `Current workspace members (${members.length})`}
      </span>
      {members.map((m) => {
        const can = memberActions(actorRole, m);
        const isPending = pending?.member.userId === m.userId;
        return (
          <div
            key={m.userId}
            style={{
              padding: "6px 10px",
              borderRadius: "10px",
              background: "var(--surface-sheet-muted)",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
            }}
          >
            <div className={styles.subViewHeaderRow}>
              <div style={{ minWidth: 0 }}>
                <div className={styles.subViewTitle} style={{ fontSize: "0.78rem" }}>
                  {m.displayName || m.email || "Member"}
                  {m.isYou ? " (you)" : ""}
                </div>
                <div className={styles.messageMetaTime}>{m.email}</div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
                {can.changeRole ? (
                  <select
                    value={m.role}
                    disabled={busy}
                    aria-label={`Role for ${m.displayName || m.email || "member"}`}
                    onChange={(e) => roleMutation.mutate({ member: m, role: e.target.value as WorkspaceRole })}
                    className={styles.statusPillApproved}
                    style={{ cursor: "pointer", border: "none", appearance: "auto" }}
                  >
                    <option value="admin">Admin</option>
                    <option value="member">Member</option>
                  </select>
                ) : (
                  <span className={styles.statusPillApproved}>{roleLabel(m.role)}</span>
                )}
                {can.transfer ? (
                  <button
                    type="button"
                    className={styles.iconGhostBtn}
                    disabled={busy}
                    onClick={() => setPending({ kind: "transfer", member: m })}
                    aria-label={`Make ${m.displayName || m.email || "member"} the owner`}
                    title="Transfer ownership"
                  >
                    <Crown size={14} aria-hidden="true" />
                  </button>
                ) : null}
                {can.remove ? (
                  <button
                    type="button"
                    className={styles.iconGhostBtn}
                    disabled={busy}
                    onClick={() => setPending({ kind: "remove", member: m })}
                    aria-label={`Remove ${m.displayName || m.email || "member"}`}
                    title="Remove from workspace"
                  >
                    <UserMinus size={14} aria-hidden="true" />
                  </button>
                ) : null}
                {can.leave ? (
                  <button
                    type="button"
                    className={styles.iconGhostBtn}
                    disabled={busy}
                    onClick={() => setPending({ kind: "leave", member: m })}
                    aria-label="Leave this workspace"
                    title="Leave workspace"
                  >
                    <LogOut size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </div>
            {isPending && pending ? (
              <div role="alertdialog" aria-label="Confirm" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
                <span className={styles.messageMetaTime} style={{ flex: "1 1 180px" }}>
                  {confirmText(pending)}
                </span>
                <button
                  type="button"
                  onClick={confirm}
                  disabled={busy}
                  className={styles.statusPillPending}
                  style={{ cursor: "pointer", border: "none" }}
                >
                  {busy ? "Working…" : pending.kind === "leave" ? "Leave" : pending.kind === "transfer" ? "Transfer" : "Remove"}
                </button>
                <button
                  type="button"
                  onClick={() => setPending(null)}
                  disabled={busy}
                  className={styles.messageMetaTime}
                  style={{ cursor: "pointer", background: "none", border: "none", textDecoration: "underline" }}
                >
                  Cancel
                </button>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

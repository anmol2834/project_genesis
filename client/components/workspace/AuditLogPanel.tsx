"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchAuditEvents, fetchWorkspaceMembers, type AuditEventView } from "@/lib/api/client";
import { describeApiError } from "@/lib/api/errors";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";

const ACTIONS: Record<string, string> = {
  "workspace.created": "created the workspace",
  "workspace.updated": "updated workspace settings",
  "invitation.created": "invited someone",
  "invitation.revoked": "revoked an invitation",
  "invitation.accepted": "accepted an invitation",
  "member.role_changed": "changed a member's role",
  "member.removed": "removed a member",
  "member.left": "left the workspace",
  "ownership.transferred": "transferred ownership",
  "knowledge.upload.granted": "started an upload",
  "knowledge.source_version.created": "added a file version",
  "knowledge.mapping.changed": "changed a column mapping",
  "knowledge.issue.resolved": "resolved an import issue",
  "knowledge.manual.submitted": "added a knowledge entry",
  "knowledge.published": "published knowledge",
  "knowledge.source.deleted": "deleted a knowledge source",
  "knowledge.reindex": "repaired the search index",
};

/** Only a few known, non-sensitive metadata keys are shown; never the raw object. */
function detail(event: AuditEventView): string | null {
  const m = event.metadata ?? {};
  const str = (k: string) => (typeof m[k] === "string" ? (m[k] as string) : null);
  if (event.action === "member.role_changed" && str("from") && str("to")) return `${str("from")} → ${str("to")}`;
  if (event.action.startsWith("invitation.") && str("role")) return `as ${str("role")}`;
  if (event.action === "knowledge.reindex" && typeof m.sources === "number") return `${m.sources} source(s)`;
  return null;
}

/** The workspace's recent activity (owners and admins: `audit.read`). */
export function AuditLogPanel() {
  const access = useWorkspaceAccess();
  const canRead = useCan("audit.read");
  const canReadMembers = useCan("members.read");
  const workspaceId = access.workspace.id;
  const userId = access.user.id;

  const events = useQuery({
    queryKey: workspaceQueryKeys.auditEvents(userId, workspaceId),
    queryFn: () => fetchAuditEvents(workspaceId),
    enabled: canRead,
    staleTime: 15_000,
  });
  const members = useQuery({
    queryKey: workspaceQueryKeys.members(userId, workspaceId),
    queryFn: () => fetchWorkspaceMembers(workspaceId),
    enabled: canRead && canReadMembers,
  });

  const names = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members.data ?? []) map.set(m.userId, m.isYou ? "You" : m.displayName || m.email || "A member");
    return map;
  }, [members.data]);

  if (!canRead) return null;

  return (
    <section className="rounded-lg border p-4" aria-label="Activity log">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-medium">Activity Log</h2>
        <button
          type="button"
          onClick={() => void events.refetch()}
          disabled={events.isFetching}
          className="rounded-md border px-3 py-1 text-xs disabled:opacity-50"
        >
          {events.isFetching ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">The latest 100 changes in this workspace. Only owners and admins see this.</p>
      {events.isLoading ? (
        <p className="mt-3 text-xs text-muted-foreground">Loading activity…</p>
      ) : events.isError ? (
        <p role="alert" className="mt-3 text-xs text-destructive">
          {describeApiError(events.error, "Could not load activity")}
        </p>
      ) : (events.data ?? []).length === 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">No activity yet.</p>
      ) : (
        <ul className="mt-3 divide-y text-xs">
          {(events.data ?? []).map((e) => {
            const who = e.actorUserId ? names.get(e.actorUserId) ?? "A former member" : "System";
            const what = ACTIONS[e.action] ?? e.action;
            const extra = detail(e);
            const target = e.targetType === "user" && e.targetId ? names.get(e.targetId) : null;
            return (
              <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <span>
                  <span className="font-medium">{who}</span> {what}
                  {target ? <> · {target}</> : null}
                  {extra ? <span className="text-muted-foreground"> ({extra})</span> : null}
                </span>
                <time dateTime={e.createdAt} className="text-muted-foreground">
                  {new Date(e.createdAt).toLocaleString()}
                </time>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

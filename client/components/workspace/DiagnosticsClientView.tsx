"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ApiClientError,
  buildDiagnosticJobEventsUrl,
  enqueueDiagnosticJob,
  fetchDiagnosticJobStatus,
  fetchHealthStatus,
  fetchSessionStatus,
  type DiagnosticJobResponse,
} from "@/lib/api/client";
import {
  RESOURCE_STALE_TIMES,
  workspaceQueryKeys,
} from "@/lib/query/query-client";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import { AuditLogPanel } from "./AuditLogPanel";

interface StreamedDiagnosticEvent {
  receivedAt: string;
  data: string;
}

export function DiagnosticsClientView() {
  // Workspace ID and permissions come from the server-verified context, never from input.
  const access = useWorkspaceAccess();
  const slug = access.workspace.slug;
  const workspaceId = access.workspace.id;
  const userId = access.user.id;
  const canRun = useCan("diagnostics.run");
  const queryClient = useQueryClient();

  const [label, setLabel] = React.useState("ui-proxy-sse-diagnostic");
  const [activeJobId, setActiveJobId] = React.useState<string | null>(null);
  const [streamEvents, setStreamEvents] = React.useState<
    StreamedDiagnosticEvent[]
  >([]);
  const [streamState, setStreamState] = React.useState<
    "idle" | "connecting" | "open" | "closed" | "error"
  >("idle");

  const healthQuery = useQuery({
    queryKey: workspaceQueryKeys.health(),
    queryFn: fetchHealthStatus,
    staleTime: RESOURCE_STALE_TIMES.health,
  });

  const sessionQuery = useQuery({
    queryKey: workspaceQueryKeys.session(),
    queryFn: fetchSessionStatus,
    staleTime: RESOURCE_STALE_TIMES.session,
  });

  const isWorkspaceUuid = Boolean(workspaceId);

  const jobStatusQuery = useQuery({
    queryKey: workspaceQueryKeys.diagnosticJob(
      userId,
      workspaceId,
      activeJobId ?? "none",
    ),
    queryFn: () => fetchDiagnosticJobStatus(workspaceId, activeJobId!),
    enabled: Boolean(activeJobId && isWorkspaceUuid),
    staleTime: RESOURCE_STALE_TIMES.diagnosticJob,
  });

  const enqueueMutation = useMutation<
    DiagnosticJobResponse,
    Error,
    { idempotencyKey: string; label: string }
  >({
    mutationFn: (payload) => enqueueDiagnosticJob(workspaceId, payload),
    onSuccess: (created) => {
      setActiveJobId(created.id);
      setStreamEvents([]);
      setStreamState("connecting");
      queryClient.setQueryData(
        workspaceQueryKeys.diagnosticJob(userId, created.workspaceId, created.id),
        created,
      );
    },
  });

  React.useEffect(() => {
    if (!activeJobId || !isWorkspaceUuid) {
      return;
    }

    const url = buildDiagnosticJobEventsUrl(workspaceId, activeJobId);
    const source = new EventSource(url, { withCredentials: true });
    let closedCleanly = false;

    const handleSseMessage = (event: MessageEvent<string>) => {
      setStreamEvents((prev) => [
        ...prev,
        {
          receivedAt: new Date().toISOString(),
          data: event.data,
        },
      ]);

      try {
        const parsed = JSON.parse(event.data) as { status?: string };
        if (parsed.status === "completed" || parsed.status === "failed") {
          closedCleanly = true;
          void queryClient.invalidateQueries({
            queryKey: workspaceQueryKeys.diagnosticJob(userId, workspaceId, activeJobId),
          });
          setStreamState("closed");
          source.close();
        }
      } catch {
        // Ignore non-JSON heartbeat payloads
      }
    };

    source.onopen = () => {
      if (!closedCleanly) {
        setStreamState("open");
      }
    };

    source.onmessage = handleSseMessage;
    // The server re-checks membership while streaming and ends the stream on revocation.
    source.addEventListener("access_revoked", () => {
      closedCleanly = true;
      setStreamState("closed");
      source.close();
      // Full reload on purpose: drops every in-memory cache from the previous identity/access.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/app");
    });
    for (const eventName of ["queued", "running", "completed", "failed"]) {
      source.addEventListener(eventName, handleSseMessage as EventListener);
    }

    source.onerror = () => {
      if (closedCleanly) {
        return;
      }
      setStreamState("error");
      source.close();
    };

    return () => {
      source.close();
    };
  }, [activeJobId, isWorkspaceUuid, queryClient, userId, workspaceId]);

  const handleTrigger = (event: React.FormEvent) => {
    event.preventDefault();
    if (!isWorkspaceUuid || !canRun) return;

    enqueueMutation.mutate({
      idempotencyKey: `diag-${crypto.randomUUID()}`,
      label: label.trim() || "ui-proxy-sse-diagnostic",
    });
  };

  const enqueueErrorText = enqueueMutation.error
    ? enqueueMutation.error instanceof ApiClientError
      ? `HTTP ${enqueueMutation.error.status}: ${enqueueMutation.error.message}`
      : enqueueMutation.error.message
    : null;

  return (
    <main className="mx-auto flex h-full w-full flex-1 min-w-0 max-w-4xl flex-col gap-6 overflow-y-auto px-6 py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">
            Workspace Diagnostics · {slug}
          </p>
          <h1 className="text-2xl font-semibold">
            Foundation Connectivity &amp; SSE Diagnostic
          </h1>
        </div>
        <Link
          href={`/w/${encodeURIComponent(slug)}`}
          className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent"
        >
          Back to Workspace
        </Link>
      </header>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-lg border p-4">
          <h2 className="text-sm font-medium">API Proxy Liveness (/health)</h2>
          <p className="mt-2 text-xs text-muted-foreground">
            {healthQuery.isLoading
              ? "Checking Fastify backend..."
              : healthQuery.isError
                ? `Unavailable: ${healthQuery.error.message}`
                : `Status: ${healthQuery.data?.status ?? "unknown"} (${healthQuery.data?.adapter ?? "unknown"})`}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Freshness window: {RESOURCE_STALE_TIMES.health / 1000}s (dataUpdatedAt:{" "}
            {healthQuery.dataUpdatedAt || 0})
          </p>
        </div>

        <div className="rounded-lg border p-4">
          <h2 className="text-sm font-medium">
            Auth Session (/api/v1/auth/session)
          </h2>
          <p className="mt-2 text-xs text-muted-foreground">
            {sessionQuery.isLoading
              ? "Inspecting server session..."
              : sessionQuery.isError
                ? `Error: ${sessionQuery.error.message}`
                : `Authenticated: ${String(sessionQuery.data?.authenticated ?? false)} · OIDC Enabled: ${String(sessionQuery.data?.oidcEnabled ?? false)}`}
          </p>
          {sessionQuery.data?.user && (
            <p className="mt-1 text-xs text-muted-foreground">
              Signed in as: {sessionQuery.data.user.email ?? sessionQuery.data.user.id} · Role:{" "}
              {access.membership.role}
            </p>
          )}
        </div>
      </section>

      <section className="rounded-lg border p-4">
        <h2 className="text-base font-medium">
          Enqueue Workspace Diagnostic Job &amp; Stream SSE
        </h2>
        <form onSubmit={handleTrigger} className="mt-4 flex flex-col gap-3">
          <p className="flex flex-col gap-1 text-xs">
            <span>Workspace</span>
            <span className="rounded-md border bg-muted/30 px-3 py-2 font-mono text-sm">
              {access.workspace.name} · {workspaceId}
            </span>
          </p>
          <label className="flex flex-col gap-1 text-xs">
            <span>Diagnostic Job Label</span>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="rounded-md border bg-background px-3 py-2 text-sm"
            />
          </label>
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={!isWorkspaceUuid || !canRun || enqueueMutation.isPending}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {enqueueMutation.isPending
                ? "Submitting..."
                : "Start Diagnostic Job"}
            </button>
            <span className="text-xs text-muted-foreground">
              SSE state: {streamState}
            </span>
          </div>
        </form>

        {enqueueErrorText && (
          <p
            role="alert"
            className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {enqueueErrorText}
          </p>
        )}

        {jobStatusQuery.data && (
          <div className="mt-4 rounded-md border bg-muted/30 p-3 text-xs">
            <p className="font-medium">Durable Job Status</p>
            <pre className="mt-1 overflow-x-auto">
              {JSON.stringify(jobStatusQuery.data, null, 2)}
            </pre>
          </div>
        )}

        {streamEvents.length > 0 && (
          <div className="mt-4 rounded-md border bg-muted/30 p-3 text-xs">
            <p className="font-medium">SSE Streamed Events</p>
            <ul className="mt-2 space-y-1 font-mono">
              {streamEvents.map((evt, index) => (
                <li key={`${evt.receivedAt}-${index}`}>
                  [{evt.receivedAt}] {evt.data}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <AuditLogPanel />
    </main>
  );
}

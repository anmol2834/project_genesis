"use client";

import * as React from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  UploadCloud,
  Wrench,
} from "lucide-react";
import { useKnowledgeContext } from "@/lib/knowledge/KnowledgeProvider";
import { useKnowledgeOverview } from "@/lib/knowledge/hooks";
import { useIndexStatus, useReconcileIndex, useReplayJob } from "@/lib/knowledge/operation-hooks";
import type { ReconcileResponse } from "@/lib/knowledge/operations";
import { describeApiError } from "@/lib/api/errors";
import { useWorkspaceShell } from "./WorkspaceShellContext";

const JOB_LABEL: Record<string, string> = {
  parse_import: "Reading file",
  index_generation: "Search indexing",
  reindex_workspace: "Workspace reindex",
};

function Stat({
  label,
  value,
  hint,
  icon,
  tone,
}: {
  label: string;
  value: number | string;
  hint?: string;
  icon: React.ReactNode;
  tone: string;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-border/80 bg-slate-50/75 px-3 py-2.5 dark:bg-slate-900/45">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
        <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${tone}`}>
          {icon}
        </span>
      </div>
      <p className="mt-1 text-lg font-semibold leading-tight tracking-tight tabular-nums text-foreground">{value}</p>
      {hint ? <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/**
 * Uploaded, published and search-ready are different facts; this panel shows
 * them separately, plus anything that needs an operator (failed or dead jobs),
 * with replay and index repair for owners and admins.
 */
export function KnowledgeHealthPanel() {
  const { permissions } = useKnowledgeContext();
  const { showToast } = useWorkspaceShell();
  const { data: overview } = useKnowledgeOverview();
  const status = useIndexStatus();
  const reconcile = useReconcileIndex();
  const replay = useReplayJob();
  const [report, setReport] = React.useState<ReconcileResponse | null>(null);
  const [confirmRepair, setConfirmRepair] = React.useState(false);

  const counts = overview?.counts;
  const attention = status.data?.attention ?? [];
  const building = (status.data?.generations ?? []).filter((g) => g.status === "building" || g.status === "ready");
  const failedGenerations = (status.data?.generations ?? []).filter((g) => g.status === "failed");
  const queued = (status.data?.jobs ?? [])
    .filter((j) => j.status === "queued" || j.status === "running")
    .reduce((n, j) => n + j.count, 0);
  const needsRepair = report?.sources.filter((s) => s.action !== "none") ?? [];
  const canOperate = permissions.canPublishAndApprove;

  if (!counts && !status.data) return null;

  const runCheck = () =>
    reconcile.mutate(
      { repair: false },
      {
        onSuccess: (data) => setReport(data),
        onError: (error) => showToast(describeApiError(error, "Could not check the search index")),
      },
    );

  const runRepair = () =>
    reconcile.mutate(
      { repair: true },
      {
        onSuccess: (data) => {
          setReport(data);
          setConfirmRepair(false);
          const rebuilt = data.sources.filter((s) => s.action.startsWith("rebuild")).length;
          showToast(rebuilt ? `Rebuilding search for ${rebuilt} source(s). Answers keep working meanwhile.` : "Search index is consistent. Nothing to repair.");
        },
        onError: (error) => showToast(describeApiError(error, "Could not repair the search index")),
      },
    );

  return (
    <section
      aria-label="Knowledge status"
      className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs"
    >
      <div className="flex flex-col gap-2.5 border-b border-border/75 bg-gradient-to-r from-indigo-500/[0.04] via-card to-card px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between dark:from-indigo-500/[0.08]">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 ring-1 ring-indigo-500/20 dark:bg-indigo-500/15 dark:text-indigo-400">
            <Activity className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold tracking-tight text-foreground">Knowledge Status</h2>
              {building.length > 0 || queued > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/10 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  Indexing
                </span>
              ) : attention.length > 0 || failedGenerations.length > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  Needs attention
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  Up to date
                </span>
              )}
            </div>
            <p className="text-[11px] leading-snug text-muted-foreground">
              Published answers (prices, stock, rates) work as soon as you publish. Free-text search follows once indexing finishes.
            </p>
          </div>
        </div>
        {canOperate ? (
          <button
            type="button"
            onClick={runCheck}
            disabled={reconcile.isPending}
            className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-indigo-400/60 hover:bg-muted/40 disabled:opacity-60"
          >
            {reconcile.isPending && !confirmRepair ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            )}
            Check index
          </button>
        ) : null}
      </div>

      <div className="space-y-3 p-3 sm:p-3.5">
        {counts ? (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <Stat
              label="Uploaded"
              value={counts.uploadedSources}
              hint="sources"
              icon={<UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />}
              tone="bg-sky-500/12 text-sky-600 dark:text-sky-400"
            />
            <Stat
              label="Published"
              value={counts.publishedSources}
              hint={`${counts.publishedRecords} records`}
              icon={<Database className="h-3.5 w-3.5" aria-hidden="true" />}
              tone="bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
            />
            <Stat
              label="Search-ready"
              value={counts.searchReadySources}
              hint={`${counts.searchReadyChunks} passages`}
              icon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
              tone="bg-violet-500/12 text-violet-600 dark:text-violet-400"
            />
            <Stat
              label="Indexing"
              value={counts.indexingSources}
              hint={queued ? `${queued} job(s) queued` : "nothing queued"}
              icon={
                queued > 0 ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                )
              }
              tone={
                queued > 0
                  ? "bg-indigo-500/12 text-indigo-600 dark:text-indigo-400"
                  : "bg-slate-500/12 text-slate-500 dark:text-slate-400"
              }
            />
          </div>
        ) : null}

        {building.length > 0 ? (
          <ul className="space-y-2" aria-label="Sources being indexed">
            {building.slice(0, 5).map((g) => {
              const pct = g.expectedChunks > 0 ? Math.min(100, Math.round((g.embeddedChunks / g.expectedChunks) * 100)) : 0;
              return (
                <li
                  key={`${g.sourceId}:${g.generation}`}
                  className="rounded-xl border border-border/80 bg-slate-50/75 px-3 py-2.5 text-[11px] text-foreground dark:bg-slate-900/45"
                >
                  <div className="flex items-center justify-between gap-2 font-medium">
                    <span className="truncate">{g.sourceName}</span>
                    <span className="tabular-nums text-indigo-600 dark:text-indigo-400">{pct}%</span>
                  </div>
                  <div
                    className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border"
                    role="progressbar"
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`Indexing ${g.sourceName}`}
                  >
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500 transition-[width]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}

        {attention.length > 0 ? (
          <div className="space-y-2">
            <h3 className="text-[11px] font-semibold tracking-wide text-amber-800 uppercase dark:text-amber-300">
              Needs attention ({attention.length})
            </h3>
            {attention.slice(0, 8).map((job) => (
              <div
                key={job.jobId}
                className="flex flex-col gap-2 rounded-xl border border-amber-300/60 bg-amber-50/70 p-3 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800/60 dark:bg-amber-950/25"
              >
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-foreground">
                    {JOB_LABEL[job.kind] ?? job.kind} · {job.sourceName ?? "Deleted source"}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {job.status === "dead" ? `Stopped after ${job.attempts} attempts` : "Failed"} ·{" "}
                    {new Date(job.failedAt).toLocaleString()}
                  </p>
                  {job.lastError ? (
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">{job.lastError}</p>
                  ) : null}
                </div>
                {canOperate ? (
                  <button
                    type="button"
                    onClick={() =>
                      replay.mutate(job.jobId, {
                        onSuccess: (r) => showToast(r.replayed ? "Job queued again." : "This job no longer needs a replay."),
                        onError: (error) => showToast(describeApiError(error, "Could not replay the job")),
                      })
                    }
                    disabled={replay.isPending && replay.variables === job.jobId}
                    className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg bg-amber-900 px-3 py-1 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-60 dark:bg-amber-400 dark:text-slate-950"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry
                  </button>
                ) : null}
              </div>
            ))}
            {!canOperate ? (
              <p className="text-[11px] text-muted-foreground">An owner or admin can retry these.</p>
            ) : null}
          </div>
        ) : null}

        {report ? (
          <div className="rounded-xl border border-border/80 bg-slate-50/75 p-3 dark:bg-slate-900/45">
            <p className="text-xs font-semibold text-foreground">
              {needsRepair.length === 0
                ? `Index check: all ${report.sources.length} published source(s) are consistent.`
                : `Index check: ${needsRepair.length} of ${report.sources.length} source(s) need attention.`}
            </p>
            {needsRepair.length > 0 ? (
              <ul className="mt-1.5 space-y-0.5 text-[11px] text-muted-foreground">
                {needsRepair.slice(0, 6).map((s) => (
                  <li key={s.sourceId}>
                    {[
                      s.missingVectors ? `${s.missingVectors} missing passages` : null,
                      s.staleManifest ? "out of date" : null,
                      s.failedGenerations ? "a failed build" : null,
                      s.pendingJobs ? "a build in progress" : null,
                    ]
                      .filter(Boolean)
                      .join(", ") || "inconsistent"}{" "}
                    → {s.action}
                  </li>
                ))}
              </ul>
            ) : null}
            {canOperate && needsRepair.some((s) => s.action === "repair needed") ? (
              confirmRepair ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-muted-foreground">
                    Rebuild search for these sources? Current answers keep working until the rebuild completes.
                  </span>
                  <button
                    type="button"
                    onClick={runRepair}
                    disabled={reconcile.isPending}
                    className="inline-flex min-h-[30px] items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
                  >
                    {reconcile.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                    Rebuild
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRepair(false)}
                    className="text-xs font-medium text-muted-foreground hover:underline"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmRepair(true)}
                  className="mt-2 inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:border-indigo-400/60"
                >
                  <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                  Repair index
                </button>
              )
            ) : null}
          </div>
        ) : null}

        {status.isError ? (
          <div className="rounded-xl border border-rose-300/60 bg-rose-50/70 px-3 py-2 text-[11px] font-medium text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
            {describeApiError(status.error, "Could not load index status")}
          </div>
        ) : null}
      </div>
    </section>
  );
}

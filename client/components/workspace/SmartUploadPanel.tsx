"use client";

import * as React from "react";
import { describeApiError } from "@/lib/api/errors";
import {
  CheckCircle2,
  Download,
  FileUp,
  FolderUp,
  Loader2,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { KnowledgeCategorySlug } from "./workspace-data";
import { useKnowledgeMutations, useUploadLimits } from "@/lib/knowledge/hooks";
import {
  acceptsFile,
  catalogTemplate,
  downloadTextFile,
  fileExtension,
  routeFile,
  SMART_UPLOAD_ACCEPT,
  uploadableCategories,
} from "@/lib/knowledge/smart-routing";
import { useBusinessType } from "./WorkspaceAccessContext";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { KnowledgeIngestionProgress } from "./KnowledgeIngestionProgress";
import { KNOWLEDGE_CATEGORIES } from "./workspace-data";

const MAX_FILES = 20;
/** Used only until the server's effective limit has loaded. */
const FALLBACK_MAX_BYTES = 10 * 1024 * 1024;

interface QueuedFile {
  id: string;
  file: File;
  categorySlug: KnowledgeCategorySlug | null;
  reason: string;
  confident: boolean;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Smart upload for the knowledge hub: drop files anywhere on the page (or
 * browse), ProxiPilot suggests the right category for each from its name,
 * format and the company's business type, and the user confirms in one click.
 * Spreadsheets that need column mapping open the mapping screen next.
 */
export function SmartUploadPanel({ canUpload }: { canUpload: boolean }) {
  const { rawSlug, showToast } = useWorkspaceShell();
  const { businessType, profile } = useBusinessType();
  const { stageFile } = useKnowledgeMutations();
  const limits = useUploadLimits();
  const maxBytes = limits.data?.maxBytes ?? FALLBACK_MAX_BYTES;
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [queue, setQueue] = React.useState<QueuedFile[]>([]);
  const [rejected, setRejected] = React.useState<string[]>([]);
  const [dragging, setDragging] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [activeIngestion, setActiveIngestion] = React.useState<{
    fileName: string;
    fileSizeBytes: number;
    categorySlug: KnowledgeCategorySlug;
    uploadPct: number;
    uploadedBytes: number;
    importId: string | null;
    sourceId: string | null;
    directComplete: boolean;
    uploadError: string | null;
  } | null>(null);
  const baseKnowledgePath = `/w/${encodeURIComponent(rawSlug)}/knowledge`;
  const categories = React.useMemo(() => uploadableCategories(), []);

  const addFiles = React.useCallback(
    (list: FileList | File[] | null) => {
      if (!list) return;
      const files = Array.from(list);
      const problems: string[] = [];
      setQueue((current) => {
        const next = [...current];
        for (const file of files) {
          if (next.length >= MAX_FILES) {
            problems.push(`Only ${MAX_FILES} files at a time: ${file.name} was skipped.`);
            continue;
          }
          if (file.size > maxBytes) {
            problems.push(`${file.name} is larger than ${formatBytes(maxBytes)}.`);
            continue;
          }
          if (!SMART_UPLOAD_ACCEPT.split(",").includes(fileExtension(file.name))) {
            problems.push(`${file.name}: ${fileExtension(file.name) || "files without an extension"} can't be added.`);
            continue;
          }
          if (next.some((q) => q.file.name === file.name && q.file.size === file.size)) continue;
          const route = routeFile(file.name, businessType);
          next.push({ id: `${file.name}-${file.size}-${file.lastModified}`, file, ...route });
        }
        return next;
      });
      setRejected(problems);
    },
    [businessType, maxBytes],
  );

  // Drop files anywhere on the page while the hub is open.
  React.useEffect(() => {
    if (!canUpload) return;
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth += 1;
      setDragging(true);
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      addFiles(e.dataTransfer?.files ?? null);
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [addFiles, canUpload]);

  const unsorted = queue.filter((q) => !q.categorySlug).length;

  const submitAll = async () => {
    if (queue.length === 0 || unsorted > 0 || busy) return;
    setBusy(true);
    let primaryResult: {
      fileName: string;
      fileSizeBytes: number;
      categorySlug: KnowledgeCategorySlug;
      importId: string | null;
      sourceId: string;
    } | null = null;
    let firstError: unknown = null;
    const added: string[] = [];
    const failed: QueuedFile[] = [];

    const first = queue[0];
    if (first?.categorySlug) {
      setActiveIngestion({
        fileName:
          queue.length > 1
            ? `${first.file.name} (+${queue.length - 1} more)`
            : first.file.name,
        fileSizeBytes: first.file.size,
        categorySlug: first.categorySlug,
        uploadPct: 2,
        uploadedBytes: 0,
        importId: null,
        sourceId: null,
        directComplete: false,
        uploadError: null,
      });
    }

    for (const [index, item] of queue.entries()) {
      try {
        const ext = fileExtension(item.file.name);
        if (!item.categorySlug) continue;
        const res = await stageFile.mutateAsync({
          categorySlug: item.categorySlug,
          fileName: item.file.name,
          fileSizeBytes: item.file.size,
          extension: ext,
          tags: [],
          visibility: "internal_only",
          file: item.file,
          onUploadProgress:
            index === 0
              ? ({ pct, loadedBytes }) => {
                  setActiveIngestion((prev) =>
                    prev
                      ? { ...prev, uploadPct: pct, uploadedBytes: loadedBytes }
                      : prev,
                  );
                }
              : undefined,
        });
        added.push(item.file.name);
        if (!primaryResult) {
          primaryResult = {
            fileName: item.file.name,
            fileSizeBytes: item.file.size,
            categorySlug: item.categorySlug,
            importId: res.importRun?.importId ?? res.importId ?? null,
            sourceId: res.source.sourceId,
          };
        }
      } catch (error) {
        failed.push(item);
        firstError ??= error;
      }
    }
    setQueue(failed);
    setBusy(false);

    if (primaryResult) {
      setActiveIngestion((prev) =>
        prev
          ? {
              ...prev,
              fileName: primaryResult.fileName,
              fileSizeBytes: primaryResult.fileSizeBytes,
              categorySlug: primaryResult.categorySlug,
              uploadPct: 100,
              uploadedBytes: primaryResult.fileSizeBytes,
              importId: primaryResult.importId,
              sourceId: primaryResult.sourceId,
              directComplete: !primaryResult.importId && !primaryResult.sourceId,
              uploadError: null,
            }
          : prev,
      );
      if (added.length > 1 || failed.length > 0) {
        showToast(
          `Uploaded ${added.length} ${added.length === 1 ? "file" : "files"}${failed.length ? `, ${failed.length} failed` : ""}. Getting everything ready…`,
        );
      }
    } else if (failed.length > 0) {
      const msg = describeApiError(firstError, "Upload failed. Please try again.");
      setActiveIngestion((prev) =>
        prev ? { ...prev, uploadError: msg } : prev,
      );
      showToast(msg);
    }
  };

  const template = catalogTemplate(businessType);

  if (!canUpload) return null;

  if (activeIngestion) {
    const activeCatLabel =
      activeIngestion.categorySlug === "products-services"
        ? profile.catalogLabel
        : KNOWLEDGE_CATEGORIES.find((c) => c.slug === activeIngestion.categorySlug)
            ?.label ?? "Catalog";
    return (
      <KnowledgeIngestionProgress
        fileName={activeIngestion.fileName}
        fileSizeBytes={activeIngestion.fileSizeBytes}
        categorySlug={activeIngestion.categorySlug}
        categoryLabel={activeCatLabel}
        uploadPct={activeIngestion.uploadPct}
        uploadedBytes={activeIngestion.uploadedBytes}
        importId={activeIngestion.importId}
        sourceId={activeIngestion.sourceId}
        directComplete={activeIngestion.directComplete}
        uploadError={activeIngestion.uploadError}
        autoRedirect
        baseKnowledgePath={baseKnowledgePath}
        manualResolveHref={
          activeIngestion.importId
            ? `${baseKnowledgePath}/imports/${encodeURIComponent(activeIngestion.importId)}`
            : undefined
        }
        onRetryUpload={() => void submitAll()}
        onReset={() => setActiveIngestion(null)}
      />
    );
  }

  return (
    <section
      aria-label="Smart upload"
      className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs"
    >
      <div className="flex flex-col gap-2.5 border-b border-border/75 bg-gradient-to-r from-indigo-500/[0.04] via-card to-card px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between dark:from-indigo-500/[0.08]">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-violet-500/12 text-violet-600 ring-1 ring-violet-500/20 dark:bg-violet-500/15 dark:text-violet-300">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">
              Smart upload
            </h2>
            <p className="text-[11px] leading-snug text-muted-foreground">
              Drop files anywhere on this page. We sort each into the right category for a {profile.label.toLowerCase()}{" "}
              business, and you confirm before anything is added.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => downloadTextFile(template.fileName, template.csv)}
          className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 self-start rounded-lg border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-indigo-400/60 hover:bg-muted/40 sm:self-center"
        >
          <Download className="h-3.5 w-3.5 text-muted-foreground" />
          {profile.catalogLabel} template (CSV)
        </button>
      </div>

      <div className="p-3 sm:p-3.5">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className={`group flex w-full cursor-pointer flex-col gap-3 rounded-xl border-2 border-dashed px-4 py-3.5 text-left transition-all sm:flex-row sm:items-center sm:justify-between ${
            dragging
              ? "border-indigo-500 bg-indigo-500/[0.07] dark:bg-indigo-500/[0.12]"
              : "border-border bg-slate-50/75 hover:border-indigo-400/70 hover:bg-indigo-500/[0.03] dark:border-[var(--border-default)] dark:bg-[var(--surface-sheet-muted)] dark:hover:border-indigo-400/70"
          }`}
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-card text-indigo-600 shadow-2xs ring-1 ring-border transition-transform group-hover:scale-105 dark:text-indigo-400">
              <UploadCloud className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 space-y-0.5">
              <span className="block text-xs font-semibold text-foreground">
                {dragging ? "Release to add files" : "Drag & drop files, or click to browse"}
              </span>
              <span className="block text-[11px] text-muted-foreground">
                Price lists, rate cards, policies, FAQs, tax sheets, brochures · up to {MAX_FILES} files, {formatBytes(maxBytes)}{" "}
                each
              </span>
            </div>
          </div>

          <span className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground shadow-2xs transition-colors group-hover:border-indigo-400/70 group-hover:text-indigo-600 sm:self-center dark:group-hover:text-indigo-400">
            <FolderUp className="h-3.5 w-3.5" aria-hidden="true" />
            Browse files
          </span>
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={SMART_UPLOAD_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />

        {rejected.length > 0 ? (
          <ul className="mt-2.5 space-y-1 rounded-lg border border-amber-300/60 bg-amber-50/70 px-3 py-2 text-[11px] font-medium text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-300" role="status">
            {rejected.map((msg) => (
              <li key={msg}>{msg}</li>
            ))}
          </ul>
        ) : null}

        {queue.length > 0 ? (
          <div className="mt-3 space-y-2.5">
            <ul className="space-y-2" aria-label="Files ready to add">
              {queue.map((item) => {
                const options = categories.filter((c) => acceptsFile(c.slug, item.file.name));
                return (
                  <li
                    key={item.id}
                    className="flex flex-col gap-2 rounded-xl border border-border bg-slate-50/75 p-2.5 sm:flex-row sm:items-center dark:border-[var(--border-default)] dark:bg-[var(--surface-tile)]"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-indigo-600 dark:text-indigo-400">
                        <FileUp className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-foreground">{item.file.name}</p>
                        <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
                          {formatBytes(item.file.size)} ·{" "}
                          {item.confident ? (
                            <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" aria-hidden="true" />
                          ) : null}
                          <span className="truncate">{item.reason}</span>
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <label className="sr-only" htmlFor={`route-${item.id}`}>
                        Category for {item.file.name}
                      </label>
                      <Select
                        value={item.categorySlug ?? ""}
                        disabled={busy}
                        onValueChange={(value) => {
                          if (!value) return;
                          const slug = value as KnowledgeCategorySlug;
                          setQueue((q) =>
                            q.map((x) =>
                              x.id === item.id ? { ...x, categorySlug: slug, reason: "Chosen by you", confident: true } : x,
                            ),
                          );
                        }}
                      >
                        <SelectTrigger
                          id={`route-${item.id}`}
                          aria-label={`Category for ${item.file.name}`}
                          className="data-[size=default]:h-8 min-w-[180px] rounded-lg border-border bg-card text-xs font-medium shadow-2xs"
                        >
                          <SelectValue placeholder="Choose a category…" />
                        </SelectTrigger>
                        <SelectContent>
                          {options.map((c) => (
                            <SelectItem key={c.slug} value={c.slug}>
                              {c.slug === "products-services" ? profile.catalogLabel : c.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setQueue((q) => q.filter((x) => x.id !== item.id))}
                        aria-label={`Remove ${item.file.name}`}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-card hover:text-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/75 pt-2.5">
              <p className="text-[11px] text-muted-foreground">
                {unsorted > 0
                  ? `Choose a category for ${unsorted} ${unsorted === 1 ? "file" : "files"} (or remove ${unsorted === 1 ? "it" : "them"}) to continue.`
                  : "Files are added as internal-only drafts. Spreadsheets open column mapping so prices land in the right fields."}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setQueue([]);
                    setRejected([]);
                  }}
                  className="min-h-[34px] rounded-lg px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={busy || unsorted > 0}
                  onClick={() => void submitAll()}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-600"
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
                  Add {queue.length} {queue.length === 1 ? "file" : "files"}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {dragging ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-indigo-500/10 backdrop-blur-[2px]"
        >
          <div className="rounded-2xl border-2 border-dashed border-indigo-400 bg-card/95 px-8 py-6 text-center shadow-xl">
            <UploadCloud className="mx-auto h-7 w-7 text-indigo-500" />
            <p className="mt-2 text-sm font-semibold text-foreground">Drop to sort into your knowledge base</p>
            <p className="text-xs text-muted-foreground">We&apos;ll suggest a category for each file</p>
          </div>
        </div>
      ) : null}
    </section>
  );
}

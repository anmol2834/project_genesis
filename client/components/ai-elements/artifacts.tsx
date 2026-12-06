"use client";

import * as React from "react";
import { Check, Copy, FileCode2, FileSpreadsheet, FileText, Folder, FolderOpen, Layers } from "lucide-react";
import { cn } from "cn";

export interface FileTreeNode {
  name: string;
  type: "folder" | "pdf" | "xlsx";
  meta?: string;
}

export function FileTree({
  folderName,
  files,
  onSelectFile,
}: {
  folderName: string;
  files: readonly FileTreeNode[];
  onSelectFile?: (name: string) => void;
}) {
  const [open, setOpen] = React.useState(true);

  return (
    <div
      data-slot="ai-file-tree"
      className="w-full max-w-[600px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 shadow-[var(--shadow-xs)]"
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center gap-2 text-left text-xs font-semibold text-[var(--text-primary)]"
      >
        {open ? (
          <FolderOpen
            size={14}
            className="text-[var(--selected-violet-accent)]"
            aria-hidden="true"
          />
        ) : (
          <Folder
            size={14}
            className="text-[var(--selected-violet-accent)]"
            aria-hidden="true"
          />
        )}
        <span>{folderName}</span>
      </button>

      {open ? (
        <div className="mt-2 ml-3 flex flex-col gap-1 border-l border-[var(--border-subtle)] pl-3">
          {files.map((file) => (
            <button
              key={file.name}
              type="button"
              onClick={() => onSelectFile?.(file.name)}
              className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-left font-mono text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-sheet-muted)] hover:text-[var(--text-primary)]"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                {file.type === "xlsx" ? (
                  <FileSpreadsheet
                    size={12}
                    className="shrink-0 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                ) : (
                  <FileText
                    size={12}
                    className="shrink-0 text-[var(--selected-violet-accent)]"
                    aria-hidden="true"
                  />
                )}
                <span className="truncate">{file.name}</span>
              </span>
              {file.meta ? (
                <span className="shrink-0 text-[10px] text-[var(--text-tertiary)]">
                  {file.meta}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function CodeBlock({
  title,
  code,
}: {
  title: string;
  code: string;
}) {
  const [copied, setCopied] = React.useState(false);

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      data-slot="ai-code-block"
      className="w-full max-w-[600px] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)]"
    >
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)] px-3 py-1.5 text-[11px]">
        <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-[var(--text-secondary)]">
          <FileCode2 size={12} aria-hidden="true" />
          <span>{title}</span>
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)]"
        >
          {copied ? (
            <>
              <Check size={11} className="text-emerald-600" aria-hidden="true" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy size={11} aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="m-0 overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function ContextMeterPill({
  docCount,
  usedTokensLabel,
  className,
}: {
  docCount: number;
  usedTokensLabel: string;
  className?: string;
}) {
  return (
    <span
      data-slot="ai-context"
      title={`Workspace context: ${docCount} indexed files · ${usedTokensLabel}`}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)] px-2.5 py-1 font-mono text-[10px] font-semibold text-[var(--text-secondary)]",
        className
      )}
    >
      <Layers
        size={11}
        className="text-[var(--selected-violet-accent)]"
        aria-hidden="true"
      />
      <span>
        {docCount} files · {usedTokensLabel}
      </span>
    </span>
  );
}

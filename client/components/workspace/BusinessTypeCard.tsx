"use client";

import * as React from "react";
import { Boxes, Layers, Loader2, Wrench, type LucideIcon } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BusinessTypePicker } from "@/components/auth/BusinessTypePicker";
import type { BusinessType } from "@/lib/api/client";
import { useBusinessType } from "./WorkspaceAccessContext";
import { useWorkspaceShell } from "./WorkspaceShellContext";

const ICONS: Record<BusinessType, LucideIcon> = { product: Boxes, service: Wrench, hybrid: Layers };

/** Small pill showing the business type, with "Change" for owners and admins. */
export function BusinessTypeChip() {
  const { businessType, profile, canChange, isSaving } = useBusinessType();
  const [open, setOpen] = React.useState(false);
  const Icon = ICONS[businessType ?? "hybrid"];
  if (!businessType) return null;
  return (
    <>
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[11px] font-semibold text-foreground shadow-2xs">
        {isSaving ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
        ) : (
          <Icon className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />
        )}
        <span>{profile.label}</span>
        {canChange ? (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="ml-0.5 rounded-md bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-600 transition-colors hover:bg-indigo-500/15 dark:text-indigo-300"
          >
            Change
          </button>
        ) : null}
      </span>
      {canChange ? <BusinessTypeDialog open={open} onOpenChange={setOpen} /> : null}
    </>
  );
}

function BusinessTypeDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { businessType, change, isSaving } = useBusinessType();
  const { showToast } = useWorkspaceShell();
  const [error, setError] = React.useState<string | null>(null);

  const pick = async (next: BusinessType) => {
    if (next === businessType) {
      onOpenChange(false);
      return;
    }
    setError(null);
    try {
      await change(next);
      onOpenChange(false);
      showToast("Business type updated. Dashboard and knowledge pages now match it.");
    } catch {
      setError("We couldn't save that. Please try again.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>How does your company sell?</DialogTitle>
          <DialogDescription>
            This decides which catalog ProxiPilot collects and what it suggests next. Existing knowledge is kept.
          </DialogDescription>
        </DialogHeader>
        <BusinessTypePicker
          name="business-type-change"
          value={businessType}
          compact
          showWhy={false}
          disabled={isSaving}
          onChange={(type) => void pick(type)}
        />
        {error ? <p className="text-xs font-medium text-rose-600">{error}</p> : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Shown when a workspace has no business type yet (created before the choice
 * existed). Owners/admins answer inline; members see who can set it.
 */
export function BusinessTypePrompt() {
  const { businessType, canChange, change, isSaving } = useBusinessType();
  const { showToast } = useWorkspaceShell();
  const [error, setError] = React.useState<string | null>(null);
  if (businessType) return null;
  return (
    <section
      aria-label="Choose your business type"
      className="rounded-2xl border border-sky-200 bg-sky-50/60 p-4 dark:border-sky-900 dark:bg-sky-950/30"
    >
      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
        One quick question to tailor this workspace
      </h2>
      <p className="mt-0.5 mb-3 text-xs text-slate-600 dark:text-slate-400">
        {canChange
          ? "Tell us whether you sell products, services or both, and we'll show the right catalog and upload templates."
          : "An owner or admin needs to choose whether this company sells products, services or both. Until then you'll see every option."}
      </p>
      {canChange ? (
        <>
          <BusinessTypePicker
            name="business-type-prompt"
            value={null}
            showWhy={false}
            disabled={isSaving}
            onChange={async (type) => {
              setError(null);
              try {
                await change(type);
                showToast("Saved. Your workspace is now tailored to how you sell.");
              } catch {
                setError("We couldn't save that. Please try again.");
              }
            }}
          />
          {error ? <p className="mt-2 text-xs font-medium text-rose-600">{error}</p> : null}
        </>
      ) : null}
    </section>
  );
}

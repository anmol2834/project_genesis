"use client";

import * as React from "react";
import { Loader2, Search } from "lucide-react";
import { useKnowledgeContext } from "@/lib/knowledge/KnowledgeProvider";
import { useRetrievalCheck, type RetrievalRequest } from "@/lib/knowledge/operation-hooks";
import type { AvailabilityAnswer, PriceAnswer, RetrievalProjection, SearchResponse } from "@/lib/knowledge/operations";
import { describeApiError } from "@/lib/api/errors";

type Mode = "search" | "price" | "availability";

const MODES: { id: Mode; label: string; placeholder: string }[] = [
  { id: "search", label: "Ask", placeholder: "e.g. 5 ghante non-stop udne wala drone" },
  { id: "price", label: "Price", placeholder: "e.g. M-42 ka price kya hai?" },
  { id: "availability", label: "Stock", placeholder: "Item code or name" },
];

const BASIS: Record<string, string> = {
  hourly: "per hour",
  per_visit: "per visit",
  per_day: "per day",
  fixed_project: "fixed project",
  monthly_retainer: "per month",
  per_unit: "per unit",
  per_sq_ft: "per sq ft",
};

function money(amount: string | null, currency: string | null) {
  if (amount === null) return "—";
  const n = Number(amount);
  if (!Number.isFinite(n)) return `${currency ?? ""} ${amount}`.trim();
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: currency ?? "INR", maximumFractionDigits: 2 }).format(n);
  } catch {
    return `${currency ?? ""} ${n.toLocaleString("en-IN")}`.trim();
  }
}

function Candidates({ items }: { items?: { entityId: string; code: string; title: string }[] }) {
  if (!items?.length) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-[11px] text-slate-600 dark:text-slate-300">
      {items.slice(0, 6).map((c) => (
        <li key={c.entityId}>
          <span className="font-mono">{c.code}</span> · {c.title}
        </li>
      ))}
    </ul>
  );
}

function PriceResult({ data }: { data: PriceAnswer }) {
  switch (data.status) {
    case "not_found":
      return <p>No published item matches this name.</p>;
    case "ambiguous":
      return (
        <div>
          <p>{data.reason} Matching items:</p>
          <Candidates items={data.candidates} />
        </div>
      );
    case "unknown":
      return (
        <p>
          <span className="font-semibold">{data.entity.title}</span> has no price published.
        </p>
      );
    default:
      return (
        <div className="space-y-0.5">
          <p>
            <span className="font-semibold">{data.entity.title}</span> <span className="font-mono text-slate-500">({data.entity.code})</span>
          </p>
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {money(data.price.amount, data.price.currency)}
            {data.price.basis ? <span className="font-normal text-slate-500"> {BASIS[data.price.basis] ?? data.price.basis}</span> : null}
          </p>
          {data.price.minQuantity ? <p>Minimum order: {data.price.minQuantity}</p> : null}
          {data.status === "stale" ? <p className="text-amber-700 dark:text-amber-300">{data.staleReason}</p> : null}
          <p className="text-slate-500">Reported {new Date(data.price.observedAt).toLocaleDateString()}</p>
        </div>
      );
  }
}

function AvailabilityResult({ data }: { data: AvailabilityAnswer }) {
  if (data.status === "not_found") return <p>No published item matches this name.</p>;
  if (data.status === "ambiguous")
    return (
      <div>
        <p>Several items match. Be more specific:</p>
        <Candidates items={data.candidates} />
      </div>
    );
  if (data.status === "unknown")
    return (
      <p>
        <span className="font-semibold">{data.entity.title}</span>: {data.reason}
      </p>
    );
  return (
    <div className="space-y-0.5">
      <p>
        <span className="font-semibold">{data.entity.title}</span>{" "}
        {data.status === "sufficient" ? (
          <span className="text-emerald-700 dark:text-emerald-300">can cover {data.requested}</span>
        ) : (
          <span className="text-rose-700 dark:text-rose-300">cannot cover {data.requested}</span>
        )}
      </p>
      <p>
        Available: {data.quantity ?? "—"} {data.unit ?? ""} {data.location ? `· ${data.location}` : ""} ({data.basis})
      </p>
      {data.caveat ? <p className="text-amber-700 dark:text-amber-300">{data.caveat}</p> : null}
      <p className="text-slate-500">Reported {new Date(data.observedAt).toLocaleDateString()}</p>
    </div>
  );
}

function SearchResult({ data }: { data: SearchResponse }) {
  if (!data.items.length)
    return <p>Nothing search-ready matches yet. Recently published sources may still be indexing.</p>;
  return (
    <ol className="space-y-2">
      {data.items.map((hit, i) => (
        <li key={hit.chunkId} className="rounded-lg bg-white p-2 ring-1 ring-slate-200 dark:bg-slate-950 dark:ring-slate-800">
          <p className="font-semibold text-slate-900 dark:text-slate-100">
            {i + 1}. {hit.title ?? "Passage"}
          </p>
          <p className="line-clamp-3 whitespace-pre-line">{hit.content}</p>
        </li>
      ))}
    </ol>
  );
}

/**
 * "What would a buyer get?": asks the published knowledge exactly the way the
 * assistant does, so a team can verify answers before relying on them.
 * Defaults to the buyer view, which never includes internal-only data.
 */
export function KnowledgeAnswerCheck() {
  const { permissions } = useKnowledgeContext();
  const [mode, setMode] = React.useState<Mode>("search");
  const [text, setText] = React.useState("");
  const [quantity, setQuantity] = React.useState("1");
  const [projection, setProjection] = React.useState<RetrievalProjection>("buyer");
  const [request, setRequest] = React.useState<RetrievalRequest | null>(null);
  const check = useRetrievalCheck(request);
  const inputId = React.useId();

  const qtyValid = /^\d+(\.\d+)?$/.test(quantity.trim()) && Number(quantity) > 0;
  const canSubmit = text.trim().length > 0 && text.trim().length <= 200 && (mode !== "availability" || qtyValid);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    const q = text.trim();
    setRequest(
      mode === "availability"
        ? { kind: "availability", q, quantity: quantity.trim(), projection }
        : { kind: mode, q, projection },
    );
  };

  const result = check.data && request && check.data.kind === request.kind ? check.data : null;

  return (
    <section
      aria-label="Check an answer"
      className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs"
    >
      <div className="flex flex-col gap-2.5 border-b border-border/75 bg-gradient-to-r from-indigo-500/[0.04] via-card to-card px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between dark:from-indigo-500/[0.08]">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 ring-1 ring-indigo-500/20 dark:bg-indigo-500/15 dark:text-indigo-400">
            <Search className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">Check an Answer</h2>
            <p className="text-[11px] leading-snug text-muted-foreground">
              Ask the way a buyer would, in English, Hindi or Hinglish, and see what ProxiPilot answers from your published knowledge.
            </p>
          </div>
        </div>
        {permissions.canViewInternalOnly ? (
          <div role="radiogroup" aria-label="Answer as" className="inline-flex rounded-xl border border-border bg-muted/60 p-0.5 text-[11px] font-medium">
            {(["buyer", "internal"] as const).map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={projection === p}
                onClick={() => setProjection(p)}
                className={`rounded-lg px-2.5 py-1 transition-all ${
                  projection === p
                    ? "bg-card text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {p === "buyer" ? "Buyer view" : "Team view"}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="p-3 sm:p-3.5">
        <form onSubmit={submit} className="space-y-2.5">
          <div role="tablist" aria-label="Question type" className="inline-flex gap-1 rounded-xl border border-border/70 bg-slate-50/75 p-1 dark:bg-slate-900/50">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={mode === m.id}
                onClick={() => setMode(m.id)}
                className={`rounded-lg px-3 py-1 text-xs font-semibold transition-all ${
                  mode === m.id
                    ? "bg-indigo-600 text-white shadow-2xs dark:bg-indigo-500"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <label htmlFor={inputId} className="sr-only">
              Question
            </label>
            <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-border bg-card px-3 transition-all focus-within:border-indigo-500 focus-within:ring-[3px] focus-within:ring-indigo-500/15">
              <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                id={inputId}
                value={text}
                maxLength={200}
                onChange={(e) => setText(e.target.value)}
                placeholder={MODES.find((m) => m.id === mode)?.placeholder}
                className="w-full min-w-0 border-0 bg-transparent text-xs font-medium text-foreground shadow-none outline-none ring-0 placeholder:font-normal placeholder:text-muted-foreground/70 focus:ring-0 focus:outline-none focus-visible:outline-none"
              />
            </div>
            {mode === "availability" ? (
              <input
                value={quantity}
                inputMode="decimal"
                onChange={(e) => setQuantity(e.target.value)}
                aria-label="Quantity needed"
                aria-invalid={!qtyValid}
                className="h-10 w-full rounded-[10px] border border-border bg-card px-3 text-xs font-medium text-foreground outline-none transition-all focus:border-indigo-500 focus:ring-[3px] focus:ring-indigo-500/15 focus:outline-none focus-visible:outline-none sm:w-24"
              />
            ) : null}
            <button
              type="submit"
              disabled={!canSubmit || check.isFetching}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-[10px] bg-indigo-600 px-4 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-600"
            >
              {check.isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Search className="h-3.5 w-3.5" aria-hidden="true" />}
              Check
            </button>
          </div>
        </form>

        <div aria-live="polite" className="mt-2.5 text-xs text-muted-foreground">
          {check.isError ? (
            <p className="text-rose-600 dark:text-rose-400">{describeApiError(check.error, "Could not check this answer")}</p>
          ) : result ? (
            <div className="rounded-xl border border-border/80 bg-slate-50/75 p-3 dark:bg-slate-900/45">
              {result.kind === "price" ? (
                <PriceResult data={result.data} />
              ) : result.kind === "availability" ? (
                <AvailabilityResult data={result.data} />
              ) : (
                <SearchResult data={result.data} />
              )}
              {request?.projection === "internal" ? (
                <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">Team view: includes internal-only data buyers never see.</p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

"use client";

import * as React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { Highlight, themes } from "prism-react-renderer";
import { Check, Copy, FastForward } from "lucide-react";
import "katex/dist/katex.min.css";

/* -------------------------------------------------------------------------- */
/*  Syntax-Highlighted Code Block with Copy Button                            */
/* -------------------------------------------------------------------------- */

function CodeBlockWithCopy({
  language,
  code,
}: {
  language: string;
  code: string;
}) {
  const [copied, setCopied] = React.useState(false);

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(code).catch(() => {});
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const langLabel = language || "text";
  const prismLang = (language || "markup").toLowerCase();

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-slate-800/80 bg-[#0d1117] text-slate-100 shadow-sm">
      <div className="flex items-center justify-between border-b border-slate-800/90 bg-slate-900/90 px-3.5 py-1.5 text-[11px]">
        <span className="font-mono font-semibold uppercase tracking-wider text-slate-400">
          {langLabel}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-white"
          aria-label="Copy code"
        >
          {copied ? (
            <>
              <Check size={12} className="text-emerald-400" aria-hidden="true" />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy size={12} aria-hidden="true" />
              <span>Copy code</span>
            </>
          )}
        </button>
      </div>
      <div className="overflow-x-auto px-3.5 py-3 text-[12.5px] leading-[1.6]">
        <Highlight theme={themes.oneDark} code={code} language={prismLang}>
          {({ className, style, tokens, getLineProps, getTokenProps }) => (
            <pre
              className={`${className} m-0 bg-transparent p-0 font-mono`}
              style={{ ...style, background: "transparent" }}
            >
              {tokens.map((line, lineIdx) => {
                const lineProps = getLineProps({ line });
                return (
                  <div key={lineIdx} {...lineProps} className="table-row">
                    <span className="table-cell select-none pr-4 text-right text-[11px] text-slate-600">
                      {lineIdx + 1}
                    </span>
                    <span className="table-cell whitespace-pre">
                      {line.map((token, tokenIdx) => (
                        <span key={tokenIdx} {...getTokenProps({ token })} />
                      ))}
                    </span>
                  </div>
                );
              })}
            </pre>
          )}
        </Highlight>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Shared ReactMarkdown Components (GFM Tables, Typography, Code, Math)      */
/* -------------------------------------------------------------------------- */

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeKatex];

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mb-2 mt-4 first:mt-0 text-[1.12rem] font-bold tracking-tight text-[var(--text-primary)]">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-2 mt-4 first:mt-0 border-b border-[var(--border-subtle)] pb-1 text-[1.02rem] font-bold tracking-tight text-[var(--text-primary)]">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-1.5 mt-3.5 first:mt-0 text-[0.94rem] font-semibold tracking-tight text-[var(--text-primary)]">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-1 mt-3 first:mt-0 text-[0.87rem] font-semibold text-[var(--text-primary)]">
      {children}
    </h4>
  ),
  p: ({ children }) => (
    <p className="my-2 first:mt-0 last:mb-0 leading-[1.64] text-[var(--text-primary)]">
      {children}
    </p>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-[var(--text-primary)]">{children}</strong>
  ),
  em: ({ children }) => (
    <em className="italic text-[var(--text-secondary)]">{children}</em>
  ),
  ul: ({ children }) => (
    <ul className="my-2 list-disc space-y-1.5 pl-5 text-[var(--text-primary)] marker:text-indigo-500/80">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 list-decimal space-y-1.5 pl-5 text-[var(--text-primary)] marker:font-semibold marker:text-[var(--text-secondary)]">
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="leading-[1.58] pl-0.5">{children}</li>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 rounded-r-xl border-l-[3px] border-indigo-500/70 bg-[var(--surface-card-subtle,rgba(99,102,241,0.04))] px-3.5 py-2 text-[0.86rem] text-[var(--text-secondary)]">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-3.5 border-0 border-t border-[var(--border-subtle)]" />,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium text-indigo-600 underline decoration-indigo-400/50 underline-offset-2 transition-colors hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-indigo-300"
    >
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="my-3 w-full overflow-x-auto rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <table className="w-full border-collapse text-left text-[0.82rem] leading-[1.45]">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="border-b border-[var(--border-default)] bg-[var(--surface-sheet-header)] text-[0.72rem] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
      {children}
    </thead>
  ),
  tbody: ({ children }) => (
    <tbody className="divide-y divide-[var(--border-subtle)]">{children}</tbody>
  ),
  tr: ({ children }) => (
    <tr className="pp-md-row transition-colors hover:bg-[var(--surface-card-subtle,rgba(15,23,42,0.025))]">
      {children}
    </tr>
  ),
  th: ({ children, style }) => (
    <th
      style={style}
      className="whitespace-nowrap px-3.5 py-2.5 font-semibold text-[var(--text-secondary)]"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td
      style={style}
      className="px-3.5 py-2.5 align-top text-[var(--text-primary)] tabular-nums"
    >
      {children}
    </td>
  ),
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const match = /language-([\w-]+)/.exec(className || "");
    const rawText = String(children ?? "").replace(/\n$/, "");
    const isBlock = Boolean(match) || rawText.includes("\n");
    if (isBlock) {
      return <CodeBlockWithCopy language={match?.[1] ?? "text"} code={rawText} />;
    }
    return (
      <code className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-sheet-muted,rgba(15,23,42,0.05))] px-1.5 py-0.5 font-mono text-[0.79em] font-medium text-[var(--text-primary)]">
        {children}
      </code>
    );
  },
};

const StaticMarkdownBlock = React.memo(function StaticMarkdownBlock({
  markdown,
  animateIn,
}: {
  markdown: string;
  animateIn?: boolean;
}) {
  return (
    <div className={animateIn ? "pp-md-line-enter" : undefined}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={MARKDOWN_COMPONENTS}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
});

/* -------------------------------------------------------------------------- */
/*  Structure-Preserving Markdown Line/Row Splitter for Smooth Line-by-Line   */
/*  Typewriter (Tables reveal row-by-row; code blocks reveal line-by-line)    */
/* -------------------------------------------------------------------------- */

type MarkdownSegment =
  | {
      kind: "simple";
      markdown: string;
      stepCount: 1;
    }
  | {
      kind: "table";
      headerLines: string[];
      bodyRows: string[];
      stepCount: number;
    }
  | {
      kind: "code";
      openFence: string;
      codeLines: string[];
      closeFence: string;
      stepCount: number;
    }
  | {
      kind: "math";
      markdown: string;
      stepCount: 1;
    };

function isTableSeparatorLine(line: string): boolean {
  const t = line.trim();
  return /^\|?[\s:-]+\|[\s|:-]*$/.test(t) && t.includes("-");
}

function isTableRowLine(line: string): boolean {
  const t = line.trim();
  return t.includes("|") && t.length >= 3;
}

function segmentMarkdownForTypewriter(text: string): MarkdownSegment[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const segments: MarkdownSegment[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1) Fenced code block (``` or ~~~)
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1];
      const openFence = line;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(fenceMarker)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      const closeFence = i < lines.length ? lines[i] : fenceMarker;
      if (i < lines.length) i += 1;
      segments.push({
        kind: "code",
        openFence,
        codeLines,
        closeFence,
        stepCount: Math.max(1, codeLines.length),
      });
      continue;
    }

    // 2) Display math block ($$ ... $$)
    if (trimmed.startsWith("$$")) {
      const mathLines = [line];
      i += 1;
      if (!(trimmed.length > 2 && trimmed.endsWith("$$"))) {
        while (i < lines.length) {
          mathLines.push(lines[i]);
          if (lines[i].trim().endsWith("$$")) {
            i += 1;
            break;
          }
          i += 1;
        }
      }
      segments.push({
        kind: "math",
        markdown: mathLines.join("\n"),
        stepCount: 1,
      });
      continue;
    }

    // 3) GFM Table (header + separator + body rows) -> reveals row-by-row cleanly!
    if (
      i + 1 < lines.length &&
      isTableRowLine(line) &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headerLines = [line, lines[i + 1]];
      const bodyRows: string[] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && isTableRowLine(lines[i])) {
        bodyRows.push(lines[i]);
        i += 1;
      }
      segments.push({
        kind: "table",
        headerLines,
        bodyRows,
        stepCount: Math.max(1, bodyRows.length),
      });
      continue;
    }

    // 4) Individual line (heading, bullet, numbered item, blockquote, paragraph line)
    segments.push({
      kind: "simple",
      markdown: line,
      stepCount: 1,
    });
    i += 1;
  }

  return segments;
}

function buildPartialSegmentMarkdown(seg: MarkdownSegment, visibleSteps: number): string {
  if (seg.kind === "simple" || seg.kind === "math") {
    return seg.markdown;
  }
  if (seg.kind === "table") {
    const rows = seg.bodyRows.slice(0, Math.max(1, visibleSteps));
    return [...seg.headerLines, ...rows].join("\n");
  }
  const codeSlice = seg.codeLines.slice(0, Math.max(1, visibleSteps));
  return [seg.openFence, ...codeSlice, seg.closeFence].join("\n");
}

/* -------------------------------------------------------------------------- */
/*  20-FPS-Smooth Line-by-Line Typewriter Markdown Renderer                   */
/* -------------------------------------------------------------------------- */

export interface MarkdownMessageRendererProps {
  text: string;
  /** True ONLY for freshly arrived responses; historical turns render immediately. */
  animate?: boolean;
  /** Called (rAF-throttled) whenever a new line/row reveals so parent can auto-scroll smoothly. */
  onLineReveal?: () => void;
  /** Called once when all lines have finished revealing. */
  onRevealComplete?: () => void;
}

export function MarkdownMessageRenderer({
  text,
  animate = false,
  onLineReveal,
  onRevealComplete,
}: MarkdownMessageRendererProps) {
  const segments = React.useMemo(() => segmentMarkdownForTypewriter(text), [text]);
  const totalSteps = React.useMemo(
    () => segments.reduce((acc, s) => acc + s.stepCount, 0),
    [segments]
  );

  // Respect prefers-reduced-motion automatically
  const prefersReducedMotion = React.useMemo(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }, []);

  const shouldAnimate = animate && !prefersReducedMotion && totalSteps > 1;

  const [revealedSteps, setRevealedSteps] = React.useState<number>(() =>
    shouldAnimate ? 1 : totalSteps
  );

  const onLineRevealRef = React.useRef(onLineReveal);
  const onRevealCompleteRef = React.useRef(onRevealComplete);
  React.useEffect(() => {
    onLineRevealRef.current = onLineReveal;
    onRevealCompleteRef.current = onRevealComplete;
  }, [onLineReveal, onRevealComplete]);

  // Reset reveal counter cleanly if text changes while animating
  const [trackedKey, setTrackedKey] = React.useState(`${animate ? "1" : "0"}:${text}`);
  const currentKey = `${animate ? "1" : "0"}:${text}`;
  if (currentKey !== trackedKey) {
    setTrackedKey(currentKey);
    setRevealedSteps(shouldAnimate ? 1 : totalSteps);
  }

  // Time-delta rAF loop: frame-rate-independent so 20 FPS & 120 FPS devices stay silky smooth!
  React.useEffect(() => {
    if (!shouldAnimate) {
      onRevealCompleteRef.current?.();
      return;
    }

    // Adaptive cadence: ~55ms/line for normal replies; scales smoothly so 50-line replies finish in ~2.4s
    const msPerStep = Math.max(24, Math.min(58, Math.round(2400 / Math.max(1, totalSteps))));
    const startTime = performance.now();
    let rafId = 0;
    let lastReported = 1;
    let cancelled = false;

    const tick = (now: number) => {
      if (cancelled) return;
      const elapsed = now - startTime;
      const nextStep = Math.min(totalSteps, Math.floor(elapsed / msPerStep) + 1);
      if (nextStep > lastReported) {
        lastReported = nextStep;
        setRevealedSteps(nextStep);
        onLineRevealRef.current?.();
      }
      if (nextStep < totalSteps) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        onRevealCompleteRef.current?.();
      }
    };

    onLineRevealRef.current?.();
    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [shouldAnimate, totalSteps, text]);

  const isTyping = shouldAnimate && revealedSteps < totalSteps;

  // Fast path: static full render for historical messages & completed messages (single tree)
  if (!shouldAnimate || revealedSteps >= totalSteps) {
    return (
      <div className="pp-markdown-body w-full min-w-0 text-[0.89rem] leading-[1.64]">
        <StaticMarkdownBlock markdown={text} animateIn={false} />
      </div>
    );
  }

  // Active line-by-line reveal: completed segments are memoized; only the frontier segment updates!
  const visibleNodes: React.ReactNode[] = [];
  let remaining = revealedSteps;

  for (let idx = 0; idx < segments.length && remaining > 0; idx += 1) {
    const seg = segments[idx];
    if (remaining >= seg.stepCount) {
      visibleNodes.push(
        <StaticMarkdownBlock
          key={idx}
          markdown={buildPartialSegmentMarkdown(seg, seg.stepCount)}
          animateIn={true}
        />
      );
      remaining -= seg.stepCount;
    } else {
      visibleNodes.push(
        <StaticMarkdownBlock
          key={idx}
          markdown={buildPartialSegmentMarkdown(seg, remaining)}
          animateIn={true}
        />
      );
      remaining = 0;
    }
  }

  return (
    <div className="pp-markdown-body w-full min-w-0 text-[0.89rem] leading-[1.64]">
      <div className="space-y-1">{visibleNodes}</div>
      {isTyping ? (
        <div className="mt-2 flex items-center gap-2 text-[11px] text-[var(--text-tertiary)]">
          <span
            aria-hidden="true"
            className="inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-indigo-500/80"
          />
          <button
            type="button"
            onClick={() => {
              setRevealedSteps(totalSteps);
              onRevealCompleteRef.current?.();
            }}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-card-subtle)] hover:text-[var(--text-primary)]"
          >
            <FastForward size={11} aria-hidden="true" />
            <span>Show all</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

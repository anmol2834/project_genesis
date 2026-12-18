"use client";

import * as React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { Highlight, themes } from "prism-react-renderer";
import { Check, Copy } from "lucide-react";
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
/*  Instant Verified Markdown Renderer (Non-Blocking Subtle Entrance)         */
/* -------------------------------------------------------------------------- */

export interface MarkdownMessageRendererProps {
  text: string;
  /** True ONLY for freshly arrived responses; historical turns render immediately. */
  animate?: boolean;
  /** Called immediately when content mounts so parent can auto-scroll smoothly. */
  onLineReveal?: () => void;
  /** Called immediately when content is painted so action controls never block. */
  onRevealComplete?: () => void;
}

export function MarkdownMessageRenderer({
  text,
  animate = false,
  onLineReveal,
  onRevealComplete,
}: MarkdownMessageRendererProps) {
  // Respect prefers-reduced-motion automatically
  const prefersReducedMotion = React.useMemo(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }, []);

  const onLineRevealRef = React.useRef(onLineReveal);
  const onRevealCompleteRef = React.useRef(onRevealComplete);
  React.useEffect(() => {
    onLineRevealRef.current = onLineReveal;
    onRevealCompleteRef.current = onRevealComplete;
  }, [onLineReveal, onRevealComplete]);

  // Paint committed verified markdown immediately (zero synthetic 24–58ms/line delay blocking
  // tables, pricing, or action buttons) while triggering instant scroll-to-latest.
  React.useEffect(() => {
    onLineRevealRef.current?.();
    onRevealCompleteRef.current?.();
  }, [text, animate]);

  return (
    <div className="pp-markdown-body w-full min-w-0 text-[0.89rem] leading-[1.64]">
      <StaticMarkdownBlock markdown={text} animateIn={animate && !prefersReducedMotion} />
    </div>
  );
}

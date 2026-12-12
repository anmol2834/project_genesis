"use client";

import * as React from "react";
import Link from "next/link";
import Image from "next/image";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowDown,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Edit2,
  FileSpreadsheet,
  Lock,
  PanelLeft,
  Paperclip,
  Pin,
  Plug,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Volume2,
  X,
  Zap,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  INITIAL_INTEGRATIONS,
  INITIAL_QUOTE_LINES,
  INITIAL_QUOTE_PROJECTS,
  KNOWLEDGE_CATEGORIES,
  MODEL_OPTIONS,
  REQUIRED_KNOWLEDGE_CATEGORIES,
  TAX_MODES,
  formatInr,
  type ChatThreadSummary,
  type KnowledgeDocItem,
  type QuoteLineItem,
  type ScheduleReminderItem,
  type WorkspaceIntegrationItem,
  type WorkspaceMessage,
} from "./workspace-data";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { WorkspaceQuoteCard } from "./WorkspaceQuoteCard";
import {
  FormattedEmailCard,
  ProductLookupCards,
  ScheduleReminderCard,
} from "./WorkspaceDomainCards";
import { ShimmerText } from "../ai-elements/shimmer";
import { Reasoning } from "../ai-elements/reasoning";
import { ChainOfThought } from "../ai-elements/chain-of-thought";
import { ToolCallCard } from "../ai-elements/tool";
import { Sources, InlineCitationChip } from "../ai-elements/sources";
import { Suggestions } from "../ai-elements/suggestion";
import { Plan } from "../ai-elements/plan";
import { CheckpointBanner, Confirmation } from "../ai-elements/confirmation";
import { CodeBlock, ContextMeterPill, FileTree } from "../ai-elements/artifacts";
import { MessageActions } from "../ai-elements/message-actions";
import { useBusinessType, useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import { BusinessTypePrompt } from "./BusinessTypeCard";
import { EvidenceInspectorModal } from "./EvidenceInspectorModal";
import { RfqLedgerCard } from "./RfqLedgerCard";
import {
  type Audience,
  type PersistedTurn,
  getConversationThread,
  retryConversationTurn,
  submitConversationTurn,
  uploadConversationAttachment,
} from "@/lib/conversations/api";
import { conversationQueryKeys } from "@/lib/conversations/hooks";
import { describeApiError } from "@/lib/api/errors";
import styles from "./WorkspaceDashboard.module.scss";

/**
 * Opening message for a new chat. It describes only what is true for this
 * workspace (no sample catalogs or invented citations) and suggests questions
 * that fit how the company sells.
 */
function createInitialMessages(
  companyName: string,
  business: { catalogLabel: string; itemNounPlural: string; starterPrompts: readonly string[] }
): WorkspaceMessage[] {
  return [
    {
      id: "msg-welcome",
      role: "assistant",
      timestamp: "Just now",
      text: `Hi! I answer from ${companyName}'s own knowledge base: your Company Info, ${business.catalogLabel.toLowerCase()}, policies and tax rules. Ask about ${business.itemNounPlural}, prices or terms, paste an RFQ, or attach a file to draft a quote for human approval.`,
      suggestions: [...business.starterPrompts],
    },
  ];
}

function renderInlineBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
      <strong key={idx} style={{ fontWeight: 600 }}>
        {part.slice(2, -2)}
      </strong>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

function renderFormattedAssistantText(text: string): React.ReactNode {
  const blocks = text.split(/\n{2,}/);
  return blocks.map((block, bIdx) => {
    const lines = block.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
    const isList = lines.length > 0 && lines.every((l) => /^([-•*]|\d+\.)\s+/.test(l.trim()));
    if (isList) {
      return (
        <ul
          key={bIdx}
          style={{
            margin: bIdx === 0 ? "0 0 8px" : "6px 0 8px",
            paddingLeft: "18px",
            display: "flex",
            flexDirection: "column",
            gap: "5px",
            listStyleType: "disc",
          }}
        >
          {lines.map((line, lIdx) => {
            const cleaned = line.trim().replace(/^([-•*]|\d+\.)\s+/, "");
            return <li key={lIdx}>{renderInlineBold(cleaned)}</li>;
          })}
        </ul>
      );
    }
    return (
      <p key={bIdx} style={{ margin: bIdx === 0 ? "0" : "8px 0 0", whiteSpace: "pre-wrap" }}>
        {lines.map((line, lIdx) => (
          <React.Fragment key={lIdx}>
            {lIdx > 0 ? <br /> : null}
            {renderInlineBold(line)}
          </React.Fragment>
        ))}
      </p>
    );
  });
}

function formatRouteName(route: string): string {
  switch (route) {
    case "exact":
      return "Exact code lookup";
    case "lexical":
      return "Catalog keyword search";
    case "semantic":
      return "Semantic search";
    case "capability":
      return "Application match";
    case "typed_sql":
      return "Structured specification check";
    case "rfq_batch":
      return "RFQ batch queue";
    case "no_retrieval":
      return "Quick acknowledgment";
    default:
      return route.replace(/_/g, " ");
  }
}

function persistedTurnToMessages(turn: PersistedTurn): WorkspaceMessage[] {
  const timeStr = new Date(turn.createdAt).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
  });
  const res = turn.result;
  const rawAnswer = turn.answerText ?? turn.errorMessage ?? "";
  const citedInText = new Set<string>(
    [...rawAnswer.matchAll(/\[ev:([0-9a-f-]{36})\]/gi)].map((m) => m[1].toLowerCase())
  );

  // Deduplicate citations to ONE clean entry per entity/subject (preferring cited or price evidence)
  const allClaims = [...(res?.supportedClaims ?? []), ...(res?.conditionalClaims ?? [])];
  const bySubject = new Map<
    string,
    {
      id: string;
      label: string;
      location: string;
      kind: "pdf" | "xlsx" | "policy" | "sla";
      excerpt: string;
      cited: boolean;
      isPrice: boolean;
      facts: string[];
    }
  >();

  for (const claim of allClaims) {
    const primaryRef = claim.evidenceRefs?.[0];
    if (!primaryRef) continue;
    const subjectKey = claim.subjectId || claim.subjectCode || claim.subjectTitle || primaryRef.evidenceId;
    const isCited = claim.evidenceRefs.some((r) => citedInText.has(r.evidenceId.toLowerCase()));
    const isPrice = claim.field === "price" || claim.field === "service_rate";
    const factSnippet = `${claim.field.replace(/[._]/g, " ")}: ${claim.typedValue}`;
    const shortLabel =
      claim.subjectCode && claim.subjectCode.length <= 24 && !claim.subjectCode.includes(" ")
        ? claim.subjectCode
        : (claim.subjectTitle || claim.subjectCode || claim.field).slice(0, 34);
    const fullTitle = claim.subjectTitle && claim.subjectCode && claim.subjectCode !== claim.subjectTitle
      ? `${claim.subjectTitle} (${claim.subjectCode})`
      : claim.subjectTitle || claim.subjectCode || claim.field;

    const existing = bySubject.get(subjectKey);
    if (!existing) {
      bySubject.set(subjectKey, {
        id: primaryRef.evidenceId,
        label: shortLabel,
        location: isPrice ? claim.typedValue : claim.field.replace(/[._]/g, " "),
        kind: claim.field.includes("policy") ? "policy" : "xlsx",
        excerpt: `${fullTitle} · ${factSnippet}`,
        cited: isCited,
        isPrice,
        facts: [factSnippet],
      });
    } else {
      if (!existing.facts.includes(factSnippet) && existing.facts.length < 3) {
        existing.facts.push(factSnippet);
      }
      if ((isCited && !existing.cited) || (isPrice && !existing.isPrice)) {
        existing.id = primaryRef.evidenceId;
        existing.cited = existing.cited || isCited;
        if (isPrice) {
          existing.isPrice = true;
          existing.location = claim.typedValue;
        }
      }
      existing.excerpt = `${fullTitle} · ${existing.facts.join(" · ")}`;
    }
  }

  const orderedSubjects = [...bySubject.values()].sort((a, b) => Number(b.cited) - Number(a.cited));
  const citations = orderedSubjects.slice(0, 8).map(({ id, label, location, kind, excerpt }) => ({
    id,
    label,
    location,
    kind,
    excerpt,
  }));
  const evIds = citations.map((c) => c.id);

  const routeSteps = (res?.branchOutcomes ?? [])
    .filter((b) => b.status !== "skipped")
    .map((b, idx) => ({
      id: `${turn.id}-route-${idx}`,
      label: `${formatRouteName(b.route)} · ${b.candidates} match${b.candidates === 1 ? "" : "es"} (${b.duration}ms)`,
      detail: b.safeError ?? (b.candidates > 0 ? "Records verified" : "No direct match"),
      status: b.status === "error" ? ("pending" as const) : ("complete" as const),
    }));

  const cleanDisplayText = rawAnswer
    .replace(/\s*\[ev:[0-9a-f-]{36}\]/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return [
    {
      id: `user-${turn.id}`,
      role: "user",
      timestamp: timeStr,
      text: turn.messageText,
      turnId: turn.id,
      effectiveAudience: turn.effectiveAudience,
    },
    {
      id: `assistant-${turn.id}`,
      role: "assistant",
      timestamp: timeStr,
      text: cleanDisplayText || (turn.status === "running" ? "Verifying workspace knowledge…" : "No verified answer returned."),
      streamPhase: turn.status === "running" || turn.status === "queued" ? "thinking" : "done",
      turnId: turn.id,
      turnStatus: turn.status,
      effectiveAudience: turn.effectiveAudience,
      rfqJobId: res?.rfqJobId ?? null,
      evidenceIds: evIds,
      sources: citations,
      chainOfThought: routeSteps.length > 0 ? routeSteps : undefined,
      errorMessage: turn.errorMessage,
      retryable:
        turn.status === "failed" ||
        Boolean(res?.gaps.some((g) => g.retryable)),
    },
  ];
}

interface AttachedChatFile {
  localId: string;
  fileName: string;
  status: "uploading" | "ready" | "failed";
  progress: number;
  attachmentId?: string;
  error?: string;
}

export function WorkspaceClientView() {
  const {
    knowledgeRoute,
    workspaceId,
    companyName,
    sidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    activeView,
    setActiveView,
    knowledgeDocs,
    setKnowledgeDocs,
    missingRequiredCategories,
    isWorkspaceUnlocked,
    isVerifyingWorkspace,
    workspaceVerificationError,
    retryWorkspaceVerification,
    schedules,
    setSchedules,
    setChatThreads,
    requireApprovalFirst,
    taxModeIndex,
    setTaxModeIndex,
    setUpgradeModalOpen,
    showToast,
    registerChatHandlers,
  } = useWorkspaceShell();
  const access = useWorkspaceAccess();
  const userId = access.user.id;
  const canReadInternal = useCan("knowledge.read_internal");
  const queryClient = useQueryClient();
  const { profile: business } = useBusinessType();
  const requiredLabel = (slug: string) =>
    slug === "products-services" ? business.catalogLabel : KNOWLEDGE_CATEGORIES.find((c) => c.slug === slug)?.label ?? slug;
  const requiredDescription = (slug: string) =>
    slug === "products-services"
      ? business.catalogDescription
      : KNOWLEDGE_CATEGORIES.find((c) => c.slug === slug)?.description ?? "";

  // Header & Subviews
  const [modelIndex, setModelIndex] = React.useState(0);
  const [modelMenuOpen, setModelMenuOpen] = React.useState(false);
  const [librarySearch, setLibrarySearch] = React.useState("");
  const [audience, setAudience] = React.useState<Audience>("buyer");
  const [activeThreadId, setActiveThreadId] = React.useState<string | null>(null);
  const [inspectEvidenceId, setInspectEvidenceId] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  // Interactive Conversation & Quote Card State
  const [messages, setMessages] = React.useState<WorkspaceMessage[]>(() =>
    createInitialMessages(companyName, business)
  );
  const [quoteLines, setQuoteLines] = React.useState<QuoteLineItem[]>(() => [
    ...INITIAL_QUOTE_LINES,
  ]);
  const [quoteApproved, setQuoteApproved] = React.useState(false);
  const [stickToBottom, setStickToBottom] = React.useState(true);

  const [integrations, setIntegrations] = React.useState<
    WorkspaceIntegrationItem[]
  >(() => [...INITIAL_INTEGRATIONS]);

  // Composer State
  const [composerText, setComposerText] = React.useState("");
  const [attachedFiles, setAttachedFiles] = React.useState<AttachedChatFile[]>([]);
  const [attachMenuOpen, setAttachMenuOpen] = React.useState(false);
  const [voiceActive, setVoiceActive] = React.useState(false);

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const scrollViewportRef = React.useRef<HTMLDivElement | null>(null);
  const threadEndRef = React.useRef<HTMLDivElement | null>(null);

  const currentModel = MODEL_OPTIONS[modelIndex % MODEL_OPTIONS.length];
  const currentTax = TAX_MODES[taxModeIndex % TAX_MODES.length];
  const currentApproval = requireApprovalFirst
    ? "Draft First · Gate > ₹30,000"
    : "Direct Draft Mode";
  const currentCitation = "Page + Excel Row Proof";

  // Persist & restore the active thread across browser reloads via sessionStorage keyed by workspace
  const storageKey = `proxipilot.activeThread.${workspaceId}`;
  const loadPersistedThread = React.useCallback(
    async (threadId: string, aud: Audience) => {
      try {
        const detail = await getConversationThread(workspaceId, threadId, aud);
        setActiveThreadId(detail.id);
        if (detail.turns.length > 0) {
          setMessages(detail.turns.flatMap(persistedTurnToMessages));
        } else {
          setMessages(createInitialMessages(companyName, business));
        }
      } catch {
        // Thread may have been deleted or belong to internal scope after role change
        setActiveThreadId(null);
      }
    },
    [business, companyName, workspaceId]
  );

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = window.sessionStorage.getItem(storageKey);
    if (!saved) return;
    let cancelled = false;
    getConversationThread(workspaceId, saved, audience)
      .then((detail) => {
        if (cancelled) return;
        setActiveThreadId(detail.id);
        if (detail.turns.length > 0) {
          setMessages(detail.turns.flatMap(persistedTurnToMessages));
        }
      })
      .catch(() => {
        if (!cancelled) setActiveThreadId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [storageKey, audience, workspaceId]);

  // Keyboard shortcut Escape for local popovers
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModelMenuOpen(false);
        setAttachMenuOpen(false);
        setInspectEvidenceId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const scrollToBottom = React.useCallback((smooth = false) => {
    const el = scrollViewportRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
  }, []);

  const handleViewportScroll = () => {
    const el = scrollViewportRef.current;
    if (!el) return;
    const distanceFromBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight;
    setStickToBottom(distanceFromBottom < 96);
  };

  const submitPrompt = React.useCallback(
    async (promptValue: string) => {
      if (!isWorkspaceUnlocked) {
        showToast(
          `Add Company Info & ${business.catalogLabel} first to unlock chat`
        );
        return;
      }
      if (isSubmitting) return;

      const pendingUploads = attachedFiles.filter((f) => f.status === "uploading");
      if (pendingUploads.length > 0) {
        showToast("Wait for attachment upload to finish before sending");
        return;
      }
      const readyAttachments = attachedFiles.filter((f) => f.status === "ready" && f.attachmentId);
      const trimmed = promptValue.trim();
      if (!trimmed && readyAttachments.length === 0) return;

      const effectivePrompt =
        trimmed || `Process attached RFQ: ${readyAttachments.map((a) => a.fileName).join(", ")}`;
      const now = Date.now();
      const timeStr = new Date(now).toLocaleTimeString("en-IN", {
        hour: "numeric",
        minute: "2-digit",
      });

      const optimisticUserId = `pending-user-${now}`;
      const optimisticAssistantId = `pending-assistant-${now}`;
      const effectiveAud: Audience = canReadInternal ? audience : "buyer";

      setActiveView("chat");
      setStickToBottom(true);
      setIsSubmitting(true);
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== "msg-welcome"),
        {
          id: optimisticUserId,
          role: "user",
          timestamp: timeStr,
          text: effectivePrompt,
          effectiveAudience: effectiveAud,
        },
        {
          id: optimisticAssistantId,
          role: "assistant",
          timestamp: timeStr,
          text: "",
          streamPhase: "thinking",
          progressLabel:
            readyAttachments.length > 0
              ? "Parsing attached RFQ and verifying catalog…"
              : "Checking published company knowledge & prices…",
          effectiveAudience: effectiveAud,
        },
      ]);
      setComposerText("");
      setAttachedFiles([]);
      setAttachMenuOpen(false);
      window.requestAnimationFrame(() => scrollToBottom(true));

      try {
        const persisted = await submitConversationTurn(workspaceId, {
          threadId: activeThreadId ?? undefined,
          message: effectivePrompt,
          attachmentIds: readyAttachments.map((a) => a.attachmentId!),
          requestedAudience: effectiveAud,
        });

        setActiveThreadId(persisted.threadId);
        if (typeof window !== "undefined") {
          window.sessionStorage.setItem(storageKey, persisted.threadId);
        }

        const renderedPair = persistedTurnToMessages(persisted);
        setMessages((prev) => {
          const withoutPending = prev.filter(
            (m) => m.id !== optimisticUserId && m.id !== optimisticAssistantId
          );
          return [...withoutPending, ...renderedPair];
        });

        setChatThreads((prev) => [
          {
            id: persisted.threadId,
            title:
              effectivePrompt.length > 36
                ? `${effectivePrompt.slice(0, 36)}…`
                : effectivePrompt,
            preview: `${effectiveAud === "internal" ? "Internal" : "Buyer-safe"} · ${persisted.status}`,
            timestamp: timeStr,
          },
          ...prev.filter((t) => t.id !== persisted.threadId).slice(0, 15),
        ]);
        void queryClient.invalidateQueries({
          queryKey: conversationQueryKeys(userId, workspaceId).threads(),
        });
      } catch (err) {
        const msg = describeApiError(err, "Could not complete this turn.");
        setMessages((prev) =>
          prev.map((m) =>
            m.id === optimisticAssistantId
              ? {
                  ...m,
                  streamPhase: "done",
                  text: `Request failed: ${msg}`,
                  errorMessage: msg,
                  retryable: true,
                }
              : m
          )
        );
        showToast(msg);
      } finally {
        setIsSubmitting(false);
        window.requestAnimationFrame(() => scrollToBottom(true));
      }
    },
    [
      activeThreadId,
      attachedFiles,
      audience,
      business.catalogLabel,
      canReadInternal,
      isSubmitting,
      isWorkspaceUnlocked,
      queryClient,
      scrollToBottom,
      setActiveView,
      setChatThreads,
      showToast,
      storageKey,
      userId,
      workspaceId,
    ]
  );

  const handleRetryTurn = React.useCallback(
    async (turnId: string, msgId: string) => {
      const effectiveAud: Audience = canReadInternal ? audience : "buyer";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, streamPhase: "thinking", progressLabel: "Retrying affected requirements…" }
            : m
        )
      );
      try {
        const updated = await retryConversationTurn(workspaceId, turnId, effectiveAud);
        const [, assistantView] = persistedTurnToMessages(updated);
        setMessages((prev) =>
          prev.map((m) => (m.id === msgId ? assistantView : m))
        );
        showToast("Updated turn with retried results");
      } catch (err) {
        const msg = describeApiError(err, "Retry failed");
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId ? { ...m, streamPhase: "done", errorMessage: msg } : m
          )
        );
        showToast(msg);
      }
    },
    [audience, canReadInternal, showToast, workspaceId]
  );

  const handleNewChat = React.useCallback(() => {
    setActiveThreadId(null);
    if (typeof window !== "undefined") {
      window.sessionStorage.removeItem(storageKey);
    }
    setActiveView("chat");
    setStickToBottom(true);
    setMessages(createInitialMessages(companyName, business));
    setMobileSidebarOpen(false);
    showToast("Started clean session");
  }, [business, companyName, setActiveView, setMobileSidebarOpen, showToast, storageKey]);

  const handleSelectThread = React.useCallback(
    (thread: ChatThreadSummary) => {
      setActiveView("chat");
      setStickToBottom(true);
      setMobileSidebarOpen(false);
      if (typeof window !== "undefined") {
        window.sessionStorage.setItem(storageKey, thread.id);
      }
      void loadPersistedThread(thread.id, canReadInternal ? audience : "buyer");
      showToast(`Loaded thread: ${thread.title}`);
    },
    [audience, canReadInternal, loadPersistedThread, setActiveView, setMobileSidebarOpen, showToast, storageKey]
  );

  React.useEffect(() => {
    registerChatHandlers({
      onNewChat: handleNewChat,
      onSubmitPrompt: submitPrompt,
      onLoadPromptSeed: (promptSeed: string) => {
        setActiveView("chat");
        setComposerText(promptSeed);
      },
      onSelectThread: handleSelectThread,
    });
    return () => registerChatHandlers(null);
  }, [
    handleNewChat,
    handleSelectThread,
    registerChatHandlers,
    setActiveView,
    submitPrompt,
  ]);

  const handleUpdateQty = (lineId: string, delta: number) => {
    setQuoteLines((prev) =>
      prev.map((line) =>
        line.id === lineId
          ? { ...line, qty: Math.max(1, line.qty + delta) }
          : line
      )
    );
    setQuoteApproved(false);
  };

  const handleExportPdf = () => {
    showToast(
      quoteApproved
        ? `Generated Final Quote PDF for ${companyName}`
        : `Previewed Draft Quote for ${companyName}`
    );
  };

  const handleRouteApproval = () => {
    setQuoteApproved((prev) => {
      const next = !prev;
      showToast(
        next
          ? "Quotation approved & signed off cleanly"
          : "Reopened > ₹30k approval gate check"
      );
      return next;
    });
  };

  const handlePinMessage = (msgId: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, pinned: !m.pinned } : m))
    );
    showToast("Updated pinned draft list");
  };

  const handleFeedback = (msgId: string, vote: "up" | "down") => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId ? { ...m, feedback: m.feedback === vote ? null : vote } : m
      )
    );
    showToast(vote === "up" ? "Marked response helpful" : "Feedback recorded");
  };

  const handleSaveCheckpoint = (msgId: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, hasCheckpoint: true } : m))
    );
    showToast("Saved conversation checkpoint");
  };

  const handleRestoreCheckpoint = (msgIndex: number) => {
    setMessages((prev) => prev.slice(0, msgIndex + 1));
    showToast("Restored workspace state to checkpoint");
  };

  const handleConfirmationDecision = (
    msgId: string,
    decision: "approved" | "rejected"
  ) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.confirmation
          ? {
              ...m,
              confirmation: { ...m.confirmation, status: decision },
            }
          : m
      )
    );
    if (decision === "approved") {
      setQuoteApproved(true);
      showToast("Approved > ₹30,000 gate & unlocked quote issuance");
    } else {
      setQuoteApproved(false);
      showToast("Held quote draft for internal review");
    }
  };

  const handleRegenerateTurn = (msgIndex: number) => {
    const prevUser = [...messages]
      .slice(0, msgIndex)
      .reverse()
      .find((m) => m.role === "user");
    if (prevUser) {
      submitPrompt(prevUser.text);
    } else {
      showToast("Regenerated active turn");
    }
  };

  const handleToggleAlarmChannel = (
    scheduleId: string,
    channel: keyof ScheduleReminderItem["alarms"]
  ) => {
    setSchedules((prev) =>
      prev.map((sch) =>
        sch.id === scheduleId
          ? {
              ...sch,
              alarms: {
                ...sch.alarms,
                [channel]: !sch.alarms[channel],
              },
            }
          : sch
      )
    );
    setMessages((prev) =>
      prev.map((m) =>
        m.scheduleItem && m.scheduleItem.id === scheduleId
          ? {
              ...m,
              scheduleItem: {
                ...m.scheduleItem,
                alarms: {
                  ...m.scheduleItem.alarms,
                  [channel]: !m.scheduleItem.alarms[channel],
                },
              },
            }
          : m
      )
    );
    showToast("Updated reminder alarm channels");
  };

  const handleToggleIntegration = (integrationId: string) => {
    setIntegrations((prev) =>
      prev.map((item) =>
        item.id === integrationId
          ? {
              ...item,
              connected: !item.connected,
              detailLabel: !item.connected
                ? "Connected & syncing"
                : "Disconnected",
            }
          : item
      )
    );
    showToast("Updated workspace integration");
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    const selected = Array.from(files);
    setAttachMenuOpen(false);
    event.target.value = "";

    for (const file of selected) {
      const localId = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setAttachedFiles((prev) => [
        ...prev,
        { localId, fileName: file.name, status: "uploading", progress: 5 },
      ]);
      try {
        const uploaded = await uploadConversationAttachment(workspaceId, file, {
          threadId: activeThreadId,
          onProgress: (pct) => {
            setAttachedFiles((prev) =>
              prev.map((item) =>
                item.localId === localId ? { ...item, progress: pct } : item
              )
            );
          },
        });
        setAttachedFiles((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? { ...item, status: "ready", progress: 100, attachmentId: uploaded.attachmentId }
              : item
          )
        );
        const newDoc: KnowledgeDocItem = {
          id: uploaded.attachmentId,
          fileName: uploaded.fileName,
          docType: uploaded.format === "xlsx" || uploaded.format === "csv" ? "XLSX" : "PDF",
          category: "Chat attachment",
          pagesOrRows: "Uploaded privately to this chat",
          updatedAt: "Just now",
          status: "Ready",
        };
        setKnowledgeDocs((prev) => [newDoc, ...prev]);
        showToast(`Uploaded ${uploaded.fileName} (ready to send)`);
      } catch (err) {
        const msg = describeApiError(err, `Failed to upload ${file.name}`);
        setAttachedFiles((prev) =>
          prev.map((item) =>
            item.localId === localId ? { ...item, status: "failed", error: msg } : item
          )
        );
        showToast(msg);
      }
    }
  };

  const filteredKnowledgeDocs = knowledgeDocs.filter(
    (doc) =>
      !librarySearch.trim() ||
      doc.fileName.toLowerCase().includes(librarySearch.toLowerCase()) ||
      doc.category.toLowerCase().includes(librarySearch.toLowerCase())
  );

  return (
    <main className={styles.centerStage}>
          {/* Top Floating Header Bar */}
          <header className={styles.topFloatingHeader}>
            <div className={styles.headerLeftGroup}>
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(true)}
                className={styles.mobileToggleBtn}
                aria-label="Open workspace navigation"
              >
                <PanelLeft size={16} aria-hidden="true" />
              </button>

              {sidebarCollapsed ? (
                <button
                  type="button"
                  onClick={() => setMobileSidebarOpen(true)}
                  className={styles.desktopReopenBtn}
                  aria-label="Open sidebar drawer"
                >
                  <PanelLeft size={16} aria-hidden="true" />
                </button>
              ) : null}

              <div className={styles.modelSelectorWrap}>
                <button
                  type="button"
                  onClick={() => setModelMenuOpen((prev) => !prev)}
                  aria-expanded={modelMenuOpen}
                  className={styles.modelTriggerBtn}
                >
                  <span className={styles.brandOrbIcon}>
                    <Image
                      src="/android-chrome-192x192.png"
                      alt=""
                      width={18}
                      height={18}
                    />
                  </span>
                  <span>{currentModel.label}</span>
                  <ChevronDown size={14} aria-hidden="true" />
                </button>

                <AnimatePresence>
                  {modelMenuOpen ? (
                    <motion.div
                      initial={{ opacity: 0, y: -6, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -6, scale: 0.97 }}
                      transition={{ duration: 0.16 }}
                      className={styles.modelDropdownPopover}
                    >
                      {MODEL_OPTIONS.map((opt, idx) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setModelIndex(idx);
                            setModelMenuOpen(false);
                            showToast(`Switched engine to ${opt.label}`);
                          }}
                          className={`${styles.modelOptionBtn} ${
                            idx === modelIndex ? styles.modelOptionActive : ""
                          }`}
                        >
                          <span>{opt.label}</span>
                          <span className={styles.regionCodePill}>
                            {opt.badge}
                          </span>
                        </button>
                      ))}
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>

              <span className={styles.workspaceIdentityPill}>
                <span className={styles.liveGreenDot} aria-hidden="true" />
                <span>{companyName}</span>
              </span>
            </div>

            <div className={styles.headerRightGroup}>
              {canReadInternal ? (
                <button
                  type="button"
                  onClick={() => {
                    const next: Audience = audience === "buyer" ? "internal" : "buyer";
                    setAudience(next);
                    showToast(
                      next === "internal"
                        ? "Switched to Internal view (authorized)"
                        : "Switched to Buyer-safe view"
                    );
                  }}
                  className={styles.composerToolBtn}
                  title="Switch retrieval visibility scope"
                >
                  <ShieldCheck size={13} aria-hidden="true" />
                  <span>{audience === "internal" ? "Internal" : "Buyer-safe"}</span>
                </button>
              ) : null}

              <ContextMeterPill
                docCount={knowledgeDocs.length}
                usedTokensLabel="Live RAG"
                className="hidden sm:inline-flex"
              />

              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => setUpgradeModalOpen(true)}
                className={styles.upgradeActionBtn}
              >
                <Zap size={14} aria-hidden="true" />
                <span>
                  Upgrade
                  <span className={styles.upgradeWorkspaceExtra}>
                    {" "}
                    workspace
                  </span>
                </span>
              </motion.button>

              <button
                type="button"
                onClick={() => setMobileInspectorOpen(true)}
                className={styles.mobileInspectorToggleBtn}
                aria-label="Open workspace inspector controls"
              >
                <SlidersHorizontal size={16} aria-hidden="true" />
              </button>
            </div>
          </header>

          {/* Hero-Section Matched Chatbox Container (Full Height Message Scroller) */}
          <div className={styles.centerChatFrame}>
            <div className={styles.chatHeroGlowLeft} aria-hidden="true" />
            <div className={styles.chatHeroGlowRight} aria-hidden="true" />

            <div
              ref={scrollViewportRef}
              onScroll={handleViewportScroll}
              className={styles.centerScrollViewport}
            >
              <div className={styles.threadContainer}>
                {isVerifyingWorkspace && activeView !== "integrations" ? (
                  <motion.section
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    aria-label="Verifying workspace knowledge"
                    aria-busy="true"
                    className="mx-auto flex w-full max-w-[700px] flex-col gap-6 px-2 py-6"
                  >
                    {/* Live status pill */}
                    <div className="flex items-center justify-between gap-3">
                      <div className="inline-flex items-center gap-2.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 py-1.5 shadow-[var(--shadow-xs)]">
                        <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />
                        <span className="text-xs font-medium text-[var(--text-secondary)]">
                          {workspaceVerificationError
                            ? "Reconnecting to verify workspace knowledge…"
                            : "Verifying workspace & knowledge base…"}
                        </span>
                      </div>
                      {workspaceVerificationError ? (
                        <button
                          type="button"
                          onClick={retryWorkspaceVerification}
                          className={styles.composerToolBtn}
                        >
                          <RefreshCw size={12} aria-hidden="true" />
                          <span>Retry now</span>
                        </button>
                      ) : null}
                    </div>

                    {/* Wireframe assistant message card */}
                    <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)]/85 p-5 shadow-[var(--shadow-xs)] backdrop-blur-sm">
                      <div className="flex items-center gap-2.5">
                        <div className="h-6 w-6 animate-pulse rounded-full bg-[var(--surface-sheet-muted)]" />
                        <div className="h-3 w-24 animate-pulse rounded-full bg-[var(--surface-sheet-muted)]" />
                        <div className="h-2.5 w-14 animate-pulse rounded-full bg-[var(--surface-sheet-muted)] opacity-70" />
                      </div>
                      <div className="flex flex-col gap-2.5 pt-1">
                        <div className="h-3.5 w-[92%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)]" />
                        <div className="h-3.5 w-[80%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)]" />
                        <div className="h-3.5 w-[64%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)]" />
                      </div>
                      <div className="flex flex-wrap gap-2 pt-2">
                        <div className="h-6 w-28 animate-pulse rounded-full bg-[var(--surface-sheet-muted)] opacity-80" />
                        <div className="h-6 w-36 animate-pulse rounded-full bg-[var(--surface-sheet-muted)] opacity-80" />
                        <div className="h-6 w-24 animate-pulse rounded-full bg-[var(--surface-sheet-muted)] opacity-70" />
                      </div>
                    </div>

                    {/* Wireframe user bubble (right-aligned) */}
                    <div className="ml-auto flex w-[62%] max-w-[360px] flex-col gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)]/70 p-4">
                      <div className="h-3 w-[85%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)]" />
                      <div className="h-3 w-[55%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)] opacity-80" />
                    </div>

                    {/* Wireframe follow-up assistant response & source bar */}
                    <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)]/80 p-5">
                      <div className="flex items-center gap-2.5">
                        <div className="h-6 w-6 animate-pulse rounded-full bg-[var(--surface-sheet-muted)]" />
                        <div className="h-3 w-20 animate-pulse rounded-full bg-[var(--surface-sheet-muted)]" />
                      </div>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div className="h-16 animate-pulse rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)]/60" />
                        <div className="h-16 animate-pulse rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)]/60" />
                      </div>
                      <div className="h-8 w-52 animate-pulse rounded-xl bg-[var(--surface-sheet-muted)]/75" />
                    </div>
                  </motion.section>
                ) : !isWorkspaceUnlocked && activeView !== "integrations" ? (
                  <motion.section
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    aria-label="Required Knowledge Setup"
                    style={{
                      margin: "auto",
                      maxWidth: "540px",
                      width: "100%",
                      borderRadius: "20px",
                      border: "1px solid var(--border-default)",
                      background: "var(--surface-card)",
                      boxShadow: "var(--shadow-sm)",
                      padding: "24px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "14px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <span
                        style={{
                          width: "38px",
                          height: "38px",
                          borderRadius: "12px",
                          background: "rgba(99, 102, 241, 0.14)",
                          color: "#6366f1",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Lock size={18} aria-hidden="true" />
                      </span>
                      <div>
                        <h2 style={{ margin: 0, fontSize: "1.06rem", fontWeight: 700 }}>
                          Essential Knowledge Setup Required
                        </h2>
                        <p className={styles.subViewMeta} style={{ margin: "2px 0 0" }}>
                          Complete both required categories to unlock AI Chat, Quotes, Reminders &amp; Workflows
                        </p>
                      </div>
                    </div>

                    <BusinessTypePrompt />

                    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                      {REQUIRED_KNOWLEDGE_CATEGORIES.map((reqSlug, idx) => {
                        const meta = KNOWLEDGE_CATEGORIES.find(
                          (c) => c.slug === reqSlug
                        )!;
                        const isMissing =
                          missingRequiredCategories.includes(reqSlug);
                        return (
                          <Link
                            key={reqSlug}
                            href={`${knowledgeRoute}/${reqSlug}/upload`}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "10px",
                              padding: "11px 14px",
                              borderRadius: "12px",
                              border: "1px solid var(--border-subtle)",
                              background: "var(--surface-sheet-muted)",
                              textDecoration: "none",
                              color: "var(--text-primary)",
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                              {isMissing ? (
                                <span
                                  style={{
                                    width: "22px",
                                    height: "22px",
                                    borderRadius: "9999px",
                                    border: "1.5px solid #f59e0b",
                                    color: "#f59e0b",
                                    fontSize: "0.72rem",
                                    fontWeight: 700,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                  }}
                                >
                                  {idx + 1}
                                </span>
                              ) : (
                                <CheckCircle2 size={20} color="#10b981" aria-hidden="true" />
                              )}
                              <div>
                                <div style={{ fontSize: "0.84rem", fontWeight: 700 }}>
                                  {requiredLabel(meta.slug)}
                                </div>
                                <div style={{ fontSize: "0.72rem", color: "var(--text-tertiary)" }}>
                                  {requiredDescription(meta.slug)}
                                </div>
                              </div>
                            </div>
                            <span
                              style={{
                                fontSize: "0.72rem",
                                fontWeight: 700,
                                color: isMissing ? "#6366f1" : "#10b981",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {isMissing ? "Set up →" : "Completed ✓"}
                            </span>
                          </Link>
                        );
                      })}
                    </div>

                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                      <span className={styles.messageMetaTime}>
                        {REQUIRED_KNOWLEDGE_CATEGORIES.length -
                          missingRequiredCategories.length}
                        /{REQUIRED_KNOWLEDGE_CATEGORIES.length} required categories completed
                      </span>
                      <Link
                        href={`${knowledgeRoute}/${missingRequiredCategories[0] ?? "company-info"}/upload`}
                        className={styles.sendActionBtn}
                        style={{ textDecoration: "none" }}
                      >
                        <Upload size={14} aria-hidden="true" />
                        <span>
                          Upload{" "}
                          {requiredLabel(missingRequiredCategories[0] ?? "company-info")}
                        </span>
                        <ArrowRight size={14} aria-hidden="true" />
                      </Link>
                    </div>
                  </motion.section>
                ) : activeView === "chat" ? (
                  <>
                    {messages.map((msg, msgIndex) =>
                      msg.role === "user" ? (
                        <motion.div
                          key={msg.id}
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.28 }}
                          className={styles.userMessageRow}
                        >
                          <div className={styles.userMetaStrip}>
                            <div className={styles.messageMicroActions}>
                              <button
                                type="button"
                                onClick={() => {
                                  setComposerText(msg.text);
                                  showToast("Loaded prompt into composer");
                                }}
                                className={styles.microIconBtn}
                                aria-label="Edit prompt"
                              >
                                <Edit2 size={13} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handlePinMessage(msg.id)}
                                className={`${styles.microIconBtn} ${
                                  msg.pinned ? styles.microIconBtnPinned : ""
                                }`}
                                aria-label="Pin prompt"
                              >
                                <Pin size={13} aria-hidden="true" />
                              </button>
                            </div>
                            <span className={styles.senderRoleTag}>
                              <span
                                className={styles.senderRoleDot}
                                aria-hidden="true"
                              />
                              You
                            </span>
                            <span className={styles.messageMetaTime}>
                              · {msg.timestamp}
                            </span>
                          </div>
                          <div className={styles.userBubbleWrap}>
                            <p className={styles.userText}>{msg.text}</p>
                          </div>
                        </motion.div>
                      ) : (
                        <motion.div
                          key={msg.id}
                          initial={{ opacity: 0, y: 12 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.3 }}
                          className={styles.assistantMessageRow}
                        >
                          <div className={styles.assistantHeaderMeta}>
                            <span className={styles.assistantAvatar}>
                              <Image
                                src="/android-chrome-192x192.png"
                                alt=""
                                width={15}
                                height={15}
                              />
                            </span>
                            <span className={styles.assistantRoleName}>
                              proxipilot
                            </span>
                            <span className={styles.messageMetaTime}>
                              · {msg.timestamp}
                            </span>
                          </div>

                          {msg.reasoning ? (
                            <Reasoning
                              durationLabel={msg.reasoning.durationLabel}
                              summaryLines={msg.reasoning.steps}
                              isStreaming={
                                msg.streamPhase === "thinking" ||
                                msg.streamPhase === "tooling"
                              }
                            />
                          ) : null}

                          {msg.streamPhase === "thinking" ? (
                            <ShimmerText className="py-1">
                              {msg.progressLabel || `Verifying ${companyName} published records…`}
                            </ShimmerText>
                          ) : null}

                          {msg.text ? (
                            <div className={styles.assistantBodyText}>
                              {renderFormattedAssistantText(msg.text)}
                              {msg.streamPhase !== "text" &&
                              msg.sources &&
                              msg.sources.length > 0 ? (
                                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                  {msg.sources.slice(0, 6).map((src, sIdx) => (
                                    <InlineCitationChip
                                      key={src.id}
                                      index={sIdx + 1}
                                      source={src}
                                      onSelect={(chosen) => setInspectEvidenceId(chosen.id)}
                                    />
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          ) : null}

                          {msg.rfqJobId ? (
                            <RfqLedgerCard
                              userId={userId}
                              workspaceId={workspaceId}
                              rfqJobId={msg.rfqJobId}
                              audience={msg.effectiveAudience ?? audience}
                              onInspectEvidence={(eid) => setInspectEvidenceId(eid)}
                              onToast={showToast}
                            />
                          ) : null}

                          {msg.retryable && msg.turnId && msg.streamPhase === "done" ? (
                            <div style={{ marginTop: "6px" }}>
                              <button
                                type="button"
                                onClick={() => void handleRetryTurn(msg.turnId!, msg.id)}
                                className={styles.composerToolBtn}
                              >
                                <RefreshCw size={12} aria-hidden="true" />
                                <span>Retry unresolved items</span>
                              </button>
                            </div>
                          ) : null}

                          {msg.chainOfThought &&
                          msg.chainOfThought.length > 0 ? (
                            <ChainOfThought
                              title="Verification details"
                              steps={msg.chainOfThought}
                              defaultOpen={false}
                            />
                          ) : null}

                          {msg.toolCalls && msg.toolCalls.length > 0
                            ? msg.toolCalls.map((toolCall) => (
                                <ToolCallCard key={toolCall.id} tool={toolCall} />
                              ))
                            : null}

                          {msg.plan ? (
                            <Plan
                              title={msg.plan.title}
                              subtitle={msg.plan.subtitle}
                              items={msg.plan.items}
                            />
                          ) : null}

                          {msg.fileTree ? (
                            <FileTree
                              folderName={msg.fileTree.folderName}
                              files={msg.fileTree.files}
                              onSelectFile={(fileName) =>
                                submitPrompt(
                                  `Check latest approved clauses in ${fileName}`
                                )
                              }
                            />
                          ) : null}

                          {msg.codeArtifact ? (
                            <CodeBlock
                              title={msg.codeArtifact.title}
                              code={msg.codeArtifact.code}
                            />
                          ) : null}

                          {msg.hasQuoteCard ? (
                            <WorkspaceQuoteCard
                              lines={quoteLines}
                              taxRate={currentTax.rate}
                              taxLabel={currentTax.label}
                              citationMode={currentCitation}
                              approvalRule={currentApproval}
                              isApproved={quoteApproved}
                              onUpdateQty={handleUpdateQty}
                              onExportPdf={handleExportPdf}
                              onRouteApproval={handleRouteApproval}
                            />
                          ) : null}

                          {msg.productMatches &&
                          msg.productMatches.length > 0 ? (
                            <ProductLookupCards
                              matches={msg.productMatches}
                              onCreateDraftFromProduct={(prod) =>
                                submitPrompt(
                                  `Create a verified draft quote for 5 units of ${prod.sku} (${prod.productName}) for human approval first`
                                )
                              }
                              onDraftProductEmail={(prod) =>
                                submitPrompt(
                                  `Draft a formatted email sharing specs, HSN ${prod.hsnCode}, and price ${formatInr(prod.unitPriceInr)} for ${prod.productName}`
                                )
                              }
                            />
                          ) : null}

                          {msg.emailDraft ? (
                            <FormattedEmailCard
                              draft={msg.emailDraft}
                              onCopyEmail={(plain) => {
                                if (
                                  typeof navigator !== "undefined" &&
                                  navigator.clipboard
                                ) {
                                  navigator.clipboard
                                    .writeText(plain)
                                    .catch(() => {});
                                }
                                showToast("Copied formatted email draft");
                              }}
                              onSendViaIntegration={(draft) =>
                                showToast(
                                  `Queued email "${draft.subject.slice(0, 32)}…" via Gmail integration`
                                )
                              }
                            />
                          ) : null}

                          {msg.scheduleItem ? (
                            <ScheduleReminderCard
                              schedule={msg.scheduleItem}
                              onToggleAlarmChannel={handleToggleAlarmChannel}
                            />
                          ) : null}

                          {msg.confirmation ? (
                            <Confirmation
                              title={msg.confirmation.title}
                              description={msg.confirmation.description}
                              status={msg.confirmation.status}
                              onApprove={() =>
                                handleConfirmationDecision(msg.id, "approved")
                              }
                              onReject={() =>
                                handleConfirmationDecision(msg.id, "rejected")
                              }
                            />
                          ) : null}

                          {(!msg.streamPhase || msg.streamPhase === "done") &&
                          msg.sources &&
                          msg.sources.length > 0 ? (
                            <Sources
                              sources={msg.sources}
                              onInspectSource={(src) => setInspectEvidenceId(src.id)}
                            />
                          ) : null}

                          {msg.hasCheckpoint ? (
                            <CheckpointBanner
                              label={msg.timestamp}
                              onRestore={() => handleRestoreCheckpoint(msgIndex)}
                            />
                          ) : null}

                          {!msg.streamPhase || msg.streamPhase === "done" ? (
                            <MessageActions
                              onCopy={() => {
                                if (
                                  typeof navigator !== "undefined" &&
                                  navigator.clipboard
                                ) {
                                  navigator.clipboard
                                    .writeText(msg.text)
                                    .catch(() => {});
                                }
                                showToast("Copied response to clipboard");
                              }}
                              onRegenerate={() =>
                                handleRegenerateTurn(msgIndex)
                              }
                              onSaveCheckpoint={() =>
                                handleSaveCheckpoint(msg.id)
                              }
                              feedback={msg.feedback}
                              onFeedback={(vote) =>
                                handleFeedback(msg.id, vote)
                              }
                            />
                          ) : null}

                          {(!msg.streamPhase || msg.streamPhase === "done") &&
                          msgIndex === messages.length - 1 &&
                          msg.suggestions &&
                          msg.suggestions.length > 0 ? (
                            <Suggestions
                              items={msg.suggestions}
                              onSelect={(suggestionText) =>
                                submitPrompt(suggestionText)
                              }
                            />
                          ) : null}
                        </motion.div>
                      )
                    )}
                  </>
              ) : activeView === "library" ? (
                <motion.section
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  aria-label="Knowledge and Product Catalog"
                  style={{ display: "flex", flexDirection: "column", gap: "14px" }}
                >
                  <div className={styles.subViewHeaderRow}>
                    <div>
                      <h2 className={styles.subViewTitle} style={{ fontSize: "1.05rem" }}>
                        {companyName} Knowledge &amp; {business.catalogLabel}
                      </h2>
                      <p className={styles.subViewMeta}>
                        Ask about your policies or find {business.itemNounPlural} by description
                      </p>
                    </div>
                    <Link href={knowledgeRoute} className={styles.composerToolBtn} style={{ textDecoration: "none" }}>
                      <Upload size={14} aria-hidden="true" />
                      <span>Add knowledge</span>
                    </Link>
                  </div>

                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <input
                      type="text"
                      value={librarySearch}
                      onChange={(e) => setLibrarySearch(e.target.value)}
                      placeholder={`Filter files or describe a ${business.itemNoun} in your own words…`}
                      className={styles.commandInput}
                      style={{ flex: 1, minWidth: "220px" }}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        submitPrompt(
                          librarySearch.trim()
                            ? `Find the ${business.itemNoun} that matches: ${librarySearch.trim()}`
                            : business.starterPrompts[0]
                        )
                      }
                      className={styles.sendActionBtn}
                    >
                      <span>Search with AI</span>
                    </button>
                  </div>

                  {filteredKnowledgeDocs.length === 0 ? (
                    <div className={styles.subViewCard} style={{ textAlign: "center" }}>
                      <p className={styles.subViewTitle}>
                        {librarySearch.trim() ? "No files match that filter" : "Nothing in your knowledge base yet"}
                      </p>
                      <p className={styles.subViewMeta}>
                        {librarySearch.trim()
                          ? "Try another word, or ask the AI directly."
                          : `Add Company Info and your ${business.catalogLabel.toLowerCase()} in the Knowledge hub. Drop files there and we'll sort them for you.`}
                      </p>
                      {!librarySearch.trim() ? (
                        <Link href={knowledgeRoute} className={styles.sendActionBtn} style={{ textDecoration: "none", alignSelf: "center", marginTop: 8 }}>
                          <Upload size={14} aria-hidden="true" />
                          <span>Open Knowledge hub</span>
                        </Link>
                      ) : null}
                    </div>
                  ) : null}

                  <div className={styles.panelViewGrid}>
                    {filteredKnowledgeDocs.map((doc) => (
                      <div key={doc.id} className={styles.subViewCard}>
                        <div className={styles.subViewHeaderRow}>
                          <span className={styles.subViewTitle}>{doc.fileName}</span>
                          <span className={doc.status === "Needs mapping" ? styles.statusPillPending : styles.statusPillApproved}>
                            {doc.status}
                          </span>
                        </div>
                        <p className={styles.subViewMeta}>
                          {doc.category} · {doc.pagesOrRows}
                        </p>
                        <div className={styles.subViewHeaderRow}>
                          <span className={styles.messageMetaTime}>
                            Updated {doc.updatedAt}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              submitPrompt(
                                `Search key details and rules inside ${doc.fileName}`
                              )
                            }
                            className={styles.sourceProofTrigger}
                          >
                            Ask AI
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </motion.section>
              ) : activeView === "projects" ? (
                <motion.section
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  aria-label="RFQ and Draft Quotes"
                  style={{ display: "flex", flexDirection: "column", gap: "14px" }}
                >
                  <div className={styles.subViewHeaderRow}>
                    <div>
                      <h2 className={styles.subViewTitle} style={{ fontSize: "1.05rem" }}>
                        RFQ Intake → Drafts → Final Quotes
                      </h2>
                      <p className={styles.subViewMeta}>
                        Every uploaded RFQ creates a priced Draft for human approval before final Quotation PDF issue
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleNewChat}
                      className={styles.composerToolBtn}
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span>Back to Chat</span>
                    </button>
                  </div>

                  <div className={styles.panelViewGrid}>
                    {INITIAL_QUOTE_PROJECTS.map((proj) => (
                      <div key={proj.id} className={styles.subViewCard}>
                        <div className={styles.subViewHeaderRow}>
                          <span className={styles.quoteIdBadge}>
                            {proj.quoteNumber}
                          </span>
                          <span
                            className={
                              proj.status === "Final Issued"
                                ? styles.statusPillApproved
                                : styles.statusPillPending
                            }
                          >
                            {proj.status}
                          </span>
                        </div>
                        <span className={styles.subViewTitle}>{proj.clientName}</span>
                        <div className={styles.subViewHeaderRow}>
                          <strong style={{ fontSize: "0.95rem" }}>
                            {formatInr(proj.valueInr)}
                          </strong>
                          <button
                            type="button"
                            onClick={() =>
                              submitPrompt(
                                `Open and review draft ${proj.quoteNumber} for ${proj.clientName} prior to final approval`
                              )
                            }
                            className={styles.sourceProofTrigger}
                          >
                            Review Draft
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </motion.section>
              ) : activeView === "schedules" ? (
                <motion.section
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  aria-label="Tasks and Reminders"
                  style={{ display: "flex", flexDirection: "column", gap: "14px" }}
                >
                  <div className={styles.subViewHeaderRow}>
                    <div>
                      <h2 className={styles.subViewTitle} style={{ fontSize: "1.05rem" }}>
                        Scheduled Shipments, Meetings &amp; Follow-ups
                      </h2>
                      <p className={styles.subViewMeta}>
                        Synced across Google Calendar, Clock Alarms, and Email reminders
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        submitPrompt(
                          "Schedule a client follow-up & shipping review tomorrow at 11:00 AM with Google Calendar, clock, and email alarms"
                        )
                      }
                      className={styles.sendActionBtn}
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span>New Schedule</span>
                    </button>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                    {schedules.map((sch) => (
                      <ScheduleReminderCard
                        key={sch.id}
                        schedule={sch}
                        onToggleAlarmChannel={handleToggleAlarmChannel}
                      />
                    ))}
                  </div>
                </motion.section>
              ) : activeView === "tax" ? (
                <motion.section
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  aria-label="Tax and GST Rules"
                  style={{ display: "flex", flexDirection: "column", gap: "14px" }}
                >
                  <div className={styles.subViewHeaderRow}>
                    <div>
                      <h2
                        className={styles.subViewTitle}
                        style={{ fontSize: "1.05rem" }}
                      >
                        Tax &amp; GST Configuration
                      </h2>
                      <p className={styles.subViewMeta}>
                        Select which government tax rate applies by default across quote drafts and PDF totals
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveView("chat")}
                      className={styles.composerToolBtn}
                    >
                      <span>Back to Chat</span>
                    </button>
                  </div>

                  <div className={styles.panelViewGrid}>
                    {TAX_MODES.map((mode, idx) => {
                      const isActive = taxModeIndex === idx;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => {
                            setTaxModeIndex(idx);
                            showToast(`Default tax set to ${mode.label}`);
                          }}
                          className={styles.subViewCard}
                          style={{
                            textAlign: "left",
                            cursor: "pointer",
                            borderColor: isActive
                              ? "var(--selected-violet-border)"
                              : undefined,
                            background: isActive
                              ? "var(--selected-violet-bg)"
                              : undefined,
                          }}
                        >
                          <div className={styles.subViewHeaderRow}>
                            <span className={styles.subViewTitle}>
                              {mode.label}
                            </span>
                            <span
                              className={
                                isActive
                                  ? styles.statusPillApproved
                                  : styles.statusPillPending
                              }
                            >
                              {isActive ? "Active" : `${Math.round(mode.rate * 100)}%`}
                            </span>
                          </div>
                          <p className={styles.subViewMeta}>{mode.sub}</p>
                        </button>
                      );
                    })}
                  </div>

                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <button
                      type="button"
                      onClick={() =>
                        submitPrompt(
                          "Verify GST HSN codes and margin breakup across active quote drafts."
                        )
                      }
                      className={styles.sendActionBtn}
                    >
                      <span>Audit GST &amp; Margin with AI</span>
                    </button>
                  </div>
                </motion.section>
              ) : (
                <motion.section
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  aria-label="Workspace Integrations"
                  style={{ display: "flex", flexDirection: "column", gap: "14px" }}
                >
                  <div className={styles.subViewHeaderRow}>
                    <div>
                      <h2 className={styles.subViewTitle} style={{ fontSize: "1.05rem" }}>
                        Workspace Automations &amp; Integrations
                      </h2>
                      <p className={styles.subViewMeta}>
                        Connect calendars, inboxes, Excel catalogues, alarm triggers, and ERP webhooks for {companyName}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveView("chat")}
                      className={styles.composerToolBtn}
                    >
                      <span>Back to Chat</span>
                    </button>
                  </div>

                  <div className={styles.panelViewGrid}>
                    {integrations.map((intItem) => (
                      <div key={intItem.id} className={styles.subViewCard}>
                        <div className={styles.subViewHeaderRow}>
                          <span className={styles.subViewTitle}>
                            <Plug
                              size={13}
                              style={{ display: "inline", marginRight: 6 }}
                              aria-hidden="true"
                            />
                            {intItem.name}
                          </span>
                          <span
                            className={
                              intItem.connected
                                ? styles.statusPillApproved
                                : styles.statusPillPending
                            }
                          >
                            {intItem.connected ? "Connected" : "Available"}
                          </span>
                        </div>
                        <p className={styles.subViewMeta}>{intItem.description}</p>
                        <div className={styles.subViewHeaderRow}>
                          <span className={styles.messageMetaTime}>
                            {intItem.detailLabel}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleToggleIntegration(intItem.id)}
                            className={styles.sourceProofTrigger}
                          >
                            {intItem.connected ? "Configure" : "Connect"}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </motion.section>
              )}

              <div ref={threadEndRef} />
              </div>
            </div>

            <AnimatePresence>
              {!stickToBottom && activeView === "chat" ? (
                <motion.button
                  type="button"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  onClick={() => {
                    setStickToBottom(true);
                    scrollToBottom(true);
                  }}
                  className={styles.scrollToBottomPill}
                >
                  <ArrowDown size={13} aria-hidden="true" />
                  <span>Latest reply</span>
                </motion.button>
              ) : null}
            </AnimatePresence>
          </div>

          {/* Bottom Floating Composer Card */}
          <div className={styles.composerCard}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.xlsx,.xls,.csv,.doc,.docx"
              multiple
              hidden
              onChange={handleFileUpload}
            />

            <AnimatePresence>
              {attachedFiles.length > 0 ? (
                <motion.div
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className={styles.attachedChipsRow}
                >
                  {attachedFiles.map((file) => (
                    <span key={file.localId} className={styles.attachedChip}>
                      <FileSpreadsheet size={12} aria-hidden="true" />
                      <span>
                        {file.fileName}
                        {file.status === "uploading"
                          ? ` (${file.progress}%)`
                          : file.status === "failed"
                            ? " (Failed)"
                            : " (Ready)"}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setAttachedFiles((prev) =>
                            prev.filter((item) => item.localId !== file.localId)
                          )
                        }
                        className={styles.removeChipBtn}
                        aria-label={`Remove ${file.fileName}`}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </motion.div>
              ) : null}
            </AnimatePresence>

            <div className={styles.composerInputRow}>
              <Sparkles
                size={16}
                className={styles.composerSparkIcon}
                aria-hidden="true"
              />
              <textarea
                rows={2}
                disabled={!isWorkspaceUnlocked || isVerifyingWorkspace}
                value={composerText}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submitPrompt(composerText);
                  }
                }}
                placeholder={
                  isVerifyingWorkspace
                    ? "Verifying your workspace & knowledge base..."
                    : isWorkspaceUnlocked
                      ? "Ask anything about your company, search lakhs of products in Excel, draft emails, upload an RFQ, or schedule alarms..."
                      : `Add Company Info and ${business.catalogLabel} in Knowledge & Catalog to unlock chat...`
                }
                aria-label="Ask proxipilot anything"
                className={styles.composerTextarea}
              />
            </div>

            <div className={styles.composerToolbar}>
              <div className={styles.composerLeftActions}>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => setAttachMenuOpen((prev) => !prev)}
                  className={`${styles.composerToolBtn} ${
                    attachMenuOpen ? styles.composerToolBtnActive : ""
                  }`}
                >
                  <Paperclip size={13} aria-hidden="true" />
                  <span>Attach</span>
                </motion.button>

                <AnimatePresence>
                  {attachMenuOpen ? (
                    <motion.div
                      initial={{ opacity: 0, y: 8, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 8, scale: 0.97 }}
                      transition={{ duration: 0.16 }}
                      className={styles.attachPopover}
                    >
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className={styles.attachOptionBtn}
                      >
                        <Upload size={14} aria-hidden="true" />
                        <span>Upload RFQ (XLSX, CSV, PDF, DOCX)</span>
                      </button>
                    </motion.div>
                  ) : null}
                </AnimatePresence>

                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => {
                    setVoiceActive((prev) => {
                      const next = !prev;
                      showToast(
                        next
                          ? "Voice Ops readout mode enabled"
                          : "Voice Ops muted"
                      );
                      return next;
                    });
                  }}
                  className={`${styles.composerToolBtn} ${
                    voiceActive ? styles.composerToolBtnActive : ""
                  }`}
                >
                  {voiceActive ? (
                    <span className={styles.voiceBarsMini} aria-hidden="true">
                      <span className={styles.voiceBarStick} />
                      <span className={styles.voiceBarStick} />
                      <span className={styles.voiceBarStick} />
                    </span>
                  ) : (
                    <Volume2 size={13} aria-hidden="true" />
                  )}
                  <span>Voice</span>
                </motion.button>
              </div>

              <motion.button
                type="button"
                disabled={!isWorkspaceUnlocked || isSubmitting}
                whileTap={{ scale: 0.96 }}
                onClick={() => void submitPrompt(composerText)}
                className={styles.sendActionBtn}
                style={!isWorkspaceUnlocked || isSubmitting ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
              >
                <Send size={13} aria-hidden="true" />
                <span>{isSubmitting ? "Verifying…" : "Send"}</span>
              </motion.button>
            </div>
          </div>

          <EvidenceInspectorModal
            workspaceId={workspaceId}
            evidenceId={inspectEvidenceId}
            audience={canReadInternal ? audience : "buyer"}
            onClose={() => setInspectEvidenceId(null)}
          />
        </main>
  );
}

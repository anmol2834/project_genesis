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
  FileText,
  Lock,
  PanelLeft,
  Paperclip,
  Pin,
  Plug,
  Plus,
  Send,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Volume2,
  X,
  Zap,
} from "lucide-react";
import {
  INITIAL_INTEGRATIONS,
  INITIAL_QUOTE_LINES,
  INITIAL_QUOTE_PROJECTS,
  KNOWLEDGE_CATEGORIES,
  MODEL_OPTIONS,
  REQUIRED_KNOWLEDGE_CATEGORIES,
  SAMPLE_RFQS,
  TAX_MODES,
  buildAssistantReply,
  formatInr,
  slugToCompanyName,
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
import styles from "./WorkspaceDashboard.module.scss";

function createInitialMessages(companyName: string): WorkspaceMessage[] {
  return [
    {
      id: "msg-seed-user",
      role: "user",
      timestamp: "2:03 PM, Today",
      text: `Analyze Bharat Heavy RFQ using ${companyName}'s catalog & prepare a draft for human approval`,
    },
    {
      id: "msg-seed-assistant",
      role: "assistant",
      timestamp: "2:03 PM, Today",
      text: `Checked your 1,42,800-row Excel product catalog and ${companyName}'s SLA terms. Prepared Draft DRF-2026-1042 below for human review & approval before generating the Final Quote PDF:`,
      citation: "Master_Product_Catalog_142k.xlsx · Row 48,912",
      hasQuoteCard: true,
      reasoning: {
        durationLabel: "0.9s",
        steps: [
          `Verified isolated tenant index for ${companyName}.`,
          "Matched SKUs across 1,42,800 Excel product rows & Q4 contract pricing.",
          "Created Draft DRF-2026-1042 awaiting human sign-off prior to PDF generation.",
        ],
      },
      chainOfThought: [
        {
          id: "seed-cot-1",
          label: "Scanned 1.42L+ product records",
          detail: "Matched ACT-48V-IND (Row 48,912) & MNT-KIT-09 (Row 48,919)",
          status: "complete",
        },
        {
          id: "seed-cot-2",
          label: "Built Draft for Human Approval",
          detail: "Awaiting sign-off (> ₹30k policy) before issuing Quote PDF",
          status: "complete",
        },
      ],
      toolCalls: [
        {
          id: "seed-tool-1",
          toolName: "create_verified_quote_draft",
          status: "requires-approval",
          inputSummary: `tenant="${companyName}", client="Bharat Heavy Systems"`,
          outputSummary: "draftId=DRF-2026-1042, awaitingHumanApproval=true",
        },
      ],
      confirmation: {
        title: "Human Approval Required Before Issuing Quote",
        description:
          "Review Draft DRF-2026-1042 pricing below. Click Approve & Issue to lock rates and generate your Final Quotation PDF.",
        status: "pending",
      },
      sources: [
        {
          id: "seed-src-1",
          label: "Master_Product_Catalog_142k.xlsx",
          location: "Row 48,912",
          excerpt: "ACT-48V-IND verified specs, HSN 8501.31 & ₹8,400 unit price.",
        },
        {
          id: "seed-src-2",
          label: "Enterprise_Master_SLA_2026.pdf",
          location: "Page 4",
          excerpt: "Standard 4-day delivery window & commissioning terms.",
        },
      ],
      suggestions: [
        "Find 48V high-torque actuator in Excel catalog",
        "Draft formatted email to buyer",
        "Schedule shipping tomorrow with alarms",
      ],
    },
  ];
}

export function WorkspaceClientView() {
  const {
    rawSlug,
    knowledgeRoute,
    companyName,
    userName,
    sidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    activeView,
    setActiveView,
    knowledgeDocs,
    setKnowledgeDocs,
    missingRequiredCategories,
    isWorkspaceUnlocked,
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

  // Header & Subviews
  const [modelIndex, setModelIndex] = React.useState(0);
  const [modelMenuOpen, setModelMenuOpen] = React.useState(false);
  const [librarySearch, setLibrarySearch] = React.useState("");

  // Interactive Conversation & Quote Card State
  const [messages, setMessages] = React.useState<WorkspaceMessage[]>(() =>
    createInitialMessages(slugToCompanyName(rawSlug))
  );
  const [quoteLines, setQuoteLines] = React.useState<QuoteLineItem[]>(() => [
    ...INITIAL_QUOTE_LINES,
  ]);
  const [quoteApproved, setQuoteApproved] = React.useState(false);
  const [activeStream, setActiveStream] = React.useState<{
    msgId: string;
    target: Omit<WorkspaceMessage, "id" | "role" | "timestamp">;
    words: string[];
    stage: "thinking" | "tooling" | "text";
    wordCursor: number;
  } | null>(null);
  const [stickToBottom, setStickToBottom] = React.useState(true);

  const [integrations, setIntegrations] = React.useState<
    WorkspaceIntegrationItem[]
  >(() => [...INITIAL_INTEGRATIONS]);

  // Composer State
  const [composerText, setComposerText] = React.useState("");
  const [attachedFiles, setAttachedFiles] = React.useState<string[]>([]);
  const [attachMenuOpen, setAttachMenuOpen] = React.useState(false);
  const [voiceActive, setVoiceActive] = React.useState(false);

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const scrollViewportRef = React.useRef<HTMLDivElement | null>(null);
  const threadEndRef = React.useRef<HTMLDivElement | null>(null);

  const currentModel = MODEL_OPTIONS[modelIndex % MODEL_OPTIONS.length];
  const currentTax = TAX_MODES[taxModeIndex % TAX_MODES.length];
  const currentPricingLabel = "Company Docs + 1.42L SKUs";
  const currentApproval = requireApprovalFirst
    ? "Draft First · Gate > ₹30,000"
    : "Direct Draft Mode";
  const currentCitation = "Page + Excel Row Proof";

  // Keyboard shortcut Escape for local popovers
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModelMenuOpen(false);
        setAttachMenuOpen(false);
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

  React.useEffect(() => {
    if (!activeStream) return;

    if (activeStream.stage === "thinking") {
      const timer = window.setTimeout(() => {
        const hasTools =
          Boolean(activeStream.target.toolCalls?.length) ||
          Boolean(activeStream.target.chainOfThought?.length);

        if (hasTools) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === activeStream.msgId
                ? {
                    ...m,
                    streamPhase: "tooling",
                    toolCalls: activeStream.target.toolCalls?.map((t) => ({
                      ...t,
                      status: "running" as const,
                    })),
                    chainOfThought: activeStream.target.chainOfThought?.map(
                      (s, idx) => ({
                        ...s,
                        status: idx === 0 ? ("active" as const) : ("pending" as const),
                      })
                    ),
                  }
                : m
            )
          );
          setActiveStream((curr) =>
            curr ? { ...curr, stage: "tooling" } : null
          );
        } else {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === activeStream.msgId ? { ...m, streamPhase: "text" } : m
            )
          );
          setActiveStream((curr) =>
            curr ? { ...curr, stage: "text" } : null
          );
        }
      }, 480);
      return () => window.clearTimeout(timer);
    }

    if (activeStream.stage === "tooling") {
      const timer = window.setTimeout(() => {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === activeStream.msgId
              ? {
                  ...m,
                  streamPhase: "text",
                  toolCalls: activeStream.target.toolCalls,
                  chainOfThought: activeStream.target.chainOfThought,
                }
              : m
          )
        );
        setActiveStream((curr) =>
          curr ? { ...curr, stage: "text" } : null
        );
      }, 520);
      return () => window.clearTimeout(timer);
    }

    const timer = window.setTimeout(() => {
      const nextCursor = Math.min(
        activeStream.wordCursor + 3,
        activeStream.words.length
      );
      const partialText = activeStream.words.slice(0, nextCursor).join("");
      const isComplete = nextCursor >= activeStream.words.length;

      setMessages((prev) =>
        prev.map((m) =>
          m.id === activeStream.msgId
            ? {
                ...m,
                ...(isComplete ? activeStream.target : {}),
                text: partialText,
                streamPhase: isComplete ? "done" : "text",
              }
            : m
        )
      );

      if (stickToBottom) {
        window.requestAnimationFrame(() => scrollToBottom(false));
      }

      if (isComplete) {
        if (activeStream.target.scheduleItem) {
          const createdSchedule = activeStream.target.scheduleItem;
          setSchedules((prev) => [createdSchedule, ...prev]);
        }
        setActiveStream(null);
      } else {
        setActiveStream((curr) =>
          curr ? { ...curr, wordCursor: nextCursor } : null
        );
      }
    }, 24);

    return () => window.clearTimeout(timer);
  }, [activeStream, stickToBottom, scrollToBottom, setSchedules]);

  const submitPrompt = React.useCallback(
    (promptValue: string) => {
      if (!isWorkspaceUnlocked) {
        showToast(
          "Upload Company Info & Products & Services first to unlock chat"
        );
        return;
      }
      const trimmed = promptValue.trim();
      if (!trimmed && attachedFiles.length === 0) return;

      const effectivePrompt =
        trimmed || `Analyze attached RFQ: ${attachedFiles.join(", ")}`;
      const now = Date.now();
      const timeStr = new Date(now).toLocaleTimeString("en-IN", {
        hour: "numeric",
        minute: "2-digit",
      });

      const userMsg: WorkspaceMessage = {
        id: `user-${now}`,
        role: "user",
        timestamp: `${timeStr}, Today`,
        text: effectivePrompt,
      };

      const reply = buildAssistantReply(
        effectivePrompt,
        companyName,
        userName,
        currentPricingLabel,
        currentApproval
      );
      const assistantId = `assistant-${now + 1}`;
      const words = reply.text.split(/(\s+)/);

      const streamingAssistantMsg: WorkspaceMessage = {
        id: assistantId,
        role: "assistant",
        timestamp: `${timeStr}, Today`,
        text: "",
        streamPhase: "thinking",
        reasoning: reply.reasoning ?? {
          durationLabel: "0.7s",
          steps: [`Querying ${companyName} isolated rate cards & SLAs.`],
        },
      };

      setActiveView("chat");
      setStickToBottom(true);
      setMessages((prev) => [...prev, userMsg, streamingAssistantMsg]);
      setChatThreads((prev) => [
        {
          id: `thread-${now}`,
          title:
            effectivePrompt.length > 32
              ? `${effectivePrompt.slice(0, 32)}…`
              : effectivePrompt,
          preview: `${companyName} · ${currentPricingLabel}`,
          timestamp: `${timeStr}`,
        },
        ...prev.slice(0, 7),
      ]);
      setComposerText("");
      setAttachedFiles([]);
      setAttachMenuOpen(false);
      setActiveStream({
        msgId: assistantId,
        target: reply,
        words,
        stage: "thinking",
        wordCursor: 0,
      });

      window.requestAnimationFrame(() => scrollToBottom(true));
    },
    [
      attachedFiles,
      companyName,
      userName,
      currentApproval,
      isWorkspaceUnlocked,
      scrollToBottom,
      setActiveView,
      setChatThreads,
      showToast,
    ]
  );

  const handleNewChat = React.useCallback(() => {
    setActiveStream(null);
    setActiveView("chat");
    setStickToBottom(true);
    setMessages(createInitialMessages(companyName));
    setMobileSidebarOpen(false);
    showToast("Started clean quotation session");
  }, [companyName, setActiveView, setMobileSidebarOpen, showToast]);

  const handleSelectThread = React.useCallback(
    (thread: ChatThreadSummary) => {
      setActiveStream(null);
      setActiveView("chat");
      setStickToBottom(true);
      setMobileSidebarOpen(false);
      setMessages([
        {
          id: `hist-u-${thread.id}`,
          role: "user",
          timestamp: thread.timestamp,
          text: thread.title,
        },
        {
          id: `hist-a-${thread.id}`,
          role: "assistant",
          timestamp: thread.timestamp,
          text: `Restored thread context (${thread.preview}) from ${companyName}'s encrypted workspace memory.`,
          citation: "Workspace Thread Archive",
          hasQuoteCard: thread.id === "thread-1",
        },
      ]);
      showToast(`Loaded thread: ${thread.title}`);
    },
    [companyName, setActiveView, setMobileSidebarOpen, showToast]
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

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    const names = Array.from(files).map((f) => f.name);
    setAttachedFiles((prev) => [...prev, ...names]);
    const newDocs: KnowledgeDocItem[] = names.map((name, idx) => ({
      id: `upload-${Date.now()}-${idx}`,
      fileName: name,
      docType: name.toLowerCase().endsWith("xlsx") ? "XLSX" : "PDF",
      category: "Uploaded RFQ",
      pagesOrRows: "Newly indexed",
      updatedAt: "Just now",
      status: "Indexed",
    }));
    setKnowledgeDocs((prev) => [...newDocs, ...prev]);
    setAttachMenuOpen(false);
    showToast(`Indexed ${names[0]} in ${companyName}`);
    event.target.value = "";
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
              <ContextMeterPill
                docCount={knowledgeDocs.length}
                usedTokensLabel="2.8k / 128k"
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
                {!isWorkspaceUnlocked && activeView !== "integrations" ? (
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
                                  {meta.label}
                                </div>
                                <div style={{ fontSize: "0.72rem", color: "var(--text-tertiary)" }}>
                                  {meta.description}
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
                              {isMissing ? "Upload Required →" : "Completed ✓"}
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
                          {
                            KNOWLEDGE_CATEGORIES.find(
                              (c) => c.slug === (missingRequiredCategories[0] ?? "company-info")
                            )?.label
                          }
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
                              Scanning {companyName} rate cards &amp; rules…
                            </ShimmerText>
                          ) : null}

                          {msg.text ? (
                            <p className={styles.assistantBodyText}>
                              {msg.text}
                              {msg.streamPhase === "text" ? (
                                <span
                                  aria-hidden="true"
                                  className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-xs bg-[var(--selected-violet-accent)] align-middle"
                                />
                              ) : null}
                              {msg.streamPhase !== "text" &&
                              msg.sources &&
                              msg.sources.length > 0
                                ? msg.sources.map((src, sIdx) => (
                                    <InlineCitationChip
                                      key={src.id}
                                      index={sIdx + 1}
                                      source={src}
                                      onSelect={(chosen) =>
                                        showToast(
                                          `${chosen.label} · ${chosen.location}`
                                        )
                                      }
                                    />
                                  ))
                                : null}
                            </p>
                          ) : null}

                          {msg.chainOfThought &&
                          msg.chainOfThought.length > 0 ? (
                            <ChainOfThought
                              steps={msg.chainOfThought}
                              defaultOpen={msg.id !== "msg-seed-assistant"}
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
                              onInspectSource={(src) =>
                                submitPrompt(
                                  `Inspect exact clause inside ${src.label} at ${src.location}`
                                )
                              }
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
                        {companyName} Knowledge &amp; Product Catalog
                      </h2>
                      <p className={styles.subViewMeta}>
                        Query company policies or search 1,42,800+ Excel product rows by description
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className={styles.composerToolBtn}
                    >
                      <Upload size={14} aria-hidden="true" />
                      <span>Upload PDF / Excel</span>
                    </button>
                  </div>

                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <input
                      type="text"
                      value={librarySearch}
                      onChange={(e) => setLibrarySearch(e.target.value)}
                      placeholder="Filter indexed files or type an indirect product description (e.g. 48V conveyor motor)..."
                      className={styles.commandInput}
                      style={{ flex: 1, minWidth: "220px" }}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        submitPrompt(
                          librarySearch.trim()
                            ? `Find full product details and Excel row for: ${librarySearch.trim()}`
                            : "Find 48V high-torque conveyor actuator inside Master_Product_Catalog_142k.xlsx"
                        )
                      }
                      className={styles.sendActionBtn}
                    >
                      <span>Search with AI</span>
                    </button>
                  </div>

                  <div className={styles.panelViewGrid}>
                    {filteredKnowledgeDocs.map((doc) => (
                      <div key={doc.id} className={styles.subViewCard}>
                        <div className={styles.subViewHeaderRow}>
                          <span className={styles.subViewTitle}>{doc.fileName}</span>
                          <span className={styles.statusPillApproved}>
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
                  {attachedFiles.map((fileName) => (
                    <span key={fileName} className={styles.attachedChip}>
                      <FileSpreadsheet size={12} aria-hidden="true" />
                      <span>{fileName}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setAttachedFiles((prev) =>
                            prev.filter((item) => item !== fileName)
                          )
                        }
                        className={styles.removeChipBtn}
                        aria-label={`Remove ${fileName}`}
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
                disabled={!isWorkspaceUnlocked}
                value={composerText}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submitPrompt(composerText);
                  }
                }}
                placeholder={
                  isWorkspaceUnlocked
                    ? "Ask anything about your company, search lakhs of products in Excel, draft emails, upload an RFQ, or schedule alarms..."
                    : "Upload Company Info and Products & Services in Knowledge & Catalog to unlock chat..."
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
                        <span>Upload PDF / Excel from computer</span>
                      </button>
                      {SAMPLE_RFQS.map((sample) => (
                        <button
                          key={sample}
                          type="button"
                          onClick={() => {
                            setAttachedFiles((prev) =>
                              prev.includes(sample) ? prev : [...prev, sample]
                            );
                            setAttachMenuOpen(false);
                            showToast(`Attached sample RFQ: ${sample}`);
                          }}
                          className={styles.attachOptionBtn}
                        >
                          <FileText size={14} aria-hidden="true" />
                          <span>{sample}</span>
                        </button>
                      ))}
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
                disabled={!isWorkspaceUnlocked}
                whileTap={{ scale: 0.96 }}
                onClick={() => submitPrompt(composerText)}
                className={styles.sendActionBtn}
                style={!isWorkspaceUnlocked ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
              >
                <Send size={13} aria-hidden="true" />
                <span>Send</span>
              </motion.button>
            </div>
          </div>
        </main>
  );
}

"use client";

import * as React from "react";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowDown,
  ArrowRight,
  CheckCircle2,
  Edit2,
  FileSpreadsheet,
  LayoutTemplate,
  Lock,
  PanelLeft,
  Paperclip,
  Pin,
  Plug,
  Plus,
  RefreshCw,
  Send,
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
  KNOWLEDGE_CATEGORIES,
  REQUIRED_KNOWLEDGE_CATEGORIES,
  formatInr,
  type ChatThreadSummary,
  type KnowledgeDocItem,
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
import { ProxiPilotThinkingLoader } from "./ProxiPilotThinkingLoader";
import { Reasoning } from "../ai-elements/reasoning";
import { ToolCallCard } from "../ai-elements/tool";
import { Suggestions } from "../ai-elements/suggestion";
import { Plan } from "../ai-elements/plan";
import { CheckpointBanner, Confirmation } from "../ai-elements/confirmation";
import { CodeBlock, ContextMeterPill, FileTree } from "../ai-elements/artifacts";
import { MessageActions } from "../ai-elements/message-actions";
import { useBusinessType, useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import { BusinessTypePrompt } from "./BusinessTypeCard";
import { EvidenceInspectorModal } from "./EvidenceInspectorModal";
import { RfqLedgerCard } from "./RfqLedgerCard";
import { BrowseCatalogCards, splitReplyAroundCatalogTable } from "./BrowseCatalogCards";
import { WorkflowActionPanel } from "./WorkflowActionPanel";
import { TurnArtifactCard } from "./TurnArtifactCard";
import { MarkdownMessageRenderer } from "./MarkdownMessageRenderer";
import {
  ScheduleChatBlocks,
  type ScheduleChatCardCallbacks,
} from "./ScheduleChatCards";
import { scheduleQueryKeys, useScheduleMutations } from "@/lib/schedules/hooks";
import {
  emailBlockToDraftView,
  formatDefaultAttachmentPrompt,
  persistedTurnToMessages,
  serializePresentationTableMarkdown,
  stripEvidenceTags,
} from "./turn-presentation";
import {
  type Audience,
  type LegacyRecoveryPreview,
  type SettledActionReceiptView,
  type WorkflowInteractionContract,
  cancelConversationTurn,
  createClientRequestId,
  getConversationThread,
  retryConversationTurn,
  submitConversationTurn,
  subscribeTurnEvents,
  uploadConversationAttachment,
} from "@/lib/conversations/api";
import { getThreadWorkflow } from "@/lib/commercial/api";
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

interface AttachedChatFile {
  localId: string;
  fileName: string;
  status: "uploading" | "ready" | "failed";
  progress: number;
  attachmentId?: string;
  error?: string;
}

interface ThreadHandoffEntry {
  userId: string;
  workspaceId: string;
  threadId: string;
  audience: Audience;
  messages: WorkspaceMessage[];
  revealingMsgId: string | null;
  workflow: WorkflowInteractionContract | null;
  activeThreadMeta: {
    createdByName: string | null;
    createdByRole: string | null;
    isOwnThread: boolean;
    canReply: boolean;
  };
  expiresAt: number;
}

const pendingThreadHandoffs = new Map<string, ThreadHandoffEntry>();

function getWarmThreadHandoff(
  userId: string,
  workspaceId: string,
  threadId: string | null | undefined,
  audience: Audience
): ThreadHandoffEntry | null {
  if (typeof window === "undefined" || !threadId) return null;
  const key = `${userId}:${workspaceId}:${threadId}:${audience}`;
  const entry = pendingThreadHandoffs.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    pendingThreadHandoffs.delete(key);
    return null;
  }
  return entry;
}

function saveWarmThreadHandoff(entry: Omit<ThreadHandoffEntry, "expiresAt">): void {
  const key = `${entry.userId}:${entry.workspaceId}:${entry.threadId}:${entry.audience}`;
  pendingThreadHandoffs.set(key, {
    ...entry,
    expiresAt: Date.now() + 10_000,
  });
  if (typeof window !== "undefined") {
    window.setTimeout(() => {
      const cur = pendingThreadHandoffs.get(key);
      if (cur && Date.now() >= cur.expiresAt) {
        pendingThreadHandoffs.delete(key);
      }
    }, 10_500);
  }
}

interface WorkspaceAssistantTurnProps {
  msg: WorkspaceMessage;
  msgIndex: number;
  isLatestAssistant: boolean;
  isCurrentlyRevealing: boolean;
  onRevealComplete: (msgId: string) => void;
  onLineReveal: () => void;
  companyName: string;
  workspaceId: string;
  activeThreadId: string | null;
  audience: "buyer" | "internal";
  isSubmitting: boolean;
  isReadOnlyThread: boolean;
  userId: string;
  selectedReviewId: string | null;
  onReviewCreated: (reviewId: string) => void;
  onQuoteStarted: (reviewId: string, wf: WorkflowInteractionContract) => void;
  onInspectEvidence: (evidenceId: string) => void;
  onPendingAction: (status: { label: string; sublabel?: string } | null) => void;
  onToast: (message: string) => void;
  onCopyClipboard: (plain: string, label: string) => Promise<boolean>;
  onSubmitPrompt: (prompt: string) => void;
  onCancelTurn?: (turnId: string) => void;
  onRetryTurn: (turnId: string, msgId: string) => void;
  onLoadComposerPrompt: (prompt: string, toastMessage: string) => void;
  onToggleAlarmChannel: React.ComponentProps<typeof ScheduleReminderCard>["onToggleAlarmChannel"];
  scheduleCallbacks: ScheduleChatCardCallbacks;
  onConfirmationDecision: (msgId: string, decision: "approved" | "rejected") => void;
  onRestoreCheckpoint: (msgIndex: number) => void;
  onRegenerateTurn: (msgIndex: number) => void;
  onSaveCheckpoint: (msgId: string) => void;
  onFeedback: (msgId: string, vote: "up" | "down") => void;
}

function WorkspaceAssistantTurn({
  msg,
  msgIndex,
  isLatestAssistant,
  isCurrentlyRevealing,
  onRevealComplete,
  onLineReveal,
  workspaceId,
  activeThreadId,
  audience,
  isSubmitting,
  isReadOnlyThread,
  userId,
  selectedReviewId,
  onReviewCreated,
  onQuoteStarted,
  onInspectEvidence,
  onPendingAction,
  onToast,
  onCopyClipboard,
  onSubmitPrompt,
  onCancelTurn,
  onRetryTurn,
  onLoadComposerPrompt,
  onToggleAlarmChannel,
  scheduleCallbacks,
  onConfirmationDecision,
  onRestoreCheckpoint,
  onRegenerateTurn,
  onSaveCheckpoint,
  onFeedback,
}: WorkspaceAssistantTurnProps) {
  const pres = msg.presentation?.version === 1 ? msg.presentation : null;
  const firstAnimBlockIdx = pres
    ? pres.blocks.findIndex(
        (b) =>
          b.type === "paragraph" ||
          b.type === "bullet_list" ||
          b.type === "ordered_steps" ||
          b.type === "comparison_table"
      )
    : -1;
  const hasEmailBlockInPres = Boolean(pres?.blocks.some((b) => b.type === "email_draft"));
  const canRenderUnifiedCatalog = Boolean(
    !pres &&
      msg.streamPhase !== "thinking" &&
      !msg.rfqJobId &&
      !msg.emailDraft &&
      msg.browseItems &&
      msg.browseItems.length > 0
  );
  const catalogSplit = canRenderUnifiedCatalog
    ? splitReplyAroundCatalogTable(msg.text || "", msg.browseItems!)
    : null;
  const leadText = catalogSplit ? catalogSplit.beforeText : msg.text;
  const tailText = catalogSplit?.afterText ?? "";
  const shouldAnimateTailOnly = Boolean(
    msg.animateTypewriter && isCurrentlyRevealing && !leadText && tailText
  );

  return (
    <motion.div
      data-latest-assistant={isLatestAssistant ? "true" : undefined}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22 }}
      className={styles.assistantMessageRow}
    >
      <div className={styles.assistantHeaderMeta}>
        <span className={styles.assistantAvatar}>
          <Image src="/android-chrome-192x192.png" alt="" width={15} height={15} />
        </span>
        <span className={styles.assistantRoleName}>proxipilot</span>
        <span className={styles.messageMetaTime}>· {msg.timestamp}</span>
      </div>

      {msg.reasoning ? (
        <Reasoning
          durationLabel={msg.reasoning.durationLabel}
          summaryLines={msg.reasoning.steps}
          isStreaming={msg.streamPhase === "thinking" || msg.streamPhase === "tooling"}
        />
      ) : null}

      {msg.streamPhase === "thinking" ? (
        <ProxiPilotThinkingLoader
          label={msg.progressLabel || "Analyzing"}
          completedSteps={msg.completedStages}
          onCancel={
            msg.turnId && onCancelTurn ? () => onCancelTurn(msg.turnId!) : undefined
          }
        />
      ) : null}

      {pres && msg.streamPhase !== "thinking"
        ? pres.blocks.map((block, bIdx) => {
            const shouldAnim = Boolean(
              msg.animateTypewriter && isCurrentlyRevealing && bIdx === firstAnimBlockIdx
            );
            const finishAnim = () => {
              if (bIdx === firstAnimBlockIdx) {
                onRevealComplete(msg.id);
              }
            };
            if (block.type === "paragraph") {
              return (
                <div key={`${msg.id}-b-${bIdx}`} className={styles.assistantBodyText}>
                  <MarkdownMessageRenderer
                    text={stripEvidenceTags(block.markdown)}
                    animate={shouldAnim}
                    onLineReveal={onLineReveal}
                    onRevealComplete={finishAnim}
                  />
                </div>
              );
            }
            if (block.type === "bullet_list") {
              const md = [
                block.title ? `### ${block.title}` : null,
                block.items.map((it) => `- ${stripEvidenceTags(it)}`).join("\n"),
              ]
                .filter(Boolean)
                .join("\n\n");
              return (
                <div key={`${msg.id}-b-${bIdx}`} className={styles.assistantBodyText}>
                  <MarkdownMessageRenderer
                    text={md}
                    animate={shouldAnim}
                    onLineReveal={onLineReveal}
                    onRevealComplete={finishAnim}
                  />
                </div>
              );
            }
            if (block.type === "ordered_steps") {
              const md = [
                block.title ? `### ${block.title}` : null,
                block.steps.map((st, sIdx) => `${sIdx + 1}. ${stripEvidenceTags(st)}`).join("\n"),
              ]
                .filter(Boolean)
                .join("\n\n");
              return (
                <div key={`${msg.id}-b-${bIdx}`} className={styles.assistantBodyText}>
                  <MarkdownMessageRenderer
                    text={md}
                    animate={shouldAnim}
                    onLineReveal={onLineReveal}
                    onRevealComplete={finishAnim}
                  />
                </div>
              );
            }
            if (block.type === "comparison_table") {
              const tblMd = serializePresentationTableMarkdown(block.headers, block.rows);
              const md = block.title ? `### ${block.title}\n\n${tblMd}` : tblMd;
              return (
                <div key={`${msg.id}-b-${bIdx}`} className={styles.assistantBodyText}>
                  <MarkdownMessageRenderer
                    text={md}
                    animate={shouldAnim}
                    onLineReveal={onLineReveal}
                    onRevealComplete={finishAnim}
                  />
                </div>
              );
            }
            if (block.type === "email_draft") {
              const draftView = msg.emailDraft ?? emailBlockToDraftView(`${msg.id}-em-${bIdx}`, block);
              return (
                <FormattedEmailCard
                  key={`${msg.id}-b-${bIdx}-${draftView.subject}-${draftView.copyText?.length ?? 0}`}
                  draft={draftView}
                  onCopyEmail={(plain) =>
                    onCopyClipboard(plain, "Copied formatted email draft")
                  }
                />
              );
            }
            if (block.type === "clarification") {
              return (
                <div
                  key={`${msg.id}-b-${bIdx}`}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
                >
                  <p className="m-0 font-medium">{stripEvidenceTags(block.question)}</p>
                  {block.options && block.options.length > 0 && !isReadOnlyThread ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {block.options.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => onSubmitPrompt(opt)}
                          className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-indigo-400"
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            }
            if (block.type === "catalog_reference") {
              const allowIds = new Set(block.entityIds);
              const blockItems = (msg.browseItems ?? []).filter((it) => allowIds.has(it.entityId));
              if (msg.rfqJobId || blockItems.length === 0) return null;
              if (isCurrentlyRevealing && firstAnimBlockIdx !== -1 && bIdx > firstAnimBlockIdx) {
                return null;
              }
              return (
                <BrowseCatalogCards
                  key={`${msg.id}-b-${bIdx}`}
                  workspaceId={workspaceId}
                  threadId={msg.threadId ?? activeThreadId}
                  audience={msg.effectiveAudience ?? audience}
                  items={blockItems}
                  readOnly={block.mode === "read_only"}
                  disabled={isSubmitting || isReadOnlyThread}
                  onQuoteStarted={(review, wf) => onQuoteStarted(review.id, wf)}
                  onInspectEvidence={onInspectEvidence}
                  onPendingAction={onPendingAction}
                  onToast={onToast}
                />
              );
            }
            return null;
          })
        : null}

      {!pres && msg.streamPhase !== "thinking" && leadText ? (
        <div className={styles.assistantBodyText}>
          <MarkdownMessageRenderer
            text={leadText}
            animate={Boolean(msg.animateTypewriter) && isCurrentlyRevealing}
            onLineReveal={onLineReveal}
            onRevealComplete={() => onRevealComplete(msg.id)}
          />
        </div>
      ) : null}

      {!pres && canRenderUnifiedCatalog && (!isCurrentlyRevealing || !leadText) ? (
        <BrowseCatalogCards
          workspaceId={workspaceId}
          threadId={msg.threadId ?? activeThreadId}
          audience={msg.effectiveAudience ?? audience}
          items={msg.browseItems!}
          extraHeaders={catalogSplit?.extraHeaders}
          extraCellsByEntityId={catalogSplit?.extraCellsByEntityId}
          disabled={isSubmitting || isReadOnlyThread}
          onQuoteStarted={(review, wf) => onQuoteStarted(review.id, wf)}
          onInspectEvidence={onInspectEvidence}
          onPendingAction={onPendingAction}
          onToast={onToast}
        />
      ) : null}

      {!pres && msg.streamPhase !== "thinking" && tailText && (!isCurrentlyRevealing || shouldAnimateTailOnly || !leadText) ? (
        <div className={styles.assistantBodyText}>
          <MarkdownMessageRenderer
            text={tailText}
            animate={shouldAnimateTailOnly}
            onLineReveal={shouldAnimateTailOnly ? onLineReveal : undefined}
            onRevealComplete={() => {
              if (shouldAnimateTailOnly) {
                onRevealComplete(msg.id);
              }
            }}
          />
        </div>
      ) : null}

      {msg.rfqJobId ? (
        <RfqLedgerCard
          userId={userId}
          workspaceId={workspaceId}
          rfqJobId={msg.rfqJobId}
          audience={msg.effectiveAudience ?? audience}
          onInspectEvidence={onInspectEvidence}
          onReviewCreated={onReviewCreated}
          onToast={onToast}
        />
      ) : null}

      {!isReadOnlyThread && msg.retryable && msg.turnId && msg.streamPhase === "done" ? (
        <div style={{ marginTop: "6px" }}>
          <button
            type="button"
            onClick={() => onRetryTurn(msg.turnId!, msg.id)}
            className={styles.composerToolBtn}
          >
            <RefreshCw size={12} aria-hidden="true" />
            <span>Retry unresolved items</span>
          </button>
        </div>
      ) : null}

      {msg.toolCalls && msg.toolCalls.length > 0
        ? msg.toolCalls.map((toolCall) => <ToolCallCard key={toolCall.id} tool={toolCall} />)
        : null}

      {msg.plan ? (
        <Plan title={msg.plan.title} subtitle={msg.plan.subtitle} items={msg.plan.items} />
      ) : null}

      {msg.fileTree ? (
        <FileTree
          folderName={msg.fileTree.folderName}
          files={msg.fileTree.files}
          onSelectFile={(fileName) => onSubmitPrompt(`Check latest approved clauses in ${fileName}`)}
        />
      ) : null}

      {msg.codeArtifact ? (
        <CodeBlock title={msg.codeArtifact.title} code={msg.codeArtifact.code} />
      ) : null}

      {msg.hasQuoteCard && selectedReviewId ? (
        <WorkspaceQuoteCard
          userId={userId}
          workspaceId={workspaceId}
          reviewId={selectedReviewId}
          audience={msg.effectiveAudience ?? audience}
          onInspectEvidence={onInspectEvidence}
          onToast={onToast}
        />
      ) : null}

      {msg.productMatches && msg.productMatches.length > 0 ? (
        <ProductLookupCards
          matches={msg.productMatches}
          onCreateDraftFromProduct={(prod) =>
            onLoadComposerPrompt(
              `Prepare an internal quote review for ${prod.sku} (${prod.productName}) — ask me for the exact quantity and terms before generating any draft.`,
              "Loaded quote review prompt — enter exact quantity before sending"
            )
          }
          onDraftProductEmail={(prod) =>
            onSubmitPrompt(
              `Draft a formatted email sharing specs, HSN ${prod.hsnCode}, and price ${formatInr(prod.unitPriceInr)} for ${prod.productName}`
            )
          }
        />
      ) : null}

      {msg.emailDraft && !hasEmailBlockInPres ? (
        <FormattedEmailCard
          key={`${msg.id}-legacy-${msg.emailDraft.subject}`}
          draft={msg.emailDraft}
          onCopyEmail={(plain) => onCopyClipboard(plain, "Copied formatted email draft")}
        />
      ) : null}

      {msg.scheduleItem ? (
        <ScheduleReminderCard
          schedule={msg.scheduleItem}
          onToggleAlarmChannel={onToggleAlarmChannel}
        />
      ) : null}

      {msg.scheduleBlocks && msg.scheduleBlocks.length > 0 && msg.streamPhase !== "thinking" ? (
        <ScheduleChatBlocks
          blocks={msg.scheduleBlocks}
          callbacks={scheduleCallbacks}
        />
      ) : null}

      {msg.confirmation ? (
        <Confirmation
          title={msg.confirmation.title}
          description={msg.confirmation.description}
          status={msg.confirmation.status}
          onApprove={() => onConfirmationDecision(msg.id, "approved")}
          onReject={() => onConfirmationDecision(msg.id, "rejected")}
        />
      ) : null}

      {msg.hasCheckpoint ? (
        <CheckpointBanner
          label={msg.timestamp}
          onRestore={() => onRestoreCheckpoint(msgIndex)}
        />
      ) : null}

      {msg.artifacts && msg.artifacts.length > 0 && msg.streamPhase !== "thinking"
        ? msg.artifacts.map((art) => (
            <TurnArtifactCard
              key={art.draftVersionId}
              workspaceId={workspaceId}
              audience={msg.effectiveAudience ?? audience}
              artifact={art}
              readOnly={isReadOnlyThread}
              onToast={onToast}
            />
          ))
        : null}

      {!msg.streamPhase || msg.streamPhase === "done" ? (
        <MessageActions
          onCopy={() => {
            void onCopyClipboard(
              msg.emailDraft?.copyText ?? msg.text,
              "Copied response to clipboard"
            );
          }}
          onRegenerate={() => onRegenerateTurn(msgIndex)}
          onSaveCheckpoint={() => onSaveCheckpoint(msg.id)}
          feedback={msg.feedback}
          onFeedback={(vote) => onFeedback(msg.id, vote)}
        />
      ) : null}

      {(!msg.streamPhase || msg.streamPhase === "done") &&
      !isCurrentlyRevealing &&
      !isReadOnlyThread &&
      isLatestAssistant &&
      msg.suggestions &&
      msg.suggestions.length > 0 ? (
        <Suggestions items={msg.suggestions} onSelect={onSubmitPrompt} />
      ) : null}
    </motion.div>
  );
}

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect;

const NON_WORKFLOW_TASKS = new Set([
  "greeting",
  "acknowledgment",
  "platform_help",
  "company_info",
  "support_qa",
  "compose_email",
  "edit_draft",
  "exact_lookup",
  "attachment_summary",
  "schedule_action",
  "schedule_read",
  "clarification",
]);

export function WorkspaceClientView({
  routeThreadId = null,
}: {
  routeThreadId?: string | null;
}) {
  const router = useRouter();
  const {
    baseRoute,
    knowledgeRoute,
    rfqsRoute,
    workspaceId,
    companyName,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    activeView,
    setActiveView,
    knowledgeDocs,
    setKnowledgeDocs,
    templatesRoute,
    hasSelectedTemplate,
    activeWorkspaceTemplate,
    missingRequiredCategories,
    isWorkspaceUnlocked,
    isVerifyingWorkspace,
    workspaceVerificationError,
    retryWorkspaceVerification,
    schedules,
    setSchedules,
    setChatThreads,
    setUpgradeModalOpen,
    showToast,
    newChatNonce,
    startNewChat,
    registerChatHandlers,
  } = useWorkspaceShell();
  const access = useWorkspaceAccess();
  const userId = access.user.id;
  const canManageKnowledge = useCan("knowledge.manage");
  const canReadBilling = useCan("billing.read");
  const queryClient = useQueryClient();
  const { profile: business } = useBusinessType();
  const requiredLabel = (slug: string) =>
    slug === "products-services" ? business.catalogLabel : KNOWLEDGE_CATEGORIES.find((c) => c.slug === slug)?.label ?? slug;
  const requiredDescription = (slug: string) =>
    slug === "products-services"
      ? business.catalogDescription
      : KNOWLEDGE_CATEGORIES.find((c) => c.slug === slug)?.description ?? "";

  // Header & Subviews (buyer-safe retrieval default enforced server-side)
  const [librarySearch, setLibrarySearch] = React.useState("");
  const audience: Audience = "buyer";
  const [initialHandoff] = React.useState<ThreadHandoffEntry | null>(() =>
    getWarmThreadHandoff(userId, workspaceId, routeThreadId, audience)
  );
  const [activeThreadId, setActiveThreadId] = React.useState<string | null>(
    () => routeThreadId ?? null
  );
  const [activeThreadMeta, setActiveThreadMeta] = React.useState<{
    createdByName: string | null;
    createdByRole: string | null;
    isOwnThread: boolean;
    canReply: boolean;
  } | null>(() => initialHandoff?.activeThreadMeta ?? null);
  const [threadLoadState, setThreadLoadState] = React.useState<{
    status: "ready" | "loading" | "error";
    message?: string;
  }>(() => (routeThreadId && !initialHandoff ? { status: "loading" } : { status: "ready" }));
  const isReadOnlyThread = Boolean(
    activeThreadId && activeThreadMeta && !activeThreadMeta.canReply
  );
  const [inspectEvidenceId, setInspectEvidenceId] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  // Interactive Conversation & Active Collaborative Review State
  const [messages, setMessages] = React.useState<WorkspaceMessage[]>(() =>
    initialHandoff ? initialHandoff.messages : createInitialMessages(companyName, business)
  );
  const messagesRef = React.useRef<WorkspaceMessage[]>(messages);
  const turnEventUnsubRef = React.useRef<(() => void) | null>(null);
  React.useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  React.useEffect(() => {
    return () => {
      turnEventUnsubRef.current?.();
      turnEventUnsubRef.current = null;
    };
  }, []);
  const [selectedReviewId, setSelectedReviewId] = React.useState<string | null>(
    () => initialHandoff?.workflow?.reviewId ?? null
  );
  const [threadWorkflow, setThreadWorkflow] = React.useState<WorkflowInteractionContract | null>(
    () => initialHandoff?.workflow ?? null
  );
  const [settledReceipts, setSettledReceipts] = React.useState<readonly SettledActionReceiptView[]>([]);
  const [legacyRecoveryPreview, setLegacyRecoveryPreview] = React.useState<LegacyRecoveryPreview | null>(null);
  const [stickToBottom, setStickToBottom] = React.useState(true);
  const [revealingMsgId, setRevealingMsgId] = React.useState<string | null>(
    () => initialHandoff?.revealingMsgId ?? null
  );
  const stickToBottomRef = React.useRef(true);
  const programmaticScrollUntilRef = React.useRef(0);
  const streamScrollRafRef = React.useRef<number | null>(null);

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
  const workflowFetchSeqRef = React.useRef(0);
  const activeThreadIdRef = React.useRef<string | null>(routeThreadId ?? null);
  React.useEffect(() => {
    activeThreadIdRef.current = activeThreadId;
  }, [activeThreadId]);

  const refreshThreadWorkflow = React.useCallback(
    async (threadId: string, aud: Audience) => {
      const seq = ++workflowFetchSeqRef.current;
      try {
        const wf = await getThreadWorkflow(workspaceId, threadId, aud);
        if (seq !== workflowFetchSeqRef.current || activeThreadIdRef.current !== threadId) {
          return;
        }
        setThreadWorkflow(wf.workflow);
        setSettledReceipts(wf.settledReceipts ?? []);
        setLegacyRecoveryPreview(wf.legacyRecoveryPreview ?? null);
        if (typeof wf.canWrite === "boolean") {
          setActiveThreadMeta((prev) =>
            prev
              ? { ...prev, canReply: wf.canWrite!, isOwnThread: wf.canWrite! }
              : {
                  createdByName: null,
                  createdByRole: null,
                  isOwnThread: wf.canWrite!,
                  canReply: wf.canWrite!,
                }
          );
        }
        if (wf.workflow?.reviewId) {
          setSelectedReviewId(wf.workflow.reviewId);
        }
      } catch {
        // Non-fatal if workflow endpoint unavailable or thread has no workflow yet
      }
    },
    [workspaceId]
  );

  // Hydrate canonical /w/[slug]/c/[threadId] route cleanly without falling back to unrelated threads
  React.useEffect(() => {
    if (!routeThreadId) return;
    let cancelled = false;
    const seq = ++workflowFetchSeqRef.current;
    if (initialHandoff) {
      const lastMsg = [...initialHandoff.messages].reverse().find((m) => m.role === "assistant");
      const lastTask = lastMsg?.presentation?.task ?? null;
      const isStillThinking = lastMsg?.streamPhase === "thinking";
      const suppressStaleWorkflow =
        isStillThinking ||
        (!initialHandoff.workflow && Boolean(lastTask && NON_WORKFLOW_TASKS.has(lastTask)));
      if (!suppressStaleWorkflow) {
        getThreadWorkflow(workspaceId, routeThreadId, audience)
          .then((wf) => {
            if (cancelled || seq !== workflowFetchSeqRef.current) return;
            setThreadWorkflow(wf.workflow);
            setSettledReceipts(wf.settledReceipts ?? []);
            setLegacyRecoveryPreview(wf.legacyRecoveryPreview ?? null);
            if (wf.workflow?.reviewId) {
              setSelectedReviewId(wf.workflow.reviewId);
            }
          })
          .catch(() => {
            // Non-fatal if workflow endpoint unavailable or thread has no workflow yet
          });
      }
      return () => {
        cancelled = true;
      };
    }
    Promise.all([
      getConversationThread(workspaceId, routeThreadId, audience),
      getThreadWorkflow(workspaceId, routeThreadId, audience).catch(() => null),
    ])
      .then(([detail, wf]) => {
        if (cancelled || seq !== workflowFetchSeqRef.current) return;
        setActiveThreadId(detail.id);
        setActiveView("chat");
        const canReply = wf?.canWrite ?? detail.canReply ?? true;
        setActiveThreadMeta({
          createdByName: detail.createdByName ?? null,
          createdByRole: detail.createdByRole ?? null,
          isOwnThread: detail.isOwnThread ?? canReply,
          canReply,
        });
        if (detail.turns.length > 0) {
          setMessages(detail.turns.flatMap(persistedTurnToMessages));
        }
        const latestTurn = detail.turns.at(-1);
        const latestTask =
          latestTurn?.result?.presentation?.task ?? latestTurn?.result?.task ?? null;
        const latestIsNonWorkflow =
          !latestTurn?.result?.workflow && Boolean(latestTask && NON_WORKFLOW_TASKS.has(latestTask));
        const latestPersistedWorkflow =
          latestTurn?.result?.workflow?.nextAction?.kind === "review_quote" &&
          !(latestTurn.artifacts && latestTurn.artifacts.length > 0)
            ? latestTurn.result.workflow
            : null;
        if (latestIsNonWorkflow) {
          setThreadWorkflow(null);
          setSettledReceipts([]);
          setLegacyRecoveryPreview(null);
        } else {
          // Prefer authoritative live workflow from /workflow; if /workflow failed transiently (wf === null)
          // or returned empty while the latest turn still holds an unconfirmed draft preview, keep it visible!
          const resolvedWorkflow = wf?.workflow ?? latestPersistedWorkflow ?? null;
          setThreadWorkflow(resolvedWorkflow);
          setSettledReceipts(wf?.settledReceipts ?? []);
          setLegacyRecoveryPreview(wf?.legacyRecoveryPreview ?? null);
          if (resolvedWorkflow?.reviewId) {
            setSelectedReviewId(resolvedWorkflow.reviewId);
          }
          if (wf === null) {
            window.setTimeout(() => {
              if (!cancelled && activeThreadIdRef.current === detail.id) {
                void refreshThreadWorkflow(detail.id, audience);
              }
            }, 1200);
          }
        }
        setThreadLoadState({ status: "ready" });
      })
      .catch((err) => {
        if (!cancelled) {
          setActiveThreadId(null);
          setActiveThreadMeta(null);
          setThreadWorkflow(null);
          setSettledReceipts([]);
          setLegacyRecoveryPreview(null);
          setThreadLoadState({
            status: "error",
            message: describeApiError(
              err,
              "This conversation could not be found or you do not have access to it."
            ),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [audience, initialHandoff, refreshThreadWorkflow, routeThreadId, setActiveView, workspaceId]);

  // Keyboard shortcut Escape for local popovers
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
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
    stickToBottomRef.current = true;
    setStickToBottom(true);
    programmaticScrollUntilRef.current =
      typeof performance !== "undefined" ? performance.now() + (smooth ? 600 : 120) : 0;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
  }, []);

  // Automatically scroll to the very end of the chat whenever a new prompt or reply mounts
  React.useEffect(() => {
    if (activeView !== "chat") return;
    if (isSubmitting || stickToBottomRef.current) {
      const raf = window.requestAnimationFrame(() => scrollToBottom(true));
      return () => window.cancelAnimationFrame(raf);
    }
  }, [activeView, isSubmitting, messages.length, scrollToBottom]);

  // Authoritative reactive subscription for ANY in-flight async turn.
  // Survives first-thread router.replace() handoff, full page reloads, and thread switching.
  let inFlightTurnId: string | null = null;
  let inFlightThreadId: string | null = null;
  let inFlightAudience: Audience = audience;
  if (activeThreadId) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role === "assistant" && m.streamPhase === "thinking" && m.turnId) {
        inFlightTurnId = m.turnId;
        inFlightThreadId = m.threadId ?? activeThreadId;
        inFlightAudience = m.effectiveAudience ?? audience;
        break;
      }
    }
  }

  React.useEffect(() => {
    if (!inFlightTurnId || !inFlightThreadId) return;
    let cancelled = false;
    const seenSeqs = new Set<number>();
    turnEventUnsubRef.current?.();
    const unsub = subscribeTurnEvents(
      workspaceId,
      inFlightTurnId,
      inFlightAudience,
      {
        onEvent: (evt) => {
          if (cancelled) return;
          if (typeof evt.seq === "number" && seenSeqs.has(evt.seq)) return;
          if (typeof evt.seq === "number") seenSeqs.add(evt.seq);
          if (!evt.label) return;
          const cleanLabel = evt.label.replace(/…$/, "").trim();
          if (!cleanLabel) return;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.turnId !== inFlightTurnId || m.role !== "assistant") return m;
              const prevStages = m.completedStages ?? [];
              const prevActive = m.progressLabel?.replace(/…$/, "").trim();
              const nextStages =
                prevActive &&
                prevActive !== cleanLabel &&
                !prevStages.includes(prevActive)
                  ? [...prevStages, prevActive]
                  : prevStages;
              return {
                ...m,
                streamPhase: "thinking",
                progressLabel: cleanLabel,
                completedStages: nextStages,
              };
            })
          );
        },
        onDone: (_status, completedTurn) => {
          if (cancelled) return;
          turnEventUnsubRef.current = null;

          // Instant zero-RTT path: server delivered the committed PersistedTurn on the SSE `done` frame!
          if (
            completedTurn &&
            completedTurn.status !== "running" &&
            completedTurn.status !== "queued"
          ) {
            const [, assistantMsg] = persistedTurnToMessages(completedTurn);
            setMessages((prev) =>
              prev.map((m) =>
                m.turnId === completedTurn.id && m.role === "assistant"
                  ? assistantMsg
                  : m
              )
            );
            const turnTask =
              completedTurn.result?.presentation?.task ?? completedTurn.result?.task ?? null;
            const isNonWorkflow =
              !completedTurn.result?.workflow &&
              Boolean(turnTask && NON_WORKFLOW_TASKS.has(turnTask));
            if (isNonWorkflow) {
              workflowFetchSeqRef.current += 1;
              setThreadWorkflow(null);
              setSettledReceipts([]);
              setLegacyRecoveryPreview(null);
            } else if (completedTurn.result?.workflow !== undefined) {
              const nextWf = completedTurn.result.workflow ?? null;
              setThreadWorkflow(nextWf);
              if (nextWf?.reviewId) setSelectedReviewId(nextWf.reviewId);
              setLegacyRecoveryPreview(null);
            } else {
              void refreshThreadWorkflow(inFlightThreadId, inFlightAudience);
            }
            if (stickToBottomRef.current) {
              window.requestAnimationFrame(() => scrollToBottom(true));
            }
            if (
              completedTurn.result?.presentation?.blocks?.some((b) =>
                b.type.startsWith("schedule_")
              )
            ) {
              void queryClient.invalidateQueries({
                queryKey: scheduleQueryKeys.all(userId, workspaceId),
              });
            }
            return;
          }

          // Fallback path: refetch canonical thread with bounded retry if commit is still propagating
          let attempts = 0;
          const fetchCanonical = () => {
            attempts += 1;
            void getConversationThread(workspaceId, inFlightThreadId, inFlightAudience)
              .then((threadDetail) => {
                if (cancelled || activeThreadIdRef.current !== inFlightThreadId) return;
                const target = threadDetail.turns.find((t) => t.id === inFlightTurnId);
                if (
                  target &&
                  (target.status === "running" || target.status === "queued") &&
                  attempts < 6
                ) {
                  window.setTimeout(fetchCanonical, 500);
                  return;
                }
                const refreshed = threadDetail.turns.flatMap(persistedTurnToMessages);
                setMessages(refreshed);
                const latestTurn = threadDetail.turns.at(-1);
                const latestTask =
                  latestTurn?.result?.presentation?.task ?? latestTurn?.result?.task ?? null;
                const latestIsNonWorkflow =
                  !latestTurn?.result?.workflow &&
                  Boolean(latestTask && NON_WORKFLOW_TASKS.has(latestTask));
                if (latestIsNonWorkflow) {
                  workflowFetchSeqRef.current += 1;
                  setThreadWorkflow(null);
                  setSettledReceipts([]);
                  setLegacyRecoveryPreview(null);
                } else {
                  void refreshThreadWorkflow(inFlightThreadId, inFlightAudience);
                }
                if (stickToBottomRef.current) {
                  window.requestAnimationFrame(() => scrollToBottom(true));
                }
                void queryClient.invalidateQueries({
                  queryKey: scheduleQueryKeys.all(userId, workspaceId),
                });
              })
              .catch(() => {
                if (cancelled || activeThreadIdRef.current !== inFlightThreadId) return;
                if (attempts < 3) {
                  window.setTimeout(fetchCanonical, 800);
                  return;
                }
                setMessages((prev) =>
                  prev.map((m) =>
                    m.turnId === inFlightTurnId &&
                    m.role === "assistant" &&
                    m.streamPhase === "thinking"
                      ? {
                          ...m,
                          streamPhase: "done",
                          text: "Could not refresh the completed reply. Please reload or retry.",
                          retryable: true,
                        }
                      : m
                  )
                );
              });
          };
          fetchCanonical();
        },
      }
    );
    turnEventUnsubRef.current = unsub;
    return () => {
      cancelled = true;
      unsub();
      if (turnEventUnsubRef.current === unsub) {
        turnEventUnsubRef.current = null;
      }
    };
  }, [
    inFlightAudience,
    inFlightThreadId,
    inFlightTurnId,
    queryClient,
    refreshThreadWorkflow,
    scrollToBottom,
    userId,
    workspaceId,
  ]);

  const copyClipboardSafely = React.useCallback(
    async (plain: string, label: string): Promise<boolean> => {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        showToast("Clipboard access unavailable in this browser");
        return false;
      }
      try {
        await navigator.clipboard.writeText(plain);
        showToast(label);
        return true;
      } catch {
        showToast("Could not copy to clipboard");
        return false;
      }
    },
    [showToast]
  );

  // Step-transition loader shown below the workflow panel whenever the user
  // clicks Continue / selects a template / confirms the quotation PDF.
  const [workflowPending, setWorkflowPending] = React.useState<{ label: string; sublabel?: string } | null>(null);
  const workflowLoaderRef = React.useRef<HTMLDivElement | null>(null);
  const handleWorkflowPendingAction = React.useCallback(
    (status: { label: string; sublabel?: string } | null) => {
      setWorkflowPending(status);
      if (status) {
        stickToBottomRef.current = true;
        // Two frames: one to mount the loader, one to scroll once its layout is known
        window.requestAnimationFrame(() =>
          window.requestAnimationFrame(() => {
            const node = workflowLoaderRef.current;
            if (node) node.scrollIntoView({ behavior: "smooth", block: "end" });
            else scrollToBottom(true);
          })
        );
      }
    },
    [scrollToBottom]
  );

  /**
   * 20-FPS-safe rAF-throttled auto-scroll while lines reveal.
   * Uses instant scrollTop updates inside rAF (never stacking overlapping smooth animations)
   * and yields immediately if the user manually scrolls up.
   */
  const followTypewriterScroll = React.useCallback(() => {
    if (!stickToBottomRef.current) return;
    if (streamScrollRafRef.current !== null) return;
    streamScrollRafRef.current = window.requestAnimationFrame(() => {
      streamScrollRafRef.current = null;
      const el = scrollViewportRef.current;
      if (!el || !stickToBottomRef.current) return;
      el.scrollTop = el.scrollHeight;
    });
  }, []);

  React.useEffect(() => {
    return () => {
      if (streamScrollRafRef.current !== null) {
        window.cancelAnimationFrame(streamScrollRafRef.current);
      }
    };
  }, []);

  // Per-turn ownership index for the active editable workflow control (Section 8).
  // Replaces global workflowAnchorIndex:
  //  - If a download_draft_pdf draft is already rendered as a per-turn TurnArtifactCard, NEVER render a duplicate panel!
  //  - Bind active controls strictly to their ownerTurnId (or matching workflowId), NEVER to an unrelated lookup turn!
  const activeWorkflowOwnerIndex = React.useMemo(() => {
    if (!threadWorkflow && !legacyRecoveryPreview) return -1;
    if (
      threadWorkflow?.nextAction?.kind === "download_draft_pdf" &&
      threadWorkflow.draftId
    ) {
      const alreadyOwnedByTurn = messages.some(
        (m) =>
          m.role === "assistant" &&
          m.artifacts?.some((a) => a.draftVersionId === threadWorkflow.draftId)
      );
      if (alreadyOwnedByTurn) return -1;
    }
    if (threadWorkflow?.ownerTurnId) {
      const idx = messages.findIndex(
        (m) => m.role === "assistant" && m.turnId === threadWorkflow.ownerTurnId
      );
      if (idx !== -1) return idx;
    }
    if (threadWorkflow?.workflowId || threadWorkflow?.reviewId) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i];
        if (
          m.role === "assistant" &&
          m.streamPhase !== "thinking" &&
          ((threadWorkflow.workflowId && m.workflow?.workflowId === threadWorkflow.workflowId) ||
            (threadWorkflow.reviewId && m.workflow?.reviewId === threadWorkflow.reviewId))
        ) {
          return i;
        }
      }
    }
    // Fallback for active unconfirmed draft preview cards whose review was patched/rehydrated:
    // anchor cleanly under the latest completed assistant turn if that turn is not a non-workflow chat reply.
    if (threadWorkflow?.nextAction?.kind === "review_quote") {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i];
        if (m.role !== "assistant" || m.streamPhase === "thinking") continue;
        const task = m.presentation?.task ?? null;
        if (!m.workflow && task && NON_WORKFLOW_TASKS.has(task)) return -1;
        return i;
      }
    }
    return -1;
  }, [messages, threadWorkflow, legacyRecoveryPreview]);

  const handleCancelTurn = React.useCallback(
    async (turnId: string) => {
      try {
        await cancelConversationTurn(workspaceId, turnId);
        turnEventUnsubRef.current?.();
        turnEventUnsubRef.current = null;
        setMessages((prev) =>
          prev.map((m) =>
            m.turnId === turnId && m.role === "assistant"
              ? {
                  ...m,
                  streamPhase: "done",
                  text: m.text && m.text !== "Analyzing…" ? m.text : "Stopped.",
                }
              : m
          )
        );
        setIsSubmitting(false);
        showToast("Stopped response");
      } catch (err) {
        showToast(describeApiError(err, "Could not stop this turn."));
      }
    },
    [workspaceId, showToast]
  );

  const handleViewportScroll = () => {
    const el = scrollViewportRef.current;
    if (!el) return;
    const distanceFromBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 96;
    if (
      !nearBottom &&
      typeof performance !== "undefined" &&
      performance.now() < programmaticScrollUntilRef.current
    ) {
      return;
    }
    stickToBottomRef.current = nearBottom;
    setStickToBottom(nearBottom);
  };

  const submitPrompt = React.useCallback(
    async (promptValue: string) => {
      if (!isWorkspaceUnlocked) {
        showToast(
          canManageKnowledge
            ? `Add Company Info & ${business.catalogLabel} first to unlock chat`
            : `Ask your workspace Owner or Admin to upload Company Info & ${business.catalogLabel} first`
        );
        return;
      }
      if (isReadOnlyThread) {
        showToast("Read-only view: start a New Chat to send your own messages");
        return;
      }
      if (threadLoadState.status !== "ready") return;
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
        trimmed || formatDefaultAttachmentPrompt(readyAttachments.map((a) => a.fileName));
      const now = Date.now();
      const timeStr = new Date(now).toLocaleTimeString("en-IN", {
        hour: "numeric",
        minute: "2-digit",
      });

      const clientRequestId = createClientRequestId("turn");
      const optimisticUserId = `pending-user-${clientRequestId}`;
      const optimisticAssistantId = `pending-assistant-${clientRequestId}`;
      const effectiveAud: Audience = audience;
      const shouldAutoFollow = stickToBottomRef.current;

      setActiveView("chat");
      setIsSubmitting(true);
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== "msg-welcome"),
        {
          id: optimisticUserId,
          role: "user",
          timestamp: timeStr,
          text: effectivePrompt,
          clientRequestId,
          effectiveAudience: effectiveAud,
        },
        {
          id: optimisticAssistantId,
          role: "assistant",
          timestamp: timeStr,
          text: "",
          clientRequestId,
          streamPhase: "thinking",
          progressLabel:
            readyAttachments.length > 0 ? "Reading RFQ" : "Analyzing",
          completedStages: [],
          effectiveAudience: effectiveAud,
        },
      ]);
      setComposerText("");
      setAttachedFiles([]);
      setAttachMenuOpen(false);
      // Preserve scroll position if user deliberately scrolled up; follow bottom only when already near bottom
      if (shouldAutoFollow) {
        window.requestAnimationFrame(() => {
          scrollToBottom(true);
          window.requestAnimationFrame(() => scrollToBottom(true));
        });
      }

      const isCreatingThread = !activeThreadId;
      try {
        const persisted = await submitConversationTurn(workspaceId, {
          requestId: clientRequestId,
          threadId: activeThreadId ?? undefined,
          message: effectivePrompt,
          attachmentIds: readyAttachments.map((a) => a.attachmentId!),
          requestedAudience: effectiveAud,
          async: true,
        });

        setActiveThreadId(persisted.threadId);
        const ownerMeta = {
          createdByName: null,
          createdByRole: null,
          isOwnThread: true,
          canReply: true,
        };
        setActiveThreadMeta(ownerMeta);

        const renderedPair = persistedTurnToMessages(persisted).map((m) =>
          m.role === "assistant"
            ? {
                ...m,
                animateTypewriter: false,
                progressLabel:
                  m.streamPhase === "thinking"
                    ? readyAttachments.length > 0
                      ? "Reading RFQ"
                      : "Analyzing"
                    : m.progressLabel,
                completedStages: [],
              }
            : m
        );
        const nextRevealingId: string | null = null;
        setRevealingMsgId(null);
        const nextMessages = [
          ...messagesRef.current.filter(
            (m) => m.id !== optimisticUserId && m.id !== optimisticAssistantId
          ),
          ...renderedPair,
        ];
        setMessages(nextMessages);

        if (isCreatingThread) {
          saveWarmThreadHandoff({
            userId,
            workspaceId,
            threadId: persisted.threadId,
            audience: effectiveAud,
            messages: nextMessages,
            revealingMsgId: nextRevealingId,
            workflow: persisted.result?.workflow ?? null,
            activeThreadMeta: ownerMeta,
          });
          router.replace(`${baseRoute}/c/${encodeURIComponent(persisted.threadId)}`);
        } else {
          if (stickToBottomRef.current) {
            window.requestAnimationFrame(() => {
              scrollToBottom(true);
            });
          }
          const turnTask = persisted.result?.presentation?.task ?? persisted.result?.task ?? null;
          const isNonWorkflowTurn = Boolean(turnTask && NON_WORKFLOW_TASKS.has(turnTask));
          if (isNonWorkflowTurn && !persisted.result?.workflow) {
            // Social / help / Q&A / email / lookup turns must NEVER surface or resurrect an earlier quote panel
            workflowFetchSeqRef.current += 1;
            setThreadWorkflow(null);
            setSettledReceipts([]);
            setLegacyRecoveryPreview(null);
          } else if (persisted.status !== "queued" && persisted.status !== "running") {
            if (persisted.result?.workflow !== undefined) {
              const nextWf = persisted.result.workflow ?? null;
              setThreadWorkflow((prevWf) => {
                if (nextWf?.workflowId !== prevWf?.workflowId) {
                  setSettledReceipts([]);
                }
                return nextWf;
              });
              if (nextWf?.reviewId) {
                setSelectedReviewId(nextWf.reviewId);
              }
              setLegacyRecoveryPreview(null);
            }
            void refreshThreadWorkflow(persisted.threadId, effectiveAud);
          }
        }

        setChatThreads((prev) => [
          {
            id: persisted.threadId,
            title:
              effectivePrompt.length > 36
                ? `${effectivePrompt.slice(0, 36)}…`
                : effectivePrompt,
            preview: persisted.status,
            timestamp: timeStr,
          },
          ...prev.filter((t) => t.id !== persisted.threadId).slice(0, 15),
        ]);
        void queryClient.invalidateQueries({
          queryKey: conversationQueryKeys(userId, workspaceId).threads(),
        });
        if (
          persisted.result?.presentation?.blocks?.some((b) =>
            b.type.startsWith("schedule_")
          )
        ) {
          void queryClient.invalidateQueries({
            queryKey: scheduleQueryKeys.all(userId, workspaceId),
          });
        }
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
      baseRoute,
      business.catalogLabel,
      canManageKnowledge,
      isReadOnlyThread,
      isSubmitting,
      isWorkspaceUnlocked,
      queryClient,
      refreshThreadWorkflow,
      router,
      scrollToBottom,
      setActiveView,
      setChatThreads,
      showToast,
      threadLoadState.status,
      userId,
      workspaceId,
    ]
  );

  const handleRetryTurn = React.useCallback(
    async (turnId: string, msgId: string) => {
      if (isReadOnlyThread) {
        showToast("Read-only view: start a New Chat to retry messages");
        return;
      }
      const effectiveAud: Audience = audience;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, streamPhase: "thinking", progressLabel: "Retrying affected requirements…" }
            : m
        )
      );
      try {
        const updated = await retryConversationTurn(workspaceId, turnId, effectiveAud);
        const [, rawAssistantView] = persistedTurnToMessages(updated);
        const assistantView = { ...rawAssistantView, animateTypewriter: true };
        if (assistantView.presentation?.version === 1) {
          const hasAnimBlock = assistantView.presentation.blocks.some(
            (b) =>
              b.type === "paragraph" ||
              b.type === "bullet_list" ||
              b.type === "ordered_steps" ||
              b.type === "comparison_table"
          );
          if (hasAnimBlock) setRevealingMsgId(assistantView.id);
        } else {
          const split = assistantView.browseItems?.length
            ? splitReplyAroundCatalogTable(assistantView.text || "", assistantView.browseItems)
            : null;
          const hasRevealText = split ? Boolean(split.beforeText || split.afterText) : Boolean(assistantView.text);
          if (hasRevealText) {
            setRevealingMsgId(assistantView.id);
          }
        }
        setMessages((prev) =>
          prev.map((m) => (m.id === msgId ? assistantView : m))
        );
        window.requestAnimationFrame(() => scrollToBottom(true));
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
    [audience, isReadOnlyThread, scrollToBottom, showToast, workspaceId]
  );

  const resetToCleanNewChat = React.useCallback(
    (options?: { showFeedback?: boolean }) => {
      turnEventUnsubRef.current?.();
      turnEventUnsubRef.current = null;
      workflowFetchSeqRef.current += 1;
      activeThreadIdRef.current = null;
      setActiveThreadId(null);
      setActiveThreadMeta(null);
      setThreadWorkflow(null);
      setSettledReceipts([]);
      setLegacyRecoveryPreview(null);
      setSelectedReviewId(null);
      setRevealingMsgId(null);
      setIsSubmitting(false);
      setComposerText("");
      setAttachedFiles([]);
      setAttachMenuOpen(false);
      setThreadLoadState({ status: "ready" });
      setActiveView("chat");
      stickToBottomRef.current = true;
      setStickToBottom(true);
      setMessages(createInitialMessages(companyName, business));
      if (options?.showFeedback) {
        showToast("Started clean session");
      }
    },
    [business, companyName, setActiveView, showToast]
  );

  // Track real route unmount / Next.js <Activity mode="hidden"> transitions ONLY
  // (empty deps so normal re-renders never mark the active session deactivated).
  const lastHandledNewChatNonceRef = React.useRef(newChatNonce);
  const wasDeactivatedRef = React.useRef(false);
  React.useEffect(() => {
    return () => {
      wasDeactivatedRef.current = true;
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (routeThreadId) return;
    if (newChatNonce !== lastHandledNewChatNonceRef.current) {
      lastHandledNewChatNonceRef.current = newChatNonce;
      wasDeactivatedRef.current = false;
      resetToCleanNewChat({ showFeedback: true });
      return;
    }
    if (wasDeactivatedRef.current) {
      wasDeactivatedRef.current = false;
      const hasStaleSession =
        activeThreadIdRef.current !== null ||
        messagesRef.current.some((m) => m.id !== "msg-welcome");
      if (hasStaleSession) {
        resetToCleanNewChat({ showFeedback: false });
      }
    }
  }, [newChatNonce, resetToCleanNewChat, routeThreadId]);

  const handleNewChat = React.useCallback(() => {
    setMobileSidebarOpen(false);
    if (routeThreadId) {
      startNewChat();
      return;
    }
    resetToCleanNewChat({ showFeedback: true });
  }, [resetToCleanNewChat, routeThreadId, setMobileSidebarOpen, startNewChat]);

  const handleSelectThread = React.useCallback(
    (thread: ChatThreadSummary) => {
      setMobileSidebarOpen(false);
      router.push(`${baseRoute}/c/${encodeURIComponent(thread.id)}`);
    },
    [baseRoute, router, setMobileSidebarOpen]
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
    router.push(`${rfqsRoute}?tab=reviews`);
    showToast(
      decision === "approved"
        ? "Open Quote Reviews to complete server-verified draft confirmation."
        : "Held quote review for further edits."
    );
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

  const scheduleMutations = useScheduleMutations(userId, workspaceId);

  const scheduleCallbacks = React.useMemo<ScheduleChatCardCallbacks>(
    () => ({
      onOpenSchedule: (params) => {
        const qs = new URLSearchParams();
        if (params?.date) qs.set("date", params.date);
        if (params?.eventId) qs.set("eventId", params.eventId);
        if (params?.occurrenceKey) qs.set("occurrenceKey", params.occurrenceKey);
        const query = qs.toString();
        router.push(query ? `${baseRoute}/schedule?${query}` : `${baseRoute}/schedule`);
      },
      onUndoEntry: async (entryId, version) => {
        try {
          await scheduleMutations.cancel.mutateAsync({
            entryId,
            scope: "series",
            expectedVersion: version,
          });
          showToast("Schedule entry cancelled");
        } catch (err) {
          showToast(describeApiError(err, "Could not undo schedule entry"));
          throw err;
        }
      },
      onAcceptProposal: async (proposalId, revision, overrides) => {
        try {
          await scheduleMutations.acceptProposal.mutateAsync({
            proposalId,
            expectedRevision: revision,
            overrides: overrides
              ? {
                  title: overrides.title,
                  localStartDate: overrides.localStartDate,
                  localStartTime: overrides.localStartTime,
                  allowConflictOverlap: overrides.allowConflictOverlap ?? false,
                }
              : undefined,
          });
          showToast("Added to your ProxiPilot schedule");
        } catch (err) {
          showToast(describeApiError(err, "Could not accept schedule suggestion"));
          throw err;
        }
      },
      onDismissProposal: async (proposalId, revision) => {
        try {
          await scheduleMutations.dismissProposal.mutateAsync({
            proposalId,
            expectedRevision: revision,
          });
          showToast("Dismissed schedule suggestion");
        } catch (err) {
          showToast(describeApiError(err, "Could not dismiss suggestion"));
          throw err;
        }
      },
      onQuickReply: (text) => {
        submitPrompt(text);
      },
      onSaveWithTime: async (candidate, overrideTime, allowConflictOverlap) => {
        try {
          if (!candidate.localStartDate) {
            showToast("Missing date for this schedule entry.");
            return;
          }
          await scheduleMutations.create.mutateAsync({
            title: candidate.title,
            eventKind: candidate.eventKind,
            categoryKey: candidate.categoryKey,
            categoryLabel: candidate.categoryLabel,
            platformKey: candidate.platformKey as Parameters<typeof scheduleMutations.create.mutateAsync>[0]["platformKey"],
            localStartDate: candidate.localStartDate,
            localStartTime: overrideTime ?? candidate.localStartTime,
            durationMinutes: candidate.durationMinutes,
            allDay: candidate.allDay,
            dateOnly: candidate.dateOnly,
            timezone: candidate.timezone,
            reminderEnabled: candidate.reminderEnabled,
            reminderRules:
              candidate.reminderEnabled && candidate.reminderOffsetMinutes != null
                ? [
                    {
                      ruleKey: "primary",
                      channel: "in_app",
                      offsetMinutes: candidate.reminderOffsetMinutes,
                    },
                  ]
                : undefined,
            allowConflictOverlap,
            origin: "manual",
          });
          showToast(`Saved "${candidate.title}" to your ProxiPilot schedule`);
        } catch (err) {
          showToast(describeApiError(err, "Could not save schedule entry"));
          throw err;
        }
      },
    }),
    [baseRoute, router, scheduleMutations, showToast, submitPrompt]
  );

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
                  onClick={() => setSidebarCollapsed(false)}
                  className={styles.desktopReopenBtn}
                  aria-label="Expand workspace sidebar"
                  title="Show sidebar"
                >
                  <PanelLeft size={16} aria-hidden="true" />
                </button>
              ) : null}

              <span className={styles.workspaceIdentityPill}>
                <span className={styles.liveGreenDot} aria-hidden="true" />
                <span>{companyName}</span>
              </span>
            </div>

            <div className={styles.headerRightGroup}>
              {canManageKnowledge ? (
                <ContextMeterPill
                  docCount={knowledgeDocs.length}
                  usedTokensLabel="Live RAG"
                  className="hidden sm:inline-flex"
                />
              ) : null}

              {canReadBilling ? (
                <motion.button
                  type="button"
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.96 }}
                  onClick={() => setUpgradeModalOpen(true)}
                  className={styles.upgradeActionBtn}
                >
                  <Zap size={14} fill="currentColor" aria-hidden="true" />
                  <span>
                    Upgrade
                    <span className={styles.upgradeWorkspaceExtra}>
                      {" "}
                      workspace
                    </span>
                  </span>
                </motion.button>
              ) : null}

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
                          Complete Workspace Setup to Unlock Chat
                        </h2>
                        <p className={styles.subViewMeta} style={{ margin: "2px 0 0" }}>
                          Upload your required knowledge and select a Quotation Template before starting AI Chat
                        </p>
                      </div>
                    </div>

                    {canManageKnowledge ? <BusinessTypePrompt /> : null}

                    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                      {REQUIRED_KNOWLEDGE_CATEGORIES.map((reqSlug, idx) => {
                        const meta = KNOWLEDGE_CATEGORIES.find(
                          (c) => c.slug === reqSlug
                        )!;
                        const isMissing =
                          missingRequiredCategories.includes(reqSlug);
                        const rowBody = (
                          <>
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
                              {isMissing ? (canManageKnowledge ? "Set up →" : "Pending") : "Completed ✓"}
                            </span>
                          </>
                        );
                        return canManageKnowledge ? (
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
                            {rowBody}
                          </Link>
                        ) : (
                          <div
                            key={reqSlug}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "10px",
                              padding: "11px 14px",
                              borderRadius: "12px",
                              border: "1px solid var(--border-subtle)",
                              background: "var(--surface-sheet-muted)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {rowBody}
                          </div>
                        );
                      })}

                      {/* Step 3: Compulsory Quotation Template Selection / Studio */}
                      <Link
                        href={templatesRoute}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "10px",
                          padding: "11px 14px",
                          borderRadius: "12px",
                          border: !hasSelectedTemplate
                            ? "1.5px solid rgba(99, 102, 241, 0.45)"
                            : "1px solid var(--border-subtle)",
                          background: "var(--surface-sheet-muted)",
                          textDecoration: "none",
                          color: "var(--text-primary)",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                          {!hasSelectedTemplate ? (
                            <span
                              style={{
                                width: "22px",
                                height: "22px",
                                borderRadius: "9999px",
                                border: "1.5px solid #6366f1",
                                color: "#6366f1",
                                fontSize: "0.72rem",
                                fontWeight: 700,
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              3
                            </span>
                          ) : (
                            <CheckCircle2 size={20} color="#10b981" aria-hidden="true" />
                          )}
                          <div>
                            <div style={{ fontSize: "0.84rem", fontWeight: 700 }}>
                              Quotation Template
                            </div>
                            <div style={{ fontSize: "0.72rem", color: "var(--text-tertiary)" }}>
                              {hasSelectedTemplate && activeWorkspaceTemplate
                                ? `Active: ${activeWorkspaceTemplate.name}`
                                : "Pick from 200 Product & Service designs or build your own in Template Studio"}
                            </div>
                          </div>
                        </div>
                        <span
                          style={{
                            fontSize: "0.72rem",
                            fontWeight: 700,
                            color: hasSelectedTemplate ? "#10b981" : "#6366f1",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {hasSelectedTemplate ? "Selected ✓" : "Choose template →"}
                        </span>
                      </Link>
                    </div>

                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                      <span className={styles.messageMetaTime}>
                        {REQUIRED_KNOWLEDGE_CATEGORIES.length -
                          missingRequiredCategories.length +
                          (hasSelectedTemplate ? 1 : 0)}
                        /{REQUIRED_KNOWLEDGE_CATEGORIES.length + 1} required steps completed
                      </span>
                      {missingRequiredCategories.length === 0 && !hasSelectedTemplate ? (
                        <Link
                          href={templatesRoute}
                          className={styles.sendActionBtn}
                          style={{ textDecoration: "none" }}
                        >
                          <LayoutTemplate size={14} aria-hidden="true" />
                          <span>Choose or Design Template</span>
                          <ArrowRight size={14} aria-hidden="true" />
                        </Link>
                      ) : canManageKnowledge ? (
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
                      ) : (
                        <span className={styles.messageMetaTime}>
                          Contact your workspace Owner or Admin to complete initial setup.
                        </span>
                      )}
                    </div>
                  </motion.section>
                ) : activeView === "chat" && routeThreadId && threadLoadState.status === "loading" ? (
                  <motion.section
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    aria-label="Loading conversation thread"
                    aria-busy="true"
                    className="mx-auto flex w-full max-w-[700px] flex-col gap-5 px-2 py-6"
                  >
                    <div className="inline-flex w-fit items-center gap-2.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 py-1.5 shadow-[var(--shadow-xs)]">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />
                      <span className="text-xs font-medium text-[var(--text-secondary)]">
                        Loading thread conversation…
                      </span>
                    </div>
                    <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)]/85 p-5 shadow-[var(--shadow-xs)]">
                      <div className="h-3.5 w-[78%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)]" />
                      <div className="h-3.5 w-[90%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)]" />
                      <div className="h-3.5 w-[60%] animate-pulse rounded-md bg-[var(--surface-sheet-muted)]" />
                    </div>
                  </motion.section>
                ) : activeView === "chat" && routeThreadId && threadLoadState.status === "error" ? (
                  <motion.section
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    aria-label="Conversation unavailable"
                    className="mx-auto flex w-full max-w-[560px] flex-col items-center gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-6 py-10 text-center shadow-[var(--shadow-sm)]"
                    style={{ marginTop: "32px" }}
                  >
                    <div
                      style={{
                        width: "44px",
                        height: "44px",
                        borderRadius: "12px",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: "var(--selected-violet-bg)",
                        color: "var(--selected-violet-accent)",
                        border: "1px solid var(--selected-violet-border)",
                      }}
                    >
                      <Lock size={20} aria-hidden="true" />
                    </div>
                    <div>
                      <h2 style={{ margin: 0, fontSize: "1rem", fontWeight: 700, color: "var(--text-primary)" }}>
                        Conversation unavailable
                      </h2>
                      <p style={{ margin: "6px 0 0", fontSize: "0.82rem", color: "var(--text-secondary)", lineHeight: 1.45 }}>
                        {threadLoadState.message ?? "This thread does not exist or belongs to another team member."}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => router.push(baseRoute)}
                      className={styles.sendActionBtn}
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span>Start New Chat</span>
                    </button>
                  </motion.section>
                ) : activeView === "chat" ? (
                  <>
                    {messages.map((msg, msgIndex) => (
                      <React.Fragment key={msg.id}>
                        {msg.role === "user" ? (
                          <motion.div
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
                          <WorkspaceAssistantTurn
                            msg={msg}
                            msgIndex={msgIndex}
                            isLatestAssistant={msgIndex === messages.length - 1}
                            isCurrentlyRevealing={revealingMsgId === msg.id}
                            onRevealComplete={(id) => {
                              setRevealingMsgId((cur) => (cur === id ? null : cur));
                              followTypewriterScroll();
                            }}
                            onLineReveal={followTypewriterScroll}
                            companyName={companyName}
                            workspaceId={workspaceId}
                            activeThreadId={activeThreadId}
                            audience={audience}
                            isSubmitting={isSubmitting}
                            isReadOnlyThread={isReadOnlyThread}
                            userId={userId}
                            selectedReviewId={selectedReviewId}
                            onReviewCreated={(reviewId) => {
                              setSelectedReviewId(reviewId);
                              router.push(`${rfqsRoute}?tab=reviews&reviewId=${encodeURIComponent(reviewId)}`);
                            }}
                            onQuoteStarted={(reviewId, wf) => {
                              setSelectedReviewId(reviewId);
                              setThreadWorkflow(wf);
                              setLegacyRecoveryPreview(null);
                              window.requestAnimationFrame(() =>
                                window.requestAnimationFrame(() => scrollToBottom(true))
                              );
                            }}
                            onInspectEvidence={(eid) => setInspectEvidenceId(eid)}
                            onPendingAction={handleWorkflowPendingAction}
                            onToast={showToast}
                            onCopyClipboard={copyClipboardSafely}
                            onSubmitPrompt={submitPrompt}
                            onCancelTurn={(turnId) => void handleCancelTurn(turnId)}
                            onRetryTurn={(turnId, id) => void handleRetryTurn(turnId, id)}
                            onLoadComposerPrompt={(prompt, toastMsg) => {
                              setComposerText(prompt);
                              showToast(toastMsg);
                            }}
                            onToggleAlarmChannel={handleToggleAlarmChannel}
                            scheduleCallbacks={scheduleCallbacks}
                            onConfirmationDecision={(id, decision) =>
                              handleConfirmationDecision(id, decision)
                            }
                            onRestoreCheckpoint={(idx) => handleRestoreCheckpoint(idx)}
                            onRegenerateTurn={(idx) => handleRegenerateTurn(idx)}
                            onSaveCheckpoint={(id) => handleSaveCheckpoint(id)}
                            onFeedback={(id, vote) => handleFeedback(id, vote)}
                          />
                        )}
                        {/* Per-turn workflow ownership: mount active editable controls strictly under their owning reply turn */}
                        {msgIndex === activeWorkflowOwnerIndex &&
                        activeThreadId &&
                        (threadWorkflow || legacyRecoveryPreview) ? (
                          <WorkflowActionPanel
                            userId={userId}
                            workspaceId={workspaceId}
                            threadId={activeThreadId}
                            audience={audience}
                            readOnly={isReadOnlyThread}
                            workflow={threadWorkflow}
                            settledReceipts={settledReceipts}
                            legacyRecoveryPreview={legacyRecoveryPreview}
                            onWorkflowUpdated={(next, review) => {
                              if (review?.id) setSelectedReviewId(review.id);
                              setLegacyRecoveryPreview(null);
                              if (next?.nextAction?.kind === "download_draft_pdf" && next.draftId) {
                                const payload = next.nextAction.payload ?? {};
                                const draftCode = String(payload.draftCode ?? "QUOTATION");
                                const ownerTurnId =
                                  next.ownerTurnId ??
                                  threadWorkflow?.ownerTurnId ??
                                  msg.turnId ??
                                  "";
                                const newArtifact = {
                                  id: next.draftId,
                                  ownerTurnId,
                                  caseId: next.caseId ?? threadWorkflow?.caseId ?? null,
                                  reviewId: next.reviewId ?? threadWorkflow?.reviewId ?? "",
                                  draftVersionId: next.draftId,
                                  draftCode,
                                  versionNumber: Number(payload.versionNumber ?? 1),
                                  fileName: `${draftCode}.pdf`,
                                  approvalStatus: String(payload.approvalStatus ?? "not_required"),
                                  pdfStatus: (payload.pdfStatus as "queued" | "rendering" | "ready" | "failed") ?? "ready",
                                  pdfPageCount: (payload.pdfPageCount as number | null) ?? null,
                                  pdfSizeBytes: (payload.pdfSizeBytes as number | null) ?? null,
                                  pdfError: (payload.pdfError as string | null) ?? null,
                                  createdAt: new Date().toISOString(),
                                };
                                setMessages((prev) =>
                                  prev.map((m, idx) => {
                                    const isOwner =
                                      (ownerTurnId && m.turnId === ownerTurnId) ||
                                      idx === msgIndex;
                                    if (!isOwner || m.role !== "assistant") return m;
                                    const existing = m.artifacts ?? [];
                                    const filtered = existing.filter(
                                      (a) => a.draftVersionId !== newArtifact.draftVersionId
                                    );
                                    return {
                                      ...m,
                                      artifacts: [...filtered, newArtifact],
                                    };
                                  })
                                );
                                setThreadWorkflow(null);
                                void refreshThreadWorkflow(activeThreadId, audience);
                                return;
                              }
                              setThreadWorkflow(next);
                              void refreshThreadWorkflow(activeThreadId, audience);
                            }}
                            onDismissLegacyRecovery={() => setLegacyRecoveryPreview(null)}
                            onInspectEvidence={(eid) => setInspectEvidenceId(eid)}
                            onPendingAction={handleWorkflowPendingAction}
                            onToast={showToast}
                          />
                        ) : null}
                      </React.Fragment>
                    ))}

                    {workflowPending ? (
                      <div
                        ref={workflowLoaderRef}
                        className="mt-3 w-full min-w-0 max-w-full"
                        data-testid="workflow-step-loader"
                      >
                        <ProxiPilotThinkingLoader
                          label={workflowPending.label}
                          sublabel={workflowPending.sublabel}
                        />
                      </div>
                    ) : null}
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
                <div
                  style={{
                    padding: "24px",
                    borderRadius: "16px",
                    border: "1px solid var(--border-subtle)",
                    background: "var(--surface-card)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <strong style={{ color: "var(--text-primary)" }}>
                      RFQ &amp; Draft Quotes Vault moved to its dedicated workspace
                    </strong>
                    <div style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginTop: "3px" }}>
                      Search RFQs, linked chat threads, GSTINs, keywords, quote reviews, and PDFs cleanly.
                    </div>
                  </div>
                  <Link href={rfqsRoute} className={styles.sendActionBtn}>
                    Open RFQ &amp; Draft Quotes
                  </Link>
                </div>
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
                    {schedules.length === 0 ? (
                      <div
                        style={{
                          padding: "28px 16px",
                          borderRadius: "14px",
                          border: "1px dashed var(--border-subtle)",
                          textAlign: "center",
                          fontSize: "0.8rem",
                          color: "var(--text-tertiary)",
                        }}
                      >
                        No scheduled shipments, buyer calls, or follow-up reminders yet.
                      </div>
                    ) : (
                      schedules.map((sch) => (
                        <ScheduleReminderCard
                          key={sch.id}
                          schedule={sch}
                          onToggleAlarmChannel={handleToggleAlarmChannel}
                        />
                      ))
                    )}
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
            {isReadOnlyThread ? (
              <div
                data-testid="readonly-thread-composer-banner"
                className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/75 px-3 py-2 text-xs text-indigo-950 dark:border-indigo-500/30 dark:bg-indigo-950/35 dark:text-indigo-200"
              >
                <span className="inline-flex items-center gap-2 font-medium">
                  <Lock size={13} aria-hidden="true" />
                  <span>
                    Read-only audit view ·{" "}
                    <strong>
                      {activeThreadMeta?.createdByName ?? "Teammate"}
                    </strong>
                    {activeThreadMeta?.createdByRole
                      ? ` (${activeThreadMeta.createdByRole})`
                      : ""}{" "}
                    started this conversation. You cannot send replies here.
                  </span>
                </span>
                <button
                  type="button"
                  onClick={handleNewChat}
                  className={styles.sendActionBtn}
                  style={{ padding: "5px 11px", fontSize: "0.72rem" }}
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>New Chat</span>
                </button>
              </div>
            ) : null}

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.csv,.pdf,.docx,.txt,.md,.jpg,.jpeg,.png"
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
                disabled={!isWorkspaceUnlocked || isVerifyingWorkspace || isReadOnlyThread || threadLoadState.status !== "ready"}
                value={composerText}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submitPrompt(composerText);
                  }
                }}
                placeholder={
                  isReadOnlyThread
                    ? `Read-only audit view of ${activeThreadMeta?.createdByName ?? "teammate"}'s thread. Click New Chat to start your own conversation...`
                    : isVerifyingWorkspace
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
                  disabled={!isWorkspaceUnlocked || isVerifyingWorkspace || isReadOnlyThread || threadLoadState.status !== "ready"}
                  whileTap={{ scale: 0.96 }}
                  onClick={() => setAttachMenuOpen((prev) => !prev)}
                  className={`${styles.composerToolBtn} ${
                    attachMenuOpen ? styles.composerToolBtnActive : ""
                  }`}
                  style={!isWorkspaceUnlocked || isVerifyingWorkspace || isReadOnlyThread || threadLoadState.status !== "ready" ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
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
                        <span>Upload File / RFQ (XLSX, CSV, PDF, DOCX)</span>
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
                disabled={!isWorkspaceUnlocked || isSubmitting || isReadOnlyThread || threadLoadState.status !== "ready"}
                whileTap={{ scale: 0.96 }}
                onClick={() => void submitPrompt(composerText)}
                className={styles.sendActionBtn}
                style={!isWorkspaceUnlocked || isSubmitting || isReadOnlyThread || threadLoadState.status !== "ready" ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
              >
                <Send size={13} aria-hidden="true" />
                <span>{isSubmitting ? "Verifying…" : "Send"}</span>
              </motion.button>
            </div>
          </div>

          <EvidenceInspectorModal
            workspaceId={workspaceId}
            evidenceId={inspectEvidenceId}
            audience={audience}
            onClose={() => setInspectEvidenceId(null)}
          />
        </main>
  );
}

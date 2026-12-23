import { apiRequest, apiUploadBinary, buildProxyUrl } from "@/lib/api/client";

export type Audience = "buyer" | "internal";

export interface ConversationThreadItem {
  id: string;
  title: string;
  channel: "workspace_chat" | "whatsapp" | "email";
  default_audience: Audience;
  active_revision: number;
  created_at: string;
  updated_at: string;
  turn_count: number;
  created_by?: string | null;
  created_by_name?: string | null;
  created_by_email?: string | null;
  created_by_role?: string | null;
  is_own_thread?: boolean;
  can_reply?: boolean;
}

export interface EvidenceRef {
  sourceId: string | null;
  sourceVersionId: string | null;
  entityId: string | null;
  factId: string | null;
  evidenceId: string;
  locator: string | null;
  observedAt: string | null;
  visibility: string;
}

export type TurnTask =
  | "greeting"
  | "platform_help"
  | "company_info"
  | "support_qa"
  | "compose_email"
  | "edit_draft"
  | "compare_options"
  | "catalog_browse"
  | "exact_lookup"
  | "start_or_resume_quote"
  | "quote_document_action"
  | "attachment_summary"
  | "attachment_rfq"
  | "schedule_action"
  | "schedule_read"
  | "schedule_mixed"
  | "pagination"
  | "clarification"
  | "acknowledgment";

export type PresentationCatalogMode = "none" | "read_only" | "select_for_quote";

export interface PresentationTableData {
  caption?: string | null;
  headers: string[];
  rows: string[][];
  entityIds?: Array<string | null>;
  evidenceIds?: Array<string | null>;
}

export type PresentationBlock =
  | {
      type: "paragraph";
      markdown: string;
    }
  | {
      type: "bullet_list";
      title?: string | null;
      items: string[];
    }
  | {
      type: "ordered_steps";
      title?: string | null;
      steps: string[];
    }
  | {
      type: "comparison_table";
      title?: string | null;
      headers: string[];
      rows: string[][];
      entityIds?: Array<string | null>;
      evidenceIds?: Array<string | null>;
    }
  | {
      type: "email_draft";
      recipient: string | null;
      subject: string;
      toneLabel?: string | null;
      language: "en" | "hi" | "hinglish";
      greeting: string;
      paragraphs: string[];
      inlineTable?: PresentationTableData | null;
      closing: string;
      signOff: string;
      copyText: string;
      referencedEntityIds?: string[];
    }
  | {
      type: "clarification";
      question: string;
      options?: string[];
    }
  | {
      type: "catalog_reference";
      title?: string | null;
      mode: PresentationCatalogMode;
      entityIds: string[];
    }
  | {
      type: "schedule_receipt";
      action: "created" | "updated" | "rescheduled" | "cancelled" | "completed" | "snoozed";
      entryId: string;
      occurrenceKey: string;
      version: number;
      title: string;
      eventKind: string;
      categoryKey: string;
      platformKey: string;
      localStartDate: string;
      localStartTime: string | null;
      durationMinutes: number | null;
      timezone: string;
      readableTime: string;
      reminderText: string | null;
      omittedPastDefaultReminder?: boolean;
      meetingLink?: string | null;
      sourceLocator?: string | null;
      canUndo: boolean;
    }
  | {
      type: "schedule_proposal";
      proposalId: string;
      revision: number;
      state: "awaiting_details" | "pending_consent" | "accepted" | "dismissed" | "expired";
      reasonSummary: string;
      candidate: {
        title: string;
        eventKind: "meeting" | "reminder" | "deadline" | "dispatch" | "task" | "custom";
        categoryKey: string;
        categoryLabel: string;
        platformKey: string;
        localStartDate: string | null;
        localStartTime: string | null;
        durationMinutes: number | null;
        dateOnly: boolean;
        allDay: boolean;
        timezone: string;
        reminderEnabled: boolean;
        reminderOffsetMinutes: number | null;
        notes: string | null;
        clientLabel: string | null;
        location: string | null;
        rrule: string | null;
        sourceRole?: string | null;
      };
      missingFields: string[];
      sourceRef?: {
        sourceKind: string;
        sourceId: string;
        sourceVersion?: string | null;
        sourceLocator?: string | null;
        excerpt?: string | null;
      } | null;
      readableTime: string | null;
    }
  | {
      type: "schedule_agenda";
      title: string;
      dateLabel: string;
      timezone: string;
      items: Array<{
        entryId: string;
        occurrenceKey: string;
        title: string;
        eventKind: string;
        categoryKey: string;
        platformKey: string;
        localStartDate: string;
        localStartTime: string | null;
        readableTime: string;
        reminderEnabled: boolean;
        status: string;
      }>;
    }
  | {
      type: "schedule_clarification";
      proposalId?: string | null;
      question: string;
      preservedDate?: string | null;
      preservedTitle?: string | null;
      missingFields: string[];
      options?: string[];
    }
  | {
      type: "schedule_conflict";
      message: string;
      candidate: {
        title: string;
        eventKind: "meeting" | "reminder" | "deadline" | "dispatch" | "task" | "custom";
        categoryKey: string;
        categoryLabel: string;
        platformKey: string;
        localStartDate: string | null;
        localStartTime: string | null;
        durationMinutes: number | null;
        dateOnly: boolean;
        allDay: boolean;
        timezone: string;
        reminderEnabled: boolean;
        reminderOffsetMinutes: number | null;
        notes: string | null;
        clientLabel: string | null;
        location: string | null;
        rrule: string | null;
      };
      conflicts: Array<{ startAt: string; endAt: string; title: string | null; isPrivate: boolean }>;
      freeSlots: Array<{ startTime: string; endTime: string; startAt: string; endAt: string }>;
    };

export interface TurnPresentation {
  version: 1;
  task: TurnTask;
  language: "en" | "hi" | "hinglish";
  catalogMode: PresentationCatalogMode;
  blocks: PresentationBlock[];
}

export interface TurnClaim {
  requirementId: string;
  subjectId: string | null;
  subjectCode: string | null;
  subjectTitle: string | null;
  entityKind?: string | null;
  field: string;
  typedValue: string;
  unit: string | null;
  currency?: string | null;
  basis?: string | null;
  verdict: "supported" | "conditional" | "contradicted" | "unknown" | "conflicting" | "stale";
  reason?: string | null;
  evidenceRefs: EvidenceRef[];
}

export interface TurnGap {
  requirementId: string;
  kind: string;
  message: string;
  retryable: boolean;
  candidates?: Array<{ entityId: string; code: string; title: string }>;
}

export interface BranchOutcome {
  requirementId: string;
  route: string;
  status: "ok" | "empty" | "degraded" | "error" | "skipped";
  candidates: number;
  coverage: "complete" | "partial" | "none";
  duration: number;
  safeError: string | null;
}

export interface TurnAction {
  kind: string;
  label: string;
  targetId?: string | null;
  requiresApproval?: boolean;
}

export type WorkflowActionKind =
  | "select_items"
  | "enter_quantities"
  | "verify_stock"
  | "resolve_shortfall"
  | "provide_quote_details"
  | "upload_logo"
  | "review_quote"
  | "download_draft_pdf"
  | "recover_legacy_selection";

export interface WorkflowNextAction {
  id: string;
  kind: WorkflowActionKind;
  reason: string;
  lineIds: string[];
  allowedChoices: string[];
  canSkip: boolean;
  dependencyVersion: string;
  payload: Record<string, unknown>;
}

export interface WorkflowInteractionContract {
  workflowId: string;
  caseId?: string | null;
  ownerTurnId?: string | null;
  reviewId: string | null;
  draftId?: string | null;
  revision: number;
  state: "idle" | "needs_selection" | "needs_quantities" | "needs_decision" | "review_ready" | "draft_ready" | "completed";
  actionState: "proposed" | "committed" | "skipped" | "superseded";
  nextAction: WorkflowNextAction | null;
  receipt?: Record<string, unknown> | null;
}

export interface TurnOwnedArtifactView {
  id: string;
  ownerTurnId: string;
  caseId?: string | null;
  reviewId: string;
  draftVersionId: string;
  draftCode: string;
  versionNumber: number;
  fileName: string;
  buyerName?: string | null;
  approvalStatus: string;
  pdfStatus: "queued" | "rendering" | "ready" | "failed";
  pdfPageCount?: number | null;
  pdfSizeBytes?: number | null;
  pdfError?: string | null;
  generationSource?: "manual_confirm" | "chat_requested_draft" | "rfq_requested_draft" | "legacy_backfill";
  totals?: {
    currency?: string | null;
    subtotal?: string | null;
    grandTotal?: string | null;
    taxConfirmed?: boolean;
  } | null;
  createdAt: string;
}

export interface BrowseCatalogItemView {
  entityId: string;
  code: string;
  title: string;
  entityKind: string;
  unitPriceDisplay: string | null;
  unitPriceNumeric: number | null;
  currency: string | null;
  unit: string | null;
  basis: string | null;
  evidenceId: string | null;
  verdict: "supported" | "conditional";
  brand?: string | null;
  itemType?: string | null;
  availability?: string | null;
  details?: string | null;
}

export interface SettledActionReceiptView {
  actionId: string;
  workflowId: string;
  reviewId: string | null;
  kind: WorkflowActionKind;
  state: "committed" | "skipped" | "superseded";
  revision: number;
  summary: string;
  settledAt: string | null;
}

export interface LegacyRecoveryPreview {
  turnId: string;
  createdAt: string;
  rawMessage: string;
  parsedLines: Array<{ sku: string; quantity: string | null; unit: string | null }>;
  laterSelectionNote: string | null;
}

export interface ThreadWorkflowResponse {
  workflow: WorkflowInteractionContract | null;
  settledReceipts: SettledActionReceiptView[];
  legacyRecoveryPreview: LegacyRecoveryPreview | null;
  canWrite?: boolean;
}

export interface TurnResult {
  revision: number;
  status: "completed" | "partial" | "failed" | "cancelled";
  task?: TurnTask;
  answerText: string;
  answerLanguage: "en" | "hi" | "hinglish";
  presentation?: TurnPresentation;
  branchOutcomes: BranchOutcome[];
  supportedClaims: TurnClaim[];
  conditionalClaims: TurnClaim[];
  gaps: TurnGap[];
  clarification: string | null;
  actions: TurnAction[];
  coverage: {
    totalRequirements: number;
    verifiedRequirements: number;
    partialRequirements: number;
    failedRequirements: number;
    degraded: boolean;
  };
  displayedEntityIds: string[];
  rfqJobId: string | null;
  sourceVersions: string[];
  workflow?: WorkflowInteractionContract | null;
  artifacts?: TurnOwnedArtifactView[];
  browseItems?: BrowseCatalogItemView[];
}

export interface PersistedTurn {
  id: string;
  threadId: string;
  parentTurnId: string | null;
  turnOrdinal: number;
  requestId: string;
  channel: "workspace_chat" | "whatsapp" | "email";
  requestedAudience: Audience;
  effectiveAudience: Audience;
  messageText: string;
  attachmentIds: string[];
  status: string;
  revision: number;
  answerText: string | null;
  answerLanguage: string;
  displayedEntityIds: string[];
  result: TurnResult | null;
  artifacts?: TurnOwnedArtifactView[];
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ThreadDetailResponse {
  id: string;
  title: string;
  channel: string;
  defaultAudience: Audience;
  activeRevision: number;
  createdBy?: string | null;
  createdByName?: string | null;
  createdByEmail?: string | null;
  createdByRole?: string | null;
  isOwnThread?: boolean;
  canReply?: boolean;
  createdAt: string;
  updatedAt: string;
  turns: PersistedTurn[];
}

export interface AuthorizedEvidenceDetail {
  id: string;
  source_id: string;
  source_version_id: string;
  source_name: string;
  category_slug: string;
  locator_type: string;
  sheet_name: string | null;
  cell_address: string | null;
  row_ordinal: number | null;
  header_path: string[];
  page: number | null;
  paragraph: number | null;
  heading_path: string[];
  field_key: string | null;
  raw_value: string | null;
  display_value: string | null;
  normalized_value: string | null;
  visibility: string;
  reviewed_at: string;
}

export interface RfqJobView {
  id: string;
  threadId: string | null;
  turnId: string | null;
  attachmentId: string | null;
  effectiveAudience: Audience;
  status: string;
  totalRegions: number;
  totalLines: number;
  processedLines: number;
  verifiedCount: number;
  clarificationCount: number;
  unmatchedCount: number;
  failedCount: number;
  summaryText: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface RfqLineItemView {
  lineId: string;
  lineOrdinal: number;
  lineKey: string;
  sheetName: string | null;
  pageNumber: number | null;
  rowOrdinal: number | null;
  rawText: string;
  extractedCode: string | null;
  extractedDescription: string;
  quantity: string | null;
  unit: string | null;
  status: string;
  routeUsed: string | null;
  candidateCode: string | null;
  candidateTitle: string | null;
  commercialSummary: Record<string, unknown>;
  verdict: string;
  missingData: string[];
  nextAction: string | null;
  evidenceRefs: Array<{ evidenceId: string; field?: string }>;
}

export interface RfqLinesPage {
  total: number;
  page: number;
  pageSize: number;
  items: RfqLineItemView[];
}

export function createClientRequestId(prefix = "turn"): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`;
}

function randomId(prefix: string): string {
  return createClientRequestId(prefix);
}

export function listConversationThreads(workspaceId: string, limit = 40): Promise<ConversationThreadItem[]> {
  return apiRequest<ConversationThreadItem[]>(
    `/workspaces/${encodeURIComponent(workspaceId)}/conversations/threads?limit=${limit}`,
  );
}

export function getConversationThread(
  workspaceId: string,
  threadId: string,
  audience: Audience,
): Promise<ThreadDetailResponse> {
  return apiRequest<ThreadDetailResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/conversations/threads/${encodeURIComponent(threadId)}?audience=${audience}`,
  );
}

export function submitConversationTurn(
  workspaceId: string,
  input: {
    requestId?: string;
    threadId?: string;
    parentTurnId?: string | null;
    message: string;
    attachmentIds?: string[];
    requestedAudience: Audience;
    async?: boolean;
  },
): Promise<PersistedTurn> {
  return apiRequest<PersistedTurn>(
    `/workspaces/${encodeURIComponent(workspaceId)}/conversations/turns`,
    {
      method: "POST",
      body: JSON.stringify({
        requestId: input.requestId ?? randomId("turn"),
        threadId: input.threadId,
        parentTurnId: input.parentTurnId ?? null,
        message: input.message,
        attachmentIds: input.attachmentIds ?? [],
        requestedAudience: input.requestedAudience,
        ...(input.async ? { async: true } : {}),
      }),
    },
  );
}

export function retryConversationTurn(
  workspaceId: string,
  turnId: string,
  requestedAudience: Audience,
  requirementIds?: string[],
): Promise<PersistedTurn> {
  return apiRequest<PersistedTurn>(
    `/workspaces/${encodeURIComponent(workspaceId)}/conversations/turns/${encodeURIComponent(turnId)}/retry`,
    {
      method: "POST",
      body: JSON.stringify({ requestedAudience, requirementIds }),
    },
  );
}

export function cancelConversationTurn(workspaceId: string, turnId: string): Promise<{ cancelled: boolean }> {
  return apiRequest<{ cancelled: boolean }>(
    `/workspaces/${encodeURIComponent(workspaceId)}/conversations/turns/${encodeURIComponent(turnId)}/cancel`,
    { method: "POST" },
  );
}

export function getAuthorizedEvidence(
  workspaceId: string,
  evidenceId: string,
  audience: Audience,
): Promise<AuthorizedEvidenceDetail> {
  return apiRequest<AuthorizedEvidenceDetail>(
    `/workspaces/${encodeURIComponent(workspaceId)}/conversations/evidence/${encodeURIComponent(evidenceId)}?audience=${audience}`,
  );
}

export async function uploadConversationAttachment(
  workspaceId: string,
  file: File,
  options?: { threadId?: string | null; onProgress?: (pct: number) => void },
): Promise<{ attachmentId: string; fileName: string; format: string; status: string }> {
  const grant = await apiRequest<{
    attachmentId: string;
    uploadPath: string;
    fileName: string;
    format: string;
  }>(`/workspaces/${encodeURIComponent(workspaceId)}/conversations/attachments/grant`, {
    method: "POST",
    body: JSON.stringify({
      fileName: file.name,
      sizeBytes: file.size,
      contentType: file.type || "application/octet-stream",
      threadId: options?.threadId ?? null,
      idempotencyKey: randomId("att"),
    }),
  });

  await apiUploadBinary(grant.uploadPath, file, {
    contentType: "application/octet-stream",
    onProgress: ({ pct }) => {
      if (options?.onProgress) {
        options.onProgress(Math.min(95, Math.round(pct)));
      }
    },
  });

  const finalized = await apiRequest<{ id: string; fileName: string; format: string; status: string }>(
    `/workspaces/${encodeURIComponent(workspaceId)}/conversations/attachments/${encodeURIComponent(grant.attachmentId)}/finalize`,
    { method: "POST" },
  );
  options?.onProgress?.(100);
  return {
    attachmentId: finalized.id,
    fileName: finalized.fileName,
    format: finalized.format,
    status: finalized.status,
  };
}

export function getRfqJob(workspaceId: string, rfqJobId: string, audience: Audience): Promise<RfqJobView> {
  return apiRequest<RfqJobView>(
    `/workspaces/${encodeURIComponent(workspaceId)}/rfqs/${encodeURIComponent(rfqJobId)}?audience=${audience}`,
  );
}

export function listRfqLines(
  workspaceId: string,
  rfqJobId: string,
  audience: Audience,
  params: { status?: string; page: number; pageSize?: number },
): Promise<RfqLinesPage> {
  const qs = new URLSearchParams({
    audience,
    page: String(params.page),
    pageSize: String(params.pageSize ?? 10),
  });
  if (params.status) qs.set("status", params.status);
  return apiRequest<RfqLinesPage>(
    `/workspaces/${encodeURIComponent(workspaceId)}/rfqs/${encodeURIComponent(rfqJobId)}/lines?${qs.toString()}`,
  );
}

export function patchRfqLine(
  workspaceId: string,
  rfqJobId: string,
  lineId: string,
  body: {
    audience: Audience;
    quantity?: string | null;
    selectedEntityId?: string | null;
    exclude?: boolean;
    note?: string | null;
  },
): Promise<{
  rfqJobId: string;
  lineId: string;
  revision: number;
  status: string;
  verdict: string;
}> {
  return apiRequest(
    `/workspaces/${encodeURIComponent(workspaceId)}/rfqs/${encodeURIComponent(rfqJobId)}/lines/${encodeURIComponent(lineId)}`,
    { method: "PATCH", body: JSON.stringify(body) },
  );
}

export function retryRfqJob(
  workspaceId: string,
  rfqJobId: string,
  options?: { includeUnmatched?: boolean; lineIds?: string[] },
): Promise<{ retriedLines: number }> {
  return apiRequest<{ retriedLines: number }>(
    `/workspaces/${encodeURIComponent(workspaceId)}/rfqs/${encodeURIComponent(rfqJobId)}/retry`,
    {
      method: "POST",
      ...(options ? { body: JSON.stringify(options) } : {}),
    },
  );
}

export function getRfqExportUrl(workspaceId: string, rfqJobId: string, audience: Audience): string {
  return buildProxyUrl(
    `/workspaces/${encodeURIComponent(workspaceId)}/rfqs/${encodeURIComponent(rfqJobId)}/export?audience=${audience}`,
  );
}

export interface TurnProgressEvent {
  seq: number;
  event_type: string;
  label: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export function listTurnEvents(
  workspaceId: string,
  turnId: string,
  audience: Audience,
  afterSeq = 0,
): Promise<{
  turnId: string;
  afterSeq: number;
  turnStatus?: string;
  turn?: PersistedTurn;
  events: TurnProgressEvent[];
}> {
  return apiRequest<{
    turnId: string;
    afterSeq: number;
    turnStatus?: string;
    turn?: PersistedTurn;
    events: TurnProgressEvent[];
  }>(
    `/workspaces/${encodeURIComponent(workspaceId)}/conversations/turns/${encodeURIComponent(turnId)}/events?audience=${audience}&afterSeq=${afterSeq}&format=json`,
  );
}

/**
 * Opens a resumable live SSE stream for an in-flight conversation turn (`afterSeq` replay)
 * with automatic bounded JSON polling fallback if SSE disconnects before completion.
 */
export function subscribeTurnEvents(
  workspaceId: string,
  turnId: string,
  audience: Audience,
  handlers: {
    afterSeq?: number;
    onEvent: (event: TurnProgressEvent) => void;
    onDone?: (status: string, completedTurn?: PersistedTurn) => void;
  },
): () => void {
  let lastSeq = handlers.afterSeq ?? 0;
  let closed = false;
  let es: EventSource | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let receivedAnySseSignal = false;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;

  const stop = () => {
    if (closed) return;
    closed = true;
    es?.close();
    es = null;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
  };

  const pollOnce = () => {
    if (closed) return;
    void listTurnEvents(workspaceId, turnId, audience, lastSeq)
      .then((res) => {
        if (closed) return;
        for (const ev of res.events) {
          if (ev.seq > lastSeq) {
            lastSeq = ev.seq;
            handlers.onEvent(ev);
          }
        }
        const st = res.turnStatus;
        if (st === "completed" || st === "partial" || st === "failed" || st === "cancelled") {
          handlers.onDone?.(st, res.turn);
          stop();
        }
      })
      .catch(() => {
        // transient poll failure; retry on next tick
      });
  };

  const startJsonFallback = () => {
    if (closed || pollTimer) return;
    pollOnce();
    pollTimer = setInterval(pollOnce, 1500);
  };

  if (typeof window !== "undefined" && typeof EventSource !== "undefined") {
    const url = buildProxyUrl(
      `/workspaces/${encodeURIComponent(workspaceId)}/conversations/turns/${encodeURIComponent(turnId)}/events?audience=${audience}&afterSeq=${lastSeq}&format=sse`,
    );
    es = new EventSource(url, { withCredentials: true });
    es.onopen = () => {
      receivedAnySseSignal = true;
    };
    es.addEventListener("connected", () => {
      receivedAnySseSignal = true;
    });
    const handleIncoming = (msg: MessageEvent) => {
      if (closed) return;
      receivedAnySseSignal = true;
      try {
        const parsed = JSON.parse(msg.data) as TurnProgressEvent;
        if (typeof parsed.seq === "number" && parsed.seq > lastSeq) {
          lastSeq = parsed.seq;
          handlers.onEvent(parsed);
        }
      } catch {
        // ignore non-JSON frames
      }
    };
    es.addEventListener("progress", handleIncoming as EventListener);
    es.addEventListener("partial", handleIncoming as EventListener);
    es.addEventListener("completed", handleIncoming as EventListener);
    es.addEventListener("failed", handleIncoming as EventListener);
    es.addEventListener("cancelled", handleIncoming as EventListener);
    es.addEventListener("done", ((msg: MessageEvent) => {
      if (closed) return;
      receivedAnySseSignal = true;
      try {
        const data = JSON.parse(msg.data) as { status?: string; turn?: PersistedTurn };
        handlers.onDone?.(data.status ?? "completed", data.turn);
      } catch {
        handlers.onDone?.("completed");
      }
      stop();
    }) as EventListener);
    es.onerror = () => {
      es?.close();
      es = null;
      startJsonFallback();
    };
    // Safety watchdog: ONLY kick off JSON polling if SSE never even opened/connected within 3.5s
    watchdogTimer = setTimeout(() => {
      if (!closed && !receivedAnySseSignal) {
        startJsonFallback();
      }
    }, 3500);
  } else {
    startJsonFallback();
  }

  return stop;
}

"use client";

import * as React from "react";
import { useParams, usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { useTheme } from "next-themes";
import {
  ArrowLeft,
  Bug,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  FileText,
  HelpCircle,
  Info,
  X,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchWorkspaceMembers,
  logout,
  type MemberView,
  type WorkspaceRole,
} from "@/lib/api/client";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import { clearLegacyWorkspaceStorage } from "@/components/auth/auth-messages";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import {
  KNOWLEDGE_CATEGORIES,
  REQUIRED_KNOWLEDGE_CATEGORIES,
  type ChatThreadSummary,
  type KnowledgeCategorySlug,
  type KnowledgeDocItem,
  type ScheduleReminderItem,
} from "./workspace-data";
import { useAllKnowledgeSources, useKnowledgeOverview, useKnowledgeReadiness } from "@/lib/knowledge/hooks";
import {
  useWorkspaceTemplateState,
  type WorkspaceQuoteTemplateSchema,
} from "@/lib/quotations/template-api";
import { useConversationThreads } from "@/lib/conversations/hooks";
import {
  useScheduleMutations,
  useScheduleRealtimeStream,
  useUpcomingSchedules,
} from "@/lib/schedules/hooks";
import type { ScheduleNotificationView, ScheduleProposalView } from "@/lib/schedules/api";
import { WorkspaceSidebar, type CenterViewMode } from "./WorkspaceSidebar";
import { WorkspaceInspector } from "./WorkspaceInspector";
import styles from "./WorkspaceDashboard.module.scss";

export type PendingChatIntent =
  | { type: "new-chat" }
  | { type: "submit-prompt"; prompt: string }
  | { type: "load-prompt"; prompt: string; toolId?: string }
  | { type: "load-thread"; thread: ChatThreadSummary };

export interface RegisteredChatHandlers {
  onNewChat: () => void;
  onSubmitPrompt: (prompt: string) => void;
  onLoadPromptSeed: (prompt: string) => void;
  onSelectThread: (thread: ChatThreadSummary) => void;
}

let activeChatHandlers: RegisteredChatHandlers | null = null;
let queuedChatIntent: PendingChatIntent | null = null;

interface WorkspaceShellContextValue {
  rawSlug: string;
  baseRoute: string;
  knowledgeRoute: string;
  isKnowledgeRoute: boolean;
  rfqsRoute: string;
  isRfqsRoute: boolean;
  templatesRoute: string;
  isTemplatesRoute: boolean;
  hasSelectedTemplate: boolean;
  activeWorkspaceTemplate: WorkspaceQuoteTemplateSchema | null;
  activeThreadId: string | null;
  workspaceId: string;
  companyName: string;
  userName: string;
  userEmail: string;
  /** Server-derived role of the signed-in user in this workspace. */
  role: WorkspaceRole;

  sidebarCollapsed: boolean;
  setSidebarCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  mobileSidebarOpen: boolean;
  setMobileSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
  mobileInspectorOpen: boolean;
  setMobileInspectorOpen: React.Dispatch<React.SetStateAction<boolean>>;

  activeView: CenterViewMode;
  setActiveView: React.Dispatch<React.SetStateAction<CenterViewMode>>;

  knowledgeDocs: KnowledgeDocItem[];
  setKnowledgeDocs: React.Dispatch<React.SetStateAction<KnowledgeDocItem[]>>;
  uploadedCategories: KnowledgeCategorySlug[];
  missingRequiredCategories: KnowledgeCategorySlug[];
  isWorkspaceUnlocked: boolean;
  /** True while the workspace knowledge status is still being verified on initial load or network recovery. */
  isVerifyingWorkspace: boolean;
  /** True when verification is retrying after a transient backend/network failure. */
  workspaceVerificationError: boolean;
  retryWorkspaceVerification: () => void;
  markCategoryUploaded: (slug: KnowledgeCategorySlug) => void;
  schedules: ScheduleReminderItem[];
  schedulesLoading: boolean;
  schedulesError: boolean;
  retrySchedules: () => void;
  unreadNotifications: readonly ScheduleNotificationView[];
  pendingScheduleProposals: readonly ScheduleProposalView[];
  dismissScheduleNotification: (notificationId: string) => void;
  snoozeScheduleNotification: (entryId: string, minutes: number, occurrenceKey?: string | null) => void;
  setSchedules: React.Dispatch<React.SetStateAction<ScheduleReminderItem[]>>;
  members: MemberView[];
  chatThreads: ChatThreadSummary[];
  setChatThreads: React.Dispatch<React.SetStateAction<ChatThreadSummary[]>>;

  taxModeIndex: number;
  setTaxModeIndex: React.Dispatch<React.SetStateAction<number>>;

  commandOpen: boolean;
  setCommandOpen: React.Dispatch<React.SetStateAction<boolean>>;
  upgradeModalOpen: boolean;
  setUpgradeModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  helpOpen: boolean;
  setHelpOpen: React.Dispatch<React.SetStateAction<boolean>>;

  showToast: (message: string) => void;
  askAiInWorkspace: (prompt: string) => void;
  newChatNonce: number;
  startNewChat: () => void;
  registerChatHandlers: (handlers: RegisteredChatHandlers | null) => void;
  handleSignOut: () => Promise<void>;
}

const WorkspaceShellContext =
  React.createContext<WorkspaceShellContextValue | null>(null);

export function useWorkspaceShell(): WorkspaceShellContextValue {
  const ctx = React.useContext(WorkspaceShellContext);
  if (!ctx) {
    throw new Error(
      "useWorkspaceShell must be used inside WorkspaceShellProvider"
    );
  }
  return ctx;
}

const THREAD_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PATH_THREAD_RE =
  /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:$|\/)/i;

export function WorkspaceShellProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const params = useParams<{ slug?: string; threadId?: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();

  const rawSlug = typeof params?.slug === "string" ? params.slug : "workspace";
  const baseRoute = `/w/${encodeURIComponent(rawSlug)}`;
  const pathThreadMatch = pathname ? PATH_THREAD_RE.exec(pathname) : null;
  const activeRouteThreadId =
    typeof params?.threadId === "string" && THREAD_UUID_RE.test(params.threadId)
      ? params.threadId
      : pathThreadMatch?.[1] ?? null;
  const knowledgeRoute = `${baseRoute}/knowledge`;
  const rfqsRoute = `${baseRoute}/rfqs`;
  const templatesRoute = `${baseRoute}/templates`;
  const integrationsRoute = `${baseRoute}/integrations`;
  const scheduleRoute = `${baseRoute}/schedule`;
  const taxRoute = `${baseRoute}/tax`;
  const membersRoute = `${baseRoute}/members`;
  const settingsRoute = `${baseRoute}/settings`;
  const isKnowledgeRoute = Boolean(
    pathname?.endsWith("/knowledge") || pathname?.includes("/knowledge/")
  );
  const isRfqsRoute = Boolean(
    pathname?.endsWith("/rfqs") || pathname?.includes("/rfqs/")
  );
  const isTemplatesRoute = Boolean(
    pathname?.endsWith("/templates") || pathname?.includes("/templates/")
  );
  const isIntegrationsRoute = Boolean(
    pathname?.endsWith("/integrations") || pathname?.includes("/integrations/")
  );
  const isScheduleRoute = Boolean(
    pathname?.endsWith("/schedule") || pathname?.includes("/schedule/")
  );
  const isTaxRoute = Boolean(
    pathname?.endsWith("/tax") || pathname?.includes("/tax/")
  );
  const isMembersRoute = Boolean(
    pathname?.endsWith("/members") || pathname?.includes("/members/")
  );
  const isSettingsRoute = Boolean(
    pathname?.endsWith("/settings") || pathname?.includes("/settings/")
  );
  const isRootWorkspaceRoute =
    !isKnowledgeRoute &&
    !isRfqsRoute &&
    !isTemplatesRoute &&
    !isIntegrationsRoute &&
    !isScheduleRoute &&
    !isTaxRoute &&
    !isMembersRoute &&
    !isSettingsRoute &&
    !(pathname?.endsWith("/diagnostics") ?? false);

  // Identity, workspace and role come only from the server-verified context.
  const access = useWorkspaceAccess();
  const queryClient = useQueryClient();
  const workspaceId = access.workspace.id;
  const userId = access.user.id;
  const role = access.membership.role;
  const companyName = access.workspace.name;
  const userEmail = access.user.email ?? "";
  const userName = access.user.displayName || userEmail || "Signed-in user";
  const canReadMembers = useCan("members.read");
  const canManageInvitations = useCan("invitations.manage");
  const canManageKnowledge = useCan("knowledge.manage");
  const canManageIntegrations = useCan("integrations.manage");
  const canManageTax = useCan("tax.manage");
  const canReadBilling = useCan("billing.read");

  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = React.useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = React.useState(false);

  const [activeView, setActiveView] = React.useState<CenterViewMode>("chat");
  const [newChatNonce, setNewChatNonce] = React.useState(0);

  // The library shows this workspace's real knowledge sources (never demo
  // data), plus files attached to chat during this visit.
  const [chatAttachments, setKnowledgeDocs] = React.useState<KnowledgeDocItem[]>([]);
  const { data: allSources } = useAllKnowledgeSources({ enabled: canManageKnowledge });
  const knowledgeDocs = React.useMemo<KnowledgeDocItem[]>(() => {
    const fromSources = (allSources ?? []).map<KnowledgeDocItem>((src) => {
      const meta = KNOWLEDGE_CATEGORIES.find((c) => c.slug === src.categorySlug);
      const docType: KnowledgeDocItem["docType"] =
        src.docType === "MANUAL"
          ? "SNIPPET"
          : src.docType === "XLS" || src.docType === "XLSX"
            ? "XLSX"
            : src.docType === "MD"
              ? "PDF"
              : src.docType;
      return {
        id: src.sourceId,
        fileName: src.displayName,
        docType,
        category: meta?.label ?? src.categorySlug,
        categorySlug: src.categorySlug,
        pagesOrRows: src.recordCount > 0 ? `${src.recordCount} ${src.recordCount === 1 ? "record" : "records"}` : src.summary,
        updatedAt: src.uploadedAt,
        status: src.importState === "needs_review" ? "Needs mapping" : "Ready",
        tags: src.tags,
      };
    });
    return [...chatAttachments, ...fromSources];
  }, [allSources, chatAttachments]);
  // Completion comes from the knowledge store itself (overview for Owner/Admin,
  // lightweight readiness summary for Member), plus anything marked explicitly during this visit.
  const overviewQuery = useKnowledgeOverview({ enabled: canManageKnowledge });
  const readinessQuery = useKnowledgeReadiness({ enabled: !canManageKnowledge });
  const knowledgeOverview = overviewQuery.data;
  const knowledgeReadiness = readinessQuery.data;
  const [markedCategories, setUploadedCategories] = React.useState<
    KnowledgeCategorySlug[]
  >([]);
  const uploadedCategories = React.useMemo<KnowledgeCategorySlug[]>(() => {
    const done = new Set<KnowledgeCategorySlug>(markedCategories);
    for (const c of knowledgeOverview?.categories ?? []) {
      if (c.onboardingSatisfied) done.add(c.slug);
    }
    if (knowledgeReadiness?.companyInfoCompleted) done.add("company-info");
    if (knowledgeReadiness?.productsOrServicesCompleted) done.add("products-services");
    // Also cross-check live sources so a transient overview hiccup never falsely locks
    // a workspace whose required categories already have published records.
    for (const src of allSources ?? []) {
      if (src.importState === "published" || src.indexState === "search_ready" || src.recordCount > 0) {
        done.add(src.categorySlug);
      }
    }
    return [...done];
  }, [allSources, knowledgeOverview, knowledgeReadiness, markedCategories]);
  const missingRequiredCategories = React.useMemo(
    () =>
      REQUIRED_KNOWLEDGE_CATEGORIES.filter(
        (slug) => !uploadedCategories.includes(slug)
      ),
    [uploadedCategories]
  );
  const allRequiredSatisfied = missingRequiredCategories.length === 0;
  const templateStateQuery = useWorkspaceTemplateState(workspaceId);
  const hasSelectedTemplate = Boolean(templateStateQuery.data?.hasSelectedTemplate);
  const activeWorkspaceTemplate = templateStateQuery.data?.activeTemplate ?? null;
  const hasTemplateConfirmation = Boolean(templateStateQuery.data);
  // Never show the "Setup Required" lock screen until the server has positively
  // confirmed workspace readiness AND template selection state.
  const hasServerConfirmation = canManageKnowledge ? Boolean(knowledgeOverview) : Boolean(knowledgeReadiness);
  const isVerifyingWorkspace =
    (!allRequiredSatisfied && !hasServerConfirmation) ||
    (allRequiredSatisfied && !hasTemplateConfirmation && !templateStateQuery.isError);
  const workspaceVerificationError =
    isVerifyingWorkspace &&
    ((canManageKnowledge ? overviewQuery.isError : readinessQuery.isError) || templateStateQuery.isError);
  const isWorkspaceUnlocked = allRequiredSatisfied && hasSelectedTemplate;
  const retryWorkspaceVerification = React.useCallback(() => {
    if (canManageKnowledge) {
      void overviewQuery.refetch();
    } else {
      void readinessQuery.refetch();
    }
    void templateStateQuery.refetch();
  }, [canManageKnowledge, overviewQuery, readinessQuery, templateStateQuery]);
  const markCategoryUploaded = React.useCallback(
    (slug: KnowledgeCategorySlug) => {
      setUploadedCategories((prev) =>
        prev.includes(slug) ? prev : [...prev, slug]
      );
    },
    []
  );
  const upcomingSchedulesQuery = useUpcomingSchedules(userId, workspaceId, true);
  const scheduleMutations = useScheduleMutations(userId, workspaceId);

  const schedulesLoading = upcomingSchedulesQuery.isLoading;
  const schedulesError = upcomingSchedulesQuery.isError;
  const retrySchedules = React.useCallback(() => {
    void upcomingSchedulesQuery.refetch();
  }, [upcomingSchedulesQuery]);

  const unreadNotifications = React.useMemo<readonly ScheduleNotificationView[]>(
    () => upcomingSchedulesQuery.data?.unreadNotifications ?? [],
    [upcomingSchedulesQuery.data?.unreadNotifications]
  );
  const pendingScheduleProposals = React.useMemo<readonly ScheduleProposalView[]>(
    () => upcomingSchedulesQuery.data?.pendingProposals ?? [],
    [upcomingSchedulesQuery.data?.pendingProposals]
  );

  const schedules = React.useMemo<ScheduleReminderItem[]>(() => {
    const upcoming = upcomingSchedulesQuery.data?.upcoming ?? [];
    return upcoming.map((occ) => {
      const kindMap: Record<string, ScheduleReminderItem["kind"]> = {
        meeting: "Meeting",
        dispatch: "Shipping",
        task: "Follow-up",
        reminder: "Reminder",
        deadline: "Deadline",
      };
      const timeLabel = occ.allDay
        ? `${occ.localStartDate} · All day`
        : occ.localStartTime
          ? `${occ.localStartDate} · ${occ.localStartTime}`
          : occ.localStartDate;
      return {
        id: `${occ.entryId}:${occ.occurrenceKey}`,
        entryId: occ.entryId,
        occurrenceKey: occ.occurrenceKey,
        localStartDate: occ.localStartDate,
        timezone: occ.timezone,
        title: occ.title,
        kind: kindMap[occ.eventKind] ?? "Event",
        dateTimeLabel: timeLabel,
        participantOrClient: occ.categoryLabel || occ.categoryKey,
        reminderEnabled: occ.reminderEnabled,
        alarms: {
          googleCalendar: false,
          clockAlarm: occ.reminderEnabled,
          emailReminder: false,
        },
        status: occ.status === "confirmed" ? "Scheduled" : "Active",
      };
    });
  }, [upcomingSchedulesQuery.data?.upcoming]);

  const setSchedules = React.useCallback<
    React.Dispatch<React.SetStateAction<ScheduleReminderItem[]>>
  >(
    () => {
      void upcomingSchedulesQuery.refetch();
    },
    [upcomingSchedulesQuery]
  );

  const dismissScheduleNotification = React.useCallback(
    (notificationId: string) => {
      scheduleMutations.dismissNotif.mutate(notificationId);
    },
    [scheduleMutations.dismissNotif]
  );

  const snoozeScheduleNotification = React.useCallback(
    (entryId: string, minutes: number, occurrenceKey?: string | null) => {
      scheduleMutations.snooze.mutate({
        entryId,
        snoozeMinutes: minutes,
        occurrenceKey: occurrenceKey ?? undefined,
      });
    },
    [scheduleMutations.snooze]
  );

  const membersQuery = useQuery({
    queryKey: workspaceQueryKeys.members(userId, workspaceId),
    queryFn: () => fetchWorkspaceMembers(workspaceId),
    enabled: canReadMembers,
  });
  const membersLoading = canReadMembers && membersQuery.isPending;
  const members = React.useMemo(() => membersQuery.data ?? [], [membersQuery.data]);
  const threadsQuery = useConversationThreads(userId, workspaceId, true);
  const [optimisticThreads, setChatThreads] = React.useState<ChatThreadSummary[]>([]);
  const chatThreads = React.useMemo<ChatThreadSummary[]>(() => {
    const serverThreads: ChatThreadSummary[] = (threadsQuery.data ?? []).map((t) => ({
      id: t.id,
      title: t.title,
      preview: `${t.turn_count} ${t.turn_count === 1 ? "turn" : "turns"} · ${t.default_audience === "internal" ? "Internal" : "Buyer-safe"}`,
      timestamp: new Date(t.updated_at).toLocaleTimeString("en-IN", {
        hour: "numeric",
        minute: "2-digit",
      }),
      createdByName: t.created_by_name ?? null,
      createdByRole: t.created_by_role ?? null,
      isOwnThread: t.is_own_thread ?? true,
      canReply: t.can_reply ?? true,
    }));
    const seen = new Set(serverThreads.map((t) => t.id));
    const merged = [
      ...optimisticThreads.filter((t) => !seen.has(t.id)),
      ...serverThreads,
    ];
    return merged;
  }, [optimisticThreads, threadsQuery.data]);

  const [taxModeIndex, setTaxModeIndex] = React.useState(0);

  const [commandOpen, setCommandOpen] = React.useState(false);
  const [commandSearch, setCommandSearch] = React.useState("");
  const [upgradeModalOpen, setUpgradeModalOpen] = React.useState(false);
  const [helpOpen, setHelpOpen] = React.useState(false);
  const [toastState, setToastState] = React.useState<{
    id: number;
    text: string;
  } | null>(null);

  const showToast = React.useCallback((message: string) => {
    setToastState({ id: Date.now(), text: message });
  }, []);

  useScheduleRealtimeStream(userId, workspaceId, true, (notif) => {
    if (notif?.title) {
      showToast(`Reminder: ${notif.title}`);
    }
  });

  React.useEffect(() => {
    if (!toastState) return;
    const timer = window.setTimeout(() => {
      setToastState(null);
    }, 2800);
    return () => window.clearTimeout(timer);
  }, [toastState]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((prev) => !prev);
      } else if (event.key === "Escape") {
        setCommandOpen(false);
        setUpgradeModalOpen(false);
        setHelpOpen(false);
        setMobileSidebarOpen(false);
        setMobileInspectorOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  React.useEffect(() => {
    const desktopLeftQuery = window.matchMedia("(min-width: 1025px)");
    const desktopRightQuery = window.matchMedia("(min-width: 1221px)");

    const onLeftBreakpointChange = (event: MediaQueryListEvent) => {
      if (event.matches) setMobileSidebarOpen(false);
    };
    const onRightBreakpointChange = (event: MediaQueryListEvent) => {
      if (event.matches) setMobileInspectorOpen(false);
    };

    desktopLeftQuery.addEventListener("change", onLeftBreakpointChange);
    desktopRightQuery.addEventListener("change", onRightBreakpointChange);
    return () => {
      desktopLeftQuery.removeEventListener("change", onLeftBreakpointChange);
      desktopRightQuery.removeEventListener("change", onRightBreakpointChange);
    };
  }, []);

  const executeIntentOrQueue = React.useCallback(
    (intent: PendingChatIntent) => {
      const handlers = activeChatHandlers;
      if (isRootWorkspaceRoute && handlers) {
        if (intent.type === "new-chat") handlers.onNewChat();
        else if (intent.type === "submit-prompt")
          handlers.onSubmitPrompt(intent.prompt);
        else if (intent.type === "load-prompt")
          handlers.onLoadPromptSeed(intent.prompt);
        else if (intent.type === "load-thread")
          handlers.onSelectThread(intent.thread);
        return;
      }
      queuedChatIntent = intent;
      router.push(baseRoute);
    },
    [baseRoute, isRootWorkspaceRoute, router]
  );

  const registerChatHandlers = React.useCallback(
    (handlers: RegisteredChatHandlers | null) => {
      activeChatHandlers = handlers;
      if (handlers && queuedChatIntent) {
        const intent = queuedChatIntent;
        queuedChatIntent = null;
        window.requestAnimationFrame(() => {
          if (intent.type === "new-chat") handlers.onNewChat();
          else if (intent.type === "submit-prompt")
            handlers.onSubmitPrompt(intent.prompt);
          else if (intent.type === "load-prompt")
            handlers.onLoadPromptSeed(intent.prompt);
          else if (intent.type === "load-thread")
            handlers.onSelectThread(intent.thread);
        });
      }
    },
    []
  );

  const redirectToRequiredUpload = React.useCallback(() => {
    if (isVerifyingWorkspace) {
      showToast("Verifying workspace setup, please wait…");
      return;
    }
    if (allRequiredSatisfied && !hasSelectedTemplate) {
      showToast("Select or design a quotation template first to unlock AI Chat");
      router.push(templatesRoute);
      return;
    }
    if (!canManageKnowledge) {
      showToast(
        "Your workspace Owner or Admin must finish uploading Company Info & Catalog before AI Chat unlocks."
      );
      return;
    }
    const nextReq = missingRequiredCategories[0] ?? "company-info";
    showToast(
      "Upload Company Info & Products & Services first to unlock full app"
    );
    router.push(`${knowledgeRoute}/${nextReq}/upload`);
  }, [
    allRequiredSatisfied,
    canManageKnowledge,
    hasSelectedTemplate,
    isVerifyingWorkspace,
    knowledgeRoute,
    missingRequiredCategories,
    router,
    showToast,
    templatesRoute,
  ]);

  const askAiInWorkspace = React.useCallback(
    (prompt: string) => {
      setMobileSidebarOpen(false);
      setMobileInspectorOpen(false);
      if (!isWorkspaceUnlocked) {
        redirectToRequiredUpload();
        return;
      }
      executeIntentOrQueue({ type: "submit-prompt", prompt });
    },
    [executeIntentOrQueue, isWorkspaceUnlocked, redirectToRequiredUpload]
  );

  const navigateView = React.useCallback(
    (view: CenterViewMode) => {
      setMobileSidebarOpen(false);
      setMobileInspectorOpen(false);
      if (view === "library") {
        router.push(knowledgeRoute);
        return;
      }
      if (view === "projects") {
        router.push(rfqsRoute);
        return;
      }
      if (view === "templates") {
        router.push(templatesRoute);
        return;
      }
      if (view === "integrations") {
        router.push(integrationsRoute);
        return;
      }
      if (view === "schedules") {
        router.push(scheduleRoute);
        return;
      }
      if (view === "tax") {
        router.push(taxRoute);
        return;
      }
      if (view === "members") {
        router.push(membersRoute);
        return;
      }
      if (view === "settings") {
        router.push(settingsRoute);
        return;
      }
      if (!isWorkspaceUnlocked) {
        redirectToRequiredUpload();
        return;
      }
      setActiveView(view);
      if (!isRootWorkspaceRoute) {
        router.push(baseRoute);
      }
    },
    [
      baseRoute,
      integrationsRoute,
      isRootWorkspaceRoute,
      isWorkspaceUnlocked,
      knowledgeRoute,
      membersRoute,
      redirectToRequiredUpload,
      rfqsRoute,
      router,
      scheduleRoute,
      settingsRoute,
      taxRoute,
      templatesRoute,
    ]
  );

  const handleSidebarNewChat = React.useCallback(() => {
    setMobileSidebarOpen(false);
    if (!isWorkspaceUnlocked) {
      redirectToRequiredUpload();
      return;
    }
    setActiveView("chat");
    setNewChatNonce((n) => n + 1);
    if (pathname !== baseRoute) {
      router.push(baseRoute);
    }
  }, [baseRoute, isWorkspaceUnlocked, pathname, redirectToRequiredUpload, router]);

  const handleSelectThread = React.useCallback(
    (thread: ChatThreadSummary) => {
      setMobileSidebarOpen(false);
      if (!isWorkspaceUnlocked) {
        redirectToRequiredUpload();
        return;
      }
      router.push(`${baseRoute}/c/${encodeURIComponent(thread.id)}`);
    },
    [baseRoute, isWorkspaceUnlocked, redirectToRequiredUpload, router]
  );

  const [signingOut, setSigningOut] = React.useState(false);
  const handleSignOut = React.useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    let providerLogoutUrl: string | null = null;
    try {
      ({ providerLogoutUrl } = await logout());
    } catch {
      // The server session may already be gone; still clear local state below.
    }
    queryClient.clear();
    clearLegacyWorkspaceStorage();
    window.location.assign(providerLogoutUrl ?? "/login?signedOut=1");
  }, [queryClient, signingOut]);

  const sidebarHighlightView: CenterViewMode = isKnowledgeRoute
    ? "library"
    : isRfqsRoute
      ? "projects"
      : isTemplatesRoute
        ? "templates"
        : isIntegrationsRoute
          ? "integrations"
          : isScheduleRoute
            ? "schedules"
            : isTaxRoute
              ? "tax"
              : isMembersRoute
                ? "members"
                : isSettingsRoute
                  ? "settings"
                  : activeView;

  const commandActions = [
    {
      label: "New Chat",
      hint: "Ask company, search SKUs, email, or quote",
      action: () => {
        handleSidebarNewChat();
        setCommandOpen(false);
      },
    },
    {
      label: "Knowledge & Product Catalog",
      hint: "Upload products, policies, coupons & datasets",
      action: () => {
        navigateView("library");
        setCommandOpen(false);
      },
    },
    {
      label: "RFQ & Draft Quotes",
      hint: "Search uploaded RFQs, quote drafts, GSTINs & threads",
      action: () => {
        navigateView("projects");
        setCommandOpen(false);
      },
    },
    {
      label: "Quotation Templates",
      hint: "200 Product & Service designs + Canva-style Template Studio",
      action: () => {
        navigateView("templates");
        setCommandOpen(false);
      },
    },
    {
      label: "Schedule",
      hint: schedulesLoading
        ? "Loading workspace schedules"
        : schedules.length > 0
          ? `${schedules.length} active schedules`
          : "No upcoming schedules",
      action: () => {
        navigateView("schedules");
        setCommandOpen(false);
      },
    },
    {
      label: "Tax & GST Rules",
      hint: "One-click GST/VAT slabs, currency & approval gates",
      action: () => {
        navigateView("tax");
        setCommandOpen(false);
      },
    },
    {
      label: "Workspace Integrations",
      hint: "Calendar, Gmail, Clock, Excel, ERP",
      action: () => {
        navigateView("integrations");
        setCommandOpen(false);
      },
    },
    {
      label: canManageInvitations ? "Members & Accessibility" : "Team Directory",
      hint: `${members.length} workspace members`,
      action: () => {
        navigateView("members");
        setCommandOpen(false);
      },
    },
    {
      label: "Workspace Settings",
      hint: "Business model, workspace name & theme",
      action: () => {
        navigateView("settings");
        setCommandOpen(false);
      },
    },
    {
      label: "Help & Guide",
      hint: "Workflows, keyboard shortcuts & assistance",
      action: () => {
        setHelpOpen(true);
        setCommandOpen(false);
      },
    },
    {
      label: "Toggle Dark / Light Theme",
      hint: "Instant theme switch",
      action: () => {
        setTheme(resolvedTheme === "dark" ? "light" : "dark");
        setCommandOpen(false);
      },
    },
  ].filter(
    (item) =>
      !commandSearch.trim() ||
      item.label.toLowerCase().includes(commandSearch.toLowerCase()) ||
      item.hint.toLowerCase().includes(commandSearch.toLowerCase())
  );

  const contextValue = React.useMemo<WorkspaceShellContextValue>(
    () => ({
      rawSlug,
      baseRoute,
      knowledgeRoute,
      isKnowledgeRoute,
      rfqsRoute,
      isRfqsRoute,
      templatesRoute,
      isTemplatesRoute,
      hasSelectedTemplate,
      activeWorkspaceTemplate,
      activeThreadId: activeRouteThreadId,
      workspaceId,
      companyName,
      userName,
      userEmail,
      role,
      sidebarCollapsed,
      setSidebarCollapsed,
      mobileSidebarOpen,
      setMobileSidebarOpen,
      mobileInspectorOpen,
      setMobileInspectorOpen,
      activeView,
      setActiveView,
      knowledgeDocs,
      setKnowledgeDocs,
      uploadedCategories,
      missingRequiredCategories,
      isWorkspaceUnlocked,
      isVerifyingWorkspace,
      workspaceVerificationError,
      retryWorkspaceVerification,
      markCategoryUploaded,
      schedules,
      schedulesLoading,
      schedulesError,
      retrySchedules,
      unreadNotifications,
      pendingScheduleProposals,
      dismissScheduleNotification,
      snoozeScheduleNotification,
      setSchedules,
      members,
      chatThreads,
      setChatThreads,
      taxModeIndex,
      setTaxModeIndex,
      commandOpen,
      setCommandOpen,
      upgradeModalOpen,
      setUpgradeModalOpen,
      helpOpen,
      setHelpOpen,
      showToast,
      askAiInWorkspace,
      newChatNonce,
      startNewChat: handleSidebarNewChat,
      registerChatHandlers,
      handleSignOut,
    }),
    [
      rawSlug,
      baseRoute,
      knowledgeRoute,
      isKnowledgeRoute,
      rfqsRoute,
      isRfqsRoute,
      templatesRoute,
      isTemplatesRoute,
      hasSelectedTemplate,
      activeWorkspaceTemplate,
      activeRouteThreadId,
      workspaceId,
      companyName,
      userName,
      userEmail,
      role,
      sidebarCollapsed,
      mobileSidebarOpen,
      mobileInspectorOpen,
      activeView,
      knowledgeDocs,
      uploadedCategories,
      missingRequiredCategories,
      isWorkspaceUnlocked,
      isVerifyingWorkspace,
      workspaceVerificationError,
      retryWorkspaceVerification,
      markCategoryUploaded,
      schedules,
      schedulesLoading,
      schedulesError,
      retrySchedules,
      unreadNotifications,
      pendingScheduleProposals,
      dismissScheduleNotification,
      snoozeScheduleNotification,
      setSchedules,
      members,
      chatThreads,
      taxModeIndex,
      commandOpen,
      upgradeModalOpen,
      helpOpen,
      showToast,
      askAiInWorkspace,
      newChatNonce,
      handleSidebarNewChat,
      registerChatHandlers,
      handleSignOut,
    ]
  );

  return (
    <WorkspaceShellContext.Provider value={contextValue}>
      <MotionConfig reducedMotion="user">
        <div
          className={`${styles.workspaceBackdrop} ${
            isTemplatesRoute ? styles.workspaceBackdropFullBleed : ""
          }`}
        >
          {!isTemplatesRoute ? (
            <>
              <div className={styles.ambientCornerTop} aria-hidden="true" />
              <div className={styles.ambientCornerBottom} aria-hidden="true" />
            </>
          ) : null}

          {/* Floating Feedback Toast Pill */}
          <AnimatePresence>
            {toastState ? (
              <motion.div
                key={toastState.id}
                role="status"
                initial={{ opacity: 0, y: 14, scale: 0.94 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.94 }}
                transition={{ type: "spring", stiffness: 420, damping: 28 }}
                className={styles.floatingToastPill}
              >
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>{toastState.text}</span>
              </motion.div>
            ) : null}
          </AnimatePresence>

          {/* Desktop Left Navigation Card (hidden on full-screen Templates page) */}
          {!sidebarCollapsed && !isTemplatesRoute ? (
            <WorkspaceSidebar
              workspaceSlug={rawSlug}
              isWorkspaceUnlocked={isWorkspaceUnlocked}
              isVerifyingWorkspace={isVerifyingWorkspace}
              hasSelectedTemplate={hasSelectedTemplate}
              canManageKnowledge={canManageKnowledge}
              canManageIntegrations={canManageIntegrations}
              canManageTax={canManageTax}
              canReadBilling={canReadBilling}
              currentPlanName="Starter Trial"
              threads={chatThreads}
              activeThreadId={activeRouteThreadId}
              activeView={sidebarHighlightView}
              onSelectView={navigateView}
              onNewChat={handleSidebarNewChat}
              onSelectThread={handleSelectThread}
              onOpenPlanModal={() => setUpgradeModalOpen(true)}
              onCloseSidebar={() => setSidebarCollapsed(true)}
            />
          ) : null}

          {/* Center Main Workspace / Nested Route Stage */}
          <div
            className={styles.shellCenterSlot}
            style={
              isTemplatesRoute
                ? { width: "100%", height: "100%", borderRadius: 0 }
                : undefined
            }
          >
            {children}
          </div>

          {/* Desktop Right Inspector Card (hidden on full-screen Templates page) */}
          {!isTemplatesRoute ? (
          <WorkspaceInspector
            userName={userName}
            userEmail={userEmail}
            workspaceSlug={rawSlug}
            companyName={companyName}
            role={role}
            canInvite={canManageInvitations}
            memberCount={members.length}
            membersLoading={membersLoading}
            schedules={schedules}
            schedulesLoading={schedulesLoading}
            schedulesError={schedulesError}
            onRetrySchedules={retrySchedules}
            unreadNotifications={unreadNotifications}
            pendingProposalsCount={pendingScheduleProposals.length}
            onDismissNotification={dismissScheduleNotification}
            onSnoozeNotification={snoozeScheduleNotification}
            activeSection={
              isMembersRoute ? "members" : isSettingsRoute ? "settings" : null
            }
            onViewAllReminders={() => navigateView("schedules")}
            onSelectReminder={(sch) => {
              const qs = new URLSearchParams();
              if (sch.localStartDate) qs.set("date", sch.localStartDate);
              if (sch.entryId) qs.set("eventId", sch.entryId);
              if (sch.occurrenceKey) qs.set("occurrenceKey", sch.occurrenceKey);
              const queryStr = qs.toString();
              router.push(queryStr ? `${scheduleRoute}?${queryStr}` : scheduleRoute);
            }}
            onOpenAddMember={() => navigateView("members")}
            onOpenSettings={() => navigateView("settings")}
            onOpenHelp={() => setHelpOpen(true)}
            onSignOut={handleSignOut}
          />
          ) : null}

          {/* Cmd+K Command Bar Overlay */}
          <AnimatePresence>
            {commandOpen ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setCommandOpen(false)}
                className={styles.modalOverlayBackdrop}
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: -8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: -8 }}
                  onClick={(e) => e.stopPropagation()}
                  className={styles.modalDialogCard}
                >
                  <div className={styles.modalHeaderRow}>
                    <h3>Quick Command Palette</h3>
                    <button
                      type="button"
                      onClick={() => setCommandOpen(false)}
                      className={styles.iconGhostBtn}
                      aria-label="Close command palette"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>

                  <input
                    type="text"
                    autoFocus
                    value={commandSearch}
                    onChange={(e) => setCommandSearch(e.target.value)}
                    placeholder="Type a command or action..."
                    className={styles.commandInput}
                  />

                  <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    {commandActions.map((cmd) => (
                      <button
                        key={cmd.label}
                        type="button"
                        onClick={cmd.action}
                        className={styles.modelOptionBtn}
                      >
                        <span>{cmd.label}</span>
                        <span className={styles.messageMetaTime}>{cmd.hint}</span>
                      </button>
                    ))}
                  </div>
                </motion.div>
              </motion.div>
            ) : null}
          </AnimatePresence>

          {/* Upgrade / Isolated Plan Modal */}
          <AnimatePresence>
            {upgradeModalOpen && canReadBilling ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setUpgradeModalOpen(false)}
                className={styles.modalOverlayBackdrop}
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 8 }}
                  onClick={(e) => e.stopPropagation()}
                  className={styles.modalDialogCard}
                >
                  <div className={styles.modalHeaderRow}>
                    <h3>{companyName} Workspace Plan</h3>
                    <button
                      type="button"
                      onClick={() => setUpgradeModalOpen(false)}
                      className={styles.iconGhostBtn}
                      aria-label="Close workspace plan modal"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                  <p className={styles.subViewMeta} style={{ lineHeight: 1.55 }}>
                    Active in <strong>Isolated Sandbox Mode</strong> at{" "}
                    <code>proxipilot.com/w/{rawSlug}</code>. Upgrade to Growth
                    (₹4,999/mo billed yearly) to sync 5,000+ rate records, one-click
                    GST PDF exports, and automated &gt; ₹30k approval routing.
                  </p>
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
                    <button
                      type="button"
                      onClick={() => setUpgradeModalOpen(false)}
                      className={styles.composerToolBtn}
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setUpgradeModalOpen(false);
                        router.push(`${settingsRoute}/billing/plans`);
                      }}
                      className={styles.sendActionBtn}
                    >
                      View Plans
                    </button>
                  </div>
                </motion.div>
              </motion.div>
            ) : null}
          </AnimatePresence>

          {/* Help Modal */}
          <AnimatePresence>
            {helpOpen ? (
              <motion.div
                key="help-modal-backdrop"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setHelpOpen(false)}
                className={styles.modalOverlayBackdrop}
              >
                <WorkspaceHelpModalContent
                  companyName={companyName}
                  workspaceSlug={rawSlug}
                  role={role}
                  pathname={pathname}
                  onClose={() => setHelpOpen(false)}
                  onShowToast={showToast}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>

        {/* Shared Fast Overlay Backdrop & Fixed Drawers */}
        <div
          aria-hidden="true"
          onClick={() => {
            setMobileSidebarOpen(false);
            setMobileInspectorOpen(false);
          }}
          className={`${styles.drawerBackdrop} ${
            mobileSidebarOpen || mobileInspectorOpen
              ? styles.drawerBackdropOpen
              : ""
          } ${isTemplatesRoute ? styles.drawerBackdropForceVisible : ""}`}
          style={{
            opacity: mobileSidebarOpen || mobileInspectorOpen ? 1 : 0,
            pointerEvents:
              mobileSidebarOpen || mobileInspectorOpen ? "auto" : "none",
          }}
        />

        <WorkspaceSidebar
          isDrawer
          drawerOpen={mobileSidebarOpen}
          forceDrawerVisible={isTemplatesRoute}
          workspaceSlug={rawSlug}
          isWorkspaceUnlocked={isWorkspaceUnlocked}
          isVerifyingWorkspace={isVerifyingWorkspace}
          hasSelectedTemplate={hasSelectedTemplate}
          canManageKnowledge={canManageKnowledge}
          canManageIntegrations={canManageIntegrations}
          canManageTax={canManageTax}
          canReadBilling={canReadBilling}
          currentPlanName="Starter Trial"
          threads={chatThreads}
          activeThreadId={activeRouteThreadId}
          activeView={sidebarHighlightView}
          onSelectView={navigateView}
          onNewChat={handleSidebarNewChat}
          onSelectThread={handleSelectThread}
          onOpenPlanModal={() => {
            setMobileSidebarOpen(false);
            setUpgradeModalOpen(true);
          }}
          onCloseSidebar={() => setMobileSidebarOpen(false)}
        />

        <WorkspaceInspector
          isDrawer
          drawerOpen={mobileInspectorOpen}
          userName={userName}
          userEmail={userEmail}
          workspaceSlug={rawSlug}
          companyName={companyName}
          role={role}
          canInvite={canManageInvitations}
          memberCount={members.length}
          membersLoading={membersLoading}
          schedules={schedules}
          schedulesLoading={schedulesLoading}
          schedulesError={schedulesError}
          onRetrySchedules={retrySchedules}
          unreadNotifications={unreadNotifications}
          pendingProposalsCount={pendingScheduleProposals.length}
          onDismissNotification={dismissScheduleNotification}
          onSnoozeNotification={snoozeScheduleNotification}
          activeSection={
            isMembersRoute ? "members" : isSettingsRoute ? "settings" : null
          }
          onViewAllReminders={() => navigateView("schedules")}
          onSelectReminder={(sch) => {
            setMobileInspectorOpen(false);
            const qs = new URLSearchParams();
            if (sch.localStartDate) qs.set("date", sch.localStartDate);
            if (sch.entryId) qs.set("eventId", sch.entryId);
            if (sch.occurrenceKey) qs.set("occurrenceKey", sch.occurrenceKey);
            const queryStr = qs.toString();
            router.push(queryStr ? `${scheduleRoute}?${queryStr}` : scheduleRoute);
          }}
          onOpenAddMember={() => {
            setMobileInspectorOpen(false);
            navigateView("members");
          }}
          onOpenSettings={() => {
            setMobileInspectorOpen(false);
            navigateView("settings");
          }}
          onOpenHelp={() => {
            setMobileInspectorOpen(false);
            setHelpOpen(true);
          }}
          onSignOut={handleSignOut}
          onCloseDrawer={() => setMobileInspectorOpen(false)}
        />
      </MotionConfig>
    </WorkspaceShellContext.Provider>
  );
}

type HelpModalView = "menu" | "help-center" | "terms" | "privacy" | "bug";

function WorkspaceHelpModalContent({
  companyName,
  workspaceSlug,
  role,
  pathname,
  onClose,
  onShowToast,
}: {
  companyName: string;
  workspaceSlug: string;
  role: WorkspaceRole;
  pathname: string;
  onClose: () => void;
  onShowToast: (message: string) => void;
}) {
  const [view, setView] = React.useState<HelpModalView>("menu");
  const [bugDetails, setBugDetails] = React.useState("");
  const [copiedReport, setCopiedReport] = React.useState(false);

  const viewTitle =
    view === "help-center"
      ? "Help center"
      : view === "terms"
        ? "Terms of Service"
        : view === "privacy"
          ? "Privacy Policy"
          : view === "bug"
            ? "Report a bug"
            : "Help";

  const handleCopyBugReport = async () => {
    const trimmed = bugDetails.trim();
    if (!trimmed) {
      onShowToast("Please describe the issue before copying.");
      return;
    }

    const reportText = [
      "ProxiPilot Workspace Bug Report",
      `Workspace: ${companyName} (${workspaceSlug})`,
      `Role: ${role}`,
      `Route: ${pathname}`,
      `Timestamp: ${new Date().toISOString()}`,
      "",
      "Issue Details:",
      trimmed,
    ].join("\n");

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(reportText);
      }
      setCopiedReport(true);
      onShowToast("Bug report copied to clipboard.");
      window.setTimeout(() => setCopiedReport(false), 2200);
    } catch {
      onShowToast("Could not access clipboard. Please copy the details manually.");
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.96, y: 8 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96, y: 8 }}
      onClick={(e) => e.stopPropagation()}
      className={`${styles.helpModalCard} ${
        view !== "menu" ? styles.helpModalCardExpanded : ""
      }`}
      role="dialog"
      aria-label={viewTitle}
    >
      <div className={styles.helpMenuHeader}>
        <div className={styles.helpMenuHeaderTitle}>
          {view !== "menu" ? (
            <button
              type="button"
              onClick={() => setView("menu")}
              className={styles.iconGhostBtn}
              aria-label="Back to help menu"
            >
              <ArrowLeft size={16} aria-hidden="true" />
            </button>
          ) : null}
          <h3>{viewTitle}</h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className={styles.iconGhostBtn}
          aria-label="Close help dialog"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {view === "menu" ? (
        <div className={styles.helpMenuList} role="menu" aria-label="Help options">
          <button
            type="button"
            role="menuitem"
            onClick={() => setView("help-center")}
            className={styles.helpMenuItemBtn}
          >
            <span className={styles.helpMenuItemLeft}>
              <HelpCircle size={17} aria-hidden="true" />
              <span>Help center</span>
            </span>
            <ChevronRight size={14} className={styles.helpMenuChevron} aria-hidden="true" />
          </button>

          <div className={styles.helpMenuDivider} role="separator" />

          <button
            type="button"
            role="menuitem"
            onClick={() => setView("terms")}
            className={styles.helpMenuItemBtn}
          >
            <span className={styles.helpMenuItemLeft}>
              <FileText size={17} aria-hidden="true" />
              <span>Terms of Service</span>
            </span>
            <ChevronRight size={14} className={styles.helpMenuChevron} aria-hidden="true" />
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => setView("privacy")}
            className={styles.helpMenuItemBtn}
          >
            <span className={styles.helpMenuItemLeft}>
              <Info size={17} aria-hidden="true" />
              <span>Privacy Policy</span>
            </span>
            <ChevronRight size={14} className={styles.helpMenuChevron} aria-hidden="true" />
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => setView("bug")}
            className={styles.helpMenuItemBtn}
          >
            <span className={styles.helpMenuItemLeft}>
              <Bug size={17} aria-hidden="true" />
              <span>Report a bug</span>
            </span>
            <ChevronRight size={14} className={styles.helpMenuChevron} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {view === "help-center" ? (
        <div className={styles.helpSubviewBody}>
          <div className={styles.helpInfoCard}>
            <div className={styles.helpInfoTitle}>1. Knowledge &amp; Catalog</div>
            <p className={styles.subViewMeta}>
              Upload price lists, spreadsheets, company profile details, policies, offers, and service rate cards so responses stay grounded.
            </p>
          </div>
          <div className={styles.helpInfoCard}>
            <div className={styles.helpInfoTitle}>2. Sales Q&amp;A &amp; Quotations</div>
            <p className={styles.subViewMeta}>
              Ask in English or Hinglish, attach RFQs, confirm product quantities and buyer details, and generate finalized quotation PDFs.
            </p>
          </div>
          <div className={styles.helpInfoCard}>
            <div className={styles.helpInfoTitle}>3. Members, Roles &amp; Settings</div>
            <p className={styles.subViewMeta}>
              Assign Admin or Member access in Members &amp; Accessibility, manage 2FA and password recovery in Settings, and track tasks in Schedule.
            </p>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: "2px" }}>
            <button type="button" onClick={onClose} className={styles.sendActionBtn}>
              Done
            </button>
          </div>
        </div>
      ) : null}

      {view === "terms" ? (
        <div className={styles.helpSubviewBody}>
          <div className={styles.helpInfoCard}>
            <div className={styles.helpInfoTitle}>Authorized Workspace Access</div>
            <p className={styles.subViewMeta}>
              Access to {companyName} is limited to verified organization members under the Owner, Admin, and Member permissions configured in workspace settings.
            </p>
          </div>
          <div className={styles.helpInfoCard}>
            <div className={styles.helpInfoTitle}>Content &amp; Quotation Verification</div>
            <p className={styles.subViewMeta}>
              Your organization retains ownership of all uploaded files, catalogs, and customer quotes. Review pricing, taxes, and commercial terms before sending external documents.
            </p>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: "2px" }}>
            <button type="button" onClick={onClose} className={styles.sendActionBtn}>
              Done
            </button>
          </div>
        </div>
      ) : null}

      {view === "privacy" ? (
        <div className={styles.helpSubviewBody}>
          <div className={styles.helpInfoCard}>
            <div className={styles.helpInfoTitle}>Workspace Data Isolation</div>
            <p className={styles.subViewMeta}>
              Uploaded catalogs, conversations, schedules, and quotation artifacts are scoped per organization in isolated PostgreSQL records and private object storage.
            </p>
          </div>
          <div className={styles.helpInfoCard}>
            <div className={styles.helpInfoTitle}>Security &amp; Permanent Removal</div>
            <p className={styles.subViewMeta}>
              Sessions are protected by verified cookies and configurable 2FA. Workspace Owners can export data or permanently delete all organization records in Settings.
            </p>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: "2px" }}>
            <button type="button" onClick={onClose} className={styles.sendActionBtn}>
              Done
            </button>
          </div>
        </div>
      ) : null}

      {view === "bug" ? (
        <div className={styles.helpSubviewBody}>
          <div className={styles.helpDiagnosticPill}>
            Workspace: <strong>{companyName}</strong> ({workspaceSlug}) · Role:{" "}
            <strong>{role}</strong> · Page: <strong>{pathname}</strong>
          </div>
          <textarea
            value={bugDetails}
            onChange={(e) => setBugDetails(e.target.value)}
            placeholder="Describe what happened, what you expected, and steps to reproduce..."
            className={styles.helpBugTextarea}
            aria-label="Describe the bug"
          />
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: "8px",
              flexWrap: "wrap",
            }}
          >
            <button
              type="button"
              onClick={handleCopyBugReport}
              className={styles.composerToolBtn}
              style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
            >
              {copiedReport ? (
                <>
                  <Check size={14} aria-hidden="true" />
                  <span>Copied Report</span>
                </>
              ) : (
                <>
                  <Copy size={14} aria-hidden="true" />
                  <span>Copy Bug Report</span>
                </>
              )}
            </button>
            <button type="button" onClick={onClose} className={styles.sendActionBtn}>
              Done
            </button>
          </div>
        </div>
      ) : null}
    </motion.div>
  );
}

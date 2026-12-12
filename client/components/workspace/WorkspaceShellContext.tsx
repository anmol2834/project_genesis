"use client";

import * as React from "react";
import { useParams, usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { useTheme } from "next-themes";
import { CheckCircle2, Copy, UserPlus, X } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createInvitation,
  fetchWorkspaceInvitations,
  fetchWorkspaceMembers,
  logout,
  revokeInvitation,
  type InvitationView,
  type MemberView,
  type WorkspaceRole,
} from "@/lib/api/client";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import { describeApiError } from "@/lib/api/errors";
import { clearLegacyWorkspaceStorage } from "@/components/auth/auth-messages";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import {
  INITIAL_SCHEDULES,
  KNOWLEDGE_CATEGORIES,
  REQUIRED_KNOWLEDGE_CATEGORIES,
  type ChatThreadSummary,
  type KnowledgeCategorySlug,
  type KnowledgeDocItem,
  type ScheduleReminderItem,
  type WorkspaceToolItem,
} from "./workspace-data";
import { useAllKnowledgeSources, useKnowledgeOverview } from "@/lib/knowledge/hooks";
import { useConversationThreads } from "@/lib/conversations/hooks";
import { WorkspaceSidebar, type CenterViewMode } from "./WorkspaceSidebar";
import { WorkspaceInspector } from "./WorkspaceInspector";
import { TeamMemberList } from "./TeamMemberList";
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
  sidebarTab: "tools" | "history";
  setSidebarTab: React.Dispatch<React.SetStateAction<"tools" | "history">>;
  activeToolId: string;
  setActiveToolId: React.Dispatch<React.SetStateAction<string>>;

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
  setSchedules: React.Dispatch<React.SetStateAction<ScheduleReminderItem[]>>;
  members: MemberView[];
  chatThreads: ChatThreadSummary[];
  setChatThreads: React.Dispatch<React.SetStateAction<ChatThreadSummary[]>>;

  requireApprovalFirst: boolean;
  setRequireApprovalFirst: React.Dispatch<React.SetStateAction<boolean>>;
  alertsEnabled: boolean;
  setAlertsEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  taxModeIndex: number;
  setTaxModeIndex: React.Dispatch<React.SetStateAction<number>>;

  commandOpen: boolean;
  setCommandOpen: React.Dispatch<React.SetStateAction<boolean>>;
  upgradeModalOpen: boolean;
  setUpgradeModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  walkthroughOpen: boolean;
  setWalkthroughOpen: React.Dispatch<React.SetStateAction<boolean>>;
  addMemberOpen: boolean;
  setAddMemberOpen: React.Dispatch<React.SetStateAction<boolean>>;

  showToast: (message: string) => void;
  askAiInWorkspace: (prompt: string) => void;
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

export function WorkspaceShellProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const params = useParams<{ slug?: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();

  const rawSlug = typeof params?.slug === "string" ? params.slug : "workspace";
  const baseRoute = `/w/${encodeURIComponent(rawSlug)}`;
  const knowledgeRoute = `${baseRoute}/knowledge`;
  const integrationsRoute = `${baseRoute}/integrations`;
  const scheduleRoute = `${baseRoute}/schedule`;
  const isKnowledgeRoute = Boolean(
    pathname?.endsWith("/knowledge") || pathname?.includes("/knowledge/")
  );
  const isIntegrationsRoute = Boolean(
    pathname?.endsWith("/integrations") || pathname?.includes("/integrations/")
  );
  const isScheduleRoute = Boolean(
    pathname?.endsWith("/schedule") || pathname?.includes("/schedule/")
  );
  const isRootWorkspaceRoute =
    !isKnowledgeRoute &&
    !isIntegrationsRoute &&
    !isScheduleRoute &&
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

  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = React.useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = React.useState(false);

  const [activeView, setActiveView] = React.useState<CenterViewMode>("chat");
  const [sidebarTab, setSidebarTab] = React.useState<"tools" | "history">(
    "tools"
  );
  const [activeToolId, setActiveToolId] = React.useState("company-product-qa");

  // The library shows this workspace's real knowledge sources (never demo
  // data), plus files attached to chat during this visit.
  const [chatAttachments, setKnowledgeDocs] = React.useState<KnowledgeDocItem[]>([]);
  const { data: allSources } = useAllKnowledgeSources();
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
  // Completion comes from the knowledge store itself (what was actually
  // added), plus anything marked explicitly during this visit.
  const overviewQuery = useKnowledgeOverview();
  const knowledgeOverview = overviewQuery.data;
  const [markedCategories, setUploadedCategories] = React.useState<
    KnowledgeCategorySlug[]
  >([]);
  const uploadedCategories = React.useMemo<KnowledgeCategorySlug[]>(() => {
    const done = new Set<KnowledgeCategorySlug>(markedCategories);
    for (const c of knowledgeOverview?.categories ?? []) {
      if (c.onboardingSatisfied) done.add(c.slug);
    }
    // Also cross-check live sources so a transient overview hiccup never falsely locks
    // a workspace whose required categories already have published records.
    for (const src of allSources ?? []) {
      if (src.importState === "published" || src.indexState === "search_ready" || src.recordCount > 0) {
        done.add(src.categorySlug);
      }
    }
    return [...done];
  }, [allSources, knowledgeOverview, markedCategories]);
  const missingRequiredCategories = React.useMemo(
    () =>
      REQUIRED_KNOWLEDGE_CATEGORIES.filter(
        (slug) => !uploadedCategories.includes(slug)
      ),
    [uploadedCategories]
  );
  const allRequiredSatisfied = missingRequiredCategories.length === 0;
  // Never show the "Setup Required" lock screen until the server has positively
  // confirmed workspace overview (or live sources already prove all required categories exist).
  const isVerifyingWorkspace = !allRequiredSatisfied && !knowledgeOverview;
  const workspaceVerificationError = isVerifyingWorkspace && overviewQuery.isError;
  const isWorkspaceUnlocked = allRequiredSatisfied;
  const retryWorkspaceVerification = React.useCallback(() => {
    void overviewQuery.refetch();
  }, [overviewQuery]);
  const markCategoryUploaded = React.useCallback(
    (slug: KnowledgeCategorySlug) => {
      setUploadedCategories((prev) =>
        prev.includes(slug) ? prev : [...prev, slug]
      );
    },
    []
  );
  const [schedules, setSchedules] = React.useState<ScheduleReminderItem[]>(
    () => [...INITIAL_SCHEDULES]
  );
  const membersQuery = useQuery({
    queryKey: workspaceQueryKeys.members(userId, workspaceId),
    queryFn: () => fetchWorkspaceMembers(workspaceId),
    enabled: canReadMembers,
  });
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
    }));
    const seen = new Set(serverThreads.map((t) => t.id));
    const merged = [
      ...optimisticThreads.filter((t) => !seen.has(t.id)),
      ...serverThreads,
    ];
    return merged;
  }, [optimisticThreads, threadsQuery.data]);

  const [requireApprovalFirst, setRequireApprovalFirst] = React.useState(true);
  const [alertsEnabled, setAlertsEnabled] = React.useState(true);
  const [taxModeIndex, setTaxModeIndex] = React.useState(0);

  const [commandOpen, setCommandOpen] = React.useState(false);
  const [commandSearch, setCommandSearch] = React.useState("");
  const [upgradeModalOpen, setUpgradeModalOpen] = React.useState(false);
  const [walkthroughOpen, setWalkthroughOpen] = React.useState(false);
  const [addMemberOpen, setAddMemberOpen] = React.useState(false);
  const [newMemberEmail, setNewMemberEmail] = React.useState("");
  const [newMemberRole, setNewMemberRole] = React.useState<"member" | "admin">("member");
  // Copy-once invitation link: held in memory only, dropped when the modal closes.
  const [issuedInviteUrl, setIssuedInviteUrl] = React.useState<string | null>(null);
  const invitableRoles: Array<"member" | "admin"> =
    role === "owner" ? ["member", "admin"] : ["member"];
  const [toastState, setToastState] = React.useState<{
    id: number;
    text: string;
  } | null>(null);

  const showToast = React.useCallback((message: string) => {
    setToastState({ id: Date.now(), text: message });
  }, []);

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
        setWalkthroughOpen(false);
        setAddMemberOpen(false);
        setMobileSidebarOpen(false);
        setMobileInspectorOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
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
      showToast("Verifying workspace knowledge, please wait…");
      return;
    }
    const nextReq = missingRequiredCategories[0] ?? "company-info";
    showToast(
      "Upload Company Info & Products & Services first to unlock full app"
    );
    router.push(`${knowledgeRoute}/${nextReq}/upload`);
  }, [isVerifyingWorkspace, knowledgeRoute, missingRequiredCategories, router, showToast]);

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
      if (view === "integrations") {
        router.push(integrationsRoute);
        return;
      }
      if (view === "schedules") {
        router.push(scheduleRoute);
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
      redirectToRequiredUpload,
      router,
      scheduleRoute,
    ]
  );

  const handleSidebarNewChat = React.useCallback(() => {
    setMobileSidebarOpen(false);
    if (!isWorkspaceUnlocked) {
      redirectToRequiredUpload();
      return;
    }
    executeIntentOrQueue({ type: "new-chat" });
  }, [executeIntentOrQueue, isWorkspaceUnlocked, redirectToRequiredUpload]);

  const handleSelectTool = React.useCallback(
    (tool: WorkspaceToolItem) => {
      setActiveToolId(tool.id);
      setMobileSidebarOpen(false);
      if (tool.id === "schedule-meeting-shipping") {
        router.push(scheduleRoute);
        return;
      }
      if (!isWorkspaceUnlocked) {
        redirectToRequiredUpload();
        return;
      }
      if (tool.id === "tax-gst-rules") {
        setActiveView("tax");
        if (!isRootWorkspaceRoute) router.push(baseRoute);
        showToast("Opened Tax & GST settings");
        return;
      }
      executeIntentOrQueue({
        type: "load-prompt",
        prompt: tool.promptSeed,
        toolId: tool.id,
      });
      showToast(`Loaded "${tool.label}" prompt template`);
    },
    [
      baseRoute,
      executeIntentOrQueue,
      isRootWorkspaceRoute,
      isWorkspaceUnlocked,
      redirectToRequiredUpload,
      router,
      scheduleRoute,
      showToast,
    ]
  );

  const handleSelectThread = React.useCallback(
    (thread: ChatThreadSummary) => {
      setMobileSidebarOpen(false);
      if (!isWorkspaceUnlocked) {
        redirectToRequiredUpload();
        return;
      }
      executeIntentOrQueue({ type: "load-thread", thread });
    },
    [executeIntentOrQueue, isWorkspaceUnlocked, redirectToRequiredUpload]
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

  const invitationsQuery = useQuery({
    queryKey: workspaceQueryKeys.invitations(userId, workspaceId),
    queryFn: () => fetchWorkspaceInvitations(workspaceId),
    enabled: addMemberOpen && canManageInvitations,
  });
  const pendingInvitations: InvitationView[] = (invitationsQuery.data ?? []).filter(
    (inv) => inv.status === "pending"
  );

  const inviteMutation = useMutation({
    mutationFn: (body: { email: string; role: "member" | "admin" }) =>
      createInvitation(workspaceId, body),
    onSuccess: (result) => {
      setIssuedInviteUrl(result.inviteUrl);
      setNewMemberEmail("");
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.invitations(userId, workspaceId),
      });
      showToast(`Invitation created for ${result.invitation.email}`);
    },
    onError: (error) => {
      showToast(
        describeApiError(error, "Could not create the invitation")
      );
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (invitationId: string) => revokeInvitation(workspaceId, invitationId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.invitations(userId, workspaceId),
      });
      showToast("Invitation revoked");
    },
    onError: (error) => {
      showToast(
        describeApiError(error, "Could not revoke the invitation")
      );
    },
  });

  const closeAddMember = React.useCallback(() => {
    setAddMemberOpen(false);
    setIssuedInviteUrl(null);
  }, []);

  const handleAddMemberSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManageInvitations) return;
    const trimmedEmail = newMemberEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      showToast("Enter a valid work email");
      return;
    }
    setIssuedInviteUrl(null);
    inviteMutation.mutate({ email: trimmedEmail, role: newMemberRole });
  };

  const copyInviteUrl = async () => {
    if (!issuedInviteUrl) return;
    try {
      await navigator.clipboard.writeText(issuedInviteUrl);
      showToast("Invitation link copied");
    } catch {
      showToast("Copy failed: select the link and copy it manually");
    }
  };

  const sidebarHighlightView: CenterViewMode = isKnowledgeRoute
    ? "library"
    : isIntegrationsRoute
      ? "integrations"
      : isScheduleRoute
        ? "schedules"
        : activeView;

  const effectiveActiveToolId = isScheduleRoute
    ? "schedule-meeting-shipping"
    : activeToolId;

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
      label: "Schedule",
      hint: `${schedules.length} active schedules`,
      action: () => {
        navigateView("schedules");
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
    ...(canManageInvitations
      ? [
          {
            label: "Invite Team Member",
            hint: `${members.length} workspace members`,
            action: () => {
              setAddMemberOpen(true);
              setCommandOpen(false);
            },
          },
        ]
      : []),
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
      sidebarTab,
      setSidebarTab,
      activeToolId,
      setActiveToolId,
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
      setSchedules,
      members,
      chatThreads,
      setChatThreads,
      requireApprovalFirst,
      setRequireApprovalFirst,
      alertsEnabled,
      setAlertsEnabled,
      taxModeIndex,
      setTaxModeIndex,
      commandOpen,
      setCommandOpen,
      upgradeModalOpen,
      setUpgradeModalOpen,
      walkthroughOpen,
      setWalkthroughOpen,
      addMemberOpen,
      setAddMemberOpen,
      showToast,
      askAiInWorkspace,
      registerChatHandlers,
      handleSignOut,
    }),
    [
      rawSlug,
      baseRoute,
      knowledgeRoute,
      isKnowledgeRoute,
      workspaceId,
      companyName,
      userName,
      userEmail,
      role,
      sidebarCollapsed,
      mobileSidebarOpen,
      mobileInspectorOpen,
      activeView,
      sidebarTab,
      activeToolId,
      knowledgeDocs,
      uploadedCategories,
      missingRequiredCategories,
      isWorkspaceUnlocked,
      isVerifyingWorkspace,
      workspaceVerificationError,
      retryWorkspaceVerification,
      markCategoryUploaded,
      schedules,
      members,
      chatThreads,
      requireApprovalFirst,
      alertsEnabled,
      taxModeIndex,
      commandOpen,
      upgradeModalOpen,
      walkthroughOpen,
      addMemberOpen,
      showToast,
      askAiInWorkspace,
      registerChatHandlers,
      handleSignOut,
    ]
  );

  return (
    <WorkspaceShellContext.Provider value={contextValue}>
      <MotionConfig reducedMotion="user">
        <div className={styles.workspaceBackdrop}>
          <div className={styles.ambientCornerTop} aria-hidden="true" />
          <div className={styles.ambientCornerBottom} aria-hidden="true" />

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

          {/* Desktop Left Navigation Card */}
          {!sidebarCollapsed ? (
            <WorkspaceSidebar
              workspaceSlug={rawSlug}
              isWorkspaceUnlocked={isWorkspaceUnlocked}
              isVerifyingWorkspace={isVerifyingWorkspace}
              currentPlanName="Starter Trial"
              threads={chatThreads}
              activeView={sidebarHighlightView}
              activeToolId={effectiveActiveToolId}
              sidebarTab={sidebarTab}
              onChangeSidebarTab={setSidebarTab}
              onSelectView={navigateView}
              onNewChat={handleSidebarNewChat}
              onSelectTool={handleSelectTool}
              onSelectThread={handleSelectThread}
              onOpenPlanModal={() => setUpgradeModalOpen(true)}
              onCloseSidebar={() => setSidebarCollapsed(true)}
            />
          ) : null}

          {/* Center Main Workspace / Nested Route Stage */}
          {children}

          {/* Desktop Right Inspector Card */}
          <WorkspaceInspector
            userName={userName}
            userEmail={userEmail}
            workspaceSlug={rawSlug}
            companyName={companyName}
            role={role}
            canInvite={canManageInvitations}
            memberCount={members.length}
            requireApprovalFirst={requireApprovalFirst}
            alertsEnabled={alertsEnabled}
            schedules={schedules}
            onToggleRequireApproval={() => {
              setRequireApprovalFirst((prev) => {
                const next = !prev;
                showToast(
                  next
                    ? "Enabled Human Approval First before issuing quotes"
                    : "Switched to fast draft mode"
                );
                return next;
              });
            }}
            onToggleAlerts={() => {
              setAlertsEnabled((prev) => {
                const next = !prev;
                showToast(
                  next
                    ? "Calendar, Clock & Email alerts active"
                    : "Alerts paused"
                );
                return next;
              });
            }}
            onViewAllReminders={() => navigateView("schedules")}
            onSelectReminder={(sch) => {
              navigateView("schedules");
              showToast(`${sch.dateTimeLabel} · ${sch.title}`);
            }}
            onOpenWalkthrough={() => setWalkthroughOpen(true)}
            onTriggerFaqPrompt={() =>
              askAiInWorkspace(
                "What can proxipilot do across company Q&A, product lookup in 1 lakh+ rows, formatted emails, approvals, and alarms?"
              )
            }
            onOpenAddMember={() => setAddMemberOpen(true)}
            onSignOut={handleSignOut}
          />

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
            {upgradeModalOpen ? (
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
                        router.push("/#pricing");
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

          {/* Walkthrough Modal */}
          <AnimatePresence>
            {walkthroughOpen ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setWalkthroughOpen(false)}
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
                    <h3>proxipilot Workspace Guide</h3>
                    <button
                      type="button"
                      onClick={() => setWalkthroughOpen(false)}
                      className={styles.iconGhostBtn}
                      aria-label="Close walkthrough"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    <p className={styles.subViewMeta}>
                      1. Upload catalogs, policies, offers, rate cards, and FAQs in Knowledge &amp; Catalog.
                    </p>
                    <p className={styles.subViewMeta}>
                      2. Ask questions in Chat or upload an RFQ to build a verified Draft Quote for human sign-off.
                    </p>
                    <p className={styles.subViewMeta}>
                      3. Schedule dispatches, buyer calls, or follow-ups synced with Calendar, Clock, and Email alerts.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setWalkthroughOpen(false)}
                    className={styles.sendActionBtn}
                    style={{ alignSelf: "flex-end" }}
                  >
                    Got it
                  </button>
                </motion.div>
              </motion.div>
            ) : null}
          </AnimatePresence>

          {/* Invite Team Member Modal (server-backed invitations) */}
          <AnimatePresence>
            {addMemberOpen ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={closeAddMember}
                className={styles.modalOverlayBackdrop}
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 8 }}
                  onClick={(e) => e.stopPropagation()}
                  className={styles.modalDialogCard}
                  role="dialog"
                  aria-label={`Team members of ${companyName}`}
                >
                  <div className={styles.modalHeaderRow}>
                    <h3>Team · {companyName}</h3>
                    <button
                      type="button"
                      onClick={closeAddMember}
                      className={styles.iconGhostBtn}
                      aria-label="Close team members dialog"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>

                  {canManageInvitations ? (
                    <form
                      onSubmit={handleAddMemberSubmit}
                      style={{ display: "flex", flexDirection: "column", gap: "10px" }}
                    >
                      <input
                        type="email"
                        required
                        autoComplete="off"
                        placeholder="Work email (e.g. rohan@company.com)"
                        value={newMemberEmail}
                        onChange={(e) => setNewMemberEmail(e.target.value)}
                        className={styles.commandInput}
                        aria-label="Invitee work email"
                      />
                      <div style={{ display: "flex", gap: "6px" }}>
                        {invitableRoles.map((r) => (
                          <button
                            key={r}
                            type="button"
                            onClick={() => setNewMemberRole(r)}
                            aria-pressed={newMemberRole === r}
                            className={`${styles.composerToolBtn} ${
                              newMemberRole === r ? styles.composerToolBtnActive : ""
                            }`}
                            style={{ flex: 1, justifyContent: "center" }}
                          >
                            {r === "admin" ? "Admin" : "Member"}
                          </button>
                        ))}
                      </div>
                      <button
                        type="submit"
                        className={styles.sendActionBtn}
                        disabled={inviteMutation.isPending}
                      >
                        <UserPlus size={14} aria-hidden="true" />
                        <span>{inviteMutation.isPending ? "Creating…" : "Create invitation"}</span>
                      </button>
                      {issuedInviteUrl ? (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: "6px",
                            padding: "8px 10px",
                            borderRadius: "10px",
                            background: "var(--surface-sheet-muted)",
                          }}
                        >
                          <span className={styles.messageMetaTime}>
                            Share this link with the invitee. It is shown once, works only for
                            that verified email, and expires.
                          </span>
                          <div style={{ display: "flex", gap: "6px" }}>
                            <input
                              readOnly
                              value={issuedInviteUrl}
                              onFocus={(e) => e.currentTarget.select()}
                              className={styles.commandInput}
                              aria-label="Invitation link"
                              data-testid="invite-url"
                            />
                            <button
                              type="button"
                              onClick={copyInviteUrl}
                              className={styles.iconGhostBtn}
                              aria-label="Copy invitation link"
                            >
                              <Copy size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </form>
                  ) : (
                    <span className={styles.messageMetaTime}>
                      Your role ({role}) can view members but not invite them.
                    </span>
                  )}

                  {canManageInvitations && pendingInvitations.length > 0 ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      <span className={styles.messageMetaTime}>
                        Pending invitations ({pendingInvitations.length})
                      </span>
                      {pendingInvitations.map((inv) => (
                        <div
                          key={inv.id}
                          className={styles.subViewHeaderRow}
                          style={{
                            padding: "6px 10px",
                            borderRadius: "10px",
                            background: "var(--surface-sheet-muted)",
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div className={styles.subViewTitle} style={{ fontSize: "0.78rem" }}>
                              {inv.email}
                            </div>
                            <div className={styles.messageMetaTime}>
                              {inv.role} · expires {new Date(inv.expiresAt).toLocaleDateString()}
                            </div>
                          </div>
                          <button
                            type="button"
                            className={styles.iconGhostBtn}
                            onClick={() => revokeMutation.mutate(inv.id)}
                            disabled={revokeMutation.isPending}
                            aria-label={`Revoke invitation for ${inv.email}`}
                          >
                            <X size={14} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  <TeamMemberList
                    members={members}
                    isLoading={membersQuery.isLoading}
                    isError={membersQuery.isError}
                    onToast={showToast}
                  />
                </motion.div>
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
          }`}
          style={{
            opacity: mobileSidebarOpen || mobileInspectorOpen ? 1 : 0,
            pointerEvents:
              mobileSidebarOpen || mobileInspectorOpen ? "auto" : "none",
          }}
        />

        <WorkspaceSidebar
          isDrawer
          drawerOpen={mobileSidebarOpen}
          workspaceSlug={rawSlug}
          isWorkspaceUnlocked={isWorkspaceUnlocked}
          isVerifyingWorkspace={isVerifyingWorkspace}
          currentPlanName="Starter Trial"
          threads={chatThreads}
          activeView={sidebarHighlightView}
          activeToolId={effectiveActiveToolId}
          sidebarTab={sidebarTab}
          onChangeSidebarTab={setSidebarTab}
          onSelectView={navigateView}
          onNewChat={handleSidebarNewChat}
          onSelectTool={handleSelectTool}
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
          requireApprovalFirst={requireApprovalFirst}
          alertsEnabled={alertsEnabled}
          schedules={schedules}
          onToggleRequireApproval={() =>
            setRequireApprovalFirst((prev) => !prev)
          }
          onToggleAlerts={() => setAlertsEnabled((prev) => !prev)}
          onViewAllReminders={() => navigateView("schedules")}
          onSelectReminder={(sch) => {
            navigateView("schedules");
            showToast(`${sch.dateTimeLabel} · ${sch.title}`);
          }}
          onOpenWalkthrough={() => {
            setMobileInspectorOpen(false);
            setWalkthroughOpen(true);
          }}
          onTriggerFaqPrompt={() => {
            setMobileInspectorOpen(false);
            askAiInWorkspace(
              "What can proxipilot do across company Q&A, product lookup in 1 lakh+ rows, formatted emails, approvals, and alarms?"
            );
          }}
          onOpenAddMember={() => {
            setMobileInspectorOpen(false);
            setAddMemberOpen(true);
          }}
          onSignOut={handleSignOut}
          onCloseDrawer={() => setMobileInspectorOpen(false)}
        />
      </MotionConfig>
    </WorkspaceShellContext.Provider>
  );
}

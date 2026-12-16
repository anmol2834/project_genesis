"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Briefcase,
  Building2,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  CreditCard,
  Crown,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  KeyRound,
  Layers,
  Lock,
  LogOut,
  MailCheck,
  MessageSquare,
  Monitor,
  Package,
  Receipt,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import {
  confirmMfaAction,
  deleteWorkspaceOrganization,
  fetchAuthConfig,
  fetchSessionStatus,
  fetchWorkspaceMembers,
  passwordSignIn,
  removeMember,
  requestPasswordReset,
  resetPassword,
  startMfaAction,
  transferOwnership,
  updateWorkspace,
  type BusinessType,
} from "@/lib/api/client";
import { describeApiError } from "@/lib/api/errors";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import { useAllKnowledgeSources, useKnowledgeOverview } from "@/lib/knowledge/hooks";
import { useConversationThreads } from "@/lib/conversations/hooks";
import {
  PROXIPILOT_PRICING_PLANS,
  type BillingCycle,
} from "@/components/workflow/pricing-config";
import { REQUIRED_KNOWLEDGE_CATEGORIES } from "./workspace-data";
import {
  useBusinessType,
  useCan,
  useWorkspaceAccess,
} from "./WorkspaceAccessContext";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { WorkspaceRestrictedCard } from "./WorkspaceRestrictedCard";
import styles from "./SettingsCenter.module.scss";

export type SettingsSection =
  | "general"
  | "security"
  | "usage"
  | "billing"
  | "billing-plans"
  | "data"
  | "danger";

const BUSINESS_TYPE_OPTIONS: readonly {
  id: BusinessType;
  label: string;
  desc: string;
  icon: React.ComponentType<{ size?: number; "aria-hidden"?: boolean }>;
}[] = [
  {
    id: "product",
    label: "Product-Based",
    desc: "SKUs, variants, inventory & per-unit quotation tables.",
    icon: Package,
  },
  {
    id: "service",
    label: "Service-Based",
    desc: "Rate cards, scope, duration & hourly/per-visit pricing.",
    icon: Briefcase,
  },
  {
    id: "hybrid",
    label: "Hybrid",
    desc: "Combined hardware supply, installation & maintenance SLAs.",
    icon: Layers,
  },
];

function getInitials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "W";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

function formatDateTime(iso: string | undefined | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatDateOnly(iso: string | undefined | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { dateStyle: "medium" });
}

export function SettingsCenterView({
  section = "general",
}: {
  section?: SettingsSection;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const access = useWorkspaceAccess();
  const business = useBusinessType();

  const canUpdateWorkspace = useCan("workspace.update");
  const canReadMembers = useCan("members.read");
  const canManageKnowledge = useCan("knowledge.manage");
  const canReadUsage = useCan("usage.read");
  const canReadBilling = useCan("billing.read");
  const isOwner = access.membership.role === "owner";

  const {
    rawSlug,
    baseRoute,
    showToast,
    handleSignOut,
    uploadedCategories,
  } = useWorkspaceShell();

  const workspaceId = access.workspace.id;
  const userId = access.user.id;
  const userEmail = access.user.email ?? "";
  const activeTab = section;

  // --- General: Workspace Identity ---
  const [nameOverride, setNameOverride] = React.useState<{
    base: string;
    value: string;
  } | null>(null);
  const [savingName, setSavingName] = React.useState(false);
  const [copiedKey, setCopiedKey] = React.useState<"url" | "id" | null>(null);

  const nameDraft =
    nameOverride && nameOverride.base === access.workspace.name
      ? nameOverride.value
      : access.workspace.name;

  const nameDirty =
    nameDraft.trim().length >= 2 &&
    nameDraft.trim() !== access.workspace.name.trim();

  // --- Security & Login Queries + Password Flow ---
  const authConfigQuery = useQuery({
    queryKey: workspaceQueryKeys.authConfig(),
    queryFn: fetchAuthConfig,
    staleTime: 5 * 60_000,
  });

  const sessionQuery = useQuery({
    queryKey: workspaceQueryKeys.session(),
    queryFn: fetchSessionStatus,
    staleTime: 30_000,
  });

  const [pwModalOpen, setPwModalOpen] = React.useState(false);
  const [pwCode, setPwCode] = React.useState("");
  const [pwNewPassword, setPwNewPassword] = React.useState("");
  const [pwConfirmPassword, setPwConfirmPassword] = React.useState("");
  const [showNewPw, setShowNewPw] = React.useState(false);
  const [showConfirmPw, setShowConfirmPw] = React.useState(false);
  const [pwBusy, setPwBusy] = React.useState(false);
  const [pwBannerFeedback, setPwBannerFeedback] = React.useState<{
    tone: "info" | "success" | "error";
    text: string;
  } | null>(null);
  const [pwModalFeedback, setPwModalFeedback] = React.useState<{
    tone: "info" | "success" | "error";
    text: string;
  } | null>(null);

  // --- Two-Factor Authentication (2FA) On / Off Flow ---
  const [mfaEnabledState, setMfaEnabledState] = React.useState<boolean | null>(
    null
  );
  const [mfaNotice, setMfaNotice] = React.useState<string | null>(null);
  const [mfaModalMode, setMfaModalMode] = React.useState<
    "enable" | "disable" | null
  >(null);
  const [mfaStep, setMfaStep] = React.useState<
    "password" | "totp_code" | "challenge_code"
  >("password");
  const [mfaPassword, setMfaPassword] = React.useState("");
  const [showMfaPassword, setShowMfaPassword] = React.useState(false);
  const [mfaSecretCode, setMfaSecretCode] = React.useState("");
  const [mfaChallengeLabel, setMfaChallengeLabel] = React.useState("2FA");
  const [mfaCode, setMfaCode] = React.useState("");
  const [mfaSecretCopied, setMfaSecretCopied] = React.useState(false);
  const [mfaBusy, setMfaBusy] = React.useState(false);
  const [mfaModalFeedback, setMfaModalFeedback] = React.useState<{
    tone: "info" | "success" | "error";
    text: string;
  } | null>(null);

  // --- Live Usage Queries ---
  const { data: allSources } = useAllKnowledgeSources({
    enabled: canManageKnowledge || canReadUsage,
  });
  const { data: overviewData } = useKnowledgeOverview({
    enabled: canManageKnowledge || canReadUsage,
  });
  const threadsQuery = useConversationThreads(userId, workspaceId, true);
  const membersQuery = useQuery({
    queryKey: workspaceQueryKeys.members(userId, workspaceId),
    queryFn: () => fetchWorkspaceMembers(workspaceId),
    enabled: canReadMembers,
  });

  const totalSources = allSources?.length ?? 0;
  const totalRecords = React.useMemo(
    () => (allSources ?? []).reduce((acc, s) => acc + (s.recordCount || 0), 0),
    [allSources]
  );
  const readySourcesCount = React.useMemo(
    () =>
      (allSources ?? []).filter(
        (s) => s.importState === "published" || s.indexState === "search_ready"
      ).length,
    [allSources]
  );
  const readyPct =
    totalSources > 0 ? Math.round((readySourcesCount / totalSources) * 100) : 0;

  const totalThreads = threadsQuery.data?.length ?? 0;
  const totalTurns = React.useMemo(
    () =>
      (threadsQuery.data ?? []).reduce(
        (acc, t) => acc + (t.turn_count || 0),
        0
      ),
    [threadsQuery.data]
  );
  const memberCount = membersQuery.data?.length ?? 1;
  const populatedCategoriesCount = React.useMemo(() => {
    const countFromOverview =
      overviewData?.categories.filter(
        (c) => c.onboardingSatisfied || c.sourceCount > 0
      ).length ?? 0;
    return Math.max(countFromOverview, uploadedCategories.length);
  }, [overviewData, uploadedCategories]);

  // --- Billing Cycle & Plan Request State ---
  const [billingCycle, setBillingCycle] =
    React.useState<BillingCycle>("yearly");
  const [selectedUpgradePlan, setSelectedUpgradePlan] = React.useState<string | null>(
    null
  );
  const [exportingBill, setExportingBill] = React.useState(false);

  // --- Data Export, Ownership Transfer & Organization/Account Removal ---
  const [exportingData, setExportingData] = React.useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = React.useState(false);
  const [selectedTransferUserId, setSelectedTransferUserId] =
    React.useState("");
  const [transferConfirmOpen, setTransferConfirmOpen] = React.useState(false);
  const [deleteOrgModalOpen, setDeleteOrgModalOpen] = React.useState(false);
  const [orgDeleteConfirmInput, setOrgDeleteConfirmInput] = React.useState("");
  const [orgDeleteError, setOrgDeleteError] = React.useState<string | null>(
    null
  );
  const [deleteRequestCopied, setDeleteRequestCopied] = React.useState(false);

  const transferTargets = React.useMemo(
    () =>
      (membersQuery.data ?? []).filter((m) => !m.isYou && m.role !== "owner"),
    [membersQuery.data]
  );

  const effectiveTransferUserId = transferTargets.some(
    (m) => m.userId === selectedTransferUserId
  )
    ? selectedTransferUserId
    : (transferTargets[0]?.userId ?? "");

  const effectiveTransferMember =
    transferTargets.find((m) => m.userId === effectiveTransferUserId) ?? null;

  const orgDeleteMatches =
    orgDeleteConfirmInput.trim().length > 0 &&
    (orgDeleteConfirmInput.trim().toLowerCase() ===
      access.workspace.name.trim().toLowerCase() ||
      orgDeleteConfirmInput.trim().toLowerCase() ===
        access.workspace.slug.trim().toLowerCase());

  const leaveWorkspaceMutation = useMutation({
    mutationFn: () => removeMember(workspaceId, userId),
    onSuccess: (res) => {
      if (res.left) {
        queryClient.removeQueries({
          queryKey: workspaceQueryKeys.scope(userId, workspaceId),
        });
        void queryClient.invalidateQueries({
          queryKey: workspaceQueryKeys.myWorkspaces(userId),
        });
        router.replace("/app");
      }
    },
    onError: (err) => {
      showToast(describeApiError(err, "Could not leave this workspace"));
      setLeaveConfirmOpen(false);
    },
  });

  const transferOwnershipMutation = useMutation({
    mutationFn: (targetUserId: string) =>
      transferOwnership(workspaceId, targetUserId),
    onSuccess: (nextMembers, targetUserId) => {
      setTransferConfirmOpen(false);
      queryClient.setQueryData(
        workspaceQueryKeys.members(userId, workspaceId),
        nextMembers
      );
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.auditEvents(userId, workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.myWorkspaces(userId),
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.scope(userId, workspaceId),
      });
      const promoted = nextMembers.find((m) => m.userId === targetUserId);
      showToast(
        `${promoted?.displayName || promoted?.email || "Teammate"} is now Owner. You are an Admin.`
      );
      router.refresh();
    },
    onError: (err) => {
      setTransferConfirmOpen(false);
      showToast(describeApiError(err, "Could not transfer ownership"));
    },
  });

  const deleteOrgMutation = useMutation({
    mutationFn: () =>
      deleteWorkspaceOrganization(workspaceId, orgDeleteConfirmInput.trim()),
    onSuccess: (res) => {
      setDeleteOrgModalOpen(false);
      setOrgDeleteConfirmInput("");
      setOrgDeleteError(null);
      queryClient.removeQueries({
        queryKey: workspaceQueryKeys.scope(userId, workspaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.myWorkspaces(userId),
      });
      showToast(
        `Deleted "${res.name}" (${res.storageCleanup.deletedCount} stored files removed)`
      );
      router.replace("/workspaces");
    },
    onError: (err) => {
      const msg = describeApiError(
        err,
        "Could not permanently delete this organization"
      );
      setOrgDeleteError(
        /404|not found/i.test(msg)
          ? "Organization delete endpoint returned 404. Restart the backend server and ensure migrations (`npm run db:migrate`) are applied."
          : msg
      );
    },
  });

  const handleSaveName = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canUpdateWorkspace || !nameDirty) return;
    setSavingName(true);
    try {
      await updateWorkspace(workspaceId, { name: nameDraft.trim() });
      showToast("Workspace name updated");
      router.refresh();
    } catch (err) {
      showToast(describeApiError(err, "Could not update workspace name"));
    } finally {
      setSavingName(false);
    }
  };

  const handleBusinessChange = async (next: BusinessType) => {
    if (!business.canChange || business.businessType === next) return;
    try {
      await business.change(next);
      showToast(`Business mode switched to ${next}`);
    } catch (err) {
      showToast(describeApiError(err, "Could not update business model"));
    }
  };

  const handleCopyText = async (
    value: string,
    key: "url" | "id",
    toastMessage: string
  ) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      showToast(toastMessage);
    } catch {
      showToast("Could not copy to clipboard");
    }
  };

  const passwordAuthEnabled = Boolean(authConfigQuery.data?.passwordEnabled);
  const passwordMinLength = authConfigQuery.data?.passwordMinLength ?? 8;
  const passwordMeetsLength = pwNewPassword.length >= passwordMinLength;
  const passwordsMatch =
    pwConfirmPassword.length > 0 && pwNewPassword === pwConfirmPassword;

  React.useEffect(() => {
    if (!pwModalOpen && !mfaModalMode && !deleteOrgModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (pwModalOpen && !pwBusy) setPwModalOpen(false);
      if (mfaModalMode && !mfaBusy) setMfaModalMode(null);
      if (deleteOrgModalOpen && !deleteOrgMutation.isPending) {
        setDeleteOrgModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    pwModalOpen,
    pwBusy,
    mfaModalMode,
    mfaBusy,
    deleteOrgModalOpen,
    deleteOrgMutation.isPending,
  ]);

  const handleOpenResetModal = async (isResend = false) => {
    if (!userEmail || !passwordAuthEnabled) return;
    setPwBusy(true);
    setPwBannerFeedback(null);
    setPwModalFeedback(null);
    try {
      await requestPasswordReset(userEmail);
      if (!isResend) {
        setPwCode("");
        setPwNewPassword("");
        setPwConfirmPassword("");
        setShowNewPw(false);
        setShowConfirmPw(false);
      }
      setPwModalFeedback({
        tone: "info",
        text: isResend
          ? `A fresh verification code was sent to ${userEmail}.`
          : `Verification code sent to ${userEmail}. Enter the code and your new password below.`,
      });
      setPwModalOpen(true);
    } catch (err) {
      const msg = describeApiError(err, "Could not send password verification code");
      if (isResend) {
        setPwModalFeedback({ tone: "error", text: msg });
      } else {
        setPwBannerFeedback({ tone: "error", text: msg });
      }
    } finally {
      setPwBusy(false);
    }
  };

  const handleConfirmPasswordChange = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();
    if (!userEmail) return;
    if (pwCode.trim().length < 4) {
      setPwModalFeedback({
        tone: "error",
        text: "Enter the verification code sent to your email.",
      });
      return;
    }
    if (!passwordMeetsLength) {
      setPwModalFeedback({
        tone: "error",
        text: `Use at least ${passwordMinLength} characters for your new password.`,
      });
      return;
    }
    if (!passwordsMatch) {
      setPwModalFeedback({
        tone: "error",
        text: "New password and confirmation password do not match.",
      });
      return;
    }
    setPwBusy(true);
    setPwModalFeedback(null);
    try {
      await resetPassword({
        email: userEmail,
        code: pwCode.trim(),
        password: pwNewPassword,
      });
      try {
        await passwordSignIn({
          email: userEmail,
          password: pwNewPassword,
          revokeOtherSessions: true,
        });
      } catch {
        // Password change succeeded even if MFA confirmation is prompted on next sign-in
      }
      setPwCode("");
      setPwNewPassword("");
      setPwConfirmPassword("");
      setPwModalOpen(false);
      setPwBannerFeedback({
        tone: "success",
        text: "Password updated successfully. All other signed-in devices were signed out.",
      });
      void sessionQuery.refetch();
      showToast("Password updated");
    } catch (err) {
      setPwModalFeedback({
        tone: "error",
        text: describeApiError(err, "Could not update password"),
      });
    } finally {
      setPwBusy(false);
    }
  };

  const openMfaModal = (mode: "enable" | "disable") => {
    if (!passwordAuthEnabled || !userEmail) {
      setMfaNotice(
        "Two-factor settings for SSO accounts are managed directly by your sign-in provider."
      );
      return;
    }
    setMfaNotice(null);
    setMfaStep("password");
    setMfaPassword("");
    setShowMfaPassword(false);
    setMfaSecretCode("");
    setMfaCode("");
    setMfaSecretCopied(false);
    setMfaModalFeedback(null);
    setMfaModalMode(mode);
  };

  const handleMfaPasswordStep = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();
    if (!mfaModalMode) return;
    if (!mfaPassword) {
      setMfaModalFeedback({
        tone: "error",
        text: "Enter your current account password to continue.",
      });
      return;
    }
    setMfaBusy(true);
    setMfaModalFeedback(null);
    try {
      const res = await startMfaAction({
        password: mfaPassword,
        intent: mfaModalMode,
      });
      setMfaPassword("");

      if (res.status === "totp_setup") {
        setMfaSecretCode(res.secretCode);
        setMfaStep("totp_code");
        setMfaModalFeedback({
          tone: "info",
          text: "Add this setup key in your authenticator app (Google Authenticator, Authy, or Microsoft Authenticator), then enter the 6-digit code below.",
        });
        return;
      }

      if (res.status === "challenge_required") {
        setMfaEnabledState(true);
        setMfaChallengeLabel(
          res.method === "totp"
            ? "Authenticator"
            : res.method === "email"
              ? "Email OTP"
              : "SMS OTP"
        );
        setMfaStep("challenge_code");
        setMfaModalFeedback({
          tone: "info",
          text: res.delivery
            ? `Enter the 6-digit verification code sent to ${res.delivery} to turn off 2FA.`
            : "Enter the 6-digit code from your authenticator to turn off 2FA.",
        });
        return;
      }

      if (res.status === "hosted_required") {
        setMfaEnabledState(true);
        setMfaModalFeedback({
          tone: "info",
          text: "Additional provider verification is required on sign-in.",
        });
        return;
      }

      setMfaEnabledState(res.mfaEnabled);
      setMfaModalMode(null);
      const statusText =
        res.status === "already_enabled"
          ? "Two-factor authentication is already active (On) on your account."
          : res.status === "already_disabled"
            ? "Two-factor authentication is already turned Off."
            : res.mfaEnabled
              ? "Two-factor authentication is On."
              : "Two-factor authentication has been turned Off.";
      setMfaNotice(statusText);
      showToast(res.mfaEnabled ? "2FA is On" : "2FA turned Off");
    } catch (err) {
      const msg = describeApiError(err, "Could not verify password for 2FA update");
      setMfaModalFeedback({
        tone: "error",
        text: /404|not found/i.test(msg)
          ? "Restart the backend server (`bun start`) to load the new 2FA endpoints."
          : msg,
      });
    } finally {
      setMfaBusy(false);
    }
  };

  const handleMfaCodeConfirm = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();
    if (mfaCode.trim().length < 4) {
      setMfaModalFeedback({
        tone: "error",
        text: "Enter the 6-digit verification code.",
      });
      return;
    }
    setMfaBusy(true);
    setMfaModalFeedback(null);
    try {
      const res = await confirmMfaAction({ code: mfaCode.trim() });
      setMfaEnabledState(res.mfaEnabled);
      setMfaCode("");
      setMfaSecretCode("");
      setMfaModalMode(null);
      const msg = res.mfaEnabled
        ? "Two-factor authentication is now turned On for your account."
        : "Two-factor authentication has been turned Off.";
      setMfaNotice(msg);
      showToast(res.mfaEnabled ? "2FA enabled" : "2FA disabled");
    } catch (err) {
      setMfaModalFeedback({
        tone: "error",
        text: describeApiError(err, "Could not verify the 6-digit code"),
      });
    } finally {
      setMfaBusy(false);
    }
  };

  const handleCopyMfaSecret = async () => {
    if (!mfaSecretCode) return;
    try {
      await navigator.clipboard.writeText(mfaSecretCode);
      setMfaSecretCopied(true);
      showToast("Setup key copied");
    } catch {
      showToast("Could not copy setup key");
    }
  };

  const handleExportWorkspaceSnapshot = () => {
    setExportingData(true);
    try {
      const snapshot = {
        exportedAt: new Date().toISOString(),
        workspace: {
          id: workspaceId,
          slug: access.workspace.slug,
          name: access.workspace.name,
          businessType: business.businessType,
          createdAt: access.workspace.createdAt,
        },
        account: {
          userId,
          email: userEmail,
          role: access.membership.role,
        },
        usageSummary: {
          knowledgeSourcesCount: totalSources,
          indexedRecordsCount: totalRecords,
          readySourcesCount,
          conversationsCount: totalThreads,
          conversationTurnsCount: totalTurns,
          teamMembersCount: memberCount,
        },
        knowledgeSources: (allSources ?? []).map((src) => ({
          sourceId: src.sourceId,
          displayName: src.displayName,
          categorySlug: src.categorySlug,
          docType: src.docType,
          recordCount: src.recordCount,
          importState: src.importState,
          indexState: src.indexState,
          uploadedAt: src.uploadedAt,
        })),
        conversationThreads: (threadsQuery.data ?? []).map((t) => ({
          id: t.id,
          title: t.title,
          turnCount: t.turn_count,
          defaultAudience: t.default_audience,
          updatedAt: t.updated_at,
        })),
      };
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `proxipilot-${rawSlug}-data-snapshot.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast("Downloaded workspace summary");
    } finally {
      setExportingData(false);
    }
  };

  const handleCopyDeleteRequestInfo = async () => {
    const details = [
      "ProxiPilot Account Closure Request",
      `User ID: ${userId}`,
      `Email: ${userEmail || "N/A"}`,
      `Workspace: ${access.workspace.name} (${workspaceId})`,
      `Role: ${access.membership.role}`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(details);
      setDeleteRequestCopied(true);
      showToast("Account details copied");
    } catch {
      showToast("Could not copy account details");
    }
  };

  const handleDownloadBillingSummary = () => {
    setExportingBill(true);
    try {
      const statement = {
        generatedAt: new Date().toISOString(),
        workspaceId,
        workspaceName: access.workspace.name,
        workspaceSlug: access.workspace.slug,
        plan: "Starter Trial",
        status: "active_trial",
        amountDueINR: 0,
        currency: "INR",
        billingContactEmail: userEmail || null,
        seatsIncluded: "unlimited",
        currentTeamMembers: memberCount,
        indexedRecordsCount: totalRecords,
        uploadedSourcesCount: totalSources,
      };
      const blob = new Blob([JSON.stringify(statement, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `proxipilot-${rawSlug}-billing-statement.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast("Downloaded billing statement summary");
    } finally {
      setExportingBill(false);
    }
  };

  const sessionData = sessionQuery.data?.session;
  const activeBusinessOption = BUSINESS_TYPE_OPTIONS.find(
    (b) => b.id === business.businessType
  );
  const workspaceUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}${baseRoute}`
      : `https://proxipilot.com/w/${rawSlug}`;

  return (
    <>
          {/* TAB 1: GENERAL (DEFAULT) */}
          {activeTab === "general" ? (
            <div
              key="general"
              id="settings-panel-general"
              className={styles.sectionCanvas}
            >
              {/* Workspace Identity Hero */}
              <div className={styles.heroCard}>
                <div className={styles.heroLeft}>
                  <div className={styles.monogramAvatar} aria-hidden="true">
                    {getInitials(access.workspace.name)}
                  </div>
                  <div>
                    <h2 className={styles.heroTitle}>{access.workspace.name}</h2>
                    <p className={styles.heroSub}>
                      {activeBusinessOption?.label ?? "Workspace"} · Active since{" "}
                      {formatDateOnly(access.workspace.createdAt)}
                    </p>
                  </div>
                </div>
                <div className={styles.heroRight}>
                  <span className={styles.accentBadge}>
                    {activeBusinessOption?.label ?? business.businessType}
                  </span>
                </div>
              </div>

              {!canUpdateWorkspace ? (
                <div className={`${styles.noticeBanner} ${styles.noticeWarning}`}>
                  <Lock size={14} aria-hidden="true" />
                  <span>
                    Only Workspace Owners and Admins can rename this workspace or switch its operations model.
                  </span>
                </div>
              ) : null}

              {/* Display Name */}
              <div className={styles.panelCard}>
                <div className={styles.panelHeader}>
                  <div>
                    <h3 className={styles.panelTitle}>
                      <Building2 size={15} aria-hidden="true" />
                      <span>Workspace Display Name</span>
                    </h3>
                    <p className={styles.panelDesc}>
                      Displayed on generated quotations, customer emails, and team invitations.
                    </p>
                  </div>
                </div>

                <form onSubmit={handleSaveName} className={styles.fieldGroup}>
                  <div className={styles.inputRow}>
                    <input
                      type="text"
                      aria-label="Workspace Display Name"
                      minLength={2}
                      maxLength={80}
                      placeholder="Enter organization name"
                      disabled={!canUpdateWorkspace || savingName}
                      value={nameDraft}
                      onChange={(e) =>
                        setNameOverride({
                          base: access.workspace.name,
                          value: e.target.value,
                        })
                      }
                      className={styles.textInput}
                    />
                    {canUpdateWorkspace ? (
                      <button
                        type="submit"
                        disabled={!nameDirty || savingName}
                        className={styles.primaryBtn}
                      >
                        <Save size={14} aria-hidden="true" />
                        <span>{savingName ? "Saving…" : "Save Changes"}</span>
                      </button>
                    ) : null}
                  </div>
                </form>
              </div>

              {/* Business Operations Mode */}
              <div className={styles.panelCard}>
                <div className={styles.panelHeader}>
                  <div>
                    <h3 className={styles.panelTitle}>
                      <Layers size={15} aria-hidden="true" />
                      <span>How Your Business Operates</span>
                    </h3>
                    <p className={styles.panelDesc}>
                      Tailors catalog uploads, knowledge categories, and quotation layouts to fit your workflow.
                    </p>
                  </div>
                </div>

                <div className={styles.threeColGrid}>
                  {BUSINESS_TYPE_OPTIONS.map((opt) => {
                    const active = business.businessType === opt.id;
                    const Icon = opt.icon;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={!business.canChange || business.isSaving}
                        onClick={() => void handleBusinessChange(opt.id)}
                        className={`${styles.optionCardBtn} ${
                          active ? styles.optionCardActive : ""
                        }`}
                      >
                        <div className={styles.optionHeaderRow}>
                          <span className={styles.optionIconBadge} aria-hidden="true">
                            <Icon size={15} />
                          </span>
                          {active ? (
                            <span className={styles.verifiedBadge}>
                              <Check size={11} aria-hidden="true" />
                              <span>Active</span>
                            </span>
                          ) : null}
                        </div>
                        <span className={styles.optionTitle}>{opt.label}</span>
                        <span className={styles.optionDesc}>{opt.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Quick Links & Identifiers */}
              <div className={styles.rowsCard}>
                <div className={styles.settingListRow}>
                  <div className={styles.settingRowLead}>
                    <span className={styles.rowIconTile} aria-hidden="true">
                      <Globe size={15} />
                    </span>
                    <div>
                      <div className={styles.rowTitle}>Workspace Web Address</div>
                      <div className={styles.rowHint}>
                        Shareable direct link for team members in this organization.
                      </div>
                    </div>
                  </div>
                  <div className={styles.settingRowAction}>
                    <span className={styles.monoChip}>/w/{rawSlug}</span>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyText(
                          workspaceUrl,
                          "url",
                          "Workspace URL copied"
                        )
                      }
                      className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                    >
                      {copiedKey === "url" ? (
                        <Check size={12} aria-hidden="true" />
                      ) : (
                        <Copy size={12} aria-hidden="true" />
                      )}
                      <span>{copiedKey === "url" ? "Copied" : "Copy Link"}</span>
                    </button>
                  </div>
                </div>

                <div className={styles.settingListRow}>
                  <div className={styles.settingRowLead}>
                    <span className={styles.rowIconTile} aria-hidden="true">
                      <KeyRound size={15} />
                    </span>
                    <div>
                      <div className={styles.rowTitle}>Workspace Reference ID</div>
                      <div className={styles.rowHint}>
                        Unique identifier used for support inquiries and billing records.
                      </div>
                    </div>
                  </div>
                  <div className={styles.settingRowAction}>
                    <span className={styles.monoChip}>
                      {workspaceId.slice(0, 14)}…
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyText(
                          workspaceId,
                          "id",
                          "Workspace ID copied"
                        )
                      }
                      className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                    >
                      {copiedKey === "id" ? (
                        <Check size={12} aria-hidden="true" />
                      ) : (
                        <Copy size={12} aria-hidden="true" />
                      )}
                      <span>{copiedKey === "id" ? "Copied" : "Copy ID"}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {/* TAB 2: SECURITY & LOGIN */}
          {activeTab === "security" ? (
            <div key="security" className={styles.sectionCanvas}>
              {/* Security Hero */}
              <div className={styles.heroCard}>
                <div className={styles.heroLeft}>
                  <span className={styles.heroIconBadge} aria-hidden="true">
                    <ShieldCheck size={22} />
                  </span>
                  <div>
                    <h2 className={styles.heroTitle}>Security &amp; Login</h2>
                    <p className={styles.heroSub}>
                      Manage password and two-factor protection (2FA) for your personal sign-in email ({userEmail || "your account"}) only. Workspace members and organization policies are unaffected.
                    </p>
                  </div>
                </div>
                <div className={styles.heroRight}>
                  {access.user.emailVerified ? (
                    <span className={styles.verifiedBadge}>
                      <CheckCircle2 size={12} aria-hidden="true" />
                      <span>Verified Account</span>
                    </span>
                  ) : (
                    <span className={styles.pendingBadge}>Email Unverified</span>
                  )}
                </div>
              </div>

              {/* 3 Security Overview Tiles */}
              <div className={styles.threeColGrid}>
                <div className={styles.securityMetricTile}>
                  <div className={styles.securityMetricHead}>
                    <span className={styles.securityMetricLabel}>Sign-In Email</span>
                  </div>
                  <span
                    className={`${styles.securityMetricValue} ${styles.securityMetricEmail}`}
                  >
                    {userEmail || "Verified Account"}
                  </span>
                  <span className={styles.metricHint}>
                    {access.user.emailVerified
                      ? "Confirmed via verification email"
                      : "Pending email verification"}
                  </span>
                </div>

                <div className={styles.securityMetricTile}>
                  <div className={styles.securityMetricHead}>
                    <span className={styles.securityMetricLabel}>Sign-In Method</span>
                  </div>
                  <span className={styles.securityMetricValue}>
                    {passwordAuthEnabled
                      ? "Email & Password"
                      : "Single Sign-On (SSO)"}
                  </span>
                  <span className={styles.metricHint}>
                    {passwordAuthEnabled
                      ? "Protected password login enabled"
                      : "Authenticated via sign-in provider"}
                  </span>
                </div>

                <div className={styles.securityMetricTile}>
                  <div className={styles.securityMetricHead}>
                    <span className={styles.securityMetricLabel}>
                      Two-Factor (2FA)
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={mfaEnabledState === true}
                      aria-label={
                        mfaEnabledState === true
                          ? "Turn off two-factor authentication"
                          : "Turn on two-factor authentication"
                      }
                      onClick={() =>
                        openMfaModal(
                          mfaEnabledState === true ? "disable" : "enable"
                        )
                      }
                      className={styles.switchBtn}
                    >
                      <span
                        className={`${styles.switchTrack} ${
                          mfaEnabledState === true ? styles.switchTrackActive : ""
                        }`}
                      >
                        <span
                          className={`${styles.switchThumb} ${
                            mfaEnabledState === true ? styles.switchThumbActive : ""
                          }`}
                        />
                      </span>
                    </button>
                  </div>
                  <span className={styles.securityMetricValue}>
                    {mfaEnabledState === true
                      ? "Enabled (On)"
                      : mfaEnabledState === false
                        ? "Disabled (Off)"
                        : "2FA Protection"}
                  </span>
                  <span className={styles.metricHint}>
                    {mfaNotice ??
                      (mfaEnabledState === true
                        ? `Verification code required when ${userEmail || "you"} sign in`
                        : mfaEnabledState === false
                          ? `Switch on to protect ${userEmail || "your email"} with 2FA codes`
                          : "Use switch to turn your personal 2FA on or off")}
                  </span>
                </div>
              </div>

              {/* Password & Recovery Card (Clean Button Trigger Only — Modal Form) */}
              <div className={styles.panelCard}>
                <div className={styles.panelHeader}>
                  <div>
                    <h3 className={styles.panelTitle}>
                      <KeyRound size={15} aria-hidden="true" />
                      <span>Password &amp; Recovery</span>
                    </h3>
                    <p className={styles.panelDesc}>
                      {passwordAuthEnabled
                        ? `Update the password for your own email credential (${userEmail || "your login"}) using a one-time email verification code. Other teammates are unaffected.`
                        : "Your password is managed safely by your external identity provider."}
                    </p>
                  </div>
                </div>

                {pwBannerFeedback ? (
                  <div
                    className={`${styles.noticeBanner} ${
                      pwBannerFeedback.tone === "success"
                        ? styles.noticeSuccess
                        : pwBannerFeedback.tone === "error"
                          ? styles.noticeError
                          : styles.noticeInfo
                    }`}
                  >
                    <span>{pwBannerFeedback.text}</span>
                  </div>
                ) : null}

                {passwordAuthEnabled && userEmail ? (
                  <div className={styles.inputRow}>
                    <button
                      type="button"
                      disabled={pwBusy || authConfigQuery.isPending}
                      onClick={() => void handleOpenResetModal(false)}
                      className={styles.primaryBtn}
                    >
                      <MailCheck size={14} aria-hidden="true" />
                      <span>
                        {pwBusy ? "Sending Code…" : "Send Verification Code"}
                      </span>
                    </button>
                  </div>
                ) : authConfigQuery.data?.passwordResetUrl ? (
                  <a
                    href={authConfigQuery.data.passwordResetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={styles.secondaryBtn}
                    style={{ alignSelf: "flex-start" }}
                  >
                    <span>Manage Password with Provider</span>
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                ) : null}
              </div>

              {/* Active Session Row */}
              <div className={styles.rowsCard}>
                <div className={styles.settingListRow}>
                  <div className={styles.settingRowLead}>
                    <span className={styles.rowIconTile} aria-hidden="true">
                      <Monitor size={16} />
                    </span>
                    <div>
                      <div
                        className={styles.rowTitle}
                        style={{ display: "flex", alignItems: "center", gap: "8px" }}
                      >
                        <span>This Browser Session</span>
                        <span className={styles.liveDot} aria-hidden="true" />
                      </div>
                      <div className={styles.rowHint}>
                        {sessionQuery.isPending
                          ? "Checking session details…"
                          : `${sessionData?.remember ? "Remembered device" : "Standard login"} · Idle expiry ${formatDateTime(sessionData?.idleExpiresAt)} · Max ${formatDateTime(sessionData?.absoluteExpiresAt)}`}
                      </div>
                    </div>
                  </div>
                  <div className={styles.settingRowAction}>
                    <button
                      type="button"
                      onClick={() => void sessionQuery.refetch()}
                      className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                    >
                      <RefreshCw size={12} aria-hidden="true" />
                      <span>Refresh</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSignOut()}
                      className={styles.dangerBtn}
                      style={{ height: "30px", padding: "0 11px", fontSize: "0.72rem" }}
                    >
                      <LogOut size={12} aria-hidden="true" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {/* TAB 3: USAGE */}
          {activeTab === "usage" ? (
            !canReadUsage ? (
              <WorkspaceRestrictedCard
                title="Workspace Usage is locked"
                description="Indexed company knowledge counts, organization telemetry, and workspace usage breakdowns are available only to Owners and Admins."
                secondaryHref={`${baseRoute}/settings/security`}
                secondaryLabel="Manage My Security & 2FA"
              />
            ) : (
            <div key="usage" className={styles.sectionCanvas}>
              {/* Usage Hero */}
              <div className={styles.heroCard}>
                <div className={styles.heroLeft}>
                  <span className={styles.heroIconBadge} aria-hidden="true">
                    <BarChart3 size={22} />
                  </span>
                  <div>
                    <h2 className={styles.heroTitle}>Workspace Usage</h2>
                    <p className={styles.heroSub}>
                      Real-time totals of indexed company records, AI chats, and team members for{" "}
                      {access.workspace.name}.
                    </p>
                  </div>
                </div>
                <div className={styles.heroRight}>
                  <span className={styles.verifiedBadge}>Live Overview</span>
                </div>
              </div>

              {/* 4 Spacious KPI Bento Tiles */}
              <div className={styles.fourColGrid}>
                <div className={styles.metricTile}>
                  <div className={styles.metricTopRow}>
                    <span className={styles.metricLabel}>Indexed Records</span>
                    <Layers size={15} style={{ color: "var(--selected-violet-accent)" }} aria-hidden="true" />
                  </div>
                  <div className={styles.metricNumber}>
                    {totalRecords.toLocaleString()}
                  </div>
                  <div className={styles.progressTrack} aria-hidden="true">
                    <div
                      className={styles.progressFill}
                      style={{ width: `${readyPct}%` }}
                    />
                  </div>
                  <span className={styles.metricHint}>
                    {totalSources} {totalSources === 1 ? "file" : "files"} uploaded ·{" "}
                    {readyPct}% search-ready
                  </span>
                </div>

                <div className={styles.metricTile}>
                  <div className={styles.metricTopRow}>
                    <span className={styles.metricLabel}>Knowledge Coverage</span>
                    <Activity size={15} style={{ color: "var(--verified-emerald-accent)" }} aria-hidden="true" />
                  </div>
                  <div className={styles.metricNumber}>
                    {populatedCategoriesCount} / 6
                  </div>
                  <div className={styles.segmentsRow} aria-hidden="true">
                    {Array.from({ length: 6 }).map((_, idx) => (
                      <div
                        key={idx}
                        className={`${styles.segmentBar} ${
                          idx < populatedCategoriesCount
                            ? styles.segmentBarFilled
                            : ""
                        }`}
                      />
                    ))}
                  </div>
                  <span className={styles.metricHint}>
                    Core setup:{" "}
                    {
                      uploadedCategories.filter((c) =>
                        REQUIRED_KNOWLEDGE_CATEGORIES.includes(c)
                      ).length
                    }{" "}
                    / {REQUIRED_KNOWLEDGE_CATEGORIES.length} complete
                  </span>
                </div>

                <div className={styles.metricTile}>
                  <div className={styles.metricTopRow}>
                    <span className={styles.metricLabel}>AI Chats &amp; RFQs</span>
                    <MessageSquare size={15} style={{ color: "var(--selected-violet-accent)" }} aria-hidden="true" />
                  </div>
                  <div className={styles.metricNumber}>
                    {totalThreads.toLocaleString()}
                  </div>
                  <span className={styles.metricHint}>
                    {totalTurns.toLocaleString()} total AI messages recorded
                  </span>
                </div>

                <div className={styles.metricTile}>
                  <div className={styles.metricTopRow}>
                    <span className={styles.metricLabel}>Team Seats</span>
                    <Users size={15} style={{ color: "var(--verified-emerald-accent)" }} aria-hidden="true" />
                  </div>
                  <div className={styles.metricNumber}>{memberCount}</div>
                  <span className={styles.metricHint}>
                    Unlimited team seats included ·{" "}
                    <Link
                      href={`${baseRoute}/members`}
                      style={{ color: "var(--selected-violet-fg)", fontWeight: 600 }}
                    >
                      Manage Team
                    </Link>
                  </span>
                </div>
              </div>

              {/* Category Breakdown List */}
              {overviewData?.categories && overviewData.categories.length > 0 ? (
                <div className={styles.rowsCard}>
                  <div className={styles.settingListRow}>
                    <div className={styles.panelTitle}>
                      <FolderOpen size={15} aria-hidden="true" />
                      <span>Knowledge Base Breakdown</span>
                    </div>
                    <Link
                      href={`${baseRoute}/knowledge`}
                      className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                    >
                      <span>Open Knowledge &amp; Catalog</span>
                      <ArrowUpRight size={12} aria-hidden="true" />
                    </Link>
                  </div>

                  {overviewData.categories.map((cat) => (
                    <div key={cat.slug} className={styles.settingListRow}>
                      <div className={styles.settingRowLead}>
                        <div>
                          <div className={styles.rowTitle}>{cat.label}</div>
                          <div className={styles.rowHint}>
                            {cat.sourceCount > 0
                              ? `${cat.sourceCount} ${cat.sourceCount === 1 ? "source" : "sources"} uploaded`
                              : "No files added yet"}
                          </div>
                        </div>
                      </div>
                      <div className={styles.settingRowAction}>
                        {cat.searchReadySourceCount && cat.searchReadySourceCount > 0 ? (
                          <span className={styles.verifiedBadge}>
                            {cat.searchReadySourceCount} Search-Ready
                          </span>
                        ) : cat.onboardingSatisfied || cat.sourceCount > 0 ? (
                          <span className={styles.accentBadge}>Active</span>
                        ) : (
                          <span className={styles.monoChip}>Empty</span>
                        )}
                        <Link
                          href={`${baseRoute}/knowledge/${cat.slug}`}
                          className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                        >
                          <span>Open</span>
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            )
          ) : null}

          {/* TAB 4A: BILLING & PLAN OVERVIEW */}
          {activeTab === "billing" ? (
            !canReadBilling ? (
              <WorkspaceRestrictedCard
                title="Billing & Plan is locked"
                description="Plan details, invoices, usage allowances, and billing upgrades are restricted to Owners and Admins."
                secondaryHref={`${baseRoute}/settings/security`}
                secondaryLabel="Manage My Security & 2FA"
              />
            ) : (
            <div
              key="billing"
              id="settings-panel-billing"
              className={styles.sectionCanvas}
            >
              {/* Active Subscription Hero */}
              <div className={styles.heroCard}>
                <div className={styles.heroLeft}>
                  <span className={styles.heroIconBadge} aria-hidden="true">
                    <CreditCard size={22} />
                  </span>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <h2 className={styles.heroTitle}>Starter Trial Plan</h2>
                      <span className={styles.verifiedBadge}>Active</span>
                    </div>
                    <p className={styles.heroSub}>
                      Enabled for {access.workspace.name} with unlimited seats. Review statements, billing settings, or upgrade your workspace plan.
                    </p>
                  </div>
                </div>

                <div className={styles.heroRight}>
                  <Link
                    href={`${baseRoute}/settings/billing/plans`}
                    className={styles.primaryBtn}
                  >
                    <Sparkles size={14} aria-hidden="true" />
                    <span>Upgrade Plan</span>
                  </Link>
                </div>
              </div>

              {/* 3 Billing Summary Tiles */}
              <div className={styles.threeColGrid}>
                <div className={styles.securityMetricTile}>
                  <div className={styles.securityMetricHead}>
                    <span className={styles.securityMetricLabel}>Current Bill</span>
                  </div>
                  <span className={styles.metricNumber} style={{ fontSize: "1.35rem" }}>
                    ₹0.00
                  </span>
                  <span className={styles.metricHint}>
                    Starter Trial · No balance due right now
                  </span>
                </div>

                <div className={styles.securityMetricTile}>
                  <div className={styles.securityMetricHead}>
                    <span className={styles.securityMetricLabel}>Billing Cycle</span>
                  </div>
                  <span className={styles.securityMetricValue}>
                    No Active Charge
                  </span>
                  <span className={styles.metricHint}>
                    Monthly or yearly plans available on upgrade
                  </span>
                </div>

                <div className={styles.securityMetricTile}>
                  <div className={styles.securityMetricHead}>
                    <span className={styles.securityMetricLabel}>Payment &amp; Tax</span>
                  </div>
                  <span className={styles.securityMetricValue}>
                    Pending Activation
                  </span>
                  <span className={styles.metricHint}>
                    Self-serve checkout &amp; GST invoices launching soon
                  </span>
                </div>
              </div>

              {/* Manage Billing & Subscription Settings */}
              <div className={styles.rowsCard}>
                <div className={styles.settingListRow}>
                  <div className={styles.settingRowLead}>
                    <span className={styles.rowIconTile} aria-hidden="true">
                      <Sparkles size={15} />
                    </span>
                    <div>
                      <div className={styles.rowTitle}>Subscription &amp; Plan Limits</div>
                      <div className={styles.rowHint}>
                        Starter Trial covers up to 500 indexed documents and unlimited seats. Compare Growth and Scale plans to expand limits.
                      </div>
                    </div>
                  </div>
                  <div className={styles.settingRowAction}>
                    <Link
                      href={`${baseRoute}/settings/billing/plans`}
                      className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                    >
                      <span>View Plans &amp; Upgrade</span>
                      <ArrowUpRight size={12} aria-hidden="true" />
                    </Link>
                  </div>
                </div>

                <div className={styles.settingListRow}>
                  <div className={styles.settingRowLead}>
                    <span className={styles.rowIconTile} aria-hidden="true">
                      <MailCheck size={15} />
                    </span>
                    <div>
                      <div className={styles.rowTitle}>Billing Contact Email</div>
                      <div className={styles.rowHint}>
                        Payment notifications, usage notices, and GST invoices will be sent here.
                      </div>
                    </div>
                  </div>
                  <div className={styles.settingRowAction}>
                    <span className={styles.monoChip}>
                      {userEmail || "Verified account email"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Bills & Statements Ledger */}
              <div className={styles.panelCard}>
                <div className={styles.panelHeader}>
                  <div>
                    <h3 className={styles.panelTitle}>
                      <Receipt size={15} aria-hidden="true" />
                      <span>Bills &amp; Statements</span>
                    </h3>
                    <p className={styles.panelDesc}>
                      Active billing cycle record and downloadable trial statement summary for {access.workspace.name}.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={exportingBill}
                    onClick={handleDownloadBillingSummary}
                    className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                  >
                    <Download size={12} aria-hidden="true" />
                    <span>
                      {exportingBill ? "Preparing…" : "Download Summary (.json)"}
                    </span>
                  </button>
                </div>

                <div className={styles.ledgerTableWrap}>
                  <table className={styles.ledgerTable}>
                    <thead>
                      <tr>
                        <th>Period</th>
                        <th>Plan Tier</th>
                        <th>Seats Used</th>
                        <th>Amount Due</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Since {formatDateOnly(access.workspace.createdAt)}</td>
                        <td>
                          <strong>Starter Trial</strong>
                        </td>
                        <td>{memberCount} (Unlimited)</td>
                        <td>
                          <strong>₹0.00</strong>
                        </td>
                        <td>
                          <span className={styles.verifiedBadge}>Active Trial</span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <p className={styles.metricHint} style={{ margin: 0 }}>
                  Monthly and yearly GST tax invoices will appear in this list automatically once online billing is enabled for your workspace.
                </p>
              </div>
            </div>
            )
          ) : null}

          {/* TAB 4B: NESTED PLAN LIST & UPGRADE ROUTE (/settings/billing/plans) */}
          {activeTab === "billing-plans" ? (
            !canReadBilling ? (
              <WorkspaceRestrictedCard
                title="Billing Plans are locked"
                description="Viewing or changing workspace subscription plans is restricted to Owners and Admins."
                secondaryHref={`${baseRoute}/settings/security`}
                secondaryLabel="Manage My Security & 2FA"
              />
            ) : (
            <div
              key="billing-plans"
              id="settings-panel-billing-plans"
              className={styles.sectionCanvas}
            >
              {/* Breadcrumb + Back to Billing */}
              <div className={styles.breadcrumbRow}>
                <div className={styles.breadcrumbTrail}>
                  <Link
                    href={`${baseRoute}/settings/billing`}
                    className={styles.breadcrumbLink}
                  >
                    Billing &amp; Plan
                  </Link>
                  <ChevronRight size={13} aria-hidden="true" />
                  <span className={styles.breadcrumbCurrent}>
                    Plans &amp; Upgrade
                  </span>
                </div>

                <Link
                  href={`${baseRoute}/settings/billing`}
                  className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                >
                  <ArrowLeft size={12} aria-hidden="true" />
                  <span>Back to Billing &amp; Plan</span>
                </Link>
              </div>

              {/* Plans Hero + Billing Frequency Switch */}
              <div className={styles.heroCard}>
                <div className={styles.heroLeft}>
                  <span className={styles.heroIconBadge} aria-hidden="true">
                    <Sparkles size={22} />
                  </span>
                  <div>
                    <h2 className={styles.heroTitle}>Choose &amp; Upgrade Plan</h2>
                    <p className={styles.heroSub}>
                      Compare workspace tiers for {access.workspace.name}. Switch seamlessly between monthly and yearly billing.
                    </p>
                  </div>
                </div>

                <div
                  className={styles.billingCycleGroup}
                  role="group"
                  aria-label="Billing frequency"
                >
                  <button
                    type="button"
                    onClick={() => setBillingCycle("monthly")}
                    className={`${styles.billingCycleBtn} ${
                      billingCycle === "monthly" ? styles.billingCycleBtnActive : ""
                    }`}
                  >
                    Monthly
                  </button>
                  <button
                    type="button"
                    onClick={() => setBillingCycle("yearly")}
                    className={`${styles.billingCycleBtn} ${
                      billingCycle === "yearly" ? styles.billingCycleBtnActive : ""
                    }`}
                  >
                    <span>Yearly</span>
                    <span className={styles.verifiedBadge} style={{ padding: "1px 6px", fontSize: "0.62rem" }}>
                      Save 20%
                    </span>
                  </button>
                </div>
              </div>

              {selectedUpgradePlan ? (
                <div className={`${styles.noticeBanner} ${styles.noticeInfo}`}>
                  <Sparkles size={14} aria-hidden="true" />
                  <span>
                    Upgrade request noted for <strong>{selectedUpgradePlan}</strong> ({billingCycle}). Online card checkout is currently in sandbox preview — share your workspace ID from General to activate early access.
                  </span>
                </div>
              ) : null}

              {/* 3 Pricing Tiers */}
              <div className={styles.threeColGrid}>
                {PROXIPILOT_PRICING_PLANS.map((plan) => {
                  const price =
                    billingCycle === "yearly"
                      ? plan.yearlyMonthlyEquivalent
                      : plan.monthlyPrice;
                  const isStarter = plan.id === "starter";
                  return (
                    <div
                      key={plan.id}
                      className={`${styles.planCard} ${
                        plan.isMostChosen ? styles.planCardFeatured : ""
                      }`}
                    >
                      <div className={styles.planHeaderLine}>
                        <span className={styles.planName}>{plan.name}</span>
                        {isStarter ? (
                          <span className={styles.verifiedBadge}>Current Plan</span>
                        ) : plan.badgeLabel ? (
                          <span className={styles.accentBadge}>
                            <Sparkles size={11} aria-hidden="true" />
                            <span>{plan.badgeLabel}</span>
                          </span>
                        ) : null}
                      </div>

                      <div className={styles.planPriceRow}>
                        <span className={styles.planCurrency}>₹</span>
                        <span className={styles.planPriceNum}>{price}</span>
                        <span className={styles.planPer}>
                          / month{billingCycle === "yearly" ? " (billed yearly)" : ""}
                        </span>
                      </div>

                      <p className={styles.panelDesc} style={{ marginTop: 0 }}>
                        {plan.tagline}
                      </p>

                      <ul className={styles.planFeatureList}>
                        {plan.features.slice(0, 5).map((f) => (
                          <li
                            key={`${f.lead}-${f.rest}`}
                            className={styles.planFeatureItem}
                          >
                            <Check
                              size={13}
                              style={{
                                flexShrink: 0,
                                marginTop: "2px",
                                color: "var(--verified-emerald-accent)",
                              }}
                              aria-hidden="true"
                            />
                            <span>
                              <strong>{f.lead}</strong> {f.rest}
                            </span>
                          </li>
                        ))}
                      </ul>

                      {isStarter ? (
                        <button
                          type="button"
                          disabled
                          className={styles.secondaryBtn}
                          style={{ marginTop: "auto", width: "100%" }}
                        >
                          Current Workspace Plan
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedUpgradePlan(plan.name);
                            showToast(
                              `Online ${plan.name} checkout will unlock once billing activation connects`
                            );
                          }}
                          className={
                            plan.isMostChosen
                              ? styles.primaryBtn
                              : styles.secondaryBtn
                          }
                          style={{ marginTop: "auto", width: "100%" }}
                        >
                          Request {plan.name} Plan
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <div style={{ display: "flex", justifyContent: "center" }}>
                <Link href="/#pricing" className={styles.secondaryBtn}>
                  <span>Compare All Plan Limits &amp; Add-Ons</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </Link>
              </div>
            </div>
            )
          ) : null}

          {/* TAB 5: DATA CONTROL */}
          {activeTab === "data" ? (
            <div key="data" className={styles.sectionCanvas}>
              {/* Data Hero */}
              <div className={styles.heroCard}>
                <div className={styles.heroLeft}>
                  <span className={styles.heroIconBadge} aria-hidden="true">
                    <Database size={22} />
                  </span>
                  <div>
                    <h2 className={styles.heroTitle}>Data Control &amp; Privacy</h2>
                    <p className={styles.heroSub}>
                      Export a portable snapshot of your workspace records or remove uploaded company files anytime.
                    </p>
                  </div>
                </div>
                <div className={styles.heroRight}>
                  <span className={styles.verifiedBadge}>Private Workspace</span>
                </div>
              </div>

              {/* 2 Action Cards */}
              <div className={styles.twoColGrid}>
                <div className={styles.panelCard}>
                  <div className={styles.panelHeader}>
                    <div>
                      <h3 className={styles.panelTitle}>
                        <Download size={15} aria-hidden="true" />
                        <span>{canManageKnowledge ? "Download Workspace Summary" : "Download My Chat Summary"}</span>
                      </h3>
                      <p className={styles.panelDesc}>
                        {canManageKnowledge
                          ? `Export an organized JSON summary containing your workspace info, ${totalSources} knowledge sources, and ${totalThreads} conversation threads.`
                          : `Export a JSON summary of your own workspace profile and ${totalThreads} personal conversation threads.`}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={exportingData}
                    onClick={handleExportWorkspaceSnapshot}
                    className={styles.primaryBtn}
                    style={{ alignSelf: "flex-start", marginTop: "auto" }}
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>
                      {exportingData
                        ? "Preparing File…"
                        : "Export Summary (.json)"}
                    </span>
                  </button>
                </div>

                <div className={styles.panelCard}>
                  <div className={styles.panelHeader}>
                    <div>
                      <h3 className={styles.panelTitle}>
                        <FolderOpen size={15} aria-hidden="true" />
                        <span>{canManageKnowledge ? "Manage Uploaded Files" : "Company Knowledge & Catalog"}</span>
                      </h3>
                      <p className={styles.panelDesc}>
                        {canManageKnowledge
                          ? `Inspect, replace, or delete individual price sheets, brochures, policies, and documents stored in ${access.workspace.name}.`
                          : `Price sheets, brochures, and company knowledge documents in ${access.workspace.name} are managed exclusively by Owners and Admins.`}
                      </p>
                    </div>
                  </div>
                  {canManageKnowledge ? (
                    <Link
                      href={`${baseRoute}/knowledge`}
                      className={styles.secondaryBtn}
                      style={{ alignSelf: "flex-start", marginTop: "auto" }}
                    >
                      <span>Open Knowledge &amp; Catalog</span>
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </Link>
                  ) : (
                    <span className={styles.pendingBadge} style={{ alignSelf: "flex-start", marginTop: "auto" }}>
                      <Lock size={11} aria-hidden="true" />
                      <span>Owner / Admin Only</span>
                    </span>
                  )}
                </div>
              </div>

              {/* Privacy Reassurance Rows */}
              <div className={styles.rowsCard}>
                <div className={styles.settingListRow}>
                  <div className={styles.settingRowLead}>
                    <span className={styles.rowIconTile} aria-hidden="true">
                      <Lock size={15} />
                    </span>
                    <div>
                      <div className={styles.rowTitle}>Dedicated Organization Boundary</div>
                      <div className={styles.rowHint}>
                        Only verified members of {access.workspace.name} can search, quote, or export your data.
                      </div>
                    </div>
                  </div>
                  <span className={styles.verifiedBadge}>Isolated</span>
                </div>

                <div className={styles.settingListRow}>
                  <div className={styles.settingRowLead}>
                    <span className={styles.rowIconTile} aria-hidden="true">
                      <ShieldCheck size={15} />
                    </span>
                    <div>
                      <div className={styles.rowTitle}>Your Data Stays Yours</div>
                      <div className={styles.rowHint}>
                        Company documents and conversation history are never shared across workspaces or used for external model training.
                      </div>
                    </div>
                  </div>
                  <span className={styles.accentBadge}>Protected</span>
                </div>
              </div>
            </div>
          ) : null}

          {/* TAB 6: DELETE ACCOUNT & OFFBOARDING */}
          {activeTab === "danger" ? (
            <div key="danger" className={styles.sectionCanvas}>
              {/* Danger Hero */}
              <div className={`${styles.heroCard} ${styles.dangerHeroCard}`}>
                <div className={styles.heroLeft}>
                  <span
                    className={`${styles.heroIconBadge} ${styles.dangerHeroIconBadge}`}
                    aria-hidden="true"
                  >
                    <Trash2 size={22} />
                  </span>
                  <div>
                    <h2 className={styles.heroTitle}>
                      Delete Account &amp; Offboarding
                    </h2>
                    <p className={styles.heroSub}>
                      Leave {access.workspace.name} safely or prepare your account closure reference.
                    </p>
                  </div>
                </div>
              </div>

              {/* Transfer Ownership & Leave Workspace */}
              <div className={styles.panelCard}>
                <div className={styles.panelHeader}>
                  <div>
                    <h3 className={styles.panelTitle}>
                      <LogOut size={15} aria-hidden="true" />
                      <span>Transfer Ownership &amp; Leave Workspace</span>
                    </h3>
                    <p className={styles.panelDesc}>
                      Revoke your own membership access while keeping {access.workspace.name} active for remaining team members.
                    </p>
                  </div>
                </div>

                {isOwner ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                    <div className={`${styles.noticeBanner} ${styles.noticeWarning}`}>
                      <Crown size={14} aria-hidden="true" />
                      <span>
                        You are the Workspace Owner. Transfer ownership to another team member before leaving, or permanently delete the entire organization below.
                      </span>
                    </div>

                    {transferTargets.length > 0 ? (
                      transferConfirmOpen && effectiveTransferMember ? (
                        <div
                          className={styles.confirmBox}
                          role="alertdialog"
                          aria-label="Confirm ownership transfer"
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: "7px", fontWeight: 700 }}>
                            <Crown size={15} aria-hidden="true" />
                            <span>
                              Make{" "}
                              {effectiveTransferMember.displayName ||
                                effectiveTransferMember.email}{" "}
                              the Owner?
                            </span>
                          </div>
                          <span>
                            You will immediately step down to Admin and lose exclusive Owner rights (such as deleting this organization). This cannot be undone without the new Owner transferring it back.
                          </span>
                          <div className={styles.inputRow}>
                            <button
                              type="button"
                              disabled={transferOwnershipMutation.isPending}
                              onClick={() =>
                                transferOwnershipMutation.mutate(
                                  effectiveTransferMember.userId
                                )
                              }
                              className={styles.primaryBtn}
                            >
                              <Crown size={14} aria-hidden="true" />
                              <span>
                                {transferOwnershipMutation.isPending
                                  ? "Transferring…"
                                  : "Confirm Ownership Transfer"}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={transferOwnershipMutation.isPending}
                              onClick={() => setTransferConfirmOpen(false)}
                              className={styles.secondaryBtn}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className={styles.inputRow}>
                          <select
                            aria-label="Select teammate to become new owner"
                            value={effectiveTransferUserId}
                            onChange={(e) =>
                              setSelectedTransferUserId(e.target.value)
                            }
                            className={styles.selectInput}
                          >
                            {transferTargets.map((m) => (
                              <option key={m.userId} value={m.userId}>
                                {m.displayName || m.email || m.userId} (
                                {m.role})
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={!effectiveTransferUserId}
                            onClick={() => setTransferConfirmOpen(true)}
                            className={styles.primaryBtn}
                          >
                            <Crown size={14} aria-hidden="true" />
                            <span>Transfer Ownership</span>
                          </button>
                          <Link
                            href={`${baseRoute}/members`}
                            className={styles.secondaryBtn}
                          >
                            <span>Manage Members</span>
                            <ArrowUpRight size={13} aria-hidden="true" />
                          </Link>
                        </div>
                      )
                    ) : (
                      <div className={styles.inputRow}>
                        <Link
                          href={`${baseRoute}/members`}
                          className={styles.secondaryBtn}
                        >
                          <Users size={13} aria-hidden="true" />
                          <span>Invite a Member in Team Directory</span>
                          <ArrowUpRight size={12} aria-hidden="true" />
                        </Link>
                      </div>
                    )}
                  </div>
                ) : leaveConfirmOpen ? (
                  <div
                    className={styles.confirmBox}
                    role="alertdialog"
                    aria-label="Confirm leave workspace"
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "7px", fontWeight: 700 }}>
                      <AlertTriangle size={15} aria-hidden="true" />
                      <span>Leave {access.workspace.name}?</span>
                    </div>
                    <span>
                      Your access to conversations, files, and quotes in this workspace stops immediately. You will need a fresh invitation to return.
                    </span>
                    <div className={styles.inputRow}>
                      <button
                        type="button"
                        disabled={leaveWorkspaceMutation.isPending}
                        onClick={() => leaveWorkspaceMutation.mutate()}
                        className={styles.dangerBtn}
                      >
                        {leaveWorkspaceMutation.isPending
                          ? "Leaving…"
                          : "Yes, Leave Workspace"}
                      </button>
                      <button
                        type="button"
                        disabled={leaveWorkspaceMutation.isPending}
                        onClick={() => setLeaveConfirmOpen(false)}
                        className={styles.secondaryBtn}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setLeaveConfirmOpen(true)}
                    className={styles.dangerBtn}
                    style={{ alignSelf: "flex-start" }}
                  >
                    <LogOut size={14} aria-hidden="true" />
                    <span>Leave Workspace</span>
                  </button>
                )}
              </div>

              {/* Permanently Delete Organization (Database + S3 Purge) */}
              <div className={`${styles.panelCard} ${styles.dangerPanelCard}`}>
                <div className={styles.panelHeader}>
                  <div>
                    <h3 className={styles.panelTitle}>
                      <AlertTriangle size={15} aria-hidden="true" />
                      <span>Permanently Delete Organization</span>
                    </h3>
                    <p className={styles.panelDesc}>
                      Irreversibly delete <strong>{access.workspace.name}</strong> and erase all PostgreSQL database records and S3 storage files (catalog spreadsheets, PDFs, attachments, quotes, logos, schedules, and chat history).
                    </p>
                  </div>
                </div>

                <div className={styles.impactChipRow}>
                  <span className={styles.impactChip}>
                    <Database size={12} aria-hidden="true" />
                    <span>{totalRecords.toLocaleString()} indexed records</span>
                  </span>
                  <span className={styles.impactChip}>
                    <FolderOpen size={12} aria-hidden="true" />
                    <span>{totalSources} stored files (S3 &amp; index)</span>
                  </span>
                  <span className={styles.impactChip}>
                    <MessageSquare size={12} aria-hidden="true" />
                    <span>{totalThreads} chats &amp; quote threads</span>
                  </span>
                  <span className={styles.impactChip}>
                    <Users size={12} aria-hidden="true" />
                    <span>{memberCount} team {memberCount === 1 ? "member" : "members"}</span>
                  </span>
                </div>

                {isOwner ? (
                  <div className={styles.inputRow}>
                    <button
                      type="button"
                      onClick={() => {
                        setOrgDeleteConfirmInput("");
                        setOrgDeleteError(null);
                        setDeleteOrgModalOpen(true);
                      }}
                      className={styles.dangerSolidBtn}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>Delete Organization Permanently</span>
                    </button>
                    <Link
                      href={`${baseRoute}/settings/data`}
                      className={styles.secondaryBtn}
                    >
                      <span>Export Data First</span>
                    </Link>
                  </div>
                ) : (
                  <div className={`${styles.noticeBanner} ${styles.noticeWarning}`}>
                    <Lock size={14} aria-hidden="true" />
                    <span>
                      Only the Workspace Owner can permanently delete this organization and its stored S3/database records.
                    </span>
                  </div>
                )}
              </div>

              {/* Personal Identity Closure */}
              <div className={styles.panelCard}>
                <div className={styles.panelHeader}>
                  <div>
                    <h3 className={styles.panelTitle}>
                      <Trash2 size={15} aria-hidden="true" />
                      <span>Personal Sign-In Account Closure</span>
                    </h3>
                    <p className={styles.panelDesc}>
                      Your sign-in identity belongs to your external authentication provider. After deleting or leaving your workspaces, copy these verified details if you also want your personal sign-in identity closed.
                    </p>
                  </div>
                </div>

                <div className={styles.referenceCard}>
                  <div>
                    <div className={styles.refItemLabel}>Account Email</div>
                    <div className={styles.refItemValue}>
                      {userEmail || "Verified Account"}
                    </div>
                  </div>
                  <div>
                    <div className={styles.refItemLabel}>Workspace Role</div>
                    <div className={styles.refItemValue}>
                      {access.membership.role} · {access.workspace.name}
                    </div>
                  </div>
                  <div>
                    <div className={styles.refItemLabel}>User Reference ID</div>
                    <div className={styles.refItemValue}>{userId}</div>
                  </div>
                  <div>
                    <div className={styles.refItemLabel}>Workspace ID</div>
                    <div className={styles.refItemValue}>{workspaceId}</div>
                  </div>
                </div>

                <div className={styles.inputRow}>
                  <button
                    type="button"
                    onClick={() => void handleCopyDeleteRequestInfo()}
                    className={styles.dangerBtn}
                  >
                    {deleteRequestCopied ? (
                      <Check size={14} aria-hidden="true" />
                    ) : (
                      <Copy size={14} aria-hidden="true" />
                    )}
                    <span>
                      {deleteRequestCopied
                        ? "Deletion Details Copied"
                        : "Copy Account Deletion Details"}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {/* PASSWORD VERIFICATION & CHANGE MODAL */}
      {pwModalOpen ? (
        <div
          className={styles.modalBackdrop}
          onClick={() => {
            if (!pwBusy) setPwModalOpen(false);
          }}
        >
          <div
            className={styles.modalDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="pw-reset-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <div className={styles.modalTitleWrap}>
                <span className={styles.headerIconBadge} aria-hidden="true">
                  <KeyRound size={17} />
                </span>
                <div>
                  <h2 id="pw-reset-modal-title" className={styles.modalTitle}>
                    Verify Code &amp; Change Password
                  </h2>
                  <p className={styles.modalSub}>
                    Enter the verification code sent to {userEmail} and choose a new password.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={pwBusy}
                onClick={() => setPwModalOpen(false)}
                aria-label="Close modal"
                className={styles.modalCloseBtn}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleConfirmPasswordChange(e)}
              className={styles.modalBody}
            >
              {pwModalFeedback ? (
                <div
                  className={`${styles.noticeBanner} ${
                    pwModalFeedback.tone === "success"
                      ? styles.noticeSuccess
                      : pwModalFeedback.tone === "error"
                        ? styles.noticeError
                        : styles.noticeInfo
                  }`}
                >
                  <span>{pwModalFeedback.text}</span>
                </div>
              ) : null}

              <div className={styles.fieldGroup}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                  }}
                >
                  <label htmlFor="pw-modal-code" className={styles.labelText}>
                    Verification Code
                  </label>
                  <button
                    type="button"
                    disabled={pwBusy}
                    onClick={() => void handleOpenResetModal(true)}
                    className={styles.inlineTextBtn}
                  >
                    Resend code
                  </button>
                </div>
                <input
                  id="pw-modal-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  placeholder="Enter 6-digit code"
                  value={pwCode}
                  onChange={(e) => setPwCode(e.target.value)}
                  className={`${styles.textInput} ${styles.codeInput}`}
                />
              </div>

              <div className={styles.fieldGroup}>
                <label htmlFor="pw-modal-new" className={styles.labelText}>
                  New Password
                </label>
                <div className={styles.passwordInputWrap}>
                  <input
                    id="pw-modal-new"
                    type={showNewPw ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder="Enter new password"
                    value={pwNewPassword}
                    onChange={(e) => setPwNewPassword(e.target.value)}
                    className={styles.textInput}
                    style={{ paddingRight: "42px" }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPw((v) => !v)}
                    aria-label={showNewPw ? "Hide password" : "Show password"}
                    className={styles.eyeToggleBtn}
                  >
                    {showNewPw ? (
                      <EyeOff size={15} aria-hidden="true" />
                    ) : (
                      <Eye size={15} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <div className={styles.fieldGroup}>
                <label htmlFor="pw-modal-confirm" className={styles.labelText}>
                  Confirm New Password
                </label>
                <div className={styles.passwordInputWrap}>
                  <input
                    id="pw-modal-confirm"
                    type={showConfirmPw ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder="Re-enter new password"
                    value={pwConfirmPassword}
                    onChange={(e) => setPwConfirmPassword(e.target.value)}
                    className={styles.textInput}
                    style={{ paddingRight: "42px" }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPw((v) => !v)}
                    aria-label={
                      showConfirmPw ? "Hide confirm password" : "Show confirm password"
                    }
                    className={styles.eyeToggleBtn}
                  >
                    {showConfirmPw ? (
                      <EyeOff size={15} aria-hidden="true" />
                    ) : (
                      <Eye size={15} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                <div
                  className={`${styles.passwordCheckRow} ${
                    passwordMeetsLength ? styles.passwordCheckMet : ""
                  }`}
                >
                  <CheckCircle2 size={13} aria-hidden="true" />
                  <span>At least {passwordMinLength} characters long</span>
                </div>
                <div
                  className={`${styles.passwordCheckRow} ${
                    passwordsMatch
                      ? styles.passwordCheckMet
                      : pwConfirmPassword.length > 0
                        ? styles.passwordCheckWarn
                        : ""
                  }`}
                >
                  <CheckCircle2 size={13} aria-hidden="true" />
                  <span>
                    {pwConfirmPassword.length === 0 || passwordsMatch
                      ? "Passwords match"
                      : "Passwords do not match"}
                  </span>
                </div>
              </div>

              <div className={styles.modalFooter}>
                <button
                  type="button"
                  disabled={pwBusy}
                  onClick={() => setPwModalOpen(false)}
                  className={styles.secondaryBtn}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    pwBusy ||
                    pwCode.trim().length < 4 ||
                    !passwordMeetsLength ||
                    !passwordsMatch
                  }
                  className={styles.primaryBtn}
                >
                  <Save size={14} aria-hidden="true" />
                  <span>{pwBusy ? "Updating…" : "Change Password"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* TWO-FACTOR AUTHENTICATION (2FA) ON / OFF MODAL */}
      {mfaModalMode ? (
        <div
          className={styles.modalBackdrop}
          onClick={() => {
            if (!mfaBusy) setMfaModalMode(null);
          }}
        >
          <div
            className={styles.modalDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="mfa-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <div className={styles.modalTitleWrap}>
                <span className={styles.headerIconBadge} aria-hidden="true">
                  <ShieldCheck size={17} />
                </span>
                <div>
                  <h2 id="mfa-modal-title" className={styles.modalTitle}>
                    {mfaModalMode === "enable"
                      ? "Turn On Two-Factor Authentication"
                      : "Turn Off Two-Factor Authentication"}
                  </h2>
                  <p className={styles.modalSub}>
                    {mfaStep === "password"
                      ? "Verify your current password to continue securely."
                      : mfaStep === "totp_code"
                        ? "Link your authenticator app and confirm with a 6-digit code."
                        : `Enter your ${mfaChallengeLabel} verification code to turn off 2FA.`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={mfaBusy}
                onClick={() => setMfaModalMode(null)}
                aria-label="Close modal"
                className={styles.modalCloseBtn}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {mfaStep === "password" ? (
              <form
                onSubmit={(e) => void handleMfaPasswordStep(e)}
                className={styles.modalBody}
              >
                {mfaModalFeedback ? (
                  <div
                    className={`${styles.noticeBanner} ${
                      mfaModalFeedback.tone === "success"
                        ? styles.noticeSuccess
                        : mfaModalFeedback.tone === "error"
                          ? styles.noticeError
                          : styles.noticeInfo
                    }`}
                  >
                    <span>{mfaModalFeedback.text}</span>
                  </div>
                ) : null}

                <div className={styles.fieldGroup}>
                  <label htmlFor="mfa-current-pw" className={styles.labelText}>
                    Current Password for {userEmail}
                  </label>
                  <div className={styles.passwordInputWrap}>
                    <input
                      id="mfa-current-pw"
                      type={showMfaPassword ? "text" : "password"}
                      autoComplete="current-password"
                      autoFocus
                      placeholder="Enter your password"
                      value={mfaPassword}
                      onChange={(e) => setMfaPassword(e.target.value)}
                      className={styles.textInput}
                      style={{ paddingRight: "42px" }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowMfaPassword((v) => !v)}
                      aria-label={
                        showMfaPassword ? "Hide password" : "Show password"
                      }
                      className={styles.eyeToggleBtn}
                    >
                      {showMfaPassword ? (
                        <EyeOff size={15} aria-hidden="true" />
                      ) : (
                        <Eye size={15} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className={styles.modalFooter}>
                  <button
                    type="button"
                    disabled={mfaBusy}
                    onClick={() => setMfaModalMode(null)}
                    className={styles.secondaryBtn}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={mfaBusy || !mfaPassword}
                    className={
                      mfaModalMode === "disable"
                        ? styles.dangerBtn
                        : styles.primaryBtn
                    }
                  >
                    <span>
                      {mfaBusy
                        ? "Verifying…"
                        : mfaModalMode === "enable"
                          ? "Continue Setup"
                          : "Confirm & Turn Off"}
                    </span>
                  </button>
                </div>
              </form>
            ) : (
              <form
                onSubmit={(e) => void handleMfaCodeConfirm(e)}
                className={styles.modalBody}
              >
                {mfaModalFeedback ? (
                  <div
                    className={`${styles.noticeBanner} ${
                      mfaModalFeedback.tone === "success"
                        ? styles.noticeSuccess
                        : mfaModalFeedback.tone === "error"
                          ? styles.noticeError
                          : styles.noticeInfo
                    }`}
                  >
                    <span>{mfaModalFeedback.text}</span>
                  </div>
                ) : null}

                {mfaStep === "totp_code" && mfaSecretCode ? (
                  <div className={styles.fieldGroup}>
                    <span className={styles.labelText}>
                      Authenticator Setup Key
                    </span>
                    <div className={styles.secretKeyBox}>
                      <span className={styles.secretKeyValue}>
                        {mfaSecretCode}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyMfaSecret()}
                        className={`${styles.secondaryBtn} ${styles.compactBtn}`}
                      >
                        {mfaSecretCopied ? (
                          <Check size={12} aria-hidden="true" />
                        ) : (
                          <Copy size={12} aria-hidden="true" />
                        )}
                        <span>{mfaSecretCopied ? "Copied" : "Copy Key"}</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className={styles.fieldGroup}>
                  <label htmlFor="mfa-otp-code" className={styles.labelText}>
                    6-Digit Verification Code
                  </label>
                  <input
                    id="mfa-otp-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    placeholder="000000"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    className={`${styles.textInput} ${styles.codeInput}`}
                  />
                </div>

                <div className={styles.modalFooter}>
                  <button
                    type="button"
                    disabled={mfaBusy}
                    onClick={() => setMfaModalMode(null)}
                    className={styles.secondaryBtn}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={mfaBusy || mfaCode.trim().length < 4}
                    className={
                      mfaStep === "challenge_code"
                        ? styles.dangerBtn
                        : styles.primaryBtn
                    }
                  >
                    <span>
                      {mfaBusy
                        ? "Confirming…"
                        : mfaStep === "totp_code"
                          ? "Activate 2FA"
                          : "Turn Off 2FA"}
                    </span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      ) : null}

      {/* PERMANENT ORGANIZATION DELETION MODAL */}
      {deleteOrgModalOpen ? (
        <div
          className={styles.modalBackdrop}
          onClick={() => {
            if (!deleteOrgMutation.isPending) setDeleteOrgModalOpen(false);
          }}
        >
          <div
            className={styles.modalDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="org-delete-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <div className={styles.modalTitleWrap}>
                <span
                  className={`${styles.headerIconBadge} ${styles.dangerHeroIconBadge}`}
                  aria-hidden="true"
                >
                  <AlertTriangle size={17} />
                </span>
                <div>
                  <h2 id="org-delete-modal-title" className={styles.modalTitle}>
                    Delete Organization Permanently
                  </h2>
                  <p className={styles.modalSub}>
                    This removes <strong>{access.workspace.name}</strong> and every database row and S3 file linked to it.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={deleteOrgMutation.isPending}
                onClick={() => setDeleteOrgModalOpen(false)}
                aria-label="Close modal"
                className={styles.modalCloseBtn}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!orgDeleteMatches || deleteOrgMutation.isPending) return;
                deleteOrgMutation.mutate();
              }}
              className={styles.modalBody}
            >
              <div className={`${styles.noticeBanner} ${styles.noticeError}`}>
                <AlertTriangle size={15} aria-hidden="true" />
                <span>
                  Permanent &amp; irreversible: {totalSources} stored files, {totalRecords.toLocaleString()} indexed records, all chats, quotes, and S3 objects will be deleted immediately.
                </span>
              </div>

              {orgDeleteError ? (
                <div className={`${styles.noticeBanner} ${styles.noticeError}`}>
                  <span>{orgDeleteError}</span>
                </div>
              ) : null}

              <div className={styles.fieldGroup}>
                <label htmlFor="org-delete-confirm" className={styles.labelText}>
                  Type <strong>{access.workspace.name}</strong> or{" "}
                  <code>{access.workspace.slug}</code> to confirm
                </label>
                <input
                  id="org-delete-confirm"
                  type="text"
                  autoFocus
                  placeholder={access.workspace.name}
                  value={orgDeleteConfirmInput}
                  onChange={(e) => {
                    setOrgDeleteConfirmInput(e.target.value);
                    if (orgDeleteError) setOrgDeleteError(null);
                  }}
                  className={styles.textInput}
                />
              </div>

              <div className={styles.modalFooter}>
                <button
                  type="button"
                  disabled={deleteOrgMutation.isPending}
                  onClick={() => setDeleteOrgModalOpen(false)}
                  className={styles.secondaryBtn}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!orgDeleteMatches || deleteOrgMutation.isPending}
                  className={styles.dangerSolidBtn}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>
                    {deleteOrgMutation.isPending
                      ? "Deleting Organization & S3…"
                      : "Permanently Delete Organization"}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}

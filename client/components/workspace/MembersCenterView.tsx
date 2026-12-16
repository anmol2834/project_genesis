"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  Check,
  Crown,
  Lock,
  LogOut,
  Mail,
  Menu,
  PanelLeft,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  changeMemberRole,
  createInvitation,
  fetchAuditEvents,
  fetchWorkspaceInvitations,
  fetchWorkspaceMembers,
  removeMember,
  resendInvitation,
  revokeInvitation,
  transferOwnership,
  type AuditEventView,
  type MemberView,
  type WorkspaceRole,
} from "@/lib/api/client";
import { describeApiError } from "@/lib/api/errors";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import { memberActions } from "@/lib/workspace/member-policy";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import styles from "./MembersCenter.module.scss";

type MembersTab = "directory" | "accessibility" | "activity";
type RoleFilter = "all" | WorkspaceRole;

type PendingConfirmation =
  | { kind: "remove"; member: MemberView }
  | { kind: "leave"; member: MemberView }
  | { kind: "transfer"; member: MemberView };

interface CapabilityMatrixRow {
  label: string;
  description: string;
  owner: boolean;
  admin: boolean;
  member: boolean;
}

const ACCESSIBILITY_MATRIX: readonly CapabilityMatrixRow[] = [
  {
    label: "Workspace Identity & Business Type",
    description: "Rename workspace, configure industry profile, and manage billing settings.",
    owner: true,
    admin: true,
    member: false,
  },
  {
    label: "Team Invitations & Member Removal",
    description: "Invite new members, revoke pending links, or remove standard members.",
    owner: true,
    admin: true,
    member: false,
  },
  {
    label: "Promote Admins & Transfer Ownership",
    description: "Promote/demote between Admin & Member, remove Admins, or transfer ownership.",
    owner: true,
    admin: false,
    member: false,
  },
  {
    label: "Internal Pricing, Margins & Restricted Docs",
    description: "Query internal-only cost sheets, confidential clauses, and team playbooks.",
    owner: true,
    admin: true,
    member: false,
  },
  {
    label: "Upload & Review Knowledge Datasets",
    description: "Upload catalogs, policies, FAQs, and inspect buyer-safe company entries.",
    owner: true,
    admin: true,
    member: true,
  },
  {
    label: "Publish Knowledge & Verify Live Stock",
    description: "Approve knowledge imports to search and update verified stock quantities.",
    owner: true,
    admin: true,
    member: false,
  },
  {
    label: "AI Chat, RFQ Processing & Draft Quotes",
    description: "Ask sales questions, batch-process Excel RFQs, and prepare quotation drafts.",
    owner: true,
    admin: true,
    member: true,
  },
  {
    label: "Tax & GST Rules + Manager Quote Approval",
    description: "Configure default GST/VAT slabs, currency rules, and sign off high-value quotes.",
    owner: true,
    admin: true,
    member: false,
  },
  {
    label: "Security & Access Activity Log",
    description: "Inspect membership changes, invitations, role updates, and audit events.",
    owner: true,
    admin: true,
    member: false,
  },
];

function getInitials(name: string | null, email: string | null): string {
  const source = (name || email || "Member").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function roleDisplayLabel(role: WorkspaceRole): string {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

function roleAccessSummary(role: WorkspaceRole): string {
  if (role === "owner") return "Full Workspace Control";
  if (role === "admin") return "Ops, Publish & Approvals";
  return "Catalog & Draft Quotes";
}

function formatAuditAction(event: AuditEventView): string {
  const map: Record<string, string> = {
    "workspace.created": "Created workspace",
    "workspace.updated": "Updated workspace settings",
    "member.role_changed": "Updated member role",
    "member.removed": "Removed member from workspace",
    "member.left": "Member left workspace",
    "ownership.transferred": "Transferred workspace ownership",
    "invitation.created": "Sent verification email invitation",
    "invitation.resent": "Resent verification email",
    "invitation.accepted": "Verified and accepted invitation",
    "invitation.revoked": "Revoked pending invitation",
  };
  return map[event.action] ?? event.action.replace(/[._]/g, " ");
}

export function MembersCenterView() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const access = useWorkspaceAccess();
  const {
    rawSlug,
    baseRoute,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    showToast,
  } = useWorkspaceShell();

  const workspaceId = access.workspace.id;
  const userId = access.user.id;
  const actorRole = access.membership.role;
  const companyName = access.workspace.name;

  const canReadMembers = useCan("members.read");
  const canManageInvites = useCan("invitations.manage");
  const canReadInvites = useCan("invitations.read");
  const canReadAudit = useCan("audit.read");

  const [activeTab, setActiveTab] = React.useState<MembersTab>("directory");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [roleFilter, setRoleFilter] = React.useState<RoleFilter>("all");
  const [pendingConfirm, setPendingConfirm] =
    React.useState<PendingConfirmation | null>(null);

  const [inviteModalOpen, setInviteModalOpen] = React.useState(false);
  const [inviteEmail, setInviteEmail] = React.useState("");
  const [inviteRole, setInviteRole] = React.useState<"member" | "admin">(
    "member"
  );
  const [lastDispatchedInvite, setLastDispatchedInvite] = React.useState<{
    email: string;
    delivery: "email" | "dev_log";
  } | null>(null);

  const invitableRoles: Array<"member" | "admin"> =
    actorRole === "owner" ? ["member", "admin"] : ["member"];

  const closeInviteModal = React.useCallback(() => {
    setInviteModalOpen(false);
    setLastDispatchedInvite(null);
  }, []);

  React.useEffect(() => {
    if (!inviteModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeInviteModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeInviteModal, inviteModalOpen]);

  const membersKey = workspaceQueryKeys.members(userId, workspaceId);
  const invitesKey = workspaceQueryKeys.invitations(userId, workspaceId);
  const auditKey = workspaceQueryKeys.auditEvents(userId, workspaceId);

  const membersQuery = useQuery({
    queryKey: membersKey,
    queryFn: () => fetchWorkspaceMembers(workspaceId),
    enabled: canReadMembers,
    staleTime: 10_000,
    refetchOnWindowFocus: true,
  });

  const invitationsQuery = useQuery({
    queryKey: invitesKey,
    queryFn: () => fetchWorkspaceInvitations(workspaceId),
    enabled: canReadInvites,
    staleTime: 10_000,
    refetchOnWindowFocus: true,
  });

  const auditQuery = useQuery({
    queryKey: auditKey,
    queryFn: () => fetchAuditEvents(workspaceId),
    enabled: canReadAudit && activeTab === "activity",
  });

  const members = React.useMemo(
    () => membersQuery.data ?? [],
    [membersQuery.data]
  );
  const invitations = React.useMemo(
    () => invitationsQuery.data ?? [],
    [invitationsQuery.data]
  );
  const pendingInvitations = React.useMemo(
    () => invitations.filter((inv) => inv.status === "pending"),
    [invitations]
  );

  const adminOwnerCount = React.useMemo(
    () =>
      members.filter((m) => m.role === "owner" || m.role === "admin").length,
    [members]
  );
  const standardMemberCount = React.useMemo(
    () => members.filter((m) => m.role === "member").length,
    [members]
  );

  const filteredMembers = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      if (roleFilter !== "all" && m.role !== roleFilter) return false;
      if (!q) return true;
      return (
        (m.displayName ?? "").toLowerCase().includes(q) ||
        (m.email ?? "").toLowerCase().includes(q) ||
        m.role.toLowerCase().includes(q)
      );
    });
  }, [members, roleFilter, searchQuery]);

  const invalidateAfterMemberChange = (next?: MemberView[]) => {
    if (next) queryClient.setQueryData(membersKey, next);
    else void queryClient.invalidateQueries({ queryKey: membersKey });
    void queryClient.invalidateQueries({ queryKey: auditKey });
  };

  const roleMutation = useMutation({
    mutationFn: (input: { member: MemberView; role: WorkspaceRole }) =>
      changeMemberRole(workspaceId, input.member.userId, input.role),
    onSuccess: (next, input) => {
      invalidateAfterMemberChange(next);
      showToast(
        `${input.member.displayName || input.member.email || "Member"} updated to ${roleDisplayLabel(input.role)}`
      );
    },
    onError: (err) => {
      invalidateAfterMemberChange();
      showToast(describeApiError(err, "Could not update member role"));
    },
  });

  const removeMutation = useMutation({
    mutationFn: (member: MemberView) => removeMember(workspaceId, member.userId),
    onSuccess: (res, member) => {
      setPendingConfirm(null);
      if (res.left) {
        queryClient.removeQueries({
          queryKey: workspaceQueryKeys.scope(userId, workspaceId),
        });
        void queryClient.invalidateQueries({
          queryKey: workspaceQueryKeys.myWorkspaces(userId),
        });
        router.replace("/app");
        return;
      }
      invalidateAfterMemberChange();
      showToast(
        `${member.displayName || member.email || "Member"} removed from workspace`
      );
    },
    onError: (err) => {
      setPendingConfirm(null);
      invalidateAfterMemberChange();
      showToast(describeApiError(err, "Could not remove this member"));
    },
  });

  const transferMutation = useMutation({
    mutationFn: (member: MemberView) =>
      transferOwnership(workspaceId, member.userId),
    onSuccess: (next, member) => {
      setPendingConfirm(null);
      invalidateAfterMemberChange(next);
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.myWorkspaces(userId),
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.scope(userId, workspaceId),
      });
      showToast(
        `${member.displayName || member.email || "Member"} is now workspace Owner`
      );
      router.refresh();
    },
    onError: (err) => {
      setPendingConfirm(null);
      showToast(describeApiError(err, "Could not transfer ownership"));
    },
  });

  const inviteMutation = useMutation({
    mutationFn: (body: { email: string; role: "member" | "admin" }) =>
      createInvitation(workspaceId, body),
    onSuccess: (result) => {
      setLastDispatchedInvite({
        email: result.invitation.email,
        delivery: result.delivery,
      });
      setInviteEmail("");
      void queryClient.invalidateQueries({ queryKey: invitesKey });
      void queryClient.invalidateQueries({ queryKey: auditKey });
      showToast(
        result.delivery === "email"
          ? `Verification link emailed to ${result.invitation.email}`
          : `Invitation recorded for ${result.invitation.email}`
      );
    },
    onError: (err) => {
      showToast(describeApiError(err, "Could not send invitation"));
    },
  });

  const resendMutation = useMutation({
    mutationFn: (invitationId: string) =>
      resendInvitation(workspaceId, invitationId),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: invitesKey });
      void queryClient.invalidateQueries({ queryKey: auditKey });
      showToast(
        result.delivery === "email"
          ? `New verification link sent to ${result.invitation.email}`
          : `Verification refreshed for ${result.invitation.email}`
      );
    },
    onError: (err) => {
      showToast(describeApiError(err, "Could not resend invitation"));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (invitationId: string) =>
      revokeInvitation(workspaceId, invitationId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: invitesKey });
      void queryClient.invalidateQueries({ queryKey: auditKey });
      showToast("Invitation revoked");
    },
    onError: (err) => {
      showToast(describeApiError(err, "Could not revoke invitation"));
    },
  });

  const busyMemberMutation =
    roleMutation.isPending ||
    removeMutation.isPending ||
    transferMutation.isPending;

  const handleInviteSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManageInvites) return;
    const trimmed = inviteEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      showToast("Enter a valid work email address");
      return;
    }
    setLastDispatchedInvite(null);
    inviteMutation.mutate({ email: trimmed, role: inviteRole });
  };

  const openInviteModal = () => {
    setLastDispatchedInvite(null);
    setInviteModalOpen(true);
  };

  return (
    <section
      className={styles.membersStage}
      aria-label="Workspace members and accessibility"
    >
      <div className={styles.membersFrame}>
        {/* Top Header */}
        <header className={styles.topHeaderBar}>
          <div className={styles.headerLeftCluster}>
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                aria-label="Open workspace navigation"
                className={styles.desktopReopenBtn}
              >
                <PanelLeft size={16} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open navigation menu"
              className={styles.mobileOnlyBtn}
            >
              <Menu size={16} aria-hidden="true" />
            </button>

            <Link
              href={baseRoute}
              aria-label="Back to workspace chat"
              className={styles.backArrowLink}
            >
              <ArrowLeft size={15} aria-hidden="true" />
            </Link>

            <span className={styles.headerIconBadge} aria-hidden="true">
              <Users size={17} />
            </span>

            <div className={styles.headerTitleGroup}>
              <h1 className={styles.pageTitle}>Members &amp; Accessibility</h1>
              <p className={styles.pageSub}>
                Manage team members, invite links, and role permissions for{" "}
                {companyName}
              </p>
            </div>
          </div>

          <div className={styles.headerRightCluster}>
            <span className={styles.roleSelfPill}>
              {actorRole === "owner" ? (
                <Crown size={12} aria-hidden="true" />
              ) : (
                <Shield size={12} aria-hidden="true" />
              )}
              <span>Your Role: {roleDisplayLabel(actorRole)}</span>
            </span>

            {canManageInvites ? (
              <button
                type="button"
                onClick={openInviteModal}
                className={styles.primaryInviteJumpBtn}
              >
                <UserPlus size={14} aria-hidden="true" />
                <span>Invite Member</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => setMobileInspectorOpen(true)}
              aria-label="Open workspace panel"
              className={styles.inspectorTriggerMobile}
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className={styles.scrollableBody}>
          {/* 4-Card Summary */}
          <div className={styles.statsGrid}>
            <div className={styles.statCard}>
              <div className={styles.statTopRow}>
                <span className={styles.statLabel}>Active Team</span>
                <Users size={14} className={styles.statIcon} aria-hidden="true" />
              </div>
              <div className={styles.statValue}>
                {membersQuery.isPending ? "…" : members.length}
              </div>
              <span className={styles.statHint}>
                Verified members in {rawSlug}
              </span>
            </div>

            <div className={styles.statCard}>
              <div className={styles.statTopRow}>
                <span className={styles.statLabel}>Owners &amp; Admins</span>
                <ShieldCheck
                  size={14}
                  className={styles.statIcon}
                  aria-hidden="true"
                />
              </div>
              <div className={styles.statValue}>
                {membersQuery.isPending ? "…" : adminOwnerCount}
              </div>
              <span className={styles.statHint}>
                Full operations &amp; quote approval access
              </span>
            </div>

            <div className={styles.statCard}>
              <div className={styles.statTopRow}>
                <span className={styles.statLabel}>Standard Members</span>
                <UserCheck
                  size={14}
                  className={styles.statIcon}
                  aria-hidden="true"
                />
              </div>
              <div className={styles.statValue}>
                {membersQuery.isPending ? "…" : standardMemberCount}
              </div>
              <span className={styles.statHint}>
                Buyer-safe lookup &amp; draft creation
              </span>
            </div>

            <div className={styles.statCard}>
              <div className={styles.statTopRow}>
                <span className={styles.statLabel}>Pending Invites</span>
                <Mail size={14} className={styles.statIcon} aria-hidden="true" />
              </div>
              <div className={styles.statValue}>
                {canReadInvites
                  ? invitationsQuery.isPending
                    ? "…"
                    : pendingInvitations.length
                  : "—"}
              </div>
              <span className={styles.statHint}>
                {canReadInvites
                  ? "Single-use email-locked links"
                  : "Visible to Owner & Admins"}
              </span>
            </div>
          </div>

          {/* Segmented View Tabs */}
          <div
            className={styles.tabBarWrap}
            role="tablist"
            aria-label="Members and access views"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "directory"}
              onClick={() => setActiveTab("directory")}
              className={`${styles.tabBtn} ${
                activeTab === "directory" ? styles.tabBtnActive : ""
              }`}
            >
              <Users size={14} aria-hidden="true" />
              <span>Team &amp; Invitations</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "accessibility"}
              onClick={() => setActiveTab("accessibility")}
              className={`${styles.tabBtn} ${
                activeTab === "accessibility" ? styles.tabBtnActive : ""
              }`}
            >
              <ShieldCheck size={14} aria-hidden="true" />
              <span>Role Accessibility</span>
            </button>

            {canReadAudit ? (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "activity"}
                onClick={() => setActiveTab("activity")}
                className={`${styles.tabBtn} ${
                  activeTab === "activity" ? styles.tabBtnActive : ""
                }`}
              >
                <Activity size={14} aria-hidden="true" />
                <span>Access Activity</span>
              </button>
            ) : null}
          </div>

          {/* TAB 1: FULL-WIDTH WORKSPACE MEMBERS (+ PENDING INVITATIONS WHEN PRESENT) */}
          {activeTab === "directory" ? (
            <div className={styles.fullWidthStack}>
              <div className={styles.panelCard}>
                <div className={styles.panelHeaderRow}>
                  <div>
                    <h2 className={styles.panelTitle}>
                      <Users size={15} aria-hidden="true" />
                      <span>Workspace Members ({members.length})</span>
                    </h2>
                    <p className={styles.panelSub}>
                      {actorRole === "owner"
                        ? "Change member roles between Admin and Member, transfer ownership, or revoke access immediately."
                        : actorRole === "admin"
                          ? "View team roles and remove standard members. Only the Owner can promote or demote Admins."
                          : "View who has access to this workspace."}
                    </p>
                  </div>
                </div>

                <div className={styles.filterToolbar}>
                  <label className={styles.searchInputWrap}>
                    <span className="sr-only">Search members</span>
                    <Search
                      size={14}
                      className={styles.searchIcon}
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter by name, email, or role…"
                      className={styles.searchInput}
                    />
                  </label>

                  <div className={styles.filterChipsRow}>
                    {(["all", "owner", "admin", "member"] as const).map(
                      (rf) => (
                        <button
                          key={rf}
                          type="button"
                          onClick={() => setRoleFilter(rf)}
                          className={`${styles.filterChipBtn} ${
                            roleFilter === rf ? styles.filterChipBtnActive : ""
                          }`}
                        >
                          {rf === "all" ? "All" : roleDisplayLabel(rf)}
                        </button>
                      )
                    )}
                  </div>
                </div>

                {membersQuery.isError ? (
                  <div className={styles.emptyStateBox}>
                    Could not load workspace members. Refresh or check connection.
                  </div>
                ) : filteredMembers.length === 0 ? (
                  <div className={styles.emptyStateBox}>
                    No members match the selected filter.
                  </div>
                ) : (
                  <div className={styles.memberListStack}>
                    {filteredMembers.map((m) => {
                      const can = memberActions(actorRole, m);
                      const isPending = pendingConfirm?.member.userId === m.userId;
                      return (
                        <div key={m.userId} className={styles.memberRowCard}>
                          <div className={styles.memberTopLine}>
                            <div className={styles.memberIdentityCluster}>
                              <span
                                className={`${styles.avatarBadge} ${
                                  m.role === "owner" ? styles.avatarBadgeOwner : ""
                                }`}
                                aria-hidden="true"
                              >
                                {getInitials(m.displayName, m.email)}
                              </span>
                              <div className={styles.memberTextCol}>
                                <div className={styles.memberNameLine}>
                                  <span className={styles.memberNameText}>
                                    {m.displayName || m.email || "Workspace Member"}
                                  </span>
                                  {m.isYou ? (
                                    <span className={styles.youChip}>You</span>
                                  ) : null}
                                </div>
                                <span className={styles.memberMetaLine}>
                                  {m.email ?? "Verified account"} · Joined{" "}
                                  {new Date(m.joinedAt).toLocaleDateString()}
                                </span>
                              </div>
                            </div>

                            <div className={styles.memberControlsCluster}>
                              <span className={styles.accessSummaryChip}>
                                {roleAccessSummary(m.role)}
                              </span>

                              {can.changeRole ? (
                                <div
                                  className={styles.inlineRoleSegmented}
                                  role="group"
                                  aria-label={`Change role for ${m.displayName || m.email || "member"}`}
                                >
                                  {(["member", "admin"] as const).map((r) => (
                                    <button
                                      key={r}
                                      type="button"
                                      disabled={busyMemberMutation}
                                      onClick={() => {
                                        if (m.role !== r) {
                                          roleMutation.mutate({
                                            member: m,
                                            role: r,
                                          });
                                        }
                                      }}
                                      className={`${styles.inlineRoleBtn} ${
                                        m.role === r
                                          ? styles.inlineRoleBtnActive
                                          : ""
                                      }`}
                                    >
                                      {roleDisplayLabel(r)}
                                    </button>
                                  ))}
                                </div>
                              ) : m.role === "owner" ? (
                                <span className={styles.rolePillOwner}>
                                  <Crown size={11} aria-hidden="true" />
                                  <span>Owner</span>
                                </span>
                              ) : m.role === "admin" ? (
                                <span className={styles.rolePillAdmin}>Admin</span>
                              ) : (
                                <span className={styles.rolePillMember}>Member</span>
                              )}

                              {can.transfer ? (
                                <button
                                  type="button"
                                  disabled={busyMemberMutation}
                                  onClick={() =>
                                    setPendingConfirm({
                                      kind: "transfer",
                                      member: m,
                                    })
                                  }
                                  title="Transfer ownership"
                                  aria-label={`Transfer ownership to ${m.displayName || m.email || "member"}`}
                                  className={styles.transferActionBtn}
                                >
                                  <Crown size={12} aria-hidden="true" />
                                  <span>Make Owner</span>
                                </button>
                              ) : null}

                              {can.remove ? (
                                <button
                                  type="button"
                                  disabled={busyMemberMutation}
                                  onClick={() =>
                                    setPendingConfirm({
                                      kind: "remove",
                                      member: m,
                                    })
                                  }
                                  title="Remove member"
                                  aria-label={`Remove ${m.displayName || m.email || "member"}`}
                                  className={`${styles.actionIconBtn} ${styles.dangerIconBtn}`}
                                >
                                  <UserMinus size={14} aria-hidden="true" />
                                </button>
                              ) : null}

                              {can.leave ? (
                                <button
                                  type="button"
                                  disabled={busyMemberMutation}
                                  onClick={() =>
                                    setPendingConfirm({
                                      kind: "leave",
                                      member: m,
                                    })
                                  }
                                  title="Leave workspace"
                                  aria-label="Leave this workspace"
                                  className={`${styles.actionIconBtn} ${styles.dangerIconBtn}`}
                                >
                                  <LogOut size={14} aria-hidden="true" />
                                </button>
                              ) : null}
                            </div>
                          </div>

                          {isPending && pendingConfirm ? (
                            <div
                              role="alertdialog"
                              aria-label="Confirm membership action"
                              className={`${styles.confirmBox} ${
                                pendingConfirm.kind !== "transfer"
                                  ? styles.confirmDangerBox
                                  : ""
                              }`}
                            >
                              <span>
                                {pendingConfirm.kind === "transfer"
                                  ? `Transfer ownership to ${m.displayName || m.email || "this member"}? You will become an Admin.`
                                  : pendingConfirm.kind === "leave"
                                    ? "Leave this workspace? You will need a new invitation to rejoin."
                                    : `Remove ${m.displayName || m.email || "this member"}? Their access ends immediately.`}
                              </span>
                              <div className={styles.confirmActionsRow}>
                                <button
                                  type="button"
                                  disabled={busyMemberMutation}
                                  onClick={() => {
                                    if (pendingConfirm.kind === "transfer") {
                                      transferMutation.mutate(m);
                                    } else {
                                      removeMutation.mutate(m);
                                    }
                                  }}
                                  className={styles.confirmProceedBtn}
                                >
                                  {busyMemberMutation
                                    ? "Working…"
                                    : pendingConfirm.kind === "transfer"
                                      ? "Confirm Transfer"
                                      : pendingConfirm.kind === "leave"
                                        ? "Leave Workspace"
                                        : "Confirm Remove"}
                                </button>
                                <button
                                  type="button"
                                  disabled={busyMemberMutation}
                                  onClick={() => setPendingConfirm(null)}
                                  className={styles.confirmCancelBtn}
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {canReadInvites && pendingInvitations.length > 0 ? (
                <div className={styles.panelCard}>
                  <div className={styles.panelHeaderRow}>
                    <div>
                      <h2 className={styles.panelTitle}>
                        <Mail size={15} aria-hidden="true" />
                        <span>Pending Invitations ({pendingInvitations.length})</span>
                      </h2>
                      <p className={styles.panelSub}>
                        Verification links emailed to recipients. Only the invited verified Cognito or Google account can accept.
                      </p>
                    </div>
                  </div>
                  <div className={styles.pendingGrid}>
                    {pendingInvitations.map((inv) => (
                      <div key={inv.id} className={styles.pendingRow}>
                        <div className={styles.pendingMetaCol}>
                          <span className={styles.pendingEmail}>{inv.email}</span>
                          <span className={styles.pendingSub}>
                            {roleDisplayLabel(inv.role)} · Awaiting Verification · Expires{" "}
                            {new Date(inv.expiresAt).toLocaleDateString()}
                          </span>
                        </div>
                        {canManageInvites ? (
                          <div className={styles.pendingActionsRow}>
                            <button
                              type="button"
                              disabled={resendMutation.isPending || revokeMutation.isPending}
                              onClick={() => resendMutation.mutate(inv.id)}
                              className={styles.resendBtn}
                              aria-label={`Resend verification email to ${inv.email}`}
                            >
                              <RefreshCw size={11} aria-hidden="true" />
                              <span>Resend</span>
                            </button>
                            <button
                              type="button"
                              disabled={revokeMutation.isPending || resendMutation.isPending}
                              onClick={() => revokeMutation.mutate(inv.id)}
                              className={styles.revokeBtn}
                              aria-label={`Revoke invitation for ${inv.email}`}
                            >
                              Revoke
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* TAB 2: ROLE & ACCESSIBILITY MATRIX */}
          {activeTab === "accessibility" ? (
            <div className={styles.panelCard}>
              <div className={styles.panelHeaderRow}>
                <div>
                  <h2 className={styles.panelTitle}>
                    <ShieldCheck size={16} aria-hidden="true" />
                    <span>Role &amp; Accessibility Policy</span>
                  </h2>
                  <p className={styles.panelSub}>
                    Permissions are verified on the server for every API request, upload, quotation, and internal pricing lookup.
                  </p>
                </div>
              </div>

              <div className={styles.matrixTableWrap}>
                <table className={styles.matrixTable}>
                  <thead>
                    <tr>
                      <th>Workspace Capability</th>
                      <th>Owner</th>
                      <th>Admin</th>
                      <th>Member</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ACCESSIBILITY_MATRIX.map((row) => (
                      <tr key={row.label}>
                        <td>
                          <div className={styles.matrixCapName}>{row.label}</div>
                          <div className={styles.matrixCapDesc}>
                            {row.description}
                          </div>
                        </td>
                        {([row.owner, row.admin, row.member] as const).map(
                          (allowed, idx) => (
                            <td key={idx}>
                              {allowed ? (
                                <span
                                  className={styles.capAllowedIcon}
                                  title="Allowed"
                                  aria-label="Allowed"
                                >
                                  <Check size={13} aria-hidden="true" />
                                </span>
                              ) : (
                                <span
                                  className={styles.capDeniedIcon}
                                  title="Restricted"
                                  aria-label="Restricted"
                                >
                                  <X size={13} aria-hidden="true" />
                                </span>
                              )}
                            </td>
                          )
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {/* TAB 3: ACCESS ACTIVITY (OWNERS & ADMINS) */}
          {activeTab === "activity" && canReadAudit ? (
            <div className={styles.panelCard}>
              <div className={styles.panelHeaderRow}>
                <div>
                  <h2 className={styles.panelTitle}>
                    <Activity size={15} aria-hidden="true" />
                    <span>Recent Workspace Access Activity</span>
                  </h2>
                  <p className={styles.panelSub}>
                    Latest workspace membership, invitation, role, and configuration audit records.
                  </p>
                </div>
              </div>

              {auditQuery.isPending ? (
                <div className={styles.emptyStateBox}>Loading activity log…</div>
              ) : auditQuery.isError ? (
                <div className={styles.emptyStateBox}>
                  Could not load audit activity right now.
                </div>
              ) : (auditQuery.data?.length ?? 0) === 0 ? (
                <div className={styles.emptyStateBox}>
                  No recorded access events yet.
                </div>
              ) : (
                <div className={styles.auditListStack}>
                  {(auditQuery.data ?? []).slice(0, 40).map((evt) => (
                    <div key={evt.id} className={styles.auditRowCard}>
                      <div>
                        <div className={styles.auditActionText}>
                          {formatAuditAction(evt)}
                        </div>
                        {evt.targetType ? (
                          <div className={styles.panelSub}>
                            Target: {evt.targetType}
                            {evt.targetId ? ` (${evt.targetId.slice(0, 8)}…)` : ""}
                          </div>
                        ) : null}
                      </div>
                      <span className={styles.auditTimeText}>
                        {new Date(evt.createdAt).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {/* Invite Teammate Modal (Portal to document.body overlays full viewport) */}
      {inviteModalOpen && canManageInvites && typeof document !== "undefined"
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Invite teammate to ${companyName}`}
              onClick={(e) => {
                if (e.target === e.currentTarget) closeInviteModal();
              }}
              className={styles.inviteModalBackdrop}
            >
              <div className={styles.inviteModalCard}>
                <div className={styles.inviteModalHeaderRow}>
                  <div className={styles.inviteModalHeaderText}>
                    <h2 className={styles.panelTitle}>
                      <UserPlus size={16} aria-hidden="true" />
                      <span>Invite Teammate</span>
                    </h2>
                    <p className={styles.panelSub}>
                      We email a single-use verification link directly to the recipient. Only that verified email account via Cognito or Google can accept.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={closeInviteModal}
                    aria-label="Close invite modal"
                    className={styles.inviteModalCloseBtn}
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                </div>

                <form
                  onSubmit={handleInviteSubmit}
                  className={styles.inviteFormStack}
                >
                  <label className={styles.fieldLabelCol}>
                    <span className={styles.fieldLabelText}>
                      Work Email Address
                    </span>
                    <input
                      type="email"
                      required
                      autoFocus
                      autoComplete="off"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="colleague@company.com"
                      className={styles.textInput}
                    />
                  </label>

                  <div className={styles.fieldLabelCol}>
                    <span className={styles.fieldLabelText}>
                      Assign Workspace Access Level
                    </span>
                    <div className={styles.roleOptionGrid}>
                      <button
                        type="button"
                        onClick={() => setInviteRole("member")}
                        className={`${styles.roleOptionCard} ${
                          inviteRole === "member" ? styles.roleOptionCardActive : ""
                        }`}
                      >
                        <div className={styles.roleOptionTop}>
                          <span className={styles.roleOptionTitle}>Member</span>
                          {inviteRole === "member" ? (
                            <Check size={13} aria-hidden="true" />
                          ) : null}
                        </div>
                        <span className={styles.roleOptionDesc}>
                          Buyer-safe Q&amp;A, catalog uploads, RFQ drafts. No internal margins or tax edits.
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={!invitableRoles.includes("admin")}
                        onClick={() => setInviteRole("admin")}
                        className={`${styles.roleOptionCard} ${
                          inviteRole === "admin" ? styles.roleOptionCardActive : ""
                        }`}
                      >
                        <div className={styles.roleOptionTop}>
                          <span className={styles.roleOptionTitle}>Admin</span>
                          {inviteRole === "admin" ? (
                            <Check size={13} aria-hidden="true" />
                          ) : !invitableRoles.includes("admin") ? (
                            <Lock size={12} aria-hidden="true" />
                          ) : null}
                        </div>
                        <span className={styles.roleOptionDesc}>
                          {invitableRoles.includes("admin")
                            ? "Publish knowledge, manage stock, configure Tax & GST, approve quotes."
                            : "Only workspace Owners can invite Admins."}
                        </span>
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={inviteMutation.isPending}
                    className={styles.inviteSubmitBtn}
                  >
                    <Mail size={15} aria-hidden="true" />
                    <span>
                      {inviteMutation.isPending
                        ? "Sending Verification Email…"
                        : "Send Verification Email"}
                    </span>
                  </button>
                </form>

                {lastDispatchedInvite ? (
                  <div className={styles.shareLinkCard} data-testid="invite-dispatched-card">
                    <span className={styles.shareLinkNote}>
                      {lastDispatchedInvite.delivery === "email"
                        ? `Verification email sent directly to ${lastDispatchedInvite.email}`
                        : `Invitation created for ${lastDispatchedInvite.email}`}
                    </span>
                    <p className={styles.panelSub} style={{ margin: 0 }}>
                      {lastDispatchedInvite.delivery === "email"
                        ? "For security, the invite link is not shown here. Once the recipient completes Cognito or Google verification from their link, they join automatically."
                        : "Automated email delivery is not active right now. The teammate can also sign in or sign up with this verified email address to see and accept the invitation."}
                    </p>
                  </div>
                ) : null}
              </div>
            </div>,
            document.body
          )
        : null}
    </section>
  );
}

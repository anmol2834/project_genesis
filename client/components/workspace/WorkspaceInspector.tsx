"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { AnimatePresence, motion } from "motion/react";
import {
  AlarmClock,
  AlertCircle,
  Bell,
  BellOff,
  Calendar,
  ChevronDown,
  HelpCircle,
  Mail,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  UserPlus,
  X,
} from "lucide-react";
import type { ScheduleReminderItem } from "./workspace-data";
import type { ScheduleNotificationView } from "@/lib/schedules/api";
import styles from "./WorkspaceDashboard.module.scss";

const emptySubscribe = () => () => {};

function useIsMounted() {
  return React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "PP";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

const ROLE_LABELS = { owner: "Owner", admin: "Admin", member: "Member" } as const;

interface WorkspaceInspectorProps {
  userName: string;
  userEmail: string;
  workspaceSlug: string;
  companyName: string;
  role: "owner" | "admin" | "member";
  /** Server-derived: whether this user may invite teammates here. */
  canInvite: boolean;
  memberCount: number;
  membersLoading?: boolean;
  schedules: readonly ScheduleReminderItem[];
  schedulesLoading?: boolean;
  schedulesError?: boolean;
  onRetrySchedules?: () => void;
  unreadNotifications?: readonly ScheduleNotificationView[];
  pendingProposalsCount?: number;
  onDismissNotification?: (notificationId: string) => void;
  onSnoozeNotification?: (entryId: string, minutes: number, occurrenceKey?: string | null) => void;
  activeSection?: "members" | "settings" | null;
  onViewAllReminders: () => void;
  onSelectReminder: (schedule: ScheduleReminderItem) => void;
  onOpenAddMember: () => void;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
  onSignOut: () => void | Promise<void>;
  onCloseDrawer?: () => void;
  isDrawer?: boolean;
  drawerOpen?: boolean;
}

function EmptyRemindersIllustration() {
  const uid = React.useId().replace(/:/g, "");
  const haloId = `rem-halo-${uid}`;
  const gradId = `rem-grad-${uid}`;
  const bellId = `rem-bell-${uid}`;

  return (
    <svg
      viewBox="0 0 180 124"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={styles.emptyRemindersSvg}
    >
      <defs>
        <radialGradient id={haloId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#4cc9f0" stopOpacity="0.28" />
          <stop offset="65%" stopColor="#4361ee" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#f72585" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#3a0ca3" />
          <stop offset="52%" stopColor="#4361ee" />
          <stop offset="100%" stopColor="#f72585" />
        </linearGradient>
        <linearGradient id={bellId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#4361ee" />
          <stop offset="100%" stopColor="#7209b7" />
        </linearGradient>
      </defs>

      <ellipse cx="90" cy="64" rx="74" ry="50" fill={`url(#${haloId})`} />

      {/* Subtle orbital paths */}
      <path
        d="M28 74 C38 38, 66 22, 92 22"
        stroke="#4361ee"
        strokeWidth="1.2"
        strokeDasharray="3 4"
        strokeOpacity="0.48"
      />
      <path
        d="M150 48 C154 78, 134 102, 102 106"
        stroke="#f72585"
        strokeWidth="1.2"
        strokeDasharray="3 4"
        strokeOpacity="0.45"
      />

      {/* Back stacked mini calendar sheet */}
      <rect
        x="46"
        y="26"
        width="84"
        height="72"
        rx="14"
        transform="rotate(-6 46 26)"
        fill="var(--surface-sheet-muted)"
        stroke="var(--border-default)"
        strokeWidth="1"
      />

      {/* Front elevated schedule card */}
      <rect
        x="48"
        y="30"
        width="88"
        height="74"
        rx="15"
        fill="var(--surface-card)"
        stroke={`url(#${gradId})`}
        strokeWidth="1.4"
      />

      {/* Calendar header bar + binder pins */}
      <path
        d="M48 45 C48 36.7 54.7 30 63 30 H121 C129.3 30 136 36.7 136 45 V49 H48 V45 Z"
        fill="var(--surface-sheet-muted)"
      />
      <rect x="68" y="24" width="6" height="12" rx="3" fill={`url(#${bellId})`} />
      <rect x="110" y="24" width="6" height="12" rx="3" fill={`url(#${bellId})`} />
      <rect x="62" y="38" width="44" height="5" rx="2.5" fill="#4361ee" fillOpacity="0.35" />

      {/* Quiet checkmark badge inside calendar */}
      <circle cx="92" cy="72" r="14" fill="var(--surface-sheet-muted)" stroke="var(--border-subtle)" />
      <path
        d="M86 72 L90.2 76.2 L98.5 67.8"
        stroke="#10b981"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Floating alarm badge on corner */}
      <circle cx="132" cy="36" r="14" fill="var(--surface-card)" stroke="var(--border-default)" strokeWidth="1" />
      <circle cx="132" cy="36" r="10.5" fill={`url(#${bellId})`} />
      <path
        d="M132 30.8 C129.9 30.8 128.4 32.4 128.4 34.4 V36.8 L127.3 38.2 H136.7 L135.6 36.8 V34.4 C135.6 32.4 134.1 30.8 132 30.8 Z"
        fill="#ffffff"
      />
      <circle cx="132" cy="40" r="1.2" fill="#ffffff" />

      {/* Accent dots */}
      <circle cx="34" cy="44" r="2.5" fill="#7209b7" fillOpacity="0.68" />
      <circle cx="148" cy="88" r="2.2" fill="#4cc9f0" fillOpacity="0.82" />
      <circle cx="38" cy="92" r="1.8" fill="#f72585" fillOpacity="0.7" />
    </svg>
  );
}

function WireframeRemindersLoader() {
  return (
    <div
      className={styles.wireframeStack}
      aria-busy="true"
      aria-label="Loading upcoming reminders"
      data-testid="reminders-wireframe-loader"
    >
      {[0, 1, 2].map((idx) => (
        <div
          key={idx}
          className={styles.skeletonCard}
          style={{ opacity: idx === 0 ? 1 : idx === 1 ? 0.78 : 0.52 }}
        >
          <div className={styles.skeletonCardTop}>
            <span className={styles.skeletonBar} style={{ width: idx === 1 ? "74px" : "62px", height: "12px" }} />
            <span className={styles.skeletonIconDots}>
              <span className={styles.skeletonDot} />
              <span className={styles.skeletonDot} />
              <span className={styles.skeletonDot} />
            </span>
          </div>
          <span className={styles.skeletonBar} style={{ width: idx === 0 ? "88%" : idx === 1 ? "76%" : "68%", height: "11px" }} />
          <span className={styles.skeletonBar} style={{ width: idx === 0 ? "52%" : "44%", height: "9px" }} />
        </div>
      ))}
    </div>
  );
}

export function WorkspaceInspector({
  userName,
  userEmail,
  workspaceSlug,
  companyName,
  role,
  canInvite,
  memberCount,
  membersLoading = false,
  schedules,
  schedulesLoading = false,
  schedulesError = false,
  onRetrySchedules,
  unreadNotifications = [],
  pendingProposalsCount = 0,
  onDismissNotification,
  onSnoozeNotification,
  activeSection = null,
  onViewAllReminders,
  onSelectReminder,
  onOpenAddMember,
  onOpenSettings,
  onOpenHelp,
  onSignOut,
  onCloseDrawer,
  isDrawer = false,
  drawerOpen = false,
}: WorkspaceInspectorProps) {
  const { resolvedTheme, setTheme } = useTheme();
  const isMounted = useIsMounted();
  const [profileMenuOpen, setProfileMenuOpen] = React.useState(false);

  const isDark = isMounted && resolvedTheme === "dark";
  const asideClassName = isDrawer
    ? `${styles.drawerRight} ${drawerOpen ? styles.drawerRightOpen : ""}`
    : styles.rightInspectorCard;

  return (
    <aside
      className={asideClassName}
      aria-label="Workspace profile and upcoming reminders"
      aria-hidden={isDrawer && !drawerOpen ? true : undefined}
      style={
        isDrawer
          ? {
              transform: drawerOpen
                ? "translate3d(0, 0, 0)"
                : "translate3d(110%, 0, 0)",
              opacity: drawerOpen ? 1 : 0,
              pointerEvents: drawerOpen ? "auto" : "none",
            }
          : undefined
      }
    >
      <div className={styles.inspectorTopBlock}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "6px",
            flexShrink: 0,
          }}
        >
          <div className={styles.profileHeaderWrap} style={{ flex: 1 }}>
            <button
              type="button"
              onClick={() => setProfileMenuOpen((prev) => !prev)}
              aria-expanded={profileMenuOpen}
              className={styles.profileTriggerBtn}
            >
              <span className={styles.profileIdentity}>
                <span className={styles.profileAvatarBadge}>
                  {getInitials(userName)}
                </span>
                <span className={styles.profileDisplayName}>{userName}</span>
              </span>
              <ChevronDown size={15} aria-hidden="true" />
            </button>

            <AnimatePresence>
              {profileMenuOpen ? (
                <motion.div
                  initial={{ opacity: 0, y: -6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.97 }}
                  transition={{ duration: 0.16 }}
                  className={styles.modelDropdownPopover}
                  style={{ right: 0, left: "auto", width: "228px" }}
                >
                  <div
                    style={{
                      padding: "6px 10px 8px",
                      borderBottom: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div
                      style={{
                        fontSize: "0.75rem",
                        fontWeight: 600,
                        color: "var(--text-primary)",
                      }}
                    >
                      {userEmail}
                    </div>
                    <div
                      style={{
                        fontSize: "0.68rem",
                        fontFamily: "var(--font-mono)",
                        color: "var(--text-tertiary)",
                      }}
                    >
                      proxipilot.com/w/{workspaceSlug}
                    </div>
                    <div
                      style={{ fontSize: "0.68rem", color: "var(--text-tertiary)" }}
                      data-testid="workspace-role"
                    >
                      {companyName} · {ROLE_LABELS[role]}
                    </div>
                  </div>

                  {canInvite ? (
                    <button
                      type="button"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        onOpenAddMember();
                      }}
                      className={styles.modelOptionBtn}
                    >
                      <span>Invite team member</span>
                      <UserPlus size={13} aria-hidden="true" />
                    </button>
                  ) : null}

                  <a href="/workspaces" className={styles.modelOptionBtn}>
                    <span>Switch workspace</span>
                  </a>

                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      onSignOut();
                    }}
                    className={styles.modelOptionBtn}
                  >
                    <span>Sign out</span>
                  </button>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>

          {isDrawer && onCloseDrawer ? (
            <button
              type="button"
              onClick={onCloseDrawer}
              className={styles.iconGhostBtn}
              aria-label="Close workspace settings drawer"
            >
              <X size={16} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {/* Bounded Upcoming Reminders (Wireframe skeleton while loading, cool illustration when empty) */}
        <div className={styles.upcomingRemindersBox}>
          <div className={styles.upcomingHeaderRow}>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <span className={styles.inspectorLabel}>Upcoming Reminders</span>
              {schedulesLoading ? (
                <span className={styles.skeletonCountPill} aria-hidden="true" />
              ) : schedules.length + unreadNotifications.length > 0 ? (
                <span className={styles.upcomingCountPill}>
                  {schedules.length + unreadNotifications.length}
                </span>
              ) : null}
              {pendingProposalsCount > 0 ? (
                <button
                  type="button"
                  onClick={onViewAllReminders}
                  title={`${pendingProposalsCount} pending schedule suggestion(s)`}
                  className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400"
                >
                  +{pendingProposalsCount} suggested
                </button>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onViewAllReminders}
              className={styles.upcomingViewAllBtn}
            >
              View all
            </button>
          </div>

          <div className={styles.upcomingRemindersScrollBox}>
            {schedulesLoading ? (
              <WireframeRemindersLoader />
            ) : schedulesError ? (
              <div
                className={styles.emptyRemindersState}
                data-testid="reminders-error-state"
              >
                <AlertCircle size={24} className="text-amber-500" aria-hidden="true" />
                <div className={styles.emptyRemindersCopy}>
                  <p className={styles.emptyRemindersTitle}>Couldn&apos;t load reminders</p>
                  <p className={styles.emptyRemindersSub}>
                    Check your connection and retry to sync upcoming events.
                  </p>
                </div>
                {onRetrySchedules ? (
                  <button
                    type="button"
                    onClick={onRetrySchedules}
                    className={styles.emptyScheduleBtn}
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                ) : null}
              </div>
            ) : schedules.length === 0 && unreadNotifications.length === 0 ? (
              <div
                className={styles.emptyRemindersState}
                data-testid="reminders-empty-state"
              >
                <EmptyRemindersIllustration />
                <div className={styles.emptyRemindersCopy}>
                  <p className={styles.emptyRemindersTitle}>All caught up</p>
                  <p className={styles.emptyRemindersSub}>
                    No upcoming meetings, dispatches, or follow-ups scheduled yet.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onViewAllReminders}
                  className={styles.emptyScheduleBtn}
                >
                  <Calendar size={12} aria-hidden="true" />
                  <span>Open Schedule</span>
                </button>
              </div>
            ) : (
              <>
                {unreadNotifications.map((notif) => (
                  <div
                    key={notif.id}
                    className="mb-1.5 rounded-xl border border-indigo-500/30 bg-indigo-500/8 p-2.5 text-left"
                    data-testid="schedule-unread-notification"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1 text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                          <Bell size={10} aria-hidden="true" />
                          <span>Reminder due</span>
                        </div>
                        <p className="mt-0.5 truncate text-[12px] font-semibold text-[var(--text-primary)]">
                          {notif.title}
                        </p>
                        {notif.body ? (
                          <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--text-secondary)]">
                            {notif.body}
                          </p>
                        ) : null}
                      </div>
                      {onDismissNotification ? (
                        <button
                          type="button"
                          onClick={() => onDismissNotification(notif.id)}
                          aria-label="Dismiss reminder"
                          className="shrink-0 rounded p-0.5 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                        >
                          <X size={12} />
                        </button>
                      ) : null}
                    </div>
                    <div className="mt-2 flex items-center gap-1.5">
                      {notif.entryId && onSnoozeNotification ? (
                        <button
                          type="button"
                          onClick={() => {
                            onSnoozeNotification(notif.entryId!, 15, notif.occurrenceKey);
                            onDismissNotification?.(notif.id);
                          }}
                          className="rounded-md border border-[var(--border-default)] bg-[var(--surface-card)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-indigo-400"
                        >
                          Snooze 15m
                        </button>
                      ) : null}
                      {onDismissNotification ? (
                        <button
                          type="button"
                          onClick={() => onDismissNotification(notif.id)}
                          className="rounded-md px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          Dismiss
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}

                {schedules.map((item) => {
                  const hasReminder = item.reminderEnabled ?? item.alarms.clockAlarm;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectReminder(item)}
                      className={styles.reminderMiniItem}
                    >
                      <div className={styles.reminderMiniTop}>
                        <span className={styles.reminderTimeChip}>
                          {item.dateTimeLabel}
                        </span>
                        <span
                          className={styles.reminderMiniIcons}
                          title={hasReminder ? "In-app reminder active" : "No reminder set"}
                        >
                          {hasReminder ? (
                            <AlarmClock size={11} className="text-indigo-500" aria-hidden="true" />
                          ) : (
                            <BellOff size={10} className="opacity-45" aria-hidden="true" />
                          )}
                          {item.alarms.googleCalendar ? <Calendar size={10} aria-hidden="true" /> : null}
                          {item.alarms.emailReminder ? <Mail size={10} aria-hidden="true" /> : null}
                        </span>
                      </div>
                      <span className={styles.reminderMiniTitle}>{item.title}</span>
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Pinned Team & Resources Section */}
      <div
        className={styles.resourcesBottomBlock}
        style={{ flexShrink: 0 }}
      >
        <p className={styles.resourcesHeading}>Team &amp; Resources</p>

        <button
          type="button"
          onClick={onOpenAddMember}
          className={`${styles.navActionRow} ${
            activeSection === "members" ? styles.navActionRowActive : ""
          }`}
        >
          <UserPlus size={15} aria-hidden="true" />
          <span>{canInvite ? "Add Member" : "Members"}</span>
          {membersLoading ? (
            <span className={styles.skeletonMiniCount} aria-hidden="true" />
          ) : (
            <span
              style={{
                marginLeft: "auto",
                fontSize: "0.68rem",
                fontFamily: "var(--font-mono)",
                color: "var(--text-tertiary)",
              }}
            >
              {memberCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className={`${styles.navActionRow} ${
            activeSection === "settings" ? styles.navActionRowActive : ""
          }`}
        >
          <Settings size={15} aria-hidden="true" />
          <span>Settings</span>
        </button>

        <button
          type="button"
          onClick={onOpenHelp}
          className={styles.navActionRow}
        >
          <HelpCircle size={15} aria-hidden="true" />
          <span>Help</span>
        </button>

        <button
          type="button"
          onClick={() => setTheme(isDark ? "light" : "dark")}
          className={styles.navActionRow}
        >
          {isDark ? (
            <Sun size={15} aria-hidden="true" />
          ) : (
            <Moon size={15} aria-hidden="true" />
          )}
          <span>{isDark ? "Light Mode" : "Dark Mode"}</span>
          <ChevronDown
            size={13}
            style={{ marginLeft: "auto" }}
            aria-hidden="true"
          />
        </button>
      </div>
    </aside>
  );
}

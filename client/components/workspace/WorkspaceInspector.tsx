"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { AnimatePresence, motion } from "motion/react";
import {
  AlarmClock,
  BookOpen,
  Calendar,
  ChevronDown,
  HelpCircle,
  Mail,
  Moon,
  Sun,
  UserPlus,
  X,
} from "lucide-react";
import type { ScheduleReminderItem } from "./workspace-data";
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
  requireApprovalFirst: boolean;
  alertsEnabled: boolean;
  schedules: readonly ScheduleReminderItem[];
  onToggleRequireApproval: () => void;
  onToggleAlerts: () => void;
  onViewAllReminders: () => void;
  onSelectReminder: (schedule: ScheduleReminderItem) => void;
  onOpenWalkthrough: () => void;
  onTriggerFaqPrompt: () => void;
  onOpenAddMember: () => void;
  onSignOut: () => void | Promise<void>;
  onCloseDrawer?: () => void;
  isDrawer?: boolean;
  drawerOpen?: boolean;
}

export function WorkspaceInspector({
  userName,
  userEmail,
  workspaceSlug,
  companyName,
  role,
  canInvite,
  memberCount,
  requireApprovalFirst,
  alertsEnabled,
  schedules,
  onToggleRequireApproval,
  onToggleAlerts,
  onViewAllReminders,
  onSelectReminder,
  onOpenWalkthrough,
  onTriggerFaqPrompt,
  onOpenAddMember,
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
      aria-label="Workspace settings and upcoming reminders"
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

        {/* Normal & Important Workspace Settings */}
        <div
          className={styles.inspectorControlGroup}
          style={{ flexShrink: 0 }}
        >
          <span className={styles.inspectorLabel}>Quick Settings</span>

          <button
            type="button"
            role="switch"
            aria-checked={requireApprovalFirst}
            onClick={onToggleRequireApproval}
            className={styles.settingRowBtn}
          >
            <span className={styles.settingMetaCol}>
              <span className={styles.settingTitle}>Human approval first</span>
              <span className={styles.settingSub}>
                Review drafts before Quote PDF
              </span>
            </span>
            <span
              className={`${styles.switchTrack} ${
                requireApprovalFirst ? styles.switchTrackActive : ""
              }`}
            >
              <span
                className={`${styles.switchThumb} ${
                  requireApprovalFirst ? styles.switchThumbActive : ""
                }`}
              />
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={alertsEnabled}
            onClick={onToggleAlerts}
            className={styles.settingRowBtn}
          >
            <span className={styles.settingMetaCol}>
              <span className={styles.settingTitle}>Calendar &amp; alarms</span>
              <span className={styles.settingSub}>
                Sync Google Calendar, Clock &amp; Email
              </span>
            </span>
            <span
              className={`${styles.switchTrack} ${
                alertsEnabled ? styles.switchTrackActive : ""
              }`}
            >
              <span
                className={`${styles.switchThumb} ${
                  alertsEnabled ? styles.switchThumbActive : ""
                }`}
              />
            </span>
          </button>
        </div>

        {/* Bounded Upcoming Reminders (Safely scrolls 10+ simultaneous items) */}
        <div className={styles.upcomingRemindersBox}>
          <div className={styles.upcomingHeaderRow}>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <span className={styles.inspectorLabel}>Upcoming Reminders</span>
              <span className={styles.upcomingCountPill}>
                {schedules.length}
              </span>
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
            {schedules.map((item) => (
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
                  <span className={styles.reminderMiniIcons} aria-hidden="true">
                    {item.alarms.googleCalendar ? <Calendar size={10} /> : null}
                    {item.alarms.clockAlarm ? <AlarmClock size={10} /> : null}
                    {item.alarms.emailReminder ? <Mail size={10} /> : null}
                  </span>
                </div>
                <span className={styles.reminderMiniTitle}>{item.title}</span>
              </button>
            ))}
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
          className={styles.navActionRow}
        >
          <UserPlus size={15} aria-hidden="true" />
          <span>{canInvite ? "Add Member" : "Team"}</span>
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
        </button>

        <button
          type="button"
          onClick={onOpenWalkthrough}
          className={styles.navActionRow}
        >
          <BookOpen size={15} aria-hidden="true" />
          <span>Walkthrough</span>
        </button>

        <button
          type="button"
          onClick={onTriggerFaqPrompt}
          className={styles.navActionRow}
        >
          <HelpCircle size={15} aria-hidden="true" />
          <span>Workspace FAQ</span>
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

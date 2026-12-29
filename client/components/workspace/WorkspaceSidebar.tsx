"use client";

import * as React from "react";
import Link from "next/link";
import Image from "next/image";
import { motion } from "motion/react";
import {
  Calendar,
  FolderKanban,
  LayoutTemplate,
  Library,
  Lock,
  MessageSquare,
  PanelLeftClose,
  Percent,
  Plug,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { type ChatThreadSummary } from "./workspace-data";
import styles from "./WorkspaceDashboard.module.scss";

export type CenterViewMode =
  | "chat"
  | "library"
  | "projects"
  | "templates"
  | "schedules"
  | "integrations"
  | "tax"
  | "members"
  | "settings";

interface WorkspaceSidebarProps {
  workspaceSlug?: string;
  isWorkspaceUnlocked?: boolean;
  isVerifyingWorkspace?: boolean;
  hasSelectedTemplate?: boolean;
  canManageKnowledge?: boolean;
  canManageIntegrations?: boolean;
  canManageTax?: boolean;
  canReadBilling?: boolean;
  currentPlanName: string;
  threads: readonly ChatThreadSummary[];
  activeThreadId?: string | null;
  activeView: CenterViewMode;
  onSelectView: (view: CenterViewMode) => void;
  onNewChat: () => void;
  onSelectThread: (thread: ChatThreadSummary) => void;
  onOpenPlanModal: () => void;
  onCloseSidebar: () => void;
  isDrawer?: boolean;
  drawerOpen?: boolean;
  forceDrawerVisible?: boolean;
}

export function WorkspaceSidebar({
  workspaceSlug = "workspace",
  isWorkspaceUnlocked = true,
  isVerifyingWorkspace = false,
  hasSelectedTemplate = true,
  canManageKnowledge = true,
  canManageIntegrations = true,
  canManageTax = true,
  canReadBilling = true,
  currentPlanName,
  threads,
  activeThreadId = null,
  activeView,
  onNewChat,
  onSelectThread,
  onOpenPlanModal,
  onCloseSidebar,
  isDrawer = false,
  drawerOpen = false,
  forceDrawerVisible = false,
}: WorkspaceSidebarProps) {
  const showLocked = !isWorkspaceUnlocked && !isVerifyingWorkspace;
  const asideClassName = isDrawer
    ? `${styles.drawerLeft} ${drawerOpen ? styles.drawerLeftOpen : ""} ${
        forceDrawerVisible ? styles.drawerForceVisible : ""
      }`
    : styles.leftSidebarCard;

  return (
    <aside
      className={asideClassName}
      aria-label="Workspace navigation"
      aria-hidden={isDrawer && !drawerOpen ? true : undefined}
      style={
        isDrawer
          ? {
              transform: drawerOpen
                ? "translate3d(0, 0, 0)"
                : "translate3d(-110%, 0, 0)",
              opacity: drawerOpen ? 1 : 0,
              pointerEvents: drawerOpen ? "auto" : "none",
            }
          : undefined
      }
    >
      <div className={styles.sidebarTopPinned}>
        <div className={styles.sidebarHeaderRow}>
          <Link href="/" className={styles.brandLockupLink}>
            <span className={styles.brandOrbIcon}>
              <Image
                src="/android-chrome-192x192.png"
                alt="proxipilot"
                width={18}
                height={18}
              />
            </span>
            <span>proxipilot</span>
          </Link>

          <button
            type="button"
            onClick={onCloseSidebar}
            className={styles.iconGhostBtn}
            aria-label={
              isDrawer ? "Close navigation drawer" : "Collapse sidebar"
            }
          >
            {isDrawer ? (
              <X size={16} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={16} aria-hidden="true" />
            )}
          </button>
        </div>

        <motion.button
          type="button"
          onClick={onNewChat}
          whileTap={{ scale: 0.97 }}
          className={`${styles.newChatBtn} ${
            showLocked ? styles.newChatBtnLocked : ""
          }`}
          title={
            isVerifyingWorkspace
              ? "Verifying workspace setup…"
              : showLocked
                ? "Complete Company Info, Catalog & Quotation Template first to start chatting"
                : "Start a new chat"
          }
        >
          <Plus size={15} strokeWidth={2.4} aria-hidden="true" />
          <span>New Chat</span>
          {showLocked ? (
            <span className={styles.newChatLockBadge} aria-hidden="true">
              <Lock size={11} strokeWidth={2.3} />
            </span>
          ) : null}
        </motion.button>

        <nav className={styles.primaryNavStack} aria-label="Workspace views">
          <Link
            href={`/w/${encodeURIComponent(workspaceSlug)}/knowledge`}
            onClick={() => {
              if (isDrawer) onCloseSidebar();
            }}
            className={`${styles.navActionRow} ${
              activeView === "library" ? styles.navActionRowActive : ""
            }`}
            style={!canManageKnowledge ? { opacity: 0.72 } : undefined}
          >
            <Library size={15} aria-hidden="true" />
            <span>Knowledge &amp; Catalog</span>
            {!canManageKnowledge ? (
              <Lock size={12} style={{ marginLeft: "auto", opacity: 0.75 }} aria-label="Locked" />
            ) : null}
          </Link>

          <Link
            href={`/w/${encodeURIComponent(workspaceSlug)}/rfqs`}
            onClick={() => {
              if (isDrawer) onCloseSidebar();
            }}
            className={`${styles.navActionRow} ${
              activeView === "projects" ? styles.navActionRowActive : ""
            }`}
          >
            <FolderKanban size={15} aria-hidden="true" />
            <span>RFQ &amp; Draft Quotes</span>
          </Link>

          <Link
            href={`/w/${encodeURIComponent(workspaceSlug)}/templates`}
            onClick={() => {
              if (isDrawer) onCloseSidebar();
            }}
            className={`${styles.navActionRow} ${
              activeView === "templates" ? styles.navActionRowActive : ""
            }`}
          >
            <LayoutTemplate size={15} aria-hidden="true" />
            <span>Templates</span>
            {!hasSelectedTemplate && !isVerifyingWorkspace ? (
              <span
                style={{
                  marginLeft: "auto",
                  fontSize: "0.62rem",
                  fontWeight: 700,
                  padding: "1px 6px",
                  borderRadius: "999px",
                  background: "rgba(245, 158, 11, 0.16)",
                  color: "#d97706",
                }}
              >
                Required
              </span>
            ) : null}
          </Link>

          <Link
            href={`/w/${encodeURIComponent(workspaceSlug)}/integrations`}
            onClick={() => {
              if (isDrawer) onCloseSidebar();
            }}
            className={`${styles.navActionRow} ${
              activeView === "integrations" ? styles.navActionRowActive : ""
            }`}
            style={!canManageIntegrations ? { opacity: 0.72 } : undefined}
          >
            <Plug size={15} aria-hidden="true" />
            <span>Integrations</span>
            {!canManageIntegrations ? (
              <Lock size={12} style={{ marginLeft: "auto", opacity: 0.75 }} aria-label="Locked" />
            ) : null}
          </Link>

          <Link
            href={`/w/${encodeURIComponent(workspaceSlug)}/schedule`}
            onClick={() => {
              if (isDrawer) onCloseSidebar();
            }}
            className={`${styles.navActionRow} ${
              activeView === "schedules" ? styles.navActionRowActive : ""
            }`}
          >
            <Calendar size={15} aria-hidden="true" />
            <span>Schedule</span>
          </Link>

          <Link
            href={`/w/${encodeURIComponent(workspaceSlug)}/tax`}
            onClick={() => {
              if (isDrawer) onCloseSidebar();
            }}
            className={`${styles.navActionRow} ${
              activeView === "tax" ? styles.navActionRowActive : ""
            }`}
            style={!canManageTax ? { opacity: 0.72 } : undefined}
          >
            <Percent size={15} aria-hidden="true" />
            <span>Tax &amp; GST</span>
            {!canManageTax ? (
              <Lock size={12} style={{ marginLeft: "auto", opacity: 0.75 }} aria-label="Locked" />
            ) : null}
          </Link>
        </nav>

        <div className={styles.historySectionHeader}>
          <span className={styles.historySectionLabel}>
            <MessageSquare size={12} aria-hidden="true" />
            <span>Chat History</span>
          </span>
          {threads.length > 0 ? (
            <span className={styles.historyCountBadge}>{threads.length}</span>
          ) : null}
        </div>
      </div>

      <div className={styles.toolGroupsScroll}>
        <div className={styles.historyListStack}>
          {threads.length > 0 ? (
            threads.map((thread) => {
              const isTeammateThread = thread.isOwnThread === false;
              const isActive = thread.id === activeThreadId;
              return (
                <Link
                  key={thread.id}
                  href={`/w/${encodeURIComponent(workspaceSlug)}/c/${encodeURIComponent(thread.id)}`}
                  aria-current={isActive ? "page" : undefined}
                  onClick={(e) => {
                    if (isDrawer) onCloseSidebar();
                    if (!isWorkspaceUnlocked) {
                      e.preventDefault();
                      onSelectThread(thread);
                    }
                  }}
                  className={`${styles.historyThreadBtn} ${
                    isActive ? styles.historyThreadBtnActive : ""
                  }`}
                >
                  <span className={styles.historyThreadTitle}>
                    {thread.title}
                  </span>
                  {isTeammateThread && thread.createdByName ? (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                        fontSize: "10.5px",
                        fontWeight: 600,
                        color: "var(--selected-violet-accent, #4361ee)",
                        marginTop: "1px",
                      }}
                    >
                      <Lock size={9} aria-hidden="true" />
                      <span>
                        {thread.createdByName}
                        {thread.createdByRole ? ` (${thread.createdByRole})` : ""} · Read-only
                      </span>
                    </span>
                  ) : null}
                  <span className={styles.historyThreadPreview}>
                    {thread.preview}
                  </span>
                </Link>
              );
            })
          ) : (
            <div className={styles.historyEmptyHint}>
              Your conversations will appear here.
            </div>
          )}
        </div>
      </div>

      {canReadBilling ? (
        <div className={styles.sidebarBottomPinned}>
          <div className={styles.bottomPromoDarkCard}>
            <motion.button
              type="button"
              onClick={onOpenPlanModal}
              whileTap={{ scale: 0.97 }}
              className={styles.upgradeFullBtn}
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>Upgrade Plan</span>
            </motion.button>
            <span className={styles.promoCurrentPlanText}>
              Current plan: <strong>{currentPlanName}</strong>
            </span>
          </div>
        </div>
      ) : null}
    </aside>
  );
}

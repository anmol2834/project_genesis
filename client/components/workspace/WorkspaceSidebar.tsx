"use client";

import * as React from "react";
import Link from "next/link";
import Image from "next/image";
import { AnimatePresence, motion } from "motion/react";
import {
  Bell,
  Calendar,
  FolderKanban,
  Library,
  Lock,
  PanelLeftClose,
  Percent,
  Plug,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import {
  SIDEBAR_WORKFLOWS,
  type ChatThreadSummary,
  type WorkspaceToolItem,
} from "./workspace-data";
import styles from "./WorkspaceDashboard.module.scss";

export type CenterViewMode =
  | "chat"
  | "library"
  | "projects"
  | "schedules"
  | "integrations"
  | "tax";

interface WorkspaceSidebarProps {
  workspaceSlug?: string;
  isWorkspaceUnlocked?: boolean;
  isVerifyingWorkspace?: boolean;
  currentPlanName: string;
  threads: readonly ChatThreadSummary[];
  activeView: CenterViewMode;
  activeToolId: string;
  sidebarTab: "tools" | "history";
  onChangeSidebarTab: (tab: "tools" | "history") => void;
  onSelectView: (view: CenterViewMode) => void;
  onNewChat: () => void;
  onSelectTool: (tool: WorkspaceToolItem) => void;
  onSelectThread: (thread: ChatThreadSummary) => void;
  onOpenPlanModal: () => void;
  onCloseSidebar: () => void;
  isDrawer?: boolean;
  drawerOpen?: boolean;
}

function renderToolIcon(iconKey: WorkspaceToolItem["iconKey"]) {
  switch (iconKey) {
    case "search":
      return <Search size={15} aria-hidden="true" />;
    case "calendar":
      return <Calendar size={15} aria-hidden="true" />;
    case "shield-check":
      return <ShieldCheck size={15} aria-hidden="true" />;
    case "bell":
      return <Bell size={15} aria-hidden="true" />;
    case "percent":
      return <Percent size={15} aria-hidden="true" />;
  }
}

export function WorkspaceSidebar({
  workspaceSlug = "workspace",
  isWorkspaceUnlocked = true,
  isVerifyingWorkspace = false,
  currentPlanName,
  threads,
  activeView,
  activeToolId,
  sidebarTab,
  onChangeSidebarTab,
  onSelectView,
  onNewChat,
  onSelectTool,
  onSelectThread,
  onOpenPlanModal,
  onCloseSidebar,
  isDrawer = false,
  drawerOpen = false,
}: WorkspaceSidebarProps) {
  const layoutScope = isDrawer ? "drawer" : "desktop";
  const showLocked = !isWorkspaceUnlocked && !isVerifyingWorkspace;
  const asideClassName = isDrawer
    ? `${styles.drawerLeft} ${drawerOpen ? styles.drawerLeftOpen : ""}`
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
              ? "Verifying workspace knowledge…"
              : showLocked
                ? "Add Company Info and Products & Services first to start chatting"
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
          >
            <Library size={15} aria-hidden="true" />
            <span>Knowledge &amp; Catalog</span>
          </Link>

          <button
            type="button"
            onClick={() => onSelectView("projects")}
            className={`${styles.navActionRow} ${
              activeView === "projects" ? styles.navActionRowActive : ""
            }`}
            style={showLocked ? { opacity: 0.65 } : undefined}
          >
            <FolderKanban size={15} aria-hidden="true" />
            <span>RFQ &amp; Draft Quotes</span>
            {showLocked ? (
              <Lock size={12} style={{ marginLeft: "auto", opacity: 0.75 }} aria-hidden="true" />
            ) : null}
          </button>

          <Link
            href={`/w/${encodeURIComponent(workspaceSlug)}/integrations`}
            onClick={() => {
              if (isDrawer) onCloseSidebar();
            }}
            className={`${styles.navActionRow} ${
              activeView === "integrations" ? styles.navActionRowActive : ""
            }`}
          >
            <Plug size={15} aria-hidden="true" />
            <span>Integrations</span>
          </Link>
        </nav>

        <div
          className={styles.segmentedPillBar}
          role="tablist"
          aria-label="Sidebar mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sidebarTab === "tools"}
            onClick={() => onChangeSidebarTab("tools")}
            className={`${styles.segmentedTabBtn} ${
              sidebarTab === "tools" ? styles.segmentedTabBtnActive : ""
            }`}
          >
            {sidebarTab === "tools" ? (
              <motion.span
                layoutId={`sidebar-tab-bg-${layoutScope}`}
                className={styles.segmentedTabBg}
                transition={{ type: "spring", stiffness: 420, damping: 32 }}
              />
            ) : null}
            <span>Workflows</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={sidebarTab === "history"}
            onClick={() => onChangeSidebarTab("history")}
            className={`${styles.segmentedTabBtn} ${
              sidebarTab === "history" ? styles.segmentedTabBtnActive : ""
            }`}
          >
            {sidebarTab === "history" ? (
              <motion.span
                layoutId={`sidebar-tab-bg-${layoutScope}`}
                className={styles.segmentedTabBg}
                transition={{ type: "spring", stiffness: 420, damping: 32 }}
              />
            ) : null}
            <span>Chat History</span>
          </button>
        </div>
      </div>

      <div className={styles.toolGroupsScroll}>
        <AnimatePresence mode="wait">
          {sidebarTab === "tools" ? (
            <motion.div
              key="tools-pane"
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 6 }}
              transition={{ duration: 0.18 }}
              style={{ display: "flex", flexDirection: "column", gap: "12px" }}
            >
              <div className={styles.toolGroupBlock}>
                {SIDEBAR_WORKFLOWS.map((tool) => {
                  const isSelected = activeToolId === tool.id;
                  if (tool.id === "schedule-meeting-shipping") {
                    return (
                      <Link
                        key={tool.id}
                        href={`/w/${encodeURIComponent(workspaceSlug)}/schedule`}
                        onClick={() => {
                          if (isDrawer) onCloseSidebar();
                        }}
                        className={`${styles.toolItemBtn} ${
                          isSelected ? styles.toolItemBtnActive : ""
                        }`}
                        style={{ textDecoration: "none" }}
                      >
                        {isSelected ? (
                          <motion.span
                            layoutId={`tool-active-bg-${layoutScope}`}
                            className={styles.toolItemActiveBg}
                            transition={{
                              type: "spring",
                              stiffness: 420,
                              damping: 32,
                            }}
                          />
                        ) : null}
                        {renderToolIcon(tool.iconKey)}
                        <span>{tool.label}</span>
                      </Link>
                    );
                  }
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => onSelectTool(tool)}
                      className={`${styles.toolItemBtn} ${
                        isSelected ? styles.toolItemBtnActive : ""
                      }`}
                    >
                      {isSelected ? (
                        <motion.span
                          layoutId={`tool-active-bg-${layoutScope}`}
                          className={styles.toolItemActiveBg}
                          transition={{
                            type: "spring",
                            stiffness: 420,
                            damping: 32,
                          }}
                        />
                      ) : null}
                      {renderToolIcon(tool.iconKey)}
                      <span>{tool.label}</span>
                    </button>
                  );
                })}
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="history-pane"
              initial={{ opacity: 0, x: 6 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -6 }}
              transition={{ duration: 0.18 }}
              className={styles.historyListStack}
            >
              {threads.map((thread) => (
                <button
                  key={thread.id}
                  type="button"
                  onClick={() => onSelectThread(thread)}
                  className={styles.historyThreadBtn}
                >
                  <span className={styles.historyThreadTitle}>
                    {thread.title}
                  </span>
                  <span className={styles.historyThreadPreview}>
                    {thread.preview}
                  </span>
                </button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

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
    </aside>
  );
}

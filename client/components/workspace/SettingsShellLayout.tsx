"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowLeft,
  BarChart3,
  Building2,
  CreditCard,
  Crown,
  Database,
  Lock,
  Menu,
  PanelLeft,
  Settings,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import styles from "./SettingsCenter.module.scss";

type SettingsNavId =
  | "general"
  | "security"
  | "usage"
  | "billing"
  | "data"
  | "danger";

const SETTINGS_NAV_ITEMS: readonly {
  id: SettingsNavId;
  segment: string;
  label: string;
  icon: React.ComponentType<{ size?: number; "aria-hidden"?: boolean }>;
}[] = [
  { id: "general", segment: "general", label: "General", icon: Building2 },
  {
    id: "security",
    segment: "security",
    label: "Security & Login",
    icon: ShieldCheck,
  },
  { id: "usage", segment: "usage", label: "Usage", icon: BarChart3 },
  {
    id: "billing",
    segment: "billing",
    label: "Billing & Plan",
    icon: CreditCard,
  },
  { id: "data", segment: "data", label: "Data Control", icon: Database },
  {
    id: "danger",
    segment: "delete-account",
    label: "Delete Account",
    icon: Trash2,
  },
];

function resolveActiveNav(pathname: string | null): SettingsNavId {
  if (!pathname) return "general";
  if (pathname.includes("/settings/security")) return "security";
  if (pathname.includes("/settings/usage")) return "usage";
  if (pathname.includes("/settings/billing")) return "billing";
  if (pathname.includes("/settings/data")) return "data";
  if (pathname.includes("/settings/delete-account")) return "danger";
  return "general";
}

export function SettingsShellLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const access = useWorkspaceAccess();
  const isOwner = access.membership.role === "owner";
  const canReadUsage = useCan("usage.read");
  const canReadBilling = useCan("billing.read");

  const {
    baseRoute,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
  } = useWorkspaceShell();

  const settingsBase = `${baseRoute}/settings`;
  const activeNav = resolveActiveNav(pathname);

  return (
    <section className={styles.settingsStage} aria-label="Workspace settings">
      <div className={styles.settingsFrame}>
        {/* Sticky Header + Centralized Nested Route Navigation */}
        <header className={styles.headerShell}>
          <div className={styles.topHeaderBar}>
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
                <Settings size={17} />
              </span>

              <div className={styles.headerTitleGroup}>
                <h1 className={styles.pageTitle}>Workspace Settings</h1>
                <p className={styles.pageSub}>
                  {access.workspace.name} · Manage your organization, security, plan &amp; data
                </p>
              </div>
            </div>

            <div className={styles.headerRightCluster}>
              <span className={styles.roleChipPill}>
                {isOwner ? (
                  <Crown size={12} aria-hidden="true" />
                ) : (
                  <Shield size={12} aria-hidden="true" />
                )}
                <span>{access.membership.role}</span>
              </span>

              <button
                type="button"
                onClick={() => setMobileInspectorOpen(true)}
                aria-label="Open workspace panel"
                className={styles.inspectorTriggerMobile}
              >
                <SlidersHorizontal size={16} aria-hidden="true" />
              </button>
            </div>
          </div>

          <nav
            className={styles.headerNavDock}
            aria-label="Workspace settings sections"
          >
            <div className={styles.navPillsRow}>
              {SETTINGS_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeNav === item.id;
                const isDanger = item.id === "danger";
                const isLocked =
                  (item.id === "usage" && !canReadUsage) ||
                  (item.id === "billing" && !canReadBilling);
                return (
                  <Link
                    key={item.id}
                    href={`${settingsBase}/${item.segment}`}
                    aria-current={active ? "page" : undefined}
                    className={`${styles.navPillBtn} ${
                      isDanger ? styles.navPillDangerBtn : ""
                    } ${
                      active
                        ? isDanger
                          ? styles.navPillDangerActive
                          : styles.navPillBtnActive
                        : ""
                    }`}
                  >
                    <Icon size={14} aria-hidden={true} />
                    <span>{item.label}</span>
                    {isLocked ? (
                      <Lock
                        size={11}
                        aria-label="Locked"
                        className="opacity-70"
                      />
                    ) : null}
                  </Link>
                );
              })}
            </div>
          </nav>
        </header>

        <div className={styles.scrollableBody}>{children}</div>
      </div>
    </section>
  );
}

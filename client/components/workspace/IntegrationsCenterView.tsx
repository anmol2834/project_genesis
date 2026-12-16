"use client";

import * as React from "react";
import {
  ArrowLeftRight,
  Check,
  PanelLeft,
  Plug,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import {
  INITIAL_INTEGRATIONS,
  INTEGRATION_GROUPS,
  type IntegrationBrandKey,
  type IntegrationGroupKey,
  type WorkspaceIntegrationItem,
} from "./workspace-data";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import { WorkspaceRestrictedCard } from "./WorkspaceRestrictedCard";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import styles from "./IntegrationsCenter.module.scss";

function IntegrationBrandLogo({ brand }: { brand: IntegrationBrandKey }) {
  switch (brand) {
    case "hubspot":
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="15" cy="9" r="3.2" stroke="#FF7A59" strokeWidth="2.1" />
          <path d="M15 5.8V3.5M18 9h2.5M12.6 11.4l-3.8 3.8" stroke="#FF7A59" strokeWidth="2.1" strokeLinecap="round" />
          <circle cx="7.2" cy="16.8" r="2.2" fill="#FF7A59" />
          <circle cx="15" cy="16.8" r="1.8" fill="#FF7A59" />
          <path d="M15 12.2v2.8" stroke="#FF7A59" strokeWidth="2.1" strokeLinecap="round" />
        </svg>
      );
    case "mailchimp":
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9.5" fill="#FFE01B" />
          <path d="M8.5 14c1 1.6 2.2 2.2 3.5 2.2s2.5-.6 3.5-2.2" stroke="#1F2937" strokeWidth="1.7" strokeLinecap="round" />
          <circle cx="9.6" cy="10.2" r="1.1" fill="#1F2937" />
          <circle cx="14.4" cy="10.2" r="1.1" fill="#1F2937" />
        </svg>
      );
    case "klaviyo":
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="4" y="6" width="16" height="12" rx="1.5" fill="#111827" />
          <path d="M20 6L15 12l5 6V6z" fill="#F8FAFC" />
        </svg>
      );
    case "slack":
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.5" y="10" width="6.5" height="2.4" rx="1.2" fill="#36C5F0" />
          <rect x="10" y="3.5" width="2.4" height="6.5" rx="1.2" fill="#36C5F0" />
          <rect x="14" y="11.5" width="6.5" height="2.4" rx="1.2" fill="#2EB67D" />
          <rect x="11.5" y="14" width="2.4" height="6.5" rx="1.2" fill="#ECB22E" />
          <rect x="3.5" y="14" width="6.5" height="2.4" rx="1.2" fill="#E01E5A" />
          <rect x="14" y="3.5" width="2.4" height="6.5" rx="1.2" fill="#2EB67D" />
        </svg>
      );
    case "teams":
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.5" y="6.5" width="11.5" height="11.5" rx="2.5" fill="#5B5FC7" />
          <path d="M6.8 10h5M9.3 10v5.5" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="17.8" cy="8.5" r="2.1" fill="#7B83EB" />
          <path d="M15.8 12.2h3.5a1.5 1.5 0 0 1 1.5 1.5v2.6a1.7 1.7 0 0 1-1.7 1.7h-3.3v-5.8z" fill="#7B83EB" />
        </svg>
      );
    case "google-workspace":
      return (
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M21.35 12.23c0-.72-.06-1.42-.18-2.08H12v3.94h5.25a4.48 4.48 0 0 1-1.95 2.94v2.45h3.15c1.85-1.7 2.9-4.2 2.9-7.25z" fill="#4285F4" />
          <path d="M12 21.75c2.63 0 4.84-.87 6.45-2.36l-3.15-2.45c-.87.58-1.99.93-3.3.93-2.54 0-4.69-1.71-5.46-4.01H3.28v2.53A9.74 9.74 0 0 0 12 21.75z" fill="#34A853" />
          <path d="M6.54 13.86a5.85 5.85 0 0 1 0-3.72V7.61H3.28a9.74 9.74 0 0 0 0 8.78l3.26-2.53z" fill="#FBBC05" />
          <path d="M12 6.13c1.43 0 2.71.49 3.72 1.46l2.79-2.79C16.83 3.24 14.62 2.25 12 2.25a9.74 9.74 0 0 0-8.72 5.36l3.26 2.53c.77-2.3 2.92-4.01 5.46-4.01z" fill="#EA4335" />
        </svg>
      );
    case "zoom":
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="2.5" y="4.5" width="19" height="15" rx="4.5" fill="#2D8CFF" />
          <rect x="6" y="9" width="8" height="6" rx="1.4" fill="#FFFFFF" />
          <path d="M14.8 10.7l3.2-1.8v6.2l-3.2-1.8v-2.6z" fill="#FFFFFF" />
        </svg>
      );
    case "notion":
      return (
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M5.5 6.5l11-1 2 1.8v11.2l-11.5.9-1.5-1.5V6.5z" fill="#FFFFFF" stroke="#111827" strokeWidth="1.7" />
          <path d="M9.5 16V9.2l4.2 6.3V9" stroke="#111827" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "trello":
      return (
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="3.5" fill="#0079BF" />
          <rect x="6" y="6.5" width="4.5" height="10.5" rx="1.2" fill="#FFFFFF" />
          <rect x="13.5" y="6.5" width="4.5" height="6.8" rx="1.2" fill="#FFFFFF" />
        </svg>
      );
    default:
      return <Plug size={18} color="#1b4342" aria-hidden="true" />;
  }
}

const integrationsMemoryCache = new Map<
  string,
  readonly WorkspaceIntegrationItem[]
>();
const integrationsListeners = new Set<() => void>();

function subscribeIntegrations(listener: () => void) {
  integrationsListeners.add(listener);
  return () => {
    integrationsListeners.delete(listener);
  };
}

function getIntegrationsSnapshot(
  storageKey: string
): readonly WorkspaceIntegrationItem[] {
  const cached = integrationsMemoryCache.get(storageKey);
  if (cached) return cached;
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as WorkspaceIntegrationItem[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          integrationsMemoryCache.set(storageKey, parsed);
          return parsed;
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  return INITIAL_INTEGRATIONS;
}

function getIntegrationsServerSnapshot(): readonly WorkspaceIntegrationItem[] {
  return INITIAL_INTEGRATIONS;
}

function writeIntegrations(
  storageKey: string,
  updater: (
    prev: readonly WorkspaceIntegrationItem[]
  ) => readonly WorkspaceIntegrationItem[]
) {
  const current = getIntegrationsSnapshot(storageKey);
  const next = updater(current);
  integrationsMemoryCache.set(storageKey, next);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  for (const listener of integrationsListeners) {
    listener();
  }
}

export function IntegrationsCenterView() {
  const {
    workspaceId,
    companyName,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    showToast,
  } = useWorkspaceShell();

  // Per user and workspace, so people sharing a browser never see each other's settings.
  const { user } = useWorkspaceAccess();
  const canManageIntegrations = useCan("integrations.manage");
  const storageKey = `proxipilot.integrations.${user.id}.${workspaceId}`;

  const integrations = React.useSyncExternalStore(
    subscribeIntegrations,
    () => getIntegrationsSnapshot(storageKey),
    getIntegrationsServerSnapshot
  );

  const [filterTab, setFilterTab] = React.useState<
    "all" | "connected" | "disconnected"
  >("all");
  const [searchQuery, setSearchQuery] = React.useState("");

  // Connection configuration dialog
  const [editingItem, setEditingItem] =
    React.useState<WorkspaceIntegrationItem | null>(null);
  const [connWebhookUrl, setConnWebhookUrl] = React.useState("");
  const [connApiKey, setConnApiKey] = React.useState("");

  // Add Integration dialog
  const [addModalOpen, setAddModalOpen] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const [newGroup, setNewGroup] =
    React.useState<IntegrationGroupKey>("sales-marketing");
  const [newDesc, setNewDesc] = React.useState("");
  const [newWebhook, setNewWebhook] = React.useState("");

  const filteredItems = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return integrations.filter((item) => {
      if (filterTab === "connected" && !item.connected) return false;
      if (filterTab === "disconnected" && item.connected) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [filterTab, integrations, searchQuery]);

  const handleToggle = (id: string) => {
    writeIntegrations(storageKey, (prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const nextConnected = !item.connected;
        showToast(
          `${item.name} ${nextConnected ? "connected" : "disconnected"} for ${companyName}`
        );
        return {
          ...item,
          connected: nextConnected,
          detailLabel: nextConnected ? "Connected & syncing" : "Disconnected",
        };
      })
    );
  };

  const handleDelete = (item: WorkspaceIntegrationItem) => {
    writeIntegrations(storageKey, (prev) =>
      prev.filter((x) => x.id !== item.id)
    );
    showToast(`Removed ${item.name} integration`);
  };

  const openConnectionModal = (item: WorkspaceIntegrationItem) => {
    setEditingItem(item);
    setConnWebhookUrl(
      item.webhookUrl ?? `https://api.proxipilot.io/hooks/${item.brandKey}`
    );
    setConnApiKey("pk_live_••••••••••••••••••••••••");
  };

  const handleSaveConnection = (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingItem) return;
    const cleanUrl = connWebhookUrl.trim();
    writeIntegrations(storageKey, (prev) =>
      prev.map((item) =>
        item.id === editingItem.id
          ? {
              ...item,
              connected: true,
              webhookUrl: cleanUrl || item.webhookUrl,
              detailLabel: "Connection verified & active",
            }
          : item
      )
    );
    showToast(`Saved connection settings for ${editingItem.name}`);
    setEditingItem(null);
  };

  const handleCreateIntegration = (event: React.FormEvent) => {
    event.preventDefault();
    const cleanName = newName.trim();
    const cleanDesc = newDesc.trim();
    if (!cleanName || !cleanDesc) {
      showToast("Enter both an integration name and short description");
      return;
    }

    const newItem: WorkspaceIntegrationItem = {
      id: `int-custom-${Date.now()}`,
      name: cleanName,
      groupKey: newGroup,
      brandKey: "custom",
      category:
        newGroup === "sales-marketing"
          ? "Sales & Marketing"
          : "Communication & Collaboration",
      description: cleanDesc,
      connected: true,
      detailLabel: "Custom webhook connected",
      webhookUrl: newWebhook.trim() || undefined,
    };

    writeIntegrations(storageKey, (prev) => [...prev, newItem]);
    setAddModalOpen(false);
    setNewName("");
    setNewDesc("");
    setNewWebhook("");
    showToast(`Added ${cleanName} to ${companyName}`);
  };

  if (!canManageIntegrations) {
    return (
      <main className={styles.integrationsStage}>
        <div className={styles.integrationsFrame}>
          <WorkspaceRestrictedCard
            title="Integrations are locked"
            description="Connecting workspace applications, CRM webhooks, and external messaging channels is restricted to Owners and Admins."
          />
        </div>
      </main>
    );
  }

  return (
    <main className={styles.integrationsStage}>
      <div className={styles.integrationsFrame}>
        {/* Top Toolbar matching reference layout */}
        <header className={styles.topControlsBar}>
          <div className={styles.leftControlsCluster}>
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              className={styles.mobileOnlyBtn}
              aria-label="Open navigation menu"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>

            {sidebarCollapsed ? (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                className={styles.desktopReopenBtn}
                aria-label="Expand workspace sidebar"
                title="Show sidebar"
              >
                <PanelLeft size={16} aria-hidden="true" />
              </button>
            ) : null}

            <div
              className={styles.filterTabGroup}
              role="tablist"
              aria-label="Integration connection filter"
            >
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === "all"}
                onClick={() => setFilterTab("all")}
                className={`${styles.filterTabBtn} ${
                  filterTab === "all" ? styles.filterTabBtnActive : ""
                }`}
              >
                All Application
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === "connected"}
                onClick={() => setFilterTab("connected")}
                className={`${styles.filterTabBtn} ${
                  filterTab === "connected" ? styles.filterTabBtnActive : ""
                }`}
              >
                Connected
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === "disconnected"}
                onClick={() => setFilterTab("disconnected")}
                className={`${styles.filterTabBtn} ${
                  filterTab === "disconnected" ? styles.filterTabBtnActive : ""
                }`}
              >
                Disconnected
              </button>
            </div>
          </div>

          <div className={styles.rightControlsCluster}>
            <div className={styles.searchInputWrap}>
              <Search size={14} className={styles.searchIcon} aria-hidden="true" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Integration"
                aria-label="Search Integration"
                className={styles.searchInput}
              />
            </div>

            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className={styles.addIntegrationBtn}
            >
              <Plus size={14} strokeWidth={2.4} aria-hidden="true" />
              <span>Add Integration</span>
            </button>

            <button
              type="button"
              onClick={() => setMobileInspectorOpen(true)}
              className={styles.mobileOnlyBtn}
              aria-label="Open workspace inspector controls"
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Scrollable Categorized Integrations Grid */}
        <div className={styles.scroller}>
          {filteredItems.length === 0 ? (
            <div className={styles.emptyState}>
              <Plug size={24} aria-hidden="true" />
              <strong>No integrations match your filter</strong>
              <span>Try clearing the search box or switching filter tabs.</span>
            </div>
          ) : (
            INTEGRATION_GROUPS.map((group) => {
              const groupItems = filteredItems.filter(
                (item) => item.groupKey === group.key
              );
              if (groupItems.length === 0) return null;

              return (
                <section
                  key={group.key}
                  className={styles.groupSection}
                  aria-label={group.title}
                >
                  <div className={styles.groupHeader}>
                    <h2 className={styles.groupTitle}>{group.title}</h2>
                    <p className={styles.groupSubtitle}>{group.subtitle}</p>
                  </div>

                  <div className={styles.cardsGrid}>
                    {groupItems.map((item) => (
                      <article key={item.id} className={styles.appCard}>
                        <div className={styles.cardTopRow}>
                          <div className={styles.cardIdentity}>
                            <span className={styles.brandIconTile}>
                              <IntegrationBrandLogo brand={item.brandKey} />
                            </span>

                            <div className={styles.appMeta}>
                              <h3 className={styles.appTitle}>{item.name}</h3>
                              <p className={styles.appDesc}>{item.description}</p>
                            </div>
                          </div>

                          <button
                            type="button"
                            role="switch"
                            aria-checked={item.connected}
                            aria-label={`Toggle ${item.name}`}
                            onClick={() => handleToggle(item.id)}
                            className={`${styles.toggleSwitch} ${
                              item.connected ? styles.toggleSwitchOn : ""
                            }`}
                          >
                            <span
                              className={`${styles.toggleKnob} ${
                                item.connected ? styles.toggleKnobOn : ""
                              }`}
                            />
                          </button>
                        </div>

                        <div className={styles.cardActionsRow}>
                          <button
                            type="button"
                            onClick={() => openConnectionModal(item)}
                            className={styles.connectionBtn}
                          >
                            <ArrowLeftRight size={13} aria-hidden="true" />
                            <span>Connection</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDelete(item)}
                            aria-label={`Remove ${item.name}`}
                            className={styles.deleteBtn}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              );
            })
          )}
        </div>
      </div>

      {/* Configure Connection Modal (with Backdrop) */}
      <Dialog
        open={Boolean(editingItem)}
        onOpenChange={(isOpen) => {
          if (!isOpen) setEditingItem(null);
        }}
      >
        <DialogContent className="p-5">
          {editingItem ? (
            <form onSubmit={handleSaveConnection} className="flex flex-col gap-4">
              <DialogHeader className="pr-8">
                <div className="flex items-center gap-2.5">
                  <span className={styles.brandIconTile}>
                    <IntegrationBrandLogo brand={editingItem.brandKey} />
                  </span>
                  <div>
                    <DialogTitle>{editingItem.name} Connection</DialogTitle>
                    <DialogDescription>
                      Configure API endpoint and credentials for {companyName}.
                    </DialogDescription>
                  </div>
                </div>
              </DialogHeader>

              <div className="flex flex-col gap-3">
                <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>API / Webhook URL</span>
                  <input
                    type="url"
                    required
                    value={connWebhookUrl}
                    onChange={(e) => setConnWebhookUrl(e.target.value)}
                    className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.8rem] text-foreground outline-none focus:border-indigo-500"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Access Token / API Key</span>
                  <input
                    type="text"
                    value={connApiKey}
                    onChange={(e) => setConnApiKey(e.target.value)}
                    className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.8rem] text-foreground outline-none focus:border-indigo-500"
                  />
                </label>
              </div>

              <DialogFooter className="border-t border-border pt-3">
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  className="h-8 cursor-pointer rounded-lg border border-border bg-card px-3 text-[0.75rem] font-semibold text-foreground"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={styles.addIntegrationBtn}
                >
                  <Check size={14} aria-hidden="true" />
                  <span>Save Connection</span>
                </button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Add Integration Modal (with Backdrop) */}
      <Dialog open={addModalOpen} onOpenChange={setAddModalOpen}>
        <DialogContent className="p-5">
          <form onSubmit={handleCreateIntegration} className="flex flex-col gap-4">
            <DialogHeader className="pr-8">
              <DialogTitle>Add Custom Integration</DialogTitle>
              <DialogDescription>
                Connect any CRM, messaging, ERP, or webhook service to {companyName}.
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                <span>Application Name *</span>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Zoho CRM, WhatsApp Cloud API, Tally"
                  className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.8rem] text-foreground outline-none focus:border-indigo-500"
                />
              </label>

              <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                <span>Category *</span>
                <Select
                  value={newGroup}
                  onValueChange={(next) =>
                    setNewGroup(next as IntegrationGroupKey)
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INTEGRATION_GROUPS.map((g) => (
                      <SelectItem key={g.key} value={g.key}>
                        {g.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                <span>Description *</span>
                <input
                  type="text"
                  required
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Short description of what this integration syncs..."
                  className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.8rem] text-foreground outline-none focus:border-indigo-500"
                />
              </label>

              <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                <span>Webhook / Endpoint URL (Optional)</span>
                <input
                  type="url"
                  value={newWebhook}
                  onChange={(e) => setNewWebhook(e.target.value)}
                  placeholder="https://api.example.com/webhook"
                  className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.8rem] text-foreground outline-none focus:border-indigo-500"
                />
              </label>
            </div>

            <DialogFooter className="border-t border-border pt-3">
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="h-8 cursor-pointer rounded-lg border border-border bg-card px-3 text-[0.75rem] font-semibold text-foreground"
              >
                Cancel
              </button>
              <button type="submit" className={styles.addIntegrationBtn}>
                <Plus size={14} aria-hidden="true" />
                <span>Add Integration</span>
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  );
}

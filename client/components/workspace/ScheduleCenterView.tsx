"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertCircle,
  Bell,
  BellOff,
  Briefcase,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  ExternalLink,
  FileText,
  Globe,
  Import,
  MapPin,
  MonitorPlay,
  MoreHorizontal,
  Package,
  PackageCheck,
  PanelLeft,
  PhoneCall,
  Plus,
  RefreshCw,
  Repeat,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Truck,
  Users,
  Video,
  X,
} from "lucide-react";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import {
  useScheduleMutations,
  useSchedulePreferences,
  useScheduleRange,
} from "@/lib/schedules/hooks";
import type {
  CreateSchedulePayload,
  ScheduleEventKind,
  ScheduleMutationScope,
  ScheduleOccurrenceView,
  SchedulePrivacy,
  ScheduleProposalView,
} from "@/lib/schedules/api";
import {
  markLegacyImportHandled,
  scanBrowserLegacySchedules,
  type DetectedLegacySchedule,
} from "@/lib/schedules/legacy-import";
import { describeApiError } from "@/lib/api/errors";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import styles from "./ScheduleCenter.module.scss";

export type ScheduleCategoryKey =
  | "sales-rfq"
  | "shipping-dispatch"
  | "client-meeting"
  | "product-ops"
  | "approval-gate"
  | "custom";

export type SchedulePlatformKey =
  | "meet"
  | "zoom"
  | "teams"
  | "phone"
  | "in-person"
  | "dispatch"
  | "warehouse"
  | "rfq-review"
  | "audit"
  | "reminder";

export type LiveEventStatus = "past" | "ongoing" | "upcoming" | "completed";

export interface ScheduleCalendarEvent {
  id: string; // entryId:occurrenceKey
  entryId: string;
  occurrenceKey: string;
  version: number;
  title: string;
  kind: ScheduleEventKind;
  visibility: SchedulePrivacy;
  categoryKey: ScheduleCategoryKey;
  categoryLabel: string;
  platform: SchedulePlatformKey;
  dateKey: string; // YYYY-MM-DD
  localStartTime: string | null; // HH:mm
  startHour: number; // 0..23
  startMinute: number; // 0..59
  durationMinutes: number;
  allDay: boolean;
  timezone: string;
  timeRangeLabel: string;
  reminderSet: boolean;
  reminderOffsetMinutes: number | null;
  status: string;
  isRecurring: boolean;
  recurrenceRule: string | null;
  location: string | null;
  meetingLink: string | null;
  notes: string;
  canEdit: boolean;
  sourceType: string;
  sourceLocator: string | null;
}

const ROW_HEIGHT_PX = 152;
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const HOURS_BOTTOM_UP = Array.from({ length: 24 }, (_, idx) => 23 - idx);

const COMMON_TIMEZONES = [
  "Asia/Kolkata",
  "Asia/Dubai",
  "Asia/Singapore",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Australia/Sydney",
  "UTC",
] as const;

const REMINDER_OPTIONS = [
  { value: "off", label: "No reminder" },
  { value: "0", label: "At event time" },
  { value: "5", label: "5 minutes before" },
  { value: "10", label: "10 minutes before" },
  { value: "15", label: "15 minutes before" },
  { value: "30", label: "30 minutes before" },
  { value: "60", label: "1 hour before" },
  { value: "1440", label: "1 day before" },
] as const;

const RECURRENCE_PRESETS = [
  { value: "none", label: "Does not repeat" },
  { value: "FREQ=DAILY;INTERVAL=1", label: "Daily" },
  { value: "FREQ=WEEKLY;INTERVAL=1", label: "Weekly" },
  { value: "FREQ=MONTHLY;INTERVAL=1", label: "Monthly" },
  { value: "FREQ=YEARLY;INTERVAL=1", label: "Yearly" },
] as const;

const DURATION_OPTIONS = [
  { value: "15", label: "15 min" },
  { value: "30", label: "30 min" },
  { value: "45", label: "45 min" },
  { value: "60", label: "1 hour" },
  { value: "90", label: "1.5 hours" },
  { value: "120", label: "2 hours" },
] as const;

function formatHourLabel(hour: number): string {
  if (hour === 0) return "12 AM";
  if (hour < 12) return `${hour} AM`;
  if (hour === 12) return "12 PM";
  return `${hour - 12} PM`;
}

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function fromDateKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function addDays(date: Date, delta: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta);
}

function formatReadableDate(date: Date): string {
  return `${SHORT_MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

function formatLiveClock(d: Date): string {
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  const s = String(d.getSeconds()).padStart(2, "0");
  const period = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${m}:${s} ${period}`;
}

function formatSlotRange(
  startHour: number,
  startMinute: number,
  durationMin: number,
  allDay: boolean
): string {
  if (allDay) return "All day";
  const fmt = (total: number) => {
    const wrapped = ((total % 1440) + 1440) % 1440;
    const hr24 = Math.floor(wrapped / 60);
    const min = String(wrapped % 60).padStart(2, "0");
    const period = hr24 >= 12 ? "PM" : "AM";
    const hr12 = hr24 % 12 || 12;
    return `${hr12}:${min} ${period}`;
  };
  const startTotal = startHour * 60 + startMinute;
  if (durationMin <= 0) return fmt(startTotal);
  return `${fmt(startTotal)} – ${fmt(startTotal + durationMin)}`;
}

function isSafeHttpsUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

const STANDARD_CATEGORY_KEYS = new Set<ScheduleCategoryKey>([
  "sales-rfq",
  "shipping-dispatch",
  "client-meeting",
  "product-ops",
  "approval-gate",
]);

const CATEGORY_STYLES: Record<
  ScheduleCategoryKey,
  { bg: string; fg: string; label: string }
> = {
  "sales-rfq": {
    bg: "rgba(168, 85, 247, 0.14)",
    fg: "#9333ea",
    label: "Sales & RFQs",
  },
  "client-meeting": {
    bg: "rgba(14, 165, 233, 0.14)",
    fg: "#0284c7",
    label: "Client Calls",
  },
  "shipping-dispatch": {
    bg: "rgba(16, 185, 129, 0.14)",
    fg: "#059669",
    label: "Shipping",
  },
  "product-ops": {
    bg: "rgba(99, 102, 241, 0.14)",
    fg: "#4f46e5",
    label: "Catalog",
  },
  "approval-gate": {
    bg: "rgba(245, 158, 11, 0.16)",
    fg: "#d97706",
    label: "Approvals",
  },
  custom: {
    bg: "rgba(100, 116, 139, 0.14)",
    fg: "#475569",
    label: "Custom",
  },
};

function CategoryIcon({
  categoryKey,
  size = 10,
}: {
  categoryKey: ScheduleCategoryKey;
  size?: number;
}) {
  if (categoryKey === "sales-rfq") {
    return <Briefcase size={size} aria-hidden="true" />;
  }
  if (categoryKey === "client-meeting") {
    return <PhoneCall size={size} aria-hidden="true" />;
  }
  if (categoryKey === "shipping-dispatch") {
    return <Truck size={size} aria-hidden="true" />;
  }
  if (categoryKey === "product-ops") {
    return <Package size={size} aria-hidden="true" />;
  }
  if (categoryKey === "approval-gate") {
    return <ShieldCheck size={size} aria-hidden="true" />;
  }
  return <Calendar size={size} aria-hidden="true" />;
}

const PLATFORM_CONFIG: Record<
  SchedulePlatformKey,
  { label: string; bg: string; fg: string }
> = {
  meet: {
    label: "Google Meet",
    bg: "rgba(22, 163, 74, 0.12)",
    fg: "#16a34a",
  },
  zoom: {
    label: "Zoom Video",
    bg: "rgba(45, 140, 255, 0.14)",
    fg: "#2d8cff",
  },
  teams: {
    label: "Microsoft Teams",
    bg: "rgba(91, 95, 199, 0.16)",
    fg: "#5b5fc7",
  },
  phone: {
    label: "Phone Call",
    bg: "rgba(14, 165, 233, 0.14)",
    fg: "#0284c7",
  },
  "in-person": {
    label: "In-Person / Site Visit",
    bg: "rgba(244, 63, 94, 0.13)",
    fg: "#e11d48",
  },
  dispatch: {
    label: "Shipping Dispatch",
    bg: "rgba(16, 185, 129, 0.14)",
    fg: "#059669",
  },
  warehouse: {
    label: "Warehouse / Bay Loading",
    bg: "rgba(20, 184, 166, 0.14)",
    fg: "#0d9488",
  },
  "rfq-review": {
    label: "RFQ & Quote Review",
    bg: "rgba(168, 85, 247, 0.14)",
    fg: "#9333ea",
  },
  audit: {
    label: "Compliance & Audit",
    bg: "rgba(245, 158, 11, 0.16)",
    fg: "#d97706",
  },
  reminder: {
    label: "Follow-up & Alert",
    bg: "rgba(249, 115, 22, 0.14)",
    fg: "#ea580c",
  },
};

function PlatformIcon({
  platform,
  size = 11,
}: {
  platform: SchedulePlatformKey;
  size?: number;
}) {
  switch (platform) {
    case "meet":
      return <Video size={size} aria-hidden="true" />;
    case "zoom":
      return <MonitorPlay size={size} aria-hidden="true" />;
    case "teams":
      return <Users size={size} aria-hidden="true" />;
    case "phone":
      return <PhoneCall size={size} aria-hidden="true" />;
    case "in-person":
      return <MapPin size={size} aria-hidden="true" />;
    case "dispatch":
      return <Truck size={size} aria-hidden="true" />;
    case "warehouse":
      return <PackageCheck size={size} aria-hidden="true" />;
    case "rfq-review":
      return <FileText size={size} aria-hidden="true" />;
    case "audit":
      return <ShieldCheck size={size} aria-hidden="true" />;
    case "reminder":
      return <Bell size={size} aria-hidden="true" />;
  }
}

function PlatformBadge({ platform }: { platform: SchedulePlatformKey }) {
  const cfg = PLATFORM_CONFIG[platform] ?? PLATFORM_CONFIG.meet;
  return (
    <span
      className={styles.platformIconBadge}
      style={{ background: cfg.bg, color: cfg.fg }}
      title={cfg.label}
    >
      <PlatformIcon platform={platform} size={11} />
    </span>
  );
}

function mapOccurrenceToCalendarEvent(
  occ: ScheduleOccurrenceView
): ScheduleCalendarEvent {
  const normalizedCat: ScheduleCategoryKey = STANDARD_CATEGORY_KEYS.has(
    occ.categoryKey as ScheduleCategoryKey
  )
    ? (occ.categoryKey as ScheduleCategoryKey)
    : "custom";
  const normalizedPlatform: SchedulePlatformKey =
    occ.platformKey in PLATFORM_CONFIG
      ? (occ.platformKey as SchedulePlatformKey)
      : occ.eventKind === "reminder"
        ? "reminder"
        : occ.eventKind === "dispatch"
          ? "dispatch"
          : "meet";

  let startHour = 9;
  let startMinute = 0;
  if (!occ.allDay && occ.localStartTime) {
    const [hStr, mStr] = occ.localStartTime.split(":");
    startHour = Math.min(23, Math.max(0, Number(hStr) || 0));
    startMinute = Math.min(59, Math.max(0, Number(mStr) || 0));
  }

  const durationMinutes = occ.durationMinutes ?? 0;
  const primaryRuleOffset = occ.reminderRules?.[0]?.offsetMinutes ?? null;

  return {
    id: `${occ.entryId}:${occ.occurrenceKey}`,
    entryId: occ.entryId,
    occurrenceKey: occ.occurrenceKey,
    version: occ.version,
    title: occ.title,
    kind: occ.eventKind,
    visibility: occ.privacy,
    categoryKey: normalizedCat,
    categoryLabel:
      occ.categoryLabel?.trim() || CATEGORY_STYLES[normalizedCat].label,
    platform: normalizedPlatform,
    dateKey: occ.localStartDate,
    localStartTime: occ.localStartTime,
    startHour,
    startMinute,
    durationMinutes,
    allDay: occ.allDay,
    timezone: occ.timezone,
    timeRangeLabel: formatSlotRange(
      startHour,
      startMinute,
      durationMinutes,
      occ.allDay
    ),
    reminderSet: occ.reminderEnabled,
    reminderOffsetMinutes: primaryRuleOffset,
    status: occ.status,
    isRecurring: occ.isRecurring,
    recurrenceRule: occ.rrule,
    location: occ.location,
    meetingLink: occ.meetingLink,
    notes: occ.notes ?? "",
    canEdit: occ.canEdit,
    sourceType: occ.origin,
    sourceLocator: occ.sourceLocator,
  };
}

function getEventLiveStatus(
  ev: ScheduleCalendarEvent,
  nowDateKey: string,
  nowMinutes: number
): LiveEventStatus {
  if (ev.status === "completed") return "completed";
  if (ev.dateKey < nowDateKey) return "past";
  if (ev.dateKey > nowDateKey) return "upcoming";
  if (ev.allDay) return "ongoing";
  const evStart = ev.startHour * 60 + ev.startMinute;
  const evEnd = evStart + Math.max(1, ev.durationMinutes);
  if (nowMinutes >= evEnd) return "past";
  if (nowMinutes >= evStart && nowMinutes < evEnd) return "ongoing";
  return "upcoming";
}

/** Isolated 1-second clock pill so per-second ticks never re-render the calendar grid. */
const LiveClockPill = React.memo(function LiveClockPill({
  onClick,
}: {
  onClick: () => void;
}) {
  const [clockText, setClockText] = React.useState<string>(() =>
    typeof window === "undefined" ? "--:--:--" : formatLiveClock(new Date())
  );

  React.useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      setClockText(formatLiveClock(new Date()));
    });
    const id = window.setInterval(() => {
      setClockText(formatLiveClock(new Date()));
    }, 1000);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearInterval(id);
    };
  }, []);

  return (
    <button
      type="button"
      onClick={onClick}
      className={styles.liveJumpBtn}
      title="Center on live running timeline"
    >
      <span className={styles.livePulseDot} aria-hidden="true" />
      <span>Live · {clockText}</span>
    </button>
  );
});

/** Isolated 1-second horizontal timeline indicator inside the 24h grid. */
const LiveTimeLine = React.memo(function LiveTimeLine() {
  const [state, setState] = React.useState<{ pct: number; label: string }>(
    () => {
      if (typeof window === "undefined") {
        return { pct: 50, label: "12:00:00 PM" };
      }
      const d = new Date();
      const secs = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
      return {
        pct: Math.min(100, Math.max(0, (secs / 86400) * 100)),
        label: formatLiveClock(d),
      };
    }
  );

  React.useEffect(() => {
    const tick = () => {
      const d = new Date();
      const secs = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
      setState({
        pct: Math.min(100, Math.max(0, (secs / 86400) * 100)),
        label: formatLiveClock(d),
      });
    };
    const raf = window.requestAnimationFrame(tick);
    const id = window.setInterval(tick, 1000);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearInterval(id);
    };
  }, []);

  return (
    <div
      className={styles.currentTimeLine}
      style={{ bottom: `${state.pct}%` }}
      aria-hidden="true"
    >
      <span className={styles.currentTimePill}>{state.label}</span>
      <span className={styles.currentTimeRule} />
    </div>
  );
});

interface FormDraftState {
  editingEvent: ScheduleCalendarEvent | null;
  editScope: ScheduleMutationScope;
  title: string;
  kind: ScheduleEventKind;
  visibility: SchedulePrivacy;
  categoryKey: ScheduleCategoryKey;
  customCategoryLabel: string;
  platform: SchedulePlatformKey;
  dateKey: string;
  startTime: string; // HH:mm
  durationMinutes: string;
  allDay: boolean;
  timezone: string;
  reminderOption: string;
  recurrenceRule: string;
  location: string;
  meetingLink: string;
  notes: string;
}

export function ScheduleCenterView() {
  const searchParams = useSearchParams();
  const {
    workspaceId,
    companyName,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    pendingScheduleProposals,
    showToast,
  } = useWorkspaceShell();
  const { user } = useWorkspaceAccess();
  const canManageShared = useCan("schedules.manage_shared");

  const browserTz = React.useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata";
    } catch {
      return "Asia/Kolkata";
    }
  }, []);

  const preferencesQuery = useSchedulePreferences(user.id, workspaceId, true);
  const effectiveTimezone = preferencesQuery.data?.defaultTimezone || browserTz;
  const mutations = useScheduleMutations(user.id, workspaceId);

  // Minute-precision clock for live event statuses & midnight rollover (zero 1s grid re-renders!)
  const [minuteClock, setMinuteClock] = React.useState<{
    dateKey: string;
    hour: number;
    totalMinutes: number;
    year: number;
  }>(() => {
    const d = new Date();
    return {
      dateKey: toDateKey(d),
      hour: d.getHours(),
      totalMinutes: d.getHours() * 60 + d.getMinutes(),
      year: d.getFullYear(),
    };
  });
  const lastTrackedDayKeyRef = React.useRef<string>(minuteClock.dateKey);

  // View anchor date (initializes from ?date= deep-link if valid)
  const [anchorDate, setAnchorDate] = React.useState<Date>(() => {
    const paramDate = searchParams?.get("date");
    if (paramDate && /^\d{4}-\d{2}-\d{2}$/.test(paramDate)) {
      return fromDateKey(paramDate);
    }
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  });
  const [pickerYear, setPickerYear] = React.useState<number>(() =>
    anchorDate.getFullYear()
  );
  const [pickerMonth, setPickerMonth] = React.useState<number>(() =>
    anchorDate.getMonth()
  );

  const [viewMode, setViewMode] = React.useState<"day" | "week" | "month">(
    "week"
  );
  const [categoryFilter, setCategoryFilter] = React.useState<
    "all" | ScheduleCategoryKey
  >("all");
  const [filterOpen, setFilterOpen] = React.useState(false);
  const [datePickerOpen, setDatePickerOpen] = React.useState(false);
  const [proposalsOpen, setProposalsOpen] = React.useState(false);
  const [activeSlotModal, setActiveSlotModal] = React.useState<{
    dateKey: string;
    hour: number;
  } | null>(null);

  // Compute query range covering the active view (week/day/month) with buffer
  const queryWindow = React.useMemo(() => {
    if (viewMode === "month") {
      const first = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1);
      const last = new Date(anchorDate.getFullYear(), anchorDate.getMonth() + 1, 0);
      return {
        from: toDateKey(addDays(first, -2)),
        to: toDateKey(addDays(last, 2)),
      };
    }
    return {
      from: toDateKey(addDays(anchorDate, -7)),
      to: toDateKey(addDays(anchorDate, 7)),
    };
  }, [anchorDate, viewMode]);

  const rangeQuery = useScheduleRange(
    user.id,
    workspaceId,
    { from: queryWindow.from, to: queryWindow.to },
    true
  );

  const events = React.useMemo<ScheduleCalendarEvent[]>(() => {
    const raw = rangeQuery.data?.items ?? [];
    return raw.map(mapOccurrenceToCalendarEvent);
  }, [rangeQuery.data?.items]);

  // Dynamic picker years: currentYear - 2 .. currentYear + 5
  const pickerYears = React.useMemo(() => {
    const base = minuteClock.year;
    return Array.from({ length: 8 }, (_, i) => base - 2 + i);
  }, [minuteClock.year]);

  // One-time Legacy Local Import Preview (only when genuine non-seed custom entries exist)
  const [legacyScan, setLegacyScan] = React.useState<DetectedLegacySchedule | null>(
    null
  );
  React.useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      const detected = scanBrowserLegacySchedules(user.id, workspaceId);
      setLegacyScan(detected.importable.length > 0 ? detected : null);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [user.id, workspaceId]);

  const handleImportLegacy = async () => {
    if (!legacyScan || legacyScan.importable.length === 0) return;
    try {
      const res = await mutations.commitLegacyImport.mutateAsync({
        timezone: effectiveTimezone,
        items: legacyScan.importable,
      });
      markLegacyImportHandled(user.id, workspaceId);
      setLegacyScan(null);
      showToast(
        `Imported ${res.importedCount} schedule item${res.importedCount === 1 ? "" : "s"}` +
          (res.quarantined.length > 0
            ? ` (${res.quarantined.length} skipped — incomplete date/time)`
            : "")
      );
    } catch (err) {
      showToast(describeApiError(err, "Could not import local schedules"));
    }
  };

  const handleDismissLegacy = () => {
    markLegacyImportHandled(user.id, workspaceId);
    setLegacyScan(null);
  };

  // Create / Edit modal state
  const [formOpen, setFormOpen] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [conflictOffer, setConflictOffer] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<FormDraftState>({
    editingEvent: null,
    editScope: "single",
    title: "",
    kind: "meeting",
    visibility: "private",
    categoryKey: "client-meeting",
    customCategoryLabel: "",
    platform: "meet",
    dateKey: minuteClock.dateKey,
    startTime: "11:00",
    durationMinutes: "30",
    allDay: false,
    timezone: effectiveTimezone,
    reminderOption: "15",
    recurrenceRule: "none",
    location: "",
    meetingLink: "",
    notes: "",
  });

  // Summary / Details modal & Recurring Delete confirmation modal
  const [summaryEvent, setSummaryEvent] =
    React.useState<ScheduleCalendarEvent | null>(null);
  const [deleteTarget, setDeleteTarget] =
    React.useState<ScheduleCalendarEvent | null>(null);
  const [deleteScope, setDeleteScope] = React.useState<ScheduleMutationScope>("single");
  const [openMenuId, setOpenMenuId] = React.useState<string | null>(null);

  const scrollerRef = React.useRef<HTMLDivElement | null>(null);
  const didAutoScrollRef = React.useRef(false);
  const handledDeepLinkRef = React.useRef<string | null>(null);

  const scrollToHour = React.useCallback(
    (hour: number, minute: number, smooth: boolean) => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      const totalSeconds = hour * 3600 + minute * 60;
      const totalGridHeight = 24 * ROW_HEIGHT_PX;
      const yFromBottom = (totalSeconds / 86400) * totalGridHeight;
      const yFromTop = totalGridHeight - yFromBottom;
      const targetTop = Math.max(0, yFromTop - scroller.clientHeight * 0.55);
      scroller.scrollTo({
        top: targetTop,
        behavior: smooth ? "smooth" : "instant",
      });
    },
    []
  );

  // Minute-level status ticker & midnight date rollover (never ticks 60x/min!)
  React.useEffect(() => {
    const syncNow = () => {
      const now = new Date();
      const todayKey = toDateKey(now);
      setMinuteClock({
        dateKey: todayKey,
        hour: now.getHours(),
        totalMinutes: now.getHours() * 60 + now.getMinutes(),
        year: now.getFullYear(),
      });
      if (!didAutoScrollRef.current) {
        didAutoScrollRef.current = true;
        window.requestAnimationFrame(() =>
          scrollToHour(now.getHours(), now.getMinutes(), false)
        );
      }
      if (todayKey !== lastTrackedDayKeyRef.current) {
        const prevKey = lastTrackedDayKeyRef.current;
        lastTrackedDayKeyRef.current = todayKey;
        setAnchorDate((curr) =>
          toDateKey(curr) === prevKey
            ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
            : curr
        );
      }
    };

    const raf = window.requestAnimationFrame(syncNow);
    const interval = window.setInterval(syncNow, 30_000);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearInterval(interval);
    };
  }, [scrollToHour]);

  // Handle URL deep-links (?date=YYYY-MM-DD&eventId=...&occurrenceKey=...)
  const deepDate = searchParams?.get("date") ?? null;
  const deepEventId = searchParams?.get("eventId") ?? null;
  const deepOccurrenceKey = searchParams?.get("occurrenceKey") ?? null;

  React.useEffect(() => {
    const linkSig = `${deepDate ?? ""}|${deepEventId ?? ""}|${deepOccurrenceKey ?? ""}`;
    if (!deepDate && !deepEventId) return;
    if (handledDeepLinkRef.current === linkSig) return;

    const raf = window.requestAnimationFrame(() => {
      if (deepDate && /^\d{4}-\d{2}-\d{2}$/.test(deepDate)) {
        const target = fromDateKey(deepDate);
        setAnchorDate(target);
        setPickerYear(target.getFullYear());
        setPickerMonth(target.getMonth());
      }

      if (deepEventId && events.length > 0) {
        const match =
          events.find(
            (ev) =>
              ev.entryId === deepEventId &&
              (!deepOccurrenceKey || ev.occurrenceKey === deepOccurrenceKey)
          ) ?? events.find((ev) => ev.entryId === deepEventId);
        if (match) {
          handledDeepLinkRef.current = linkSig;
          setSummaryEvent(match);
          window.requestAnimationFrame(() =>
            scrollToHour(match.startHour, match.startMinute, true)
          );
        }
      } else if (!deepEventId && deepDate) {
        handledDeepLinkRef.current = linkSig;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [deepDate, deepEventId, deepOccurrenceKey, events, scrollToHour]);

  const realTodayKey = minuteClock.dateKey;
  const focusedDateKey = toDateKey(anchorDate);

  const visibleWeekColumns = React.useMemo(() => {
    return [-3, -2, -1, 0, 1].map((offset) => {
      const d = addDays(anchorDate, offset);
      const key = toDateKey(d);
      return {
        date: d,
        dateKey: key,
        shortLabel: `${WEEKDAYS_SHORT[d.getDay()]} ${d.getDate()}`,
        readableDate: formatReadableDate(d),
        isToday: key === realTodayKey,
        isPastDay: key < realTodayKey,
        isFocused: key === focusedDateKey,
      };
    });
  }, [anchorDate, focusedDateKey, realTodayKey]);

  const weekNumber = Math.max(1, Math.ceil(anchorDate.getDate() / 7));

  const filteredEvents = React.useMemo(() => {
    if (categoryFilter === "all") return events;
    return events.filter((ev) => ev.categoryKey === categoryFilter);
  }, [categoryFilter, events]);

  const openQuickCreateAt = (dateKey: string, hour: number) => {
    setFormError(null);
    setConflictOffer(null);
    setForm({
      editingEvent: null,
      editScope: "single",
      title: "",
      kind: "meeting",
      visibility: "private",
      categoryKey: "client-meeting",
      customCategoryLabel: "",
      platform: "meet",
      dateKey,
      startTime: `${String(hour).padStart(2, "0")}:00`,
      durationMinutes: "30",
      allDay: false,
      timezone: effectiveTimezone,
      reminderOption: String(preferencesQuery.data?.defaultReminderOffsetMinutes ?? 15),
      recurrenceRule: "none",
      location: "",
      meetingLink: "",
      notes: "",
    });
    setFormOpen(true);
  };

  const openEditForEvent = (ev: ScheduleCalendarEvent) => {
    setFormError(null);
    setConflictOffer(null);
    setSummaryEvent(null);
    setForm({
      editingEvent: ev,
      editScope: ev.isRecurring ? "single" : "series",
      title: ev.title,
      kind: ev.kind,
      visibility: ev.visibility,
      categoryKey: ev.categoryKey,
      customCategoryLabel: ev.categoryKey === "custom" ? ev.categoryLabel : "",
      platform: ev.platform,
      dateKey: ev.dateKey,
      startTime:
        ev.localStartTime ??
        `${String(ev.startHour).padStart(2, "0")}:${String(ev.startMinute).padStart(2, "0")}`,
      durationMinutes: String(ev.durationMinutes || 30),
      allDay: ev.allDay,
      timezone: ev.timezone || effectiveTimezone,
      reminderOption:
        ev.reminderSet && ev.reminderOffsetMinutes != null
          ? String(ev.reminderOffsetMinutes)
          : ev.reminderSet
            ? "15"
            : "off",
      recurrenceRule: ev.recurrenceRule ?? "none",
      location: ev.location ?? "",
      meetingLink: ev.meetingLink ?? "",
      notes: ev.notes ?? "",
    });
    setFormOpen(true);
  };

  const handleJumpToToday = () => {
    const today = new Date();
    const todayDate = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate()
    );
    setAnchorDate(todayDate);
    setPickerYear(todayDate.getFullYear());
    setPickerMonth(todayDate.getMonth());
    setViewMode("week");
    setDatePickerOpen(false);
    scrollToHour(today.getHours(), today.getMinutes(), true);
    showToast(`Jumped to Today (${formatReadableDate(todayDate)})`);
  };

  const handleShiftMonth = (delta: number) => {
    const next = new Date(pickerYear, pickerMonth + delta, 1);
    setPickerYear(next.getFullYear());
    setPickerMonth(next.getMonth());
  };

  const handleSelectPickerDate = (dateObj: Date) => {
    setAnchorDate(dateObj);
    setPickerYear(dateObj.getFullYear());
    setPickerMonth(dateObj.getMonth());
    setDatePickerOpen(false);
    showToast(`Viewing ${formatReadableDate(dateObj)}`);
  };

  const submitForm = async (allowConflictOverlap: boolean) => {
    setFormError(null);
    const cleanTitle = form.title.trim();
    if (!cleanTitle) {
      setFormError("Enter a title for this schedule entry.");
      return;
    }

    const reminderEnabled = form.reminderOption !== "off";
    const reminderOffsetMinutes = reminderEnabled
      ? Number(form.reminderOption)
      : null;
    const isPointReminder = form.kind === "reminder";
    const durationNum = form.allDay
      ? 0
      : isPointReminder
        ? 0
        : Math.max(5, Number(form.durationMinutes) || 30);
    const resolvedCategoryLabel =
      form.categoryKey === "custom"
        ? form.customCategoryLabel.trim() || "Custom"
        : CATEGORY_STYLES[form.categoryKey].label;
    const cleanMeetingLink = form.meetingLink.trim();
    if (cleanMeetingLink && !isSafeHttpsUrl(cleanMeetingLink)) {
      setFormError("Meeting link must start with https:// or http://");
      return;
    }

    const reminderRules =
      reminderEnabled && reminderOffsetMinutes != null
        ? [
            {
              ruleKey: "primary",
              channel: "in_app" as const,
              offsetMinutes: reminderOffsetMinutes,
            },
          ]
        : [];

    try {
      if (form.editingEvent) {
        const ev = form.editingEvent;
        await mutations.patch.mutateAsync({
          entryId: ev.entryId,
          payload: {
            scope: ev.isRecurring ? form.editScope : "series",
            occurrenceKey: ev.occurrenceKey,
            expectedVersion: ev.version,
            title: cleanTitle,
            eventKind: form.kind,
            categoryKey: form.categoryKey,
            categoryLabel: resolvedCategoryLabel,
            platformKey: form.platform,
            localStartDate: form.dateKey,
            localStartTime: form.allDay ? null : form.startTime,
            durationMinutes: durationNum,
            allDay: form.allDay,
            timezone: form.timezone,
            reminderEnabled,
            reminderRules,
            rrule:
              form.recurrenceRule === "none" ? null : form.recurrenceRule,
            location: form.location.trim() || null,
            meetingLink: cleanMeetingLink || null,
            notes: form.notes.trim() || null,
            allowConflictOverlap,
          },
        });
        setFormOpen(false);
        setConflictOffer(null);
        showToast(`Updated "${cleanTitle}"`);
      } else {
        const payload: CreateSchedulePayload = {
          title: cleanTitle,
          eventKind: form.kind,
          privacy: form.visibility,
          categoryKey: form.categoryKey,
          categoryLabel: resolvedCategoryLabel,
          platformKey: form.platform,
          localStartDate: form.dateKey,
          localStartTime: form.allDay ? null : form.startTime,
          durationMinutes: durationNum,
          allDay: form.allDay,
          timezone: form.timezone,
          reminderEnabled,
          reminderRules,
          rrule:
            form.recurrenceRule === "none" ? null : form.recurrenceRule,
          location: form.location.trim() || null,
          meetingLink: cleanMeetingLink || null,
          notes: form.notes.trim() || null,
          allowConflictOverlap,
          origin: "manual",
        };
        await mutations.create.mutateAsync(payload);
        setFormOpen(false);
        setConflictOffer(null);
        showToast(
          `Saved "${cleanTitle}" for ${formatReadableDate(fromDateKey(form.dateKey))}`
        );
      }
    } catch (err) {
      const msg = describeApiError(err, "Could not save schedule entry");
      if (/conflict|overlap/i.test(msg) && !allowConflictOverlap) {
        setConflictOffer(msg);
      } else {
        setFormError(msg);
      }
    }
  };

  const handleToggleReminder = async (ev: ScheduleCalendarEvent) => {
    if (!ev.canEdit) {
      showToast("You don't have permission to edit this shared schedule.");
      return;
    }
    const nextEnabled = !ev.reminderSet;
    const offset =
      ev.reminderOffsetMinutes ??
      preferencesQuery.data?.defaultReminderOffsetMinutes ??
      15;
    try {
      await mutations.patch.mutateAsync({
        entryId: ev.entryId,
        payload: {
          scope: ev.isRecurring ? "single" : "series",
          occurrenceKey: ev.occurrenceKey,
          expectedVersion: ev.version,
          reminderEnabled: nextEnabled,
          reminderRules: nextEnabled
            ? [{ ruleKey: "primary", channel: "in_app", offsetMinutes: offset }]
            : [],
        },
      });
      showToast(
        nextEnabled
          ? `In-app reminder enabled for "${ev.title}"`
          : `Reminder turned off for "${ev.title}"`
      );
      setSummaryEvent((cur) =>
        cur && cur.id === ev.id ? { ...cur, reminderSet: nextEnabled } : cur
      );
    } catch (err) {
      showToast(describeApiError(err, "Could not update reminder"));
    }
  };

  const handleCompleteEvent = async (ev: ScheduleCalendarEvent) => {
    try {
      await mutations.complete.mutateAsync({
        entryId: ev.entryId,
        scope: ev.isRecurring ? "single" : "series",
        occurrenceKey: ev.occurrenceKey,
        expectedVersion: ev.version,
      });
      setSummaryEvent(null);
      showToast(`Marked "${ev.title}" as completed`);
    } catch (err) {
      showToast(describeApiError(err, "Could not mark entry complete"));
    }
  };

  const handleSnoozeEvent = async (ev: ScheduleCalendarEvent, minutes: number) => {
    try {
      await mutations.snooze.mutateAsync({
        entryId: ev.entryId,
        snoozeMinutes: minutes,
        occurrenceKey: ev.occurrenceKey,
      });
      showToast(`Snoozed reminder for ${minutes} min`);
    } catch (err) {
      showToast(describeApiError(err, "Could not snooze reminder"));
    }
  };

  const requestDeleteEvent = (ev: ScheduleCalendarEvent) => {
    setOpenMenuId(null);
    if (ev.isRecurring) {
      setDeleteTarget(ev);
      setDeleteScope("single");
      return;
    }
    void executeCancelEvent(ev, "series");
  };

  const executeCancelEvent = async (
    ev: ScheduleCalendarEvent,
    scope: ScheduleMutationScope
  ) => {
    try {
      await mutations.cancel.mutateAsync({
        entryId: ev.entryId,
        scope,
        occurrenceKey: ev.occurrenceKey,
        expectedVersion: ev.version,
      });
      setDeleteTarget(null);
      setSummaryEvent((cur) => (cur && cur.entryId === ev.entryId ? null : cur));
      showToast(`Cancelled "${ev.title}"`);
    } catch (err) {
      showToast(describeApiError(err, "Could not cancel schedule entry"));
    }
  };

  const handleCardAction = (
    ev: ScheduleCalendarEvent,
    liveStatus: LiveEventStatus
  ) => {
    if (liveStatus === "past" || liveStatus === "completed") {
      setSummaryEvent(ev);
      return;
    }
    if (liveStatus === "ongoing") {
      if (ev.meetingLink && isSafeHttpsUrl(ev.meetingLink)) {
        window.open(ev.meetingLink, "_blank", "noopener,noreferrer");
        return;
      }
      setSummaryEvent(ev);
      return;
    }
    void handleToggleReminder(ev);
  };

  const handleAcceptProposal = async (proposal: ScheduleProposalView) => {
    try {
      await mutations.acceptProposal.mutateAsync({
        proposalId: proposal.id,
        expectedRevision: proposal.revision,
        overrides: { allowConflictOverlap: false },
      });
      showToast(`Added "${proposal.candidate.title}" to schedule`);
    } catch (err) {
      showToast(describeApiError(err, "Could not accept suggestion"));
    }
  };

  const handleDismissProposal = async (proposal: ScheduleProposalView) => {
    try {
      await mutations.dismissProposal.mutateAsync({
        proposalId: proposal.id,
        expectedRevision: proposal.revision,
      });
      showToast("Dismissed suggestion");
    } catch (err) {
      showToast(describeApiError(err, "Could not dismiss suggestion"));
    }
  };

  const calendarDaysForPicker = React.useMemo(() => {
    const firstWeekday = new Date(pickerYear, pickerMonth, 1).getDay();
    const daysInMonth = new Date(pickerYear, pickerMonth + 1, 0).getDate();
    return { firstWeekday, daysInMonth };
  }, [pickerMonth, pickerYear]);

  const eventDatesSet = React.useMemo(
    () => new Set(filteredEvents.map((e) => e.dateKey)),
    [filteredEvents]
  );

  const isSaving =
    mutations.create.isPending || mutations.patch.isPending;

  return (
    <main className={styles.scheduleStage}>
      <div className={styles.scheduleFrame}>
        {/* Top Page Title & Primary CTA */}
        <header className={styles.topHeader}>
          <div className={styles.headerLeft}>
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

            <div>
              <h1 className={styles.pageTitle}>Schedule</h1>
              <p className={styles.pageSubtitle}>
                Real-time schedule for buyer meetings, live operations &amp; shipping dispatches ({effectiveTimezone}).
              </p>
            </div>
          </div>

          <div className={styles.headerRight}>
            {pendingScheduleProposals.length > 0 ? (
              <button
                type="button"
                onClick={() => setProposalsOpen(true)}
                className={styles.dateAnchorBtn}
                data-testid="schedule-proposals-trigger"
              >
                <Sparkles size={13} className="text-amber-500" aria-hidden="true" />
                <span>
                  {pendingScheduleProposals.length} Suggested
                </span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => openQuickCreateAt(focusedDateKey, minuteClock.hour)}
              className={styles.newScheduleCta}
              data-testid="new-schedule-btn"
            >
              <Plus size={15} strokeWidth={2.3} aria-hidden="true" />
              <span>Start a new schedule</span>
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

        {/* One-time non-destructive Legacy Local Import Preview (ONLY when genuine non-seed custom items exist) */}
        {legacyScan && legacyScan.importable.length > 0 ? (
          <div
            data-testid="legacy-import-banner"
            className="mx-4 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/8 px-3.5 py-2.5 text-xs"
          >
            <div className="flex items-center gap-2 text-foreground">
              <Import size={15} className="shrink-0 text-indigo-500" aria-hidden="true" />
              <span>
                Found <strong>{legacyScan.importable.length}</strong> saved local{" "}
                {legacyScan.importable.length === 1 ? "entry" : "entries"} from this browser.
                Import into your synced ProxiPilot schedule?
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={mutations.commitLegacyImport.isPending}
                onClick={() => void handleImportLegacy()}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                <Check size={12} />
                <span>
                  {mutations.commitLegacyImport.isPending ? "Importing..." : "Import now"}
                </span>
              </button>
              <button
                type="button"
                onClick={handleDismissLegacy}
                className="inline-flex h-7 cursor-pointer items-center rounded-lg border border-border bg-card px-2.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
              >
                Dismiss
              </button>
            </div>
          </div>
        ) : null}

        {/* Toolbar */}
        <div className={styles.toolbarRow}>
          <div className={styles.toolbarCluster}>
            <Popover
              open={datePickerOpen}
              onOpenChange={(open) => {
                if (open) {
                  setPickerYear(anchorDate.getFullYear());
                  setPickerMonth(anchorDate.getMonth());
                }
                setDatePickerOpen(open);
              }}
            >
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-expanded={datePickerOpen}
                  className={styles.dateAnchorBtn}
                >
                  <Calendar size={14} aria-hidden="true" />
                  <span>{formatReadableDate(anchorDate)}</span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[330px] p-3.5">
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      aria-label="Previous month"
                      onClick={() => handleShiftMonth(-1)}
                      className={styles.stepperArrowBtn}
                    >
                      <ChevronLeft size={14} aria-hidden="true" />
                    </button>

                    <div className="flex flex-1 items-center gap-1.5">
                      <Select
                        value={String(pickerMonth)}
                        onValueChange={(m) => setPickerMonth(Number(m))}
                      >
                        <SelectTrigger
                          size="sm"
                          className="h-8 flex-1 px-2 text-[0.75rem] font-semibold"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {MONTH_NAMES.map((name, idx) => (
                            <SelectItem key={name} value={String(idx)}>
                              {name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>

                      <Select
                        value={String(pickerYear)}
                        onValueChange={(y) => setPickerYear(Number(y))}
                      >
                        <SelectTrigger
                          size="sm"
                          className="h-8 w-[84px] px-2 text-[0.75rem] font-semibold"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {pickerYears.map((yr) => (
                            <SelectItem key={yr} value={String(yr)}>
                              {yr}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <button
                      type="button"
                      aria-label="Next month"
                      onClick={() => handleShiftMonth(1)}
                      className={styles.stepperArrowBtn}
                    >
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="grid grid-cols-7 gap-1 text-center text-[0.65rem] font-semibold text-muted-foreground">
                    <span>Su</span>
                    <span>Mo</span>
                    <span>Tu</span>
                    <span>We</span>
                    <span>Th</span>
                    <span>Fr</span>
                    <span>Sa</span>
                  </div>

                  <div className="grid grid-cols-7 gap-1">
                    {Array.from(
                      { length: calendarDaysForPicker.firstWeekday },
                      (_, i) => (
                        <span key={`blank-${i}`} />
                      )
                    )}
                    {Array.from(
                      { length: calendarDaysForPicker.daysInMonth },
                      (_, idx) => {
                        const dayNum = idx + 1;
                        const cellDate = new Date(
                          pickerYear,
                          pickerMonth,
                          dayNum
                        );
                        const cellKey = toDateKey(cellDate);
                        const isSelected = cellKey === focusedDateKey;
                        const isTodayCell = cellKey === realTodayKey;
                        const hasEvents = eventDatesSet.has(cellKey);
                        const isPast = cellKey < realTodayKey;
                        return (
                          <button
                            key={cellKey}
                            type="button"
                            onClick={() => handleSelectPickerDate(cellDate)}
                            className={`relative flex h-8 cursor-pointer flex-col items-center justify-center rounded-lg text-[0.74rem] font-semibold transition-colors ${
                              isSelected
                                ? "bg-indigo-600 text-white"
                                : isTodayCell
                                  ? "border border-indigo-500/60 bg-indigo-500/12 text-indigo-600 dark:text-indigo-400"
                                  : isPast
                                    ? "text-muted-foreground/70 hover:bg-muted"
                                    : "text-foreground hover:bg-muted"
                            }`}
                          >
                            <span>{dayNum}</span>
                            {hasEvents ? (
                              <span
                                className={`size-1 rounded-full ${
                                  isSelected ? "bg-white" : "bg-indigo-500"
                                }`}
                              />
                            ) : null}
                          </button>
                        );
                      }
                    )}
                  </div>

                  <div className="flex items-center justify-between border-t border-border pt-2">
                    <span className="text-[0.7rem] text-muted-foreground">
                      Today: {formatReadableDate(fromDateKey(realTodayKey))}
                    </span>
                    <button
                      type="button"
                      onClick={handleJumpToToday}
                      className="cursor-pointer rounded-md bg-indigo-500/12 px-2.5 py-1 text-[0.71rem] font-bold text-indigo-600 hover:bg-indigo-500/20 dark:text-indigo-400"
                    >
                      Jump to Today
                    </button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            <div className={styles.weekStepperBox}>
              <button
                type="button"
                aria-label="Previous week"
                onClick={() => setAnchorDate((prev) => addDays(prev, -7))}
                className={styles.stepperArrowBtn}
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <span className={styles.weekStepperLabel}>Week {weekNumber}</span>
              <button
                type="button"
                aria-label="Next week"
                onClick={() => setAnchorDate((prev) => addDays(prev, 7))}
                className={styles.stepperArrowBtn}
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>

            <LiveClockPill onClick={handleJumpToToday} />
          </div>

          <div className={styles.toolbarCluster}>
            <div
              className={styles.viewSwitcherGroup}
              role="tablist"
              aria-label="Calendar view mode"
            >
              {(["day", "week", "month"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={viewMode === mode}
                  onClick={() => setViewMode(mode)}
                  className={`${styles.viewSwitchBtn} ${
                    viewMode === mode ? styles.viewSwitchBtnActive : ""
                  }`}
                >
                  {mode.charAt(0).toUpperCase() + mode.slice(1)}
                </button>
              ))}
            </div>

            <Popover open={filterOpen} onOpenChange={setFilterOpen}>
              <PopoverTrigger asChild>
                <button type="button" className={styles.dateAnchorBtn}>
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  <span>
                    {categoryFilter === "all"
                      ? "Filter"
                      : CATEGORY_STYLES[categoryFilter].label}
                  </span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-56 p-2">
                <div className="flex flex-col gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCategoryFilter("all");
                      setFilterOpen(false);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[0.76rem] font-medium ${
                      categoryFilter === "all"
                        ? "bg-accent font-semibold text-accent-foreground"
                        : "hover:bg-muted"
                    }`}
                  >
                    <span>All Schedules</span>
                    {categoryFilter === "all" ? <Check size={13} /> : null}
                  </button>
                  {(
                    Object.keys(CATEGORY_STYLES) as Array<ScheduleCategoryKey>
                  ).map((catKey) => (
                    <button
                      key={catKey}
                      type="button"
                      onClick={() => {
                        setCategoryFilter(catKey);
                        setFilterOpen(false);
                      }}
                      className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[0.76rem] font-medium ${
                        categoryFilter === catKey
                          ? "bg-accent font-semibold text-accent-foreground"
                          : "hover:bg-muted"
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <CategoryIcon categoryKey={catKey} size={12} />
                        <span>{CATEGORY_STYLES[catKey].label}</span>
                      </span>
                      {categoryFilter === catKey ? <Check size={13} /> : null}
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        </div>

        {/* Truthful Error Banner if Schedule API failed */}
        {rangeQuery.isError ? (
          <div className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-foreground">
            <div className="flex items-center gap-2">
              <AlertCircle size={15} className="text-amber-500" aria-hidden="true" />
              <span>
                Could not sync your schedule from the server.{" "}
                {describeApiError(rangeQuery.error, "Please retry.")}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void rangeQuery.refetch()}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-[11px] font-semibold"
            >
              <RefreshCw size={12} />
              <span>Retry</span>
            </button>
          </div>
        ) : null}

        {/* Main Calendar Body (24-Hour Bottom-to-Top Progression) */}
        <div ref={scrollerRef} className={styles.calendarBodyScroller}>
          {rangeQuery.isLoading ? (
            <div
              className="flex flex-col gap-3 p-5"
              aria-busy="true"
              aria-label="Loading schedule"
              data-testid="schedule-grid-loading"
            >
              {[0, 1, 2, 3].map((row) => (
                <div
                  key={row}
                  className="h-24 animate-pulse rounded-xl border border-border bg-muted/40"
                />
              ))}
            </div>
          ) : viewMode === "week" ? (
            <div className={styles.weekMatrixWrap}>
              <div className={styles.dayHeaderRow}>
                <div className={styles.gutterHeaderCell}>
                  <button
                    type="button"
                    aria-label="Shift view 1 day earlier"
                    onClick={() => setAnchorDate((prev) => addDays(prev, -1))}
                    className={styles.stepperArrowBtn}
                  >
                    <ChevronLeft size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="Shift view 1 day later"
                    onClick={() => setAnchorDate((prev) => addDays(prev, 1))}
                    className={styles.stepperArrowBtn}
                  >
                    <ChevronRight size={13} aria-hidden="true" />
                  </button>
                </div>

                {visibleWeekColumns.map((col) => (
                  <button
                    key={col.dateKey}
                    type="button"
                    onClick={() => setAnchorDate(col.date)}
                    className={`${styles.dayHeaderCell} ${
                      col.isToday
                        ? styles.dayHeaderCellToday
                        : col.isPastDay
                          ? styles.dayHeaderCellPast
                          : col.isFocused
                            ? styles.dayHeaderCellFocused
                            : ""
                    }`}
                  >
                    <span>{col.shortLabel}</span>
                    {col.isToday ? (
                      <span className={styles.todayLiveBadge}>Today</span>
                    ) : null}
                  </button>
                ))}
              </div>

              <div className={styles.midnightBannerTop}>
                ▲ 12:00 AM Midnight · Automatically rolls to next date from bottom
              </div>

              <div className={styles.timeGridContainer}>
                <LiveTimeLine />

                {HOURS_BOTTOM_UP.map((hour) => (
                  <div key={hour} className={styles.timeRow}>
                    <div className={styles.timeGutterCell}>
                      {formatHourLabel(hour)}
                    </div>

                    {visibleWeekColumns.map((col) => {
                      const cellEvents = filteredEvents.filter(
                        (ev) =>
                          ev.dateKey === col.dateKey && ev.startHour === hour
                      );
                      const isHourPassedToday =
                        col.isToday && hour < minuteClock.hour;
                      const isCellPast = col.isPastDay || isHourPassedToday;

                      return (
                        <div
                          key={`${hour}-${col.dateKey}`}
                          className={`${styles.slotCell} ${
                            col.isToday
                              ? styles.slotCellToday
                              : isCellPast
                                ? styles.slotCellPast
                                : ""
                          }`}
                        >
                          {cellEvents.length === 0 ? (
                            <button
                              type="button"
                              onClick={() =>
                                openQuickCreateAt(col.dateKey, hour)
                              }
                              className={styles.emptySlotAddBtn}
                            >
                              <Plus size={13} aria-hidden="true" />
                              <span>Schedule</span>
                            </button>
                          ) : (
                            (() => {
                              const sortedByStatus = [...cellEvents].sort(
                                (a, b) => {
                                  const rank = (s: LiveEventStatus) =>
                                    s === "ongoing"
                                      ? 0
                                      : s === "upcoming"
                                        ? 1
                                        : s === "completed"
                                          ? 2
                                          : 3;
                                  return (
                                    rank(
                                      getEventLiveStatus(
                                        a,
                                        realTodayKey,
                                        minuteClock.totalMinutes
                                      )
                                    ) -
                                    rank(
                                      getEventLiveStatus(
                                        b,
                                        realTodayKey,
                                        minuteClock.totalMinutes
                                      )
                                    )
                                  );
                                }
                              );
                              const primaryEv = sortedByStatus[0];
                              const extraCount = cellEvents.length - 1;
                              const badge =
                                CATEGORY_STYLES[primaryEv.categoryKey];
                              const isMenuOpen = openMenuId === primaryEv.id;
                              const liveStatus = getEventLiveStatus(
                                primaryEv,
                                realTodayKey,
                                minuteClock.totalMinutes
                              );

                              return (
                                <>
                                  <article
                                    key={primaryEv.id}
                                    data-testid="schedule-event-card"
                                    className={`${styles.eventCard} ${
                                      liveStatus === "ongoing"
                                        ? styles.eventCardOngoing
                                        : liveStatus === "past" ||
                                            liveStatus === "completed"
                                          ? styles.eventCardPast
                                          : ""
                                    }`}
                                  >
                                    <div className={styles.eventTopRow}>
                                      <div
                                        style={{
                                          display: "flex",
                                          alignItems: "center",
                                          gap: "4px",
                                          minWidth: 0,
                                        }}
                                      >
                                        <span
                                          className={styles.categoryChip}
                                          style={{
                                            background: badge.bg,
                                            color: badge.fg,
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: "3px",
                                          }}
                                        >
                                          <CategoryIcon
                                            categoryKey={primaryEv.categoryKey}
                                            size={10}
                                          />
                                          <span>{primaryEv.categoryLabel}</span>
                                        </span>
                                        {primaryEv.isRecurring ? (
                                          <span
                                            title="Recurring series"
                                            className="text-muted-foreground"
                                          >
                                            <Repeat size={10} aria-hidden="true" />
                                          </span>
                                        ) : null}
                                        {extraCount > 0 ? (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setActiveSlotModal({
                                                dateKey: col.dateKey,
                                                hour,
                                              })
                                            }
                                            className={styles.slotCountChip}
                                            title="View all concurrent schedules in this slot"
                                          >
                                            {cellEvents.length} total
                                          </button>
                                        ) : null}
                                      </div>

                                      <Popover
                                        open={isMenuOpen}
                                        onOpenChange={(open) =>
                                          setOpenMenuId(
                                            open ? primaryEv.id : null
                                          )
                                        }
                                      >
                                        <PopoverTrigger asChild>
                                          <button
                                            type="button"
                                            aria-label={`Actions for ${primaryEv.title}`}
                                            className={styles.cardMoreBtn}
                                          >
                                            <MoreHorizontal
                                              size={13}
                                              aria-hidden="true"
                                            />
                                          </button>
                                        </PopoverTrigger>
                                        <PopoverContent
                                          align="end"
                                          className="w-44 p-1.5"
                                        >
                                          <div className="flex flex-col gap-0.5">
                                            {extraCount > 0 ? (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setActiveSlotModal({
                                                    dateKey: col.dateKey,
                                                    hour,
                                                  });
                                                  setOpenMenuId(null);
                                                }}
                                                className="cursor-pointer rounded-md px-2.5 py-1.5 text-left text-[0.74rem] font-semibold text-indigo-600 hover:bg-muted dark:text-indigo-400"
                                              >
                                                View All ({cellEvents.length})
                                              </button>
                                            ) : null}
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setSummaryEvent(primaryEv);
                                                setOpenMenuId(null);
                                              }}
                                              className="cursor-pointer rounded-md px-2.5 py-1.5 text-left text-[0.74rem] font-medium hover:bg-muted"
                                            >
                                              View Details
                                            </button>
                                            {primaryEv.canEdit ? (
                                              <>
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    setOpenMenuId(null);
                                                    openEditForEvent(primaryEv);
                                                  }}
                                                  className="flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-[0.74rem] font-medium hover:bg-muted"
                                                >
                                                  <Edit3 size={12} />
                                                  <span>Edit / Reschedule</span>
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    setOpenMenuId(null);
                                                    void handleCompleteEvent(primaryEv);
                                                  }}
                                                  className="flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-[0.74rem] font-medium text-emerald-600 hover:bg-emerald-500/10"
                                                >
                                                  <CheckCircle2 size={12} />
                                                  <span>Mark Complete</span>
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    requestDeleteEvent(primaryEv)
                                                  }
                                                  className="flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-[0.74rem] font-medium text-red-500 hover:bg-red-500/10"
                                                >
                                                  <Trash2 size={12} />
                                                  <span>Cancel</span>
                                                </button>
                                              </>
                                            ) : null}
                                          </div>
                                        </PopoverContent>
                                      </Popover>
                                    </div>

                                    <div className={styles.eventTitleRow}>
                                      <h3 className={styles.eventTitle}>
                                        {primaryEv.title}
                                      </h3>
                                      <PlatformBadge
                                        platform={primaryEv.platform}
                                      />
                                    </div>

                                    <div
                                      className={`${styles.eventMetaLine} ${
                                        liveStatus === "ongoing"
                                          ? styles.eventMetaOngoing
                                          : ""
                                      }`}
                                    >
                                      <Clock size={10} aria-hidden="true" />
                                      <span>
                                        {liveStatus === "completed"
                                          ? `Completed · ${primaryEv.timeRangeLabel}`
                                          : liveStatus === "ongoing"
                                            ? `Live · ${primaryEv.timeRangeLabel}`
                                            : primaryEv.timeRangeLabel}
                                      </span>
                                    </div>

                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleCardAction(primaryEv, liveStatus)
                                      }
                                      className={`${styles.cardActionBtn} ${
                                        liveStatus === "upcoming" &&
                                        primaryEv.reminderSet
                                          ? styles.cardActionBtnReminderActive
                                          : ""
                                      }`}
                                    >
                                      {liveStatus === "past" ||
                                      liveStatus === "completed" ? (
                                        <span>View Details</span>
                                      ) : liveStatus === "ongoing" ? (
                                        primaryEv.meetingLink &&
                                        isSafeHttpsUrl(primaryEv.meetingLink) ? (
                                          <>
                                            <ExternalLink size={10} aria-hidden="true" />
                                            <span>Open Link</span>
                                          </>
                                        ) : (
                                          <span>View Details</span>
                                        )
                                      ) : primaryEv.reminderSet ? (
                                        <>
                                          <Bell size={11} aria-hidden="true" />
                                          <span>Reminder On</span>
                                        </>
                                      ) : (
                                        <>
                                          <BellOff size={11} aria-hidden="true" />
                                          <span>Set Reminder</span>
                                        </>
                                      )}
                                    </button>
                                  </article>

                                  {extraCount > 0 ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setActiveSlotModal({
                                          dateKey: col.dateKey,
                                          hour,
                                        })
                                      }
                                      className={styles.stackedMoreBtn}
                                    >
                                      <span>+{extraCount} more scheduled</span>
                                      <ChevronRight
                                        size={12}
                                        aria-hidden="true"
                                      />
                                    </button>
                                  ) : null}
                                </>
                              );
                            })()
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>

              <div className={styles.midnightBannerBottom}>
                12:00 AM Start of Day · Live line moves upward cleanly in real time
              </div>
            </div>
          ) : viewMode === "day" ? (
            <div className={styles.dayAgendaWrap}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-[0.95rem] font-bold text-foreground">
                    {formatReadableDate(anchorDate)} (
                    {WEEKDAYS_SHORT[anchorDate.getDay()]})
                  </h2>
                  {focusedDateKey === realTodayKey ? (
                    <span className={styles.todayLiveBadge}>Today Live</span>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    openQuickCreateAt(focusedDateKey, minuteClock.hour)
                  }
                  className={styles.newScheduleCta}
                >
                  <Plus size={14} />
                  <span>Add Event</span>
                </button>
              </div>

              {HOURS_BOTTOM_UP.map((hour) => {
                const slotItems = filteredEvents.filter(
                  (ev) => ev.dateKey === focusedDateKey && ev.startHour === hour
                );
                return (
                  <div key={hour} className={styles.dayAgendaRow}>
                    <div className="text-[0.78rem] font-bold text-muted-foreground">
                      {formatHourLabel(hour)}
                    </div>
                    <div className="flex flex-col gap-2">
                      {slotItems.length === 0 ? (
                        <button
                          type="button"
                          onClick={() => openQuickCreateAt(focusedDateKey, hour)}
                          className="cursor-pointer rounded-lg border border-dashed border-border px-3 py-2 text-left text-[0.76rem] text-muted-foreground hover:border-indigo-400 hover:text-foreground"
                        >
                          + Available slot at {formatHourLabel(hour)} — click to schedule
                        </button>
                      ) : (
                        slotItems.map((ev) => {
                          const liveStatus = getEventLiveStatus(
                            ev,
                            realTodayKey,
                            minuteClock.totalMinutes
                          );
                          return (
                            <div
                              key={ev.id}
                              className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 ${
                                liveStatus === "past" || liveStatus === "completed"
                                  ? "opacity-55 grayscale"
                                  : ""
                              }`}
                            >
                              <div>
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={styles.categoryChip}
                                    style={{
                                      background:
                                        CATEGORY_STYLES[ev.categoryKey].bg,
                                      color: CATEGORY_STYLES[ev.categoryKey].fg,
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "3px",
                                    }}
                                  >
                                    <CategoryIcon
                                      categoryKey={ev.categoryKey}
                                      size={10}
                                    />
                                    <span>{ev.categoryLabel}</span>
                                  </span>
                                  <PlatformBadge platform={ev.platform} />
                                </div>
                                <div className="mt-1 text-[0.84rem] font-bold text-foreground">
                                  {ev.title}
                                </div>
                                <div className="text-[0.74rem] text-muted-foreground">
                                  {ev.timeRangeLabel}
                                  {ev.notes ? ` · ${ev.notes}` : ""}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setSummaryEvent(ev)}
                                  className={styles.dateAnchorBtn}
                                >
                                  Details
                                </button>
                                {ev.canEdit ? (
                                  <button
                                    type="button"
                                    onClick={() => handleCardAction(ev, liveStatus)}
                                    className={styles.dateAnchorBtn}
                                  >
                                    {liveStatus === "past" ||
                                    liveStatus === "completed"
                                      ? "View Details"
                                      : liveStatus === "ongoing" &&
                                          ev.meetingLink &&
                                          isSafeHttpsUrl(ev.meetingLink)
                                        ? "Open Link"
                                        : ev.reminderSet
                                          ? "Reminder On"
                                          : "Set Reminder"}
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={styles.monthGridWrap}>
              {Array.from(
                {
                  length: new Date(
                    anchorDate.getFullYear(),
                    anchorDate.getMonth() + 1,
                    0
                  ).getDate(),
                },
                (_, idx) => {
                  const dayNum = idx + 1;
                  const cellDate = new Date(
                    anchorDate.getFullYear(),
                    anchorDate.getMonth(),
                    dayNum
                  );
                  const cellKey = toDateKey(cellDate);
                  const dayEvents = filteredEvents.filter(
                    (e) => e.dateKey === cellKey
                  );
                  const isTodayCell = cellKey === realTodayKey;
                  const isPastCell = cellKey < realTodayKey;
                  return (
                    <div
                      key={cellKey}
                      className={`${styles.monthDayBox} ${
                        isTodayCell
                          ? styles.monthDayBoxToday
                          : isPastCell
                            ? styles.monthDayBoxPast
                            : ""
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[0.74rem] font-bold text-foreground">
                          {SHORT_MONTHS[cellDate.getMonth()]} {dayNum}
                        </span>
                        {isTodayCell ? (
                          <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-[0.6rem] font-bold text-white">
                            Today
                          </span>
                        ) : null}
                      </div>
                      {dayEvents.map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => setSummaryEvent(ev)}
                          className="w-full cursor-pointer truncate rounded px-1.5 py-1 text-left text-[0.67rem] font-semibold"
                          style={{
                            background: CATEGORY_STYLES[ev.categoryKey].bg,
                            color: CATEGORY_STYLES[ev.categoryKey].fg,
                          }}
                        >
                          {ev.title}
                        </button>
                      ))}
                    </div>
                  );
                }
              )}
            </div>
          )}
        </div>
      </div>

      {/* Create / Edit Schedule Modal */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto p-5 sm:max-w-[540px]">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitForm(false);
            }}
            className="flex flex-col gap-4"
          >
            <DialogHeader className="pr-8">
              <DialogTitle>
                {form.editingEvent ? "Edit Schedule Event" : "Create Schedule Event"}
              </DialogTitle>
              <DialogDescription>
                {form.editingEvent
                  ? `Update timing, reminder, or notes in ${companyName}.`
                  : `Saved directly to your ${companyName} ProxiPilot schedule with server-backed in-app reminders.`}
              </DialogDescription>
            </DialogHeader>

            {form.editingEvent?.isRecurring ? (
              <div className="rounded-xl border border-border bg-muted/40 p-2.5 text-xs">
                <div className="mb-1.5 font-semibold text-foreground">
                  Apply changes to:
                </div>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      ["single", "This occurrence only"],
                      ["this_and_future", "This & following"],
                      ["series", "Entire series"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() =>
                        setForm((f) => ({ ...f, editScope: val }))
                      }
                      className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                        form.editScope === val
                          ? "border-indigo-500 bg-indigo-500/12 text-indigo-600 dark:text-indigo-400"
                          : "border-border bg-card text-muted-foreground"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                <span>Title *</span>
                <input
                  type="text"
                  required
                  value={form.title}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, title: e.target.value }))
                  }
                  placeholder="e.g. Client call, RFQ closing, or dispatch check"
                  className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.8rem] text-foreground outline-none focus:border-indigo-500"
                />
              </label>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Entry Kind</span>
                  <Select
                    value={form.kind}
                    onValueChange={(next) =>
                      setForm((f) => ({
                        ...f,
                        kind: next as ScheduleEventKind,
                        platform:
                          next === "reminder"
                            ? "reminder"
                            : next === "dispatch"
                              ? "dispatch"
                              : f.platform,
                      }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="meeting">Meeting</SelectItem>
                      <SelectItem value="reminder">Point Reminder</SelectItem>
                      <SelectItem value="deadline">Deadline</SelectItem>
                      <SelectItem value="dispatch">Dispatch</SelectItem>
                      <SelectItem value="task">Follow-up / Task</SelectItem>
                      <SelectItem value="custom">Custom Event</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Schedule Type / Icon</span>
                  <Select
                    value={form.platform}
                    onValueChange={(next) =>
                      setForm((f) => ({
                        ...f,
                        platform: next as SchedulePlatformKey,
                      }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(
                        Object.keys(PLATFORM_CONFIG) as Array<SchedulePlatformKey>
                      ).map((pKey) => (
                        <SelectItem key={pKey} value={pKey}>
                          <span className="inline-flex items-center gap-1.5">
                            <PlatformIcon platform={pKey} size={12} />
                            <span>{PLATFORM_CONFIG[pKey].label}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Category</span>
                  <Select
                    value={form.categoryKey}
                    onValueChange={(next) =>
                      setForm((f) => ({
                        ...f,
                        categoryKey: next as ScheduleCategoryKey,
                      }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(
                        Object.keys(
                          CATEGORY_STYLES
                        ) as Array<ScheduleCategoryKey>
                      ).map((key) => (
                        <SelectItem key={key} value={key}>
                          <span className="inline-flex items-center gap-1.5">
                            <CategoryIcon categoryKey={key} size={12} />
                            <span>{CATEGORY_STYLES[key].label}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {form.categoryKey === "custom" ? (
                  <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                    <span>Custom Category Name</span>
                    <input
                      type="text"
                      value={form.customCategoryLabel}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          customCategoryLabel: e.target.value,
                        }))
                      }
                      placeholder="e.g. Site Inspection"
                      className="h-9 w-full rounded-[10px] border border-border bg-card px-2.5 text-[0.78rem] text-foreground outline-none focus:border-indigo-500"
                    />
                  </label>
                ) : canManageShared && !form.editingEvent ? (
                  <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                    <span>Visibility</span>
                    <Select
                      value={form.visibility}
                      onValueChange={(next) =>
                        setForm((f) => ({
                          ...f,
                          visibility: next as SchedulePrivacy,
                        }))
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="private">Private (Only me)</SelectItem>
                        <SelectItem value="workspace_shared">
                          Workspace Shared
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                    <span>Timezone</span>
                    <Select
                      value={form.timezone}
                      onValueChange={(next) =>
                        setForm((f) => ({ ...f, timezone: next }))
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Array.from(
                          new Set([form.timezone, effectiveTimezone, ...COMMON_TIMEZONES])
                        ).map((tz) => (
                          <SelectItem key={tz} value={tz}>
                            {tz}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Date</span>
                  <input
                    type="date"
                    required
                    value={form.dateKey}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, dateKey: e.target.value }))
                    }
                    className="h-9 w-full rounded-[10px] border border-border bg-card px-2.5 text-[0.78rem] text-foreground outline-none focus:border-indigo-500"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Start Time (exact minutes)</span>
                  <input
                    type="time"
                    disabled={form.allDay}
                    value={form.startTime}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, startTime: e.target.value }))
                    }
                    className="h-9 w-full rounded-[10px] border border-border bg-card px-2.5 text-[0.78rem] text-foreground outline-none focus:border-indigo-500 disabled:opacity-50"
                  />
                </label>

                <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Duration</span>
                  <Select
                    disabled={form.allDay || form.kind === "reminder"}
                    value={form.durationMinutes}
                    onValueChange={(next) =>
                      setForm((f) => ({ ...f, durationMinutes: next }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {DURATION_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>In-App Reminder</span>
                  <Select
                    value={form.reminderOption}
                    onValueChange={(next) =>
                      setForm((f) => ({ ...f, reminderOption: next }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {REMINDER_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Repeat</span>
                  <Select
                    value={form.recurrenceRule}
                    onValueChange={(next) =>
                      setForm((f) => ({ ...f, recurrenceRule: next }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {RECURRENCE_PRESETS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <label className="mt-5 flex cursor-pointer items-center gap-2 text-[0.76rem] font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={form.allDay}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, allDay: e.target.checked }))
                    }
                    className="size-4 accent-indigo-600"
                  />
                  <span>All-day event / deadline</span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Location (optional)</span>
                  <input
                    type="text"
                    value={form.location}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, location: e.target.value }))
                    }
                    placeholder="Office, warehouse, or address"
                    className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.78rem] text-foreground outline-none focus:border-indigo-500"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Meeting Link (optional)</span>
                  <input
                    type="url"
                    value={form.meetingLink}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, meetingLink: e.target.value }))
                    }
                    placeholder="https://meet.google.com/..."
                    className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.78rem] text-foreground outline-none focus:border-indigo-500"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                <span>Agenda / Dispatch Notes</span>
                <input
                  type="text"
                  value={form.notes}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, notes: e.target.value }))
                  }
                  placeholder="Optional docket ID, RFQ ref, or notes..."
                  className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.8rem] text-foreground outline-none focus:border-indigo-500"
                />
              </label>
            </div>

            {formError ? (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
                {formError}
              </div>
            ) : null}

            {conflictOffer ? (
              <div className="flex flex-col gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-foreground">
                <p className="m-0 font-medium">{conflictOffer}</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => void submitForm(true)}
                    className="rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-700"
                  >
                    Save anyway (keep overlap)
                  </button>
                </div>
              </div>
            ) : null}

            <DialogFooter className="border-t border-border pt-3">
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="h-8 cursor-pointer rounded-lg border border-border bg-card px-3 text-[0.75rem] font-semibold text-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className={styles.newScheduleCta}
              >
                <Check size={14} aria-hidden="true" />
                <span>
                  {isSaving
                    ? "Saving..."
                    : form.editingEvent
                      ? "Save Changes"
                      : "Save Schedule"}
                </span>
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Summary & Details Modal */}
      <Dialog
        open={Boolean(summaryEvent)}
        onOpenChange={(open) => {
          if (!open) setSummaryEvent(null);
        }}
      >
        <DialogContent className="p-5">
          {summaryEvent ? (
            <div className="flex flex-col gap-3">
              <DialogHeader className="pr-8">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={styles.categoryChip}
                    style={{
                      background: CATEGORY_STYLES[summaryEvent.categoryKey].bg,
                      color: CATEGORY_STYLES[summaryEvent.categoryKey].fg,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "3px",
                    }}
                  >
                    <CategoryIcon
                      categoryKey={summaryEvent.categoryKey}
                      size={10}
                    />
                    <span>{summaryEvent.categoryLabel}</span>
                  </span>
                  <PlatformBadge platform={summaryEvent.platform} />
                  <span className="text-[0.7rem] font-medium text-muted-foreground">
                    {PLATFORM_CONFIG[summaryEvent.platform]?.label}
                  </span>
                  {summaryEvent.visibility === "workspace_shared" ? (
                    <span className="rounded-full bg-indigo-500/12 px-2 py-0.5 text-[0.66rem] font-semibold text-indigo-600 dark:text-indigo-400">
                      Workspace Shared
                    </span>
                  ) : null}
                </div>
                <DialogTitle className="mt-1">{summaryEvent.title}</DialogTitle>
                <DialogDescription>
                  {formatReadableDate(fromDateKey(summaryEvent.dateKey))} ·{" "}
                  {summaryEvent.timeRangeLabel} ({summaryEvent.timezone})
                </DialogDescription>
              </DialogHeader>

              {summaryEvent.notes ? (
                <div className="rounded-xl border border-border bg-muted/35 p-3 text-[0.78rem] leading-relaxed text-foreground">
                  {summaryEvent.notes}
                </div>
              ) : null}

              <div className="flex flex-col gap-1.5 text-[0.74rem] text-muted-foreground">
                {summaryEvent.location ? (
                  <div className="flex items-center gap-1.5">
                    <MapPin size={12} aria-hidden="true" />
                    <span>{summaryEvent.location}</span>
                  </div>
                ) : null}
                {summaryEvent.meetingLink &&
                isSafeHttpsUrl(summaryEvent.meetingLink) ? (
                  <div className="flex items-center gap-1.5">
                    <ExternalLink size={12} aria-hidden="true" />
                    <a
                      href={summaryEvent.meetingLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate font-medium text-indigo-600 underline dark:text-indigo-400"
                    >
                      {summaryEvent.meetingLink}
                    </a>
                  </div>
                ) : null}
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1">
                    <Globe size={12} aria-hidden="true" />
                    <span>ProxiPilot calendar entry</span>
                  </span>
                  <span>
                    Reminder:{" "}
                    {summaryEvent.reminderSet
                      ? summaryEvent.reminderOffsetMinutes === 0
                        ? "In-app at event time"
                        : `In-app ${summaryEvent.reminderOffsetMinutes ?? 15}m before`
                      : "Off"}
                  </span>
                </div>
              </div>

              {summaryEvent.canEdit ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleToggleReminder(summaryEvent)}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-[0.72rem] font-medium hover:border-indigo-400"
                  >
                    {summaryEvent.reminderSet ? (
                      <>
                        <BellOff size={12} />
                        <span>Turn Off Reminder</span>
                      </>
                    ) : (
                      <>
                        <Bell size={12} />
                        <span>Enable Reminder</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSnoozeEvent(summaryEvent, 15)}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-[0.72rem] font-medium hover:border-indigo-400"
                  >
                    <Clock size={12} />
                    <span>Snooze 15m</span>
                  </button>
                  {summaryEvent.status !== "completed" ? (
                    <button
                      type="button"
                      onClick={() => void handleCompleteEvent(summaryEvent)}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-emerald-500/30 px-2.5 text-[0.72rem] font-medium text-emerald-600 hover:bg-emerald-500/10"
                    >
                      <CheckCircle2 size={12} />
                      <span>Complete</span>
                    </button>
                  ) : null}
                </div>
              ) : null}

              <DialogFooter className="border-t border-border pt-3">
                {summaryEvent.canEdit ? (
                  <>
                    <button
                      type="button"
                      onClick={() => requestDeleteEvent(summaryEvent)}
                      className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-red-500/30 px-2.5 text-[0.74rem] font-semibold text-red-500 hover:bg-red-500/10"
                    >
                      <Trash2 size={13} />
                      <span>Cancel</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditForEvent(summaryEvent)}
                      className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-border bg-card px-3 text-[0.74rem] font-semibold text-foreground hover:border-indigo-400"
                    >
                      <Edit3 size={13} />
                      <span>Edit</span>
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  onClick={() => setSummaryEvent(null)}
                  className={styles.newScheduleCta}
                >
                  Close
                </button>
              </DialogFooter>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Recurring Cancel Scope Modal */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="p-5 sm:max-w-[420px]">
          {deleteTarget ? (
            <div className="flex flex-col gap-3">
              <DialogHeader>
                <DialogTitle>Cancel recurring event</DialogTitle>
                <DialogDescription>
                  Choose how much of &ldquo;{deleteTarget.title}&rdquo; to cancel.
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-2 text-xs">
                {(
                  [
                    ["single", "This occurrence only"],
                    ["this_and_future", "This and following occurrences"],
                    ["series", "All occurrences in this series"],
                  ] as const
                ).map(([val, label]) => (
                  <label
                    key={val}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-border p-2.5 hover:bg-muted/40"
                  >
                    <input
                      type="radio"
                      name="cancelScope"
                      checked={deleteScope === val}
                      onChange={() => setDeleteScope(val)}
                      className="accent-indigo-600"
                    />
                    <span className="font-medium text-foreground">{label}</span>
                  </label>
                ))}
              </div>
              <DialogFooter className="border-t border-border pt-3">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="h-8 cursor-pointer rounded-lg border border-border bg-card px-3 text-[0.75rem] font-semibold"
                >
                  Keep
                </button>
                <button
                  type="button"
                  onClick={() => void executeCancelEvent(deleteTarget, deleteScope)}
                  className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-red-600 px-3 text-[0.75rem] font-semibold text-white hover:bg-red-700"
                >
                  <Trash2 size={13} />
                  <span>Confirm Cancel</span>
                </button>
              </DialogFooter>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Pending Suggestions Modal */}
      <Dialog open={proposalsOpen} onOpenChange={setProposalsOpen}>
        <DialogContent className="p-5 sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Suggested Schedule Items</DialogTitle>
            <DialogDescription>
              Detected from conversations or uploaded documents. Suggestions never fire reminders or block time until you accept them.
            </DialogDescription>
          </DialogHeader>
          <div className="flex max-h-[340px] flex-col gap-2.5 overflow-y-auto pr-1">
            {pendingScheduleProposals.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                No pending suggestions right now.
              </p>
            ) : (
              pendingScheduleProposals.map((p) => (
                <div
                  key={p.id}
                  className="rounded-xl border border-border bg-card p-3 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-foreground">{p.candidate.title}</div>
                      <div className="mt-0.5 text-muted-foreground">
                        {p.candidate.localStartDate ?? "Date TBD"}
                        {p.candidate.localStartTime ? ` · ${p.candidate.localStartTime}` : " · All day"}{" "}
                        ({p.candidate.timezone})
                      </div>
                      <div className="mt-1 text-[11px] text-muted-foreground">
                        {p.reasonSummary}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDismissProposal(p)}
                      aria-label="Dismiss suggestion"
                      className="rounded p-1 text-muted-foreground hover:text-foreground"
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleAcceptProposal(p)}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-[11px] font-semibold text-white hover:bg-indigo-700"
                    >
                      <Check size={12} />
                      <span>Add to Schedule</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDismissProposal(p)}
                      className="inline-flex h-7 cursor-pointer items-center rounded-lg border border-border px-2.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
          <DialogFooter className="border-t border-border pt-3">
            <button
              type="button"
              onClick={() => setProposalsOpen(false)}
              className={styles.newScheduleCta}
            >
              Done
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Concurrent Multi-Event Time-Slot Modal */}
      <Dialog
        open={Boolean(activeSlotModal)}
        onOpenChange={(open) => {
          if (!open) setActiveSlotModal(null);
        }}
      >
        <DialogContent className="p-5">
          {activeSlotModal ? (
            (() => {
              const slotHourLabel = formatHourLabel(activeSlotModal.hour);
              const slotDateLabel = formatReadableDate(
                fromDateKey(activeSlotModal.dateKey)
              );
              const slotItems = filteredEvents.filter(
                (ev) =>
                  ev.dateKey === activeSlotModal.dateKey &&
                  ev.startHour === activeSlotModal.hour
              );
              return (
                <div className="flex flex-col gap-3">
                  <DialogHeader className="pr-8">
                    <div className="flex items-center gap-2">
                      <DialogTitle>
                        {slotDateLabel} · {slotHourLabel}
                      </DialogTitle>
                      <span className={styles.slotCountChip}>
                        {slotItems.length} Scheduled
                      </span>
                    </div>
                    <DialogDescription>
                      All concurrent schedules in this hour slot.
                    </DialogDescription>
                  </DialogHeader>

                  <div className="flex max-h-[340px] flex-col gap-2 overflow-y-auto pr-1">
                    {slotItems.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border p-4 text-center text-[0.78rem] text-muted-foreground">
                        All items cleared from this slot.
                      </div>
                    ) : (
                      slotItems.map((ev) => {
                        const badge = CATEGORY_STYLES[ev.categoryKey];
                        const status = getEventLiveStatus(
                          ev,
                          realTodayKey,
                          minuteClock.totalMinutes
                        );
                        return (
                          <div
                            key={ev.id}
                            className={`flex flex-col gap-2 rounded-xl border border-border bg-card p-3 ${
                              status === "past" || status === "completed"
                                ? "opacity-55 grayscale"
                                : ""
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span
                                    className={styles.categoryChip}
                                    style={{
                                      background: badge.bg,
                                      color: badge.fg,
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "3px",
                                    }}
                                  >
                                    <CategoryIcon
                                      categoryKey={ev.categoryKey}
                                      size={10}
                                    />
                                    <span>{ev.categoryLabel}</span>
                                  </span>
                                  <PlatformBadge platform={ev.platform} />
                                  <span className="text-[0.68rem] text-muted-foreground">
                                    {ev.timeRangeLabel}
                                  </span>
                                </div>
                                <h4 className="mt-1 text-[0.82rem] font-bold text-foreground">
                                  {ev.title}
                                </h4>
                                {ev.notes ? (
                                  <p className="mt-0.5 text-[0.72rem] text-muted-foreground">
                                    {ev.notes}
                                  </p>
                                ) : null}
                              </div>

                              {ev.canEdit ? (
                                <button
                                  type="button"
                                  onClick={() => requestDeleteEvent(ev)}
                                  aria-label={`Cancel ${ev.title}`}
                                  className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-red-500/25 text-red-500 hover:bg-red-500/10"
                                >
                                  <Trash2 size={12} />
                                </button>
                              ) : null}
                            </div>

                            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                              <span className="text-[0.69rem] text-muted-foreground">
                                {PLATFORM_CONFIG[ev.platform]?.label}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveSlotModal(null);
                                    setSummaryEvent(ev);
                                  }}
                                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border bg-muted/40 px-2.5 text-[0.71rem] font-semibold text-foreground hover:border-indigo-400"
                                >
                                  Details
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleCardAction(ev, status)}
                                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border bg-muted/40 px-2.5 text-[0.71rem] font-semibold text-foreground hover:border-indigo-400"
                                >
                                  {status === "past" || status === "completed"
                                    ? "View Details"
                                    : status === "ongoing" &&
                                        ev.meetingLink &&
                                        isSafeHttpsUrl(ev.meetingLink)
                                      ? "Open Link"
                                      : ev.reminderSet
                                        ? "Reminder On"
                                        : "Set Reminder"}
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  <DialogFooter className="border-t border-border pt-3">
                    <button
                      type="button"
                      onClick={() => setActiveSlotModal(null)}
                      className="h-8 cursor-pointer rounded-lg border border-border bg-card px-3 text-[0.75rem] font-semibold text-foreground"
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const target = activeSlotModal;
                        setActiveSlotModal(null);
                        openQuickCreateAt(target.dateKey, target.hour);
                      }}
                      className={styles.newScheduleCta}
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span>Add to {slotHourLabel}</span>
                    </button>
                  </DialogFooter>
                </div>
              );
            })()
          ) : null}
        </DialogContent>
      </Dialog>
    </main>
  );
}

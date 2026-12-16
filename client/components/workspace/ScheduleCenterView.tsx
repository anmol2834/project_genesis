"use client";

import * as React from "react";
import {
  Bell,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  MoreHorizontal,
  PanelLeft,
  Plus,
  SlidersHorizontal,
  Trash2,
  Truck,
  Video,
} from "lucide-react";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { useWorkspaceAccess } from "./WorkspaceAccessContext";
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
  | "approval-gate";

export type SchedulePlatformKey = "meet" | "zoom" | "teams" | "dispatch";

export type LiveEventStatus = "past" | "ongoing" | "upcoming";

export interface ScheduleCalendarEvent {
  id: string;
  title: string;
  categoryKey: ScheduleCategoryKey;
  categoryLabel: string;
  platform: SchedulePlatformKey;
  dateKey: string; // YYYY-MM-DD
  startHour: number; // 0..23
  startMinute: number; // 0..59
  durationMinutes: number;
  timeRangeLabel: string;
  reminderSet: boolean;
  participants: readonly string[];
  notes: string;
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

const PICKER_YEARS = Array.from({ length: 7 }, (_, i) => 2024 + i);

// Full 24-hour grid ascending from bottom (12 AM at bottom -> 11 PM top -> 12:00 AM next day boundary at very top)
const HOURS_BOTTOM_UP = Array.from({ length: 24 }, (_, idx) => 23 - idx);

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

function formatSlotRange(startHour: number, startMinute: number, durationMin: number): string {
  const startTotal = startHour * 60 + startMinute;
  const endTotal = startTotal + durationMin;
  const fmt = (total: number) => {
    const wrapped = total % 1440;
    const hr24 = Math.floor(wrapped / 60);
    const min = String(wrapped % 60).padStart(2, "0");
    const period = hr24 >= 12 ? "PM" : "AM";
    const hr12 = hr24 % 12 || 12;
    return `${hr12}:${min} ${period}`;
  };
  return `${fmt(startTotal)} – ${fmt(endTotal)}`;
}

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
};

const AVATAR_COLORS = ["#6366f1", "#ec4899", "#0ea5e9", "#10b981", "#f97316"];

function buildSeedEventsForAnchor(today: Date): ScheduleCalendarEvent[] {
  const curHour = today.getHours();
  const prevHour = Math.max(0, curHour - 1);
  const nextHour = Math.min(23, curHour + 1);
  const key = (offset: number) => toDateKey(addDays(today, offset));

  return [
    // Real-time window around current hour so passed / live / upcoming are immediately visible!
    {
      id: "ev-live-prev",
      title: "Midnight EDI Inventory Batch",
      categoryKey: "product-ops",
      categoryLabel: "Catalog",
      platform: "dispatch",
      dateKey: key(0),
      startHour: prevHour,
      startMinute: 0,
      durationMinutes: 45,
      timeRangeLabel: formatSlotRange(prevHour, 0, 45),
      reminderSet: false,
      participants: ["AS", "SYS"],
      notes: "Completed overnight ERP SKU sync and price book indexing.",
    },
    {
      id: "ev-live-now",
      title: "Live Hub Operations & Alert Desk",
      categoryKey: "shipping-dispatch",
      categoryLabel: "Shipping",
      platform: "teams",
      dateKey: key(0),
      startHour: curHour,
      startMinute: 0,
      durationMinutes: 60,
      timeRangeLabel: formatSlotRange(curHour, 0, 60),
      reminderSet: true,
      participants: ["AS", "OPS", "LG"],
      notes: "Real-time buyer quote alerts and regional carrier dispatch monitoring.",
    },
    {
      id: "ev-live-next",
      title: "Early Shift Buyer SLA Handoff",
      categoryKey: "client-meeting",
      categoryLabel: "Client Calls",
      platform: "meet",
      dateKey: key(0),
      startHour: nextHour,
      startMinute: 0,
      durationMinutes: 45,
      timeRangeLabel: formatSlotRange(nextHour, 0, 45),
      reminderSet: false,
      participants: ["AS", "SL", "VR"],
      notes: "Upcoming shift briefing for priority enterprise RFQ drafts.",
    },
    // Surrounding days & daytime schedule (relative to today offset -3..-1 past, 0 today, +1 upcoming)
    {
      id: "ev-1",
      title: "Q4 Marketing & Offer Alignment",
      categoryKey: "sales-rfq",
      categoryLabel: "Sales & RFQs",
      platform: "meet",
      dateKey: key(-3),
      startHour: 9,
      startMinute: 0,
      durationMinutes: 60,
      timeRangeLabel: "9:00 – 10:00 AM",
      reminderSet: false,
      participants: ["AS", "RV", "KP", "NM"],
      notes: "Finalized Q4 partner volume rebates and freight waiver coupons for bulk buyers.",
    },
    {
      id: "ev-2",
      title: "Weekly Catalog & SKU Audit",
      categoryKey: "product-ops",
      categoryLabel: "Catalog",
      platform: "zoom",
      dateKey: key(-1),
      startHour: 9,
      startMinute: 30,
      durationMinutes: 30,
      timeRangeLabel: "9:30 – 10:00 AM",
      reminderSet: false,
      participants: ["AS", "PK", "DJ", "SM"],
      notes: "Verified 48V Flanged Actuator stock counts and IP66 technical datasheets.",
    },
    {
      id: "ev-3",
      title: "Morning RFQ Dispatch Standup",
      categoryKey: "product-ops",
      categoryLabel: "Catalog",
      platform: "zoom",
      dateKey: key(0),
      startHour: 9,
      startMinute: 0,
      durationMinutes: 45,
      timeRangeLabel: "9:00 – 9:45 AM",
      reminderSet: true,
      participants: ["AS", "MP", "TK"],
      notes: "Reviewed overnight RFQs from Bharat Heavy and synced Chakan bay readiness.",
    },
    {
      id: "ev-4",
      title: "Bharat Heavy RFQ Kickoff",
      categoryKey: "client-meeting",
      categoryLabel: "Client Calls",
      platform: "zoom",
      dateKey: key(-2),
      startHour: 10,
      startMinute: 0,
      durationMinutes: 45,
      timeRangeLabel: "10:00 – 10:45 AM",
      reminderSet: false,
      participants: ["AS", "BH", "VR", "SK"],
      notes: "Locked 14-day SLA delivery clause and approved GST 18% breakdown.",
    },
    {
      id: "ev-5",
      title: "Actuator Units Dispatch & Live Sync",
      categoryKey: "shipping-dispatch",
      categoryLabel: "Shipping",
      platform: "teams",
      dateKey: key(0),
      startHour: 10,
      startMinute: 0,
      durationMinutes: 60,
      timeRangeLabel: "10:00 – 11:00 AM",
      reminderSet: true,
      participants: ["AS", "LG", "DR", "KP"],
      notes: "4x Actuator Units loading at Bay 3 with automated buyer SMS + Teams alerts.",
    },
    {
      id: "ev-6",
      title: "Distributor Margin Review",
      categoryKey: "sales-rfq",
      categoryLabel: "Sales & RFQs",
      platform: "meet",
      dateKey: key(-2),
      startHour: 11,
      startMinute: 0,
      durationMinutes: 60,
      timeRangeLabel: "11:00 – 12:00 PM",
      reminderSet: false,
      participants: ["AS", "MR", "ND"],
      notes: "Reviewed tier-2 channel partner margin thresholds before issuing PDF quotes.",
    },
    {
      id: "ev-7",
      title: "Leadership Quote Governance",
      categoryKey: "approval-gate",
      categoryLabel: "Approvals",
      platform: "meet",
      dateKey: key(-1),
      startHour: 11,
      startMinute: 0,
      durationMinutes: 60,
      timeRangeLabel: "11:00 – 12:00 PM",
      reminderSet: false,
      participants: ["AS", "AK", "PG", "VP"],
      notes: "Confirmed dual sign-off workflow for quotations exceeding ₹30,000.",
    },
    {
      id: "ev-8",
      title: "Monthly Dispatch & Ops Townhall",
      categoryKey: "approval-gate",
      categoryLabel: "Approvals",
      platform: "teams",
      dateKey: key(1),
      startHour: 11,
      startMinute: 0,
      durationMinutes: 60,
      timeRangeLabel: "11:00 – 12:00 PM",
      reminderSet: false,
      participants: ["AS", "OPS", "QA"],
      notes: "Upcoming monthly review across warehousing, QA inspection, and enterprise SLAs.",
    },
    // 5 concurrent scheduled items on Today · 11 AM
    {
      id: "ev-12",
      title: "Bharat Heavy Bid Price Sync",
      categoryKey: "sales-rfq",
      categoryLabel: "Sales & RFQs",
      platform: "meet",
      dateKey: key(0),
      startHour: 11,
      startMinute: 0,
      durationMinutes: 25,
      timeRangeLabel: "11:00 – 11:25 AM",
      reminderSet: true,
      participants: ["AS", "BH", "SL"],
      notes: "Concurrent buyer pricing review for 48V actuator batch quote.",
    },
    {
      id: "ev-13",
      title: "Chakan Bay-2 Dispatch Handover",
      categoryKey: "shipping-dispatch",
      categoryLabel: "Shipping",
      platform: "dispatch",
      dateKey: key(0),
      startHour: 11,
      startMinute: 10,
      durationMinutes: 30,
      timeRangeLabel: "11:10 – 11:40 AM",
      reminderSet: false,
      participants: ["LG", "TR"],
      notes: "Docket & e-way bill handoff with Pune freight carrier.",
    },
    {
      id: "ev-14",
      title: "HubSpot Deal Pipeline Sync",
      categoryKey: "sales-rfq",
      categoryLabel: "Sales & RFQs",
      platform: "zoom",
      dateKey: key(0),
      startHour: 11,
      startMinute: 15,
      durationMinutes: 30,
      timeRangeLabel: "11:15 – 11:45 AM",
      reminderSet: false,
      participants: ["AS", "MK", "DJ"],
      notes: "Automated RFQ stage mapping with HubSpot & CRM webhooks.",
    },
    {
      id: "ev-15",
      title: "ISO Quality & Seal Audit Sign-off",
      categoryKey: "approval-gate",
      categoryLabel: "Approvals",
      platform: "teams",
      dateKey: key(0),
      startHour: 11,
      startMinute: 30,
      durationMinutes: 30,
      timeRangeLabel: "11:30 – 12:00 PM",
      reminderSet: false,
      participants: ["QA", "PK", "VR"],
      notes: "Final pre-shipment IP66 compliance sign-off before invoice release.",
    },
    {
      id: "ev-16",
      title: "Export Customs LUT Verification",
      categoryKey: "client-meeting",
      categoryLabel: "Client Calls",
      platform: "meet",
      dateKey: key(0),
      startHour: 11,
      startMinute: 40,
      durationMinutes: 20,
      timeRangeLabel: "11:40 – 12:00 PM",
      reminderSet: false,
      participants: ["AS", "EX", "FN"],
      notes: "0% GST export clearance verification call with UAE buyer desk.",
    },
    {
      id: "ev-9",
      title: "OEM Valve Technical Demo",
      categoryKey: "shipping-dispatch",
      categoryLabel: "Shipping",
      platform: "zoom",
      dateKey: key(-3),
      startHour: 12,
      startMinute: 0,
      durationMinutes: 45,
      timeRangeLabel: "12:00 – 12:45 PM",
      reminderSet: false,
      participants: ["AS", "TE", "BM"],
      notes: "Live torque calibration walk-through with client engineering leads.",
    },
    {
      id: "ev-10",
      title: "Buyer Alignment Call · DRF-1042",
      categoryKey: "client-meeting",
      categoryLabel: "Client Calls",
      platform: "teams",
      dateKey: key(0),
      startHour: 12,
      startMinute: 0,
      durationMinutes: 45,
      timeRangeLabel: "12:00 – 12:45 PM",
      reminderSet: false,
      participants: ["AS", "BH", "SL", "RK"],
      notes: "Confirm final human-approved draft terms & dispatch schedule with buyer procurement.",
    },
    {
      id: "ev-11",
      title: "Carrier Route & Freight Allocation",
      categoryKey: "shipping-dispatch",
      categoryLabel: "Shipping",
      platform: "dispatch",
      dateKey: key(1),
      startHour: 12,
      startMinute: 0,
      durationMinutes: 60,
      timeRangeLabel: "12:00 – 1:00 PM",
      reminderSet: false,
      participants: ["AS", "TR", "WH"],
      notes: "Confirm West-zone freight carrier dispatch manifest & docket alerts.",
    },
  ];
}

function getEventLiveStatus(
  ev: ScheduleCalendarEvent,
  liveNow: Date
): LiveEventStatus {
  const todayKey = toDateKey(liveNow);
  if (ev.dateKey < todayKey) return "past";
  if (ev.dateKey > todayKey) return "upcoming";
  const nowMinutes = liveNow.getHours() * 60 + liveNow.getMinutes();
  const evStart = ev.startHour * 60 + ev.startMinute;
  const evEnd = evStart + ev.durationMinutes;
  if (nowMinutes >= evEnd) return "past";
  if (nowMinutes >= evStart && nowMinutes < evEnd) return "ongoing";
  return "upcoming";
}

function PlatformBadge({ platform }: { platform: SchedulePlatformKey }) {
  if (platform === "meet") {
    return (
      <span
        className={styles.platformIconBadge}
        style={{ background: "rgba(22, 163, 74, 0.12)", color: "#16a34a" }}
        title="Google Meet"
      >
        <Video size={11} aria-hidden="true" />
      </span>
    );
  }
  if (platform === "zoom") {
    return (
      <span
        className={styles.platformIconBadge}
        style={{ background: "rgba(45, 140, 255, 0.14)", color: "#2d8cff" }}
        title="Zoom"
      >
        <Video size={11} aria-hidden="true" />
      </span>
    );
  }
  if (platform === "teams") {
    return (
      <span
        className={styles.platformIconBadge}
        style={{ background: "rgba(91, 95, 199, 0.16)", color: "#5b5fc7" }}
        title="Microsoft Teams"
      >
        <Video size={11} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span
      className={styles.platformIconBadge}
      style={{ background: "rgba(16, 185, 129, 0.14)", color: "#059669" }}
      title="Shipping Dispatch"
    >
      <Truck size={11} aria-hidden="true" />
    </span>
  );
}

const DEFAULT_FALLBACK_NOW = new Date(2026, 11, 7, 2, 50, 0);
const DEFAULT_SEED_EVENTS: readonly ScheduleCalendarEvent[] =
  buildSeedEventsForAnchor(DEFAULT_FALLBACK_NOW);

const scheduleMemoryCache = new Map<
  string,
  readonly ScheduleCalendarEvent[]
>();
const scheduleListeners = new Set<() => void>();

function subscribeSchedule(listener: () => void) {
  scheduleListeners.add(listener);
  return () => {
    scheduleListeners.delete(listener);
  };
}

function getScheduleSnapshot(
  storageKey: string
): readonly ScheduleCalendarEvent[] {
  const cached = scheduleMemoryCache.get(storageKey);
  if (cached) return cached;
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as ScheduleCalendarEvent[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          scheduleMemoryCache.set(storageKey, parsed);
          return parsed;
        }
      }
      const seeded = buildSeedEventsForAnchor(new Date());
      scheduleMemoryCache.set(storageKey, seeded);
      return seeded;
    } catch {
      // ignore storage errors
    }
  }
  return DEFAULT_SEED_EVENTS;
}

function getScheduleServerSnapshot(): readonly ScheduleCalendarEvent[] {
  return DEFAULT_SEED_EVENTS;
}

function writeScheduleEvents(
  storageKey: string,
  updater: (
    prev: readonly ScheduleCalendarEvent[]
  ) => readonly ScheduleCalendarEvent[]
) {
  const current = getScheduleSnapshot(storageKey);
  const next = updater(current);
  scheduleMemoryCache.set(storageKey, next);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  for (const listener of scheduleListeners) {
    listener();
  }
}

export function ScheduleCenterView() {
  const {
    workspaceId,
    companyName,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    showToast,
  } = useWorkspaceShell();

  // Per user and workspace, so people sharing a browser never see each other's schedule.
  const { user } = useWorkspaceAccess();
  const storageKey = `proxipilot.schedule.v3.${user.id}.${workspaceId}`;

  const events = React.useSyncExternalStore(
    subscribeSchedule,
    () => getScheduleSnapshot(storageKey),
    getScheduleServerSnapshot
  );

  // Live continuous wall-clock timer (updates every 1 second; rolls smoothly across midnight 12:00 AM)
  const [liveNow, setLiveNow] = React.useState<Date>(DEFAULT_FALLBACK_NOW);
  const lastTrackedDayKeyRef = React.useRef<string>(
    toDateKey(DEFAULT_FALLBACK_NOW)
  );

  // View window anchor date (col 3 = focused date by default, surrounded by -3..-1, 0, +1)
  const [anchorDate, setAnchorDate] = React.useState<Date>(
    () =>
      new Date(
        DEFAULT_FALLBACK_NOW.getFullYear(),
        DEFAULT_FALLBACK_NOW.getMonth(),
        DEFAULT_FALLBACK_NOW.getDate()
      )
  );
  const [pickerYear, setPickerYear] = React.useState<number>(
    DEFAULT_FALLBACK_NOW.getFullYear()
  );
  const [pickerMonth, setPickerMonth] = React.useState<number>(
    DEFAULT_FALLBACK_NOW.getMonth()
  );

  const [viewMode, setViewMode] = React.useState<"day" | "week" | "month">(
    "week"
  );
  const [categoryFilter, setCategoryFilter] = React.useState<
    "all" | ScheduleCategoryKey
  >("all");
  const [filterOpen, setFilterOpen] = React.useState(false);
  const [datePickerOpen, setDatePickerOpen] = React.useState(false);
  const [activeSlotModal, setActiveSlotModal] = React.useState<{
    dateKey: string;
    hour: number;
  } | null>(null);

  // Create new schedule modal
  const [createOpen, setCreateOpen] = React.useState(false);
  const [newTitle, setNewTitle] = React.useState("");
  const [newCategory, setNewCategory] =
    React.useState<ScheduleCategoryKey>("client-meeting");
  const [newPlatform, setNewPlatform] =
    React.useState<SchedulePlatformKey>("meet");
  const [newDateKey, setNewDateKey] = React.useState<string>(() =>
    toDateKey(DEFAULT_FALLBACK_NOW)
  );
  const [newHour, setNewHour] = React.useState<string>("11");
  const [newNotes, setNewNotes] = React.useState("");

  // Summary / Details modal
  const [summaryEvent, setSummaryEvent] =
    React.useState<ScheduleCalendarEvent | null>(null);

  // Card action dropdown
  const [openMenuId, setOpenMenuId] = React.useState<string | null>(null);

  const scrollerRef = React.useRef<HTMLDivElement | null>(null);
  const didAutoScrollRef = React.useRef(false);

  const scrollToLiveTime = React.useCallback((targetNow: Date, smooth: boolean) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const totalSeconds =
      targetNow.getHours() * 3600 +
      targetNow.getMinutes() * 60 +
      targetNow.getSeconds();
    const totalGridHeight = 24 * ROW_HEIGHT_PX;
    const yFromBottom = (totalSeconds / 86400) * totalGridHeight;
    const yFromTop = totalGridHeight - yFromBottom;
    const targetTop = Math.max(0, yFromTop - scroller.clientHeight * 0.55);
    scroller.scrollTo({
      top: targetTop,
      behavior: smooth ? "smooth" : "instant",
    });
  }, []);

  // Tick real-time clock continuously & auto-roll midnight -> next day
  React.useEffect(() => {
    const syncInitial = () => {
      const now = new Date();
      setLiveNow(now);
      const todayKey = toDateKey(now);
      lastTrackedDayKeyRef.current = todayKey;
      setAnchorDate(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
      setPickerYear(now.getFullYear());
      setPickerMonth(now.getMonth());
      setNewDateKey(todayKey);
      if (!didAutoScrollRef.current) {
        didAutoScrollRef.current = true;
        window.requestAnimationFrame(() => scrollToLiveTime(now, false));
      }
    };

    const rafId = window.requestAnimationFrame(syncInitial);
    const interval = window.setInterval(() => {
      const now = new Date();
      setLiveNow(now);
      const newTodayKey = toDateKey(now);
      if (newTodayKey !== lastTrackedDayKeyRef.current) {
        const prevKey = lastTrackedDayKeyRef.current;
        lastTrackedDayKeyRef.current = newTodayKey;
        // Automatically follow the new date at 12:00 AM midnight if user was viewing the previous today
        setAnchorDate((curr) =>
          toDateKey(curr) === prevKey
            ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
            : curr
        );
        window.requestAnimationFrame(() => scrollToLiveTime(now, true));
      }
    }, 1000);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearInterval(interval);
    };
  }, [scrollToLiveTime]);

  const realTodayKey = toDateKey(liveNow);
  const focusedDateKey = toDateKey(anchorDate);

  // Build 5-column window centered with anchorDate on index 3 (matching Fri-Sat-Sun-[Today]-Tue)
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

  // Live position of time line from bottom (0% = 12:00 AM start of day, 100% = 12:00 AM midnight top)
  const nowTotalSeconds =
    liveNow.getHours() * 3600 +
    liveNow.getMinutes() * 60 +
    liveNow.getSeconds();
  const liveBottomPct = Math.min(100, Math.max(0, (nowTotalSeconds / 86400) * 100));
  const liveClockText = formatLiveClock(liveNow);

  const openQuickCreateAt = (dateKey: string, hour: number) => {
    setNewDateKey(dateKey);
    setNewHour(String(hour));
    setNewTitle("");
    setNewNotes("");
    setCreateOpen(true);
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
    scrollToLiveTime(today, true);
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

  const handleCreateSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const cleanTitle = newTitle.trim();
    if (!cleanTitle) {
      showToast("Enter a meeting or shipping dispatch title");
      return;
    }

    const hourNum = Number(newHour);
    const created: ScheduleCalendarEvent = {
      id: `ev-${Date.now()}`,
      title: cleanTitle,
      categoryKey: newCategory,
      categoryLabel: CATEGORY_STYLES[newCategory].label,
      platform: newPlatform,
      dateKey: newDateKey,
      startHour: hourNum,
      startMinute: 0,
      durationMinutes: 60,
      timeRangeLabel: formatSlotRange(hourNum, 0, 60),
      reminderSet: true,
      participants: ["AS", "TM"],
      notes:
        newNotes.trim() ||
        `Scheduled in ${companyName} with Google Calendar, Clock, and Email reminders active.`,
    };

    writeScheduleEvents(storageKey, (prev) => [...prev, created]);
    setCreateOpen(false);
    showToast(
      `Scheduled "${cleanTitle}" on ${formatReadableDate(fromDateKey(newDateKey))}`
    );
  };

  const handleCardAction = (
    ev: ScheduleCalendarEvent,
    liveStatus: LiveEventStatus
  ) => {
    if (liveStatus === "past") {
      setSummaryEvent(ev);
      return;
    }
    if (liveStatus === "ongoing") {
      setSummaryEvent(ev);
      showToast(
        ev.platform === "dispatch"
          ? `Opened live dispatch tracking for "${ev.title}"`
          : `Joined live session: ${ev.title}`
      );
      return;
    }
    writeScheduleEvents(storageKey, (prev) =>
      prev.map((item) =>
        item.id === ev.id ? { ...item, reminderSet: !item.reminderSet } : item
      )
    );
    showToast(
      ev.reminderSet
        ? `Reminder turned off for "${ev.title}"`
        : `Reminder set (Calendar, Clock & Email) for "${ev.title}"`
    );
  };

  const handleDeleteEvent = (ev: ScheduleCalendarEvent) => {
    writeScheduleEvents(storageKey, (prev) =>
      prev.filter((item) => item.id !== ev.id)
    );
    setOpenMenuId(null);
    showToast(`Removed "${ev.title}" from schedule`);
  };

  // Full calendar grid for the picker's chosen (pickerYear, pickerMonth)
  const calendarDaysForPicker = React.useMemo(() => {
    const firstWeekday = new Date(pickerYear, pickerMonth, 1).getDay();
    const daysInMonth = new Date(pickerYear, pickerMonth + 1, 0).getDate();
    return { firstWeekday, daysInMonth };
  }, [pickerMonth, pickerYear]);

  const eventDatesSet = React.useMemo(
    () => new Set(filteredEvents.map((e) => e.dateKey)),
    [filteredEvents]
  );

  return (
    <main className={styles.scheduleStage}>
      <div className={styles.scheduleFrame}>
        {/* Top Page Title & Primary CTA Only */}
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
                Real-time schedule for buyer meetings, live operations &amp; shipping dispatches.
              </p>
            </div>
          </div>

          <div className={styles.headerRight}>
            <button
              type="button"
              onClick={() => openQuickCreateAt(focusedDateKey, liveNow.getHours())}
              className={styles.newScheduleCta}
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

        {/* Toolbar: Single Unified Smart Date Filter Dropdown (Month/Year selectable) + Week Stepper + Live Now | Day/Week/Month + Filter */}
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
                  {/* Month & Year Selectors + Month Arrows */}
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
                        <SelectTrigger size="sm" className="h-8 flex-1 px-2 text-[0.75rem] font-semibold">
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
                        <SelectTrigger size="sm" className="h-8 w-[84px] px-2 text-[0.75rem] font-semibold">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {PICKER_YEARS.map((yr) => (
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

                  {/* Weekday Headers */}
                  <div className="grid grid-cols-7 gap-1 text-center text-[0.65rem] font-semibold text-muted-foreground">
                    <span>Su</span>
                    <span>Mo</span>
                    <span>Tu</span>
                    <span>We</span>
                    <span>Th</span>
                    <span>Fr</span>
                    <span>Sa</span>
                  </div>

                  {/* Dynamic Full Month Calendar Grid */}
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
                      Today: {formatReadableDate(liveNow)}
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

            <button
              type="button"
              onClick={handleJumpToToday}
              className={styles.liveJumpBtn}
              title="Center on live running timeline"
            >
              <span className={styles.livePulseDot} aria-hidden="true" />
              <span>Live · {liveClockText}</span>
            </button>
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
                      <span>{CATEGORY_STYLES[catKey].label}</span>
                      {categoryFilter === catKey ? <Check size={13} /> : null}
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        </div>

        {/* Main Calendar Body (24-Hour Bottom-to-Top Progression -> Auto-wraps at 12 AM Midnight) */}
        <div ref={scrollerRef} className={styles.calendarBodyScroller}>
          {viewMode === "week" ? (
            <div className={styles.weekMatrixWrap}>
              {/* Day Columns Sticky Header */}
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

              {/* 24-Hour Bottom-to-Top Time Rows + Live Moving Time Line */}
              <div className={styles.timeGridContainer}>
                <div
                  className={styles.currentTimeLine}
                  style={{ bottom: `${liveBottomPct}%` }}
                  aria-hidden="true"
                >
                  <span className={styles.currentTimePill}>
                    {liveClockText}
                  </span>
                  <span className={styles.currentTimeRule} />
                </div>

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
                        col.isToday && hour < liveNow.getHours();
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
                                    s === "ongoing" ? 0 : s === "upcoming" ? 1 : 2;
                                  return (
                                    rank(getEventLiveStatus(a, liveNow)) -
                                    rank(getEventLiveStatus(b, liveNow))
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
                                liveNow
                              );

                              return (
                                <>
                                  <article
                                    key={primaryEv.id}
                                    className={`${styles.eventCard} ${
                                      liveStatus === "ongoing"
                                        ? styles.eventCardOngoing
                                        : liveStatus === "past"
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
                                          }}
                                        >
                                          {primaryEv.categoryLabel}
                                        </span>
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
                                              View Summary
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                handleDeleteEvent(primaryEv);
                                              }}
                                              className="flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-[0.74rem] font-medium text-red-500 hover:bg-red-500/10"
                                            >
                                              <Trash2 size={12} />
                                              <span>Remove</span>
                                            </button>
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
                                        {liveStatus === "ongoing"
                                          ? `Live · ${primaryEv.timeRangeLabel}`
                                          : primaryEv.timeRangeLabel}
                                      </span>
                                    </div>

                                    <div className={styles.avatarStackRow}>
                                      {primaryEv.participants
                                        .slice(0, 3)
                                        .map((initials, idx) => (
                                          <span
                                            key={`${primaryEv.id}-${initials}-${idx}`}
                                            className={styles.avatarBubble}
                                            style={{
                                              background:
                                                AVATAR_COLORS[
                                                  idx % AVATAR_COLORS.length
                                                ],
                                            }}
                                          >
                                            {initials}
                                          </span>
                                        ))}
                                      {primaryEv.participants.length > 3 ? (
                                        <span className={styles.avatarPlus}>
                                          +{primaryEv.participants.length - 3}
                                        </span>
                                      ) : null}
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
                                      {liveStatus === "past" ? (
                                        <span>View Summary</span>
                                      ) : liveStatus === "ongoing" ? (
                                        <span>
                                          {primaryEv.platform === "dispatch"
                                            ? "Track Dispatch"
                                            : "Join Meeting"}
                                        </span>
                                      ) : primaryEv.reminderSet ? (
                                        <>
                                          <Bell size={11} aria-hidden="true" />
                                          <span>Reminder Set</span>
                                        </>
                                      ) : (
                                        <span>Set Reminder</span>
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
                    openQuickCreateAt(focusedDateKey, liveNow.getHours())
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
                          const liveStatus = getEventLiveStatus(ev, liveNow);
                          return (
                            <div
                              key={ev.id}
                              className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 ${
                                liveStatus === "past" ? "opacity-55 grayscale" : ""
                              }`}
                            >
                              <div>
                                <span
                                  className={styles.categoryChip}
                                  style={{
                                    background:
                                      CATEGORY_STYLES[ev.categoryKey].bg,
                                    color: CATEGORY_STYLES[ev.categoryKey].fg,
                                  }}
                                >
                                  {ev.categoryLabel}
                                </span>
                                <div className="mt-1 text-[0.84rem] font-bold text-foreground">
                                  {ev.title}
                                </div>
                                <div className="text-[0.74rem] text-muted-foreground">
                                  {ev.timeRangeLabel} · {ev.notes}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleCardAction(ev, liveStatus)}
                                className={styles.dateAnchorBtn}
                              >
                                {liveStatus === "past"
                                  ? "View Summary"
                                  : liveStatus === "ongoing"
                                    ? "Join / Track"
                                    : ev.reminderSet
                                      ? "Reminder Set ✓"
                                      : "Set Reminder"}
                              </button>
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

      {/* Create New Schedule Modal */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="p-5">
          <form onSubmit={handleCreateSubmit} className="flex flex-col gap-4">
            <DialogHeader className="pr-8">
              <DialogTitle>Create Schedule Event</DialogTitle>
              <DialogDescription>
                Schedule a buyer call, internal meeting, or shipping dispatch for{" "}
                {companyName}.
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                <span>Event / Dispatch Title *</span>
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. Bharat Heavy RFQ Review or Chakan Dispatch"
                  className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.8rem] text-foreground outline-none focus:border-indigo-500"
                />
              </label>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Category</span>
                  <Select
                    value={newCategory}
                    onValueChange={(next) =>
                      setNewCategory(next as ScheduleCategoryKey)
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
                          {CATEGORY_STYLES[key].label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Channel / Logistics</span>
                  <Select
                    value={newPlatform}
                    onValueChange={(next) =>
                      setNewPlatform(next as SchedulePlatformKey)
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="meet">Google Meet</SelectItem>
                      <SelectItem value="zoom">Zoom</SelectItem>
                      <SelectItem value="teams">Microsoft Teams</SelectItem>
                      <SelectItem value="dispatch">Shipping Dispatch</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Date</span>
                  <input
                    type="date"
                    value={newDateKey}
                    onChange={(e) => setNewDateKey(e.target.value)}
                    className="h-9 w-full rounded-[10px] border border-border bg-card px-2.5 text-[0.78rem] text-foreground outline-none focus:border-indigo-500"
                  />
                </label>

                <div className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                  <span>Start Slot</span>
                  <Select value={newHour} onValueChange={setNewHour}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 24 }, (_, hr) => (
                        <SelectItem key={hr} value={String(hr)}>
                          {formatHourLabel(hr)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <label className="flex flex-col gap-1 text-[0.74rem] font-semibold text-muted-foreground">
                <span>Agenda / Dispatch Notes</span>
                <input
                  type="text"
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder="Optional attendee context, docket ID, or RFQ ref..."
                  className="h-9 w-full rounded-[10px] border border-border bg-card px-3 text-[0.8rem] text-foreground outline-none focus:border-indigo-500"
                />
              </label>
            </div>

            <DialogFooter className="border-t border-border pt-3">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="h-8 cursor-pointer rounded-lg border border-border bg-card px-3 text-[0.75rem] font-semibold text-foreground"
              >
                Cancel
              </button>
              <button type="submit" className={styles.newScheduleCta}>
                <Check size={14} aria-hidden="true" />
                <span>Create Schedule</span>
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
                <div className="flex items-center gap-2">
                  <span
                    className={styles.categoryChip}
                    style={{
                      background: CATEGORY_STYLES[summaryEvent.categoryKey].bg,
                      color: CATEGORY_STYLES[summaryEvent.categoryKey].fg,
                    }}
                  >
                    {summaryEvent.categoryLabel}
                  </span>
                  <PlatformBadge platform={summaryEvent.platform} />
                </div>
                <DialogTitle className="mt-1">{summaryEvent.title}</DialogTitle>
                <DialogDescription>
                  {formatReadableDate(fromDateKey(summaryEvent.dateKey))} ·{" "}
                  {summaryEvent.timeRangeLabel}
                </DialogDescription>
              </DialogHeader>

              <div className="rounded-xl border border-border bg-muted/35 p-3 text-[0.78rem] leading-relaxed text-foreground">
                {summaryEvent.notes}
              </div>

              <div className="flex items-center justify-between text-[0.74rem] text-muted-foreground">
                <span>
                  Participants: {summaryEvent.participants.join(", ")}
                </span>
                <span>
                  Alarms:{" "}
                  {summaryEvent.reminderSet
                    ? "Calendar · Clock · Email Active"
                    : "Standard"}
                </span>
              </div>

              <DialogFooter className="border-t border-border pt-3">
                <button
                  type="button"
                  onClick={() => handleDeleteEvent(summaryEvent)}
                  className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-red-500/30 px-2.5 text-[0.74rem] font-semibold text-red-500 hover:bg-red-500/10"
                >
                  <Trash2 size={13} />
                  <span>Delete</span>
                </button>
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

      {/* Concurrent Multi-Event Time-Slot Drawer/Modal */}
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
                      All concurrent meetings and shipping dispatches in this hour slot.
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
                        const status = getEventLiveStatus(ev, liveNow);
                        return (
                          <div
                            key={ev.id}
                            className={`flex flex-col gap-2 rounded-xl border border-border bg-card p-3 ${
                              status === "past" ? "opacity-55 grayscale" : ""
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
                                    }}
                                  >
                                    {ev.categoryLabel}
                                  </span>
                                  <PlatformBadge platform={ev.platform} />
                                  <span className="text-[0.68rem] text-muted-foreground">
                                    {ev.timeRangeLabel}
                                  </span>
                                </div>
                                <h4 className="mt-1 text-[0.82rem] font-bold text-foreground">
                                  {ev.title}
                                </h4>
                                <p className="mt-0.5 text-[0.72rem] text-muted-foreground">
                                  {ev.notes}
                                </p>
                              </div>

                              <button
                                type="button"
                                onClick={() => handleDeleteEvent(ev)}
                                aria-label={`Remove ${ev.title}`}
                                className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-red-500/25 text-red-500 hover:bg-red-500/10"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>

                            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                              <span className="text-[0.69rem] text-muted-foreground">
                                {ev.participants.join(", ")}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCardAction(ev, status)}
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border bg-muted/40 px-2.5 text-[0.71rem] font-semibold text-foreground hover:border-indigo-400"
                              >
                                {status === "past"
                                  ? "View Summary"
                                  : status === "ongoing"
                                    ? "Join / Track"
                                    : ev.reminderSet
                                      ? "Reminder Set ✓"
                                      : "Set Reminder"}
                              </button>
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

"use client";

import * as React from "react";
import { Check, ChevronRight, Clock, Copy } from "lucide-react";
import { cn } from "cn";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type DayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export interface DaySchedule {
  open: boolean;
  start: string;
  end: string;
}

export interface BusinessHoursConfig {
  days: Record<DayKey, DaySchedule>;
}

const DAYS_META: ReadonlyArray<{
  key: DayKey;
  short: string;
  label: string;
}> = [
  { key: "mon", short: "Mon", label: "Monday" },
  { key: "tue", short: "Tue", label: "Tuesday" },
  { key: "wed", short: "Wed", label: "Wednesday" },
  { key: "thu", short: "Thu", label: "Thursday" },
  { key: "fri", short: "Fri", label: "Friday" },
  { key: "sat", short: "Sat", label: "Saturday" },
  { key: "sun", short: "Sun", label: "Sunday" },
];

const TIME_OPTIONS: readonly string[] = (() => {
  const slots: string[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    for (const minute of [0, 30]) {
      const period = hour >= 12 ? "PM" : "AM";
      const displayHour = hour % 12 === 0 ? 12 : hour % 12;
      const hh = String(displayHour).padStart(2, "0");
      const mm = String(minute).padStart(2, "0");
      slots.push(`${hh}:${mm} ${period}`);
    }
  }
  slots.push("11:59 PM");
  return slots;
})();

export const DEFAULT_BUSINESS_HOURS: BusinessHoursConfig = {
  days: {
    mon: { open: true, start: "09:30 AM", end: "06:30 PM" },
    tue: { open: true, start: "09:30 AM", end: "06:30 PM" },
    wed: { open: true, start: "09:30 AM", end: "06:30 PM" },
    thu: { open: true, start: "09:30 AM", end: "06:30 PM" },
    fri: { open: true, start: "09:30 AM", end: "06:30 PM" },
    sat: { open: true, start: "10:00 AM", end: "02:00 PM" },
    sun: { open: false, start: "09:30 AM", end: "06:30 PM" },
  },
};

export function getOpenDayCount(config: BusinessHoursConfig): number {
  return DAYS_META.filter((d) => config.days[d.key].open).length;
}

export function formatBusinessHoursSummary(
  config: BusinessHoursConfig
): string {
  const openDays = DAYS_META.filter((d) => config.days[d.key].open);
  if (openDays.length === 0) {
    return "No open days selected";
  }

  const all24x7 =
    openDays.length === 7 &&
    openDays.every(
      (d) =>
        config.days[d.key].start === "12:00 AM" &&
        config.days[d.key].end === "11:59 PM"
    );
  if (all24x7) {
    return "Open 24/7 (Mon–Sun)";
  }

  const groups: Array<{
    startDay: string;
    endDay: string;
    timing: string;
  }> = [];

  for (const day of DAYS_META) {
    const slot = config.days[day.key];
    if (!slot.open) continue;
    const timing = `${slot.start}–${slot.end}`;
    const last = groups[groups.length - 1];
    const prevIdx =
      last && DAYS_META.findIndex((d) => d.short === last.endDay);
    const curIdx = DAYS_META.findIndex((d) => d.key === day.key);
    if (last && last.timing === timing && prevIdx === curIdx - 1) {
      last.endDay = day.short;
    } else {
      groups.push({ startDay: day.short, endDay: day.short, timing });
    }
  }

  return groups
    .map((g) =>
      g.startDay === g.endDay
        ? `${g.startDay} ${g.timing}`
        : `${g.startDay}–${g.endDay} ${g.timing}`
    )
    .join(" · ");
}

export function formatDetailedScheduleLines(
  config: BusinessHoursConfig
): string[] {
  return DAYS_META.map((day) => {
    const s = config.days[day.key];
    return s.open
      ? `${day.short}: ${s.start} – ${s.end}`
      : `${day.short}: Closed`;
  });
}

interface BusinessHoursPickerProps {
  value: BusinessHoursConfig;
  configured: boolean;
  hasError?: boolean;
  onChange: (next: BusinessHoursConfig) => void;
  onConfirm?: () => void;
}

export function BusinessHoursPicker({
  value,
  configured,
  hasError = false,
  onChange,
  onConfirm,
}: BusinessHoursPickerProps) {
  const [open, setOpen] = React.useState(false);

  const openCount = getOpenDayCount(value);
  const summaryText = configured
    ? formatBusinessHoursSummary(value)
    : "Select working days & timings...";

  const toggleDay = (dayKey: DayKey) => {
    const current = value.days[dayKey];
    onChange({
      days: {
        ...value.days,
        [dayKey]: {
          ...current,
          open: !current.open,
        },
      },
    });
  };

  const updateDayTime = (
    dayKey: DayKey,
    field: "start" | "end",
    nextTime: string
  ) => {
    onChange({
      days: {
        ...value.days,
        [dayKey]: {
          ...value.days[dayKey],
          [field]: nextTime,
        },
      },
    });
  };

  const applyFirstOpenToAllOpen = (sourceKey: DayKey) => {
    const source = value.days[sourceKey];
    const updated = { ...value.days };
    for (const day of DAYS_META) {
      if (updated[day.key].open) {
        updated[day.key] = {
          ...updated[day.key],
          start: source.start,
          end: source.end,
        };
      }
    }
    onChange({ days: updated });
  };

  const firstOpenDayKey = DAYS_META.find((d) => value.days[d.key].open)?.key;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          data-invalid={hasError ? "true" : undefined}
          className={cn(
            "group flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] border bg-card px-3 py-2 text-left transition-all outline-none focus-visible:border-indigo-500 focus-visible:ring-[3px] focus-visible:ring-indigo-500/20",
            hasError
              ? "border-destructive ring-2 ring-destructive/15"
              : "border-border hover:border-indigo-400/70"
          )}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-400">
              <Clock className="size-3.5" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  "block truncate text-[0.8rem] font-semibold",
                  configured ? "text-foreground" : "text-muted-foreground"
                )}
              >
                {summaryText}
              </span>
              <span className="block truncate text-[0.7rem] text-muted-foreground">
                {configured
                  ? `${openCount} open ${openCount === 1 ? "day" : "days"}/week · Click to edit hours`
                  : "Click to select open days and timings"}
              </span>
            </span>
          </span>

          <span className="flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/60 px-2.5 py-1 text-[0.71rem] font-semibold text-foreground transition-colors group-hover:border-indigo-400/70">
            <span>{configured ? "Edit" : "Set Hours"}</span>
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </span>
        </button>
      </DialogTrigger>

      <DialogContent className="p-5">
        <DialogHeader className="pr-8">
          <div className="flex items-center gap-2">
            <DialogTitle>Business Hours</DialogTitle>
            <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[0.68rem] font-semibold text-indigo-600 dark:text-indigo-400">
              {openCount}/7 Active
            </span>
          </div>
          <DialogDescription>
            Tap days to toggle open/closed and set timings for each working day.
          </DialogDescription>
        </DialogHeader>

        {/* Quick Day Toggle Bar */}
        <div className="flex w-full min-w-0 items-center justify-between gap-1 rounded-xl border border-border bg-muted/35 p-1.5">
          {DAYS_META.map((day) => {
            const isOpen = value.days[day.key].open;
            return (
              <button
                key={day.key}
                type="button"
                title={`Toggle ${day.label}`}
                onClick={() => toggleDay(day.key)}
                className={cn(
                  "flex h-8 flex-1 cursor-pointer items-center justify-center rounded-lg text-[0.72rem] font-bold transition-all",
                  isOpen
                    ? "bg-indigo-600 text-white shadow-xs dark:bg-indigo-500"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                {day.short}
              </button>
            );
          })}
        </div>

        {/* Per-Day Timings List */}
        <div className="flex max-h-[320px] w-full min-w-0 flex-col gap-1.5 overflow-x-hidden overflow-y-auto pr-0.5">
          {DAYS_META.map((day) => {
            const slot = value.days[day.key];
            const isFirstOpen = day.key === firstOpenDayKey;
            return (
              <div
                key={day.key}
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 transition-colors",
                  slot.open
                    ? "border-border bg-card"
                    : "border-transparent bg-muted/25 opacity-75"
                )}
              >
                <button
                  type="button"
                  onClick={() => toggleDay(day.key)}
                  className="flex min-w-[82px] cursor-pointer items-center gap-2 text-left"
                >
                  <span
                    className={cn(
                      "size-2 rounded-full",
                      slot.open ? "bg-emerald-500" : "bg-muted-foreground/40"
                    )}
                  />
                  <span className="text-[0.76rem] font-semibold text-foreground">
                    {day.short}
                  </span>
                  <span className="text-[0.68rem] text-muted-foreground">
                    {slot.open ? "Open" : "Off"}
                  </span>
                </button>

                {slot.open ? (
                  <div className="flex flex-1 flex-wrap items-center justify-end gap-1.5">
                    <Select
                      value={slot.start}
                      onValueChange={(nextStart) =>
                        updateDayTime(day.key, "start", nextStart)
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        className="h-7 w-[104px] px-2 text-[0.73rem]"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TIME_OPTIONS.map((t) => (
                          <SelectItem key={`${day.key}-s-${t}`} value={t}>
                            {t}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <span className="text-[0.7rem] text-muted-foreground">
                      to
                    </span>

                    <Select
                      value={slot.end}
                      onValueChange={(nextEnd) =>
                        updateDayTime(day.key, "end", nextEnd)
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        className="h-7 w-[104px] px-2 text-[0.73rem]"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TIME_OPTIONS.map((t) => (
                          <SelectItem key={`${day.key}-e-${t}`} value={t}>
                            {t}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    {isFirstOpen && openCount > 1 ? (
                      <button
                        type="button"
                        title="Apply this timing to all open days"
                        onClick={() => applyFirstOpenToAllOpen(day.key)}
                        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border bg-muted/40 px-1.5 text-[0.68rem] font-semibold text-muted-foreground transition-colors hover:border-indigo-400 hover:text-foreground"
                      >
                        <Copy className="size-3" aria-hidden="true" />
                        <span>All</span>
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <span className="text-[0.72rem] text-muted-foreground">
                    Closed
                  </span>
                )}
              </div>
            );
          })}
        </div>

        <DialogFooter className="w-full min-w-0 border-t border-border pt-3">
          <span className="min-w-0 flex-1 truncate text-[0.72rem] text-muted-foreground">
            {openCount === 0
              ? "Select at least 1 open day"
              : formatBusinessHoursSummary(value)}
          </span>
          <button
            type="button"
            disabled={openCount === 0}
            onClick={() => {
              onConfirm?.();
              setOpen(false);
            }}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-[0.76rem] font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Check className="size-3.5" aria-hidden="true" />
            <span>Save Hours</span>
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

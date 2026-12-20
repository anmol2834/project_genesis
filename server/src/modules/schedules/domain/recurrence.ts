/**
 * Explicitly supported RFC 5545 recurrence subset:
 *   FREQ=DAILY | WEEKLY | MONTHLY | YEARLY
 *   INTERVAL=<1..52>
 *   BYDAY=SU,MO,TU,WE,TH,FR,SA
 *   BYMONTHDAY=<1..31>
 *   COUNT=<1..730>
 *   UNTIL=YYYYMMDD or YYYYMMDDTHHMMSSZ
 *
 * Preserves local wall-clock time across DST transitions using IANA timezone
 * conversion. Handles month-end dates and leap days safely without drifting.
 */
import {
  addCalendarDays,
  formatIsoDate,
  getIsoWeekday,
  isValidCalendarDate,
  localDateTimeToUtc,
  pad2,
  parseIsoDate,
} from './time-resolver.js';

export type RecurrenceFreq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

const BYDAY_TO_JS: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

export interface ParsedRRule {
  freq: RecurrenceFreq;
  interval: number;
  byDay: number[] | null; // 0..6
  byMonthDay: number | null; // 1..31
  count: number | null;
  untilIsoDate: string | null;
  untilUtcMs: number | null;
}

export function parseRRule(raw: string | null | undefined): ParsedRRule | null {
  if (!raw || !raw.trim()) return null;
  const clean = raw.trim().replace(/^RRULE:/i, '').toUpperCase();
  const pairs = clean.split(';').filter(Boolean);
  let freq: RecurrenceFreq | null = null;
  let interval = 1;
  let byDay: number[] | null = null;
  let byMonthDay: number | null = null;
  let count: number | null = null;
  let untilIsoDate: string | null = null;
  let untilUtcMs: number | null = null;

  for (const part of pairs) {
    const [k, v] = part.split('=');
    if (!k || !v) continue;
    switch (k) {
      case 'FREQ':
        if (v === 'DAILY' || v === 'WEEKLY' || v === 'MONTHLY' || v === 'YEARLY') {
          freq = v;
        } else {
          throw new Error(`Unsupported recurrence FREQ: ${v}`);
        }
        break;
      case 'INTERVAL': {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 52) {
          throw new Error(`Invalid recurrence INTERVAL: ${v}`);
        }
        interval = n;
        break;
      }
      case 'BYDAY': {
        const codes = v.split(',').map((c) => c.trim());
        const nums: number[] = [];
        for (const c of codes) {
          const mapped = BYDAY_TO_JS[c];
          if (mapped === undefined) throw new Error(`Unsupported BYDAY value: ${c}`);
          if (!nums.includes(mapped)) nums.push(mapped);
        }
        byDay = nums.sort((a, b) => a - b);
        break;
      }
      case 'BYMONTHDAY': {
        const d = Number(v);
        if (!Number.isInteger(d) || d < 1 || d > 31) {
          throw new Error(`Invalid BYMONTHDAY value: ${v}`);
        }
        byMonthDay = d;
        break;
      }
      case 'COUNT': {
        const c = Number(v);
        if (!Number.isInteger(c) || c < 1 || c > 730) {
          throw new Error(`Invalid recurrence COUNT: ${v}`);
        }
        count = c;
        break;
      }
      case 'UNTIL': {
        const mDate = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/.exec(v);
        if (!mDate) throw new Error(`Invalid recurrence UNTIL: ${v}`);
        const y = Number(mDate[1]);
        const mo = Number(mDate[2]);
        const d = Number(mDate[3]);
        if (!isValidCalendarDate(y, mo, d)) throw new Error(`Invalid UNTIL calendar date: ${v}`);
        untilIsoDate = formatIsoDate(y, mo, d);
        if (mDate[4]) {
          untilUtcMs = Date.UTC(y, mo - 1, d, Number(mDate[4]), Number(mDate[5]), Number(mDate[6]));
        }
        break;
      }
      default:
        // Ignore unsupported optional parameters safely rather than silently misinterpreting
        break;
    }
  }

  if (!freq) throw new Error(`RRULE missing required FREQ: ${raw}`);
  return { freq, interval, byDay, byMonthDay, count, untilIsoDate, untilUtcMs };
}

export function buildOccurrenceKey(localDate: string, localTime: string | null): string {
  return localTime ? `${localDate}T${localTime}` : localDate;
}

export interface ExpandedOccurrence {
  occurrenceKey: string;
  localStartDate: string;
  localEndDate: string | null;
  localStartTime: string | null;
  startAt: Date | null;
  endAt: Date | null;
  durationMinutes: number | null;
}

export interface ExpandSeriesInput {
  localStartDate: string;
  localEndDate: string | null;
  localStartTime: string | null;
  durationMinutes: number | null;
  timezone: string;
  dateOnly: boolean;
  allDay: boolean;
  rrule: string | null;
  rangeFromDate: string; // inclusive YYYY-MM-DD
  rangeToDate: string; // inclusive YYYY-MM-DD
  maxOccurrences?: number;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Expands a single entry or RFC 5545 recurring series within [rangeFromDate, rangeToDate].
 * Strictly bounded by maxOccurrences (default 366) to prevent pathological loops.
 */
export function expandScheduleOccurrences(input: ExpandSeriesInput): ExpandedOccurrence[] {
  const maxOut = Math.min(input.maxOccurrences ?? 366, 730);
  const startParts = parseIsoDate(input.localStartDate);
  if (!startParts) return [];

  const toOccurrence = (occDate: string): ExpandedOccurrence => {
    const key = buildOccurrenceKey(occDate, input.dateOnly ? null : input.localStartTime);
    if (input.dateOnly || !input.localStartTime) {
      // End-exclusive local date span for date-only/all-day items
      let spanDays = 1;
      if (input.localEndDate && input.localEndDate > input.localStartDate) {
        const sMs = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
        const ep = parseIsoDate(input.localEndDate);
        if (ep) {
          const eMs = Date.UTC(ep.year, ep.month - 1, ep.day);
          spanDays = Math.max(1, Math.round((eMs - sMs) / 86_400_000));
        }
      }
      return {
        occurrenceKey: key,
        localStartDate: occDate,
        localEndDate: addCalendarDays(occDate, spanDays),
        localStartTime: null,
        startAt: null,
        endAt: null,
        durationMinutes: null,
      };
    }

    const res = localDateTimeToUtc(occDate, input.localStartTime, input.timezone);
    const dur = input.durationMinutes ?? 0;
    const endAt = new Date(res.utc.getTime() + dur * 60_000);
    return {
      occurrenceKey: key,
      localStartDate: occDate,
      localEndDate: null,
      localStartTime: res.adjustedLocalTime ?? input.localStartTime,
      startAt: res.utc,
      endAt,
      durationMinutes: input.durationMinutes,
    };
  };

  if (!input.rrule) {
    // Non-recurring: include if date span intersects [rangeFromDate, rangeToDate]
    const occ = toOccurrence(input.localStartDate);
    const endDateForRange = occ.localEndDate ? addCalendarDays(occ.localEndDate, -1) : occ.localStartDate;
    if (endDateForRange < input.rangeFromDate || occ.localStartDate > input.rangeToDate) {
      // Check cross-midnight timed events ending in rangeFromDate
      if (occ.startAt && occ.endAt) {
        const nextDay = addCalendarDays(occ.localStartDate, 1);
        if (nextDay === input.rangeFromDate && occ.endAt.getTime() > occ.startAt.getTime()) {
          return [occ];
        }
      }
      return [];
    }
    return [occ];
  }

  const rule = parseRRule(input.rrule);
  if (!rule) return [];

  const results: ExpandedOccurrence[] = [];
  let generatedCount = 0;

  const pushIfValid = (candDate: string): 'continue' | 'stop' => {
    if (candDate < input.localStartDate) return 'continue';
    if (rule.untilIsoDate && candDate > rule.untilIsoDate) return 'stop';
    if (rule.count !== null && generatedCount >= rule.count) return 'stop';
    if (candDate > input.rangeToDate) return 'stop';

    const occ = toOccurrence(candDate);
    if (rule.untilUtcMs !== null && occ.startAt && occ.startAt.getTime() > rule.untilUtcMs) {
      return 'stop';
    }

    generatedCount += 1;
    if (candDate >= input.rangeFromDate && candDate <= input.rangeToDate) {
      results.push(occ);
      if (results.length >= maxOut) return 'stop';
    }
    return 'continue';
  };

  const MAX_STEPS = 4_000;
  if (rule.freq === 'DAILY') {
    let cur = input.localStartDate;
    for (let i = 0; i < MAX_STEPS; i += 1) {
      if (pushIfValid(cur) === 'stop') break;
      cur = addCalendarDays(cur, rule.interval);
    }
  } else if (rule.freq === 'WEEKLY') {
    const startWd = getIsoWeekday(input.localStartDate);
    const targetDays = rule.byDay && rule.byDay.length > 0 ? rule.byDay : [startWd];
    // Start of week (Sunday) containing localStartDate
    let weekSunday = addCalendarDays(input.localStartDate, -startWd);
    for (let w = 0; w < MAX_STEPS; w += 1) {
      let stopped = false;
      for (const wd of targetDays) {
        const cand = addCalendarDays(weekSunday, wd);
        if (pushIfValid(cand) === 'stop') {
          stopped = true;
          break;
        }
      }
      if (stopped) break;
      weekSunday = addCalendarDays(weekSunday, 7 * rule.interval);
    }
  } else if (rule.freq === 'MONTHLY') {
    const targetDay = rule.byMonthDay ?? startParts.day;
    let year = startParts.year;
    let month = startParts.month;
    for (let m = 0; m < MAX_STEPS; m += 1) {
      const dim = daysInMonth(year, month);
      // Policy: skip months lacking targetDay (e.g. Feb 30/31) per RFC 5545 BYMONTHDAY semantics
      if (targetDay <= dim) {
        const cand = formatIsoDate(year, month, targetDay);
        if (pushIfValid(cand) === 'stop') break;
      }
      const nextTotalMonths = year * 12 + (month - 1) + rule.interval;
      year = Math.floor(nextTotalMonths / 12);
      month = (nextTotalMonths % 12) + 1;
      if (formatIsoDate(year, month, 1) > input.rangeToDate) break;
    }
  } else if (rule.freq === 'YEARLY') {
    let year = startParts.year;
    for (let yStep = 0; yStep < 100; yStep += 1) {
      // Leap day (Feb 29): occurs only in leap years per RFC 5545
      if (isValidCalendarDate(year, startParts.month, startParts.day)) {
        const cand = formatIsoDate(year, startParts.month, startParts.day);
        if (pushIfValid(cand) === 'stop') break;
      }
      year += rule.interval;
      if (formatIsoDate(year, 1, 1) > input.rangeToDate) break;
    }
  }

  return results;
}

/** Formats an RRULE UNTIL clause cleanly for splitting a series on `this_and_future`. */
export function setRRuleUntilDate(rrule: string, untilIsoDate: string): string {
  const clean = rrule
    .trim()
    .replace(/^RRULE:/i, '')
    .split(';')
    .filter((p) => p && !/^UNTIL=/i.test(p) && !/^COUNT=/i.test(p));
  const compact = untilIsoDate.replace(/-/g, '');
  clean.push(`UNTIL=${compact}`);
  return clean.join(';');
}

export function formatRecurrenceSummary(rrule: string | null | undefined): string | null {
  if (!rrule) return null;
  try {
    const p = parseRRule(rrule);
    if (!p) return null;
    const unit =
      p.freq === 'DAILY'
        ? p.interval === 1
          ? 'Daily'
          : `Every ${p.interval} days`
        : p.freq === 'WEEKLY'
          ? p.interval === 1
            ? 'Weekly'
            : `Every ${p.interval} weeks`
          : p.freq === 'MONTHLY'
            ? p.interval === 1
              ? 'Monthly'
              : `Every ${p.interval} months`
            : p.interval === 1
              ? 'Yearly'
              : `Every ${p.interval} years`;
    const suffix = p.count ? ` (${p.count} times)` : p.untilIsoDate ? ` (until ${p.untilIsoDate})` : '';
    return `${unit}${suffix}`;
  } catch {
    return rrule;
  }
}

export function describeTimeParts(date: Date, tz: string): string {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  return `${map.year}-${map.month}-${map.day}T${pad2(Number(map.hour))}:${pad2(Number(map.minute))}`;
}

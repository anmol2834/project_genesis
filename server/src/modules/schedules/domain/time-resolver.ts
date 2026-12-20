/**
 * Timezone-aware date/time validation, IANA conversion (DST-safe),
 * English/Hindi/Hinglish temporal parsing, and interval conflict math.
 */

export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Kolkata';

export interface WallClockParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number; // 0..59
  second: number; // 0..59
}

export interface LocalToUtcResult {
  utc: Date;
  status: 'exact' | 'nonexistent_dst_gap' | 'ambiguous_dst_overlap';
  adjustedLocalTime?: string;
  alternativeUtc?: Date;
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Validates that a timezone is a genuine supported IANA identifier. */
export function isValidIanaTimezone(tz: string | null | undefined): boolean {
  if (!tz || typeof tz !== 'string') return false;
  const clean = tz.trim();
  if (!clean || clean.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: clean }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

/** Strict real-calendar validation (rejects 31 Feb, 30 Feb, 31 Apr, non-leap 29 Feb). */
export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1970 || year > 2199 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() + 1 === month &&
    probe.getUTCDate() === day
  );
}

export function formatIsoDate(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function parseIsoDate(iso: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!isValidCalendarDate(y, mo, d)) return null;
  return { year: y, month: mo, day: d };
}

export function addCalendarDays(isoDate: string, deltaDays: number): string {
  const p = parseIsoDate(isoDate);
  if (!p) throw new Error(`Invalid ISO date: ${isoDate}`);
  const dt = new Date(Date.UTC(p.year, p.month - 1, p.day + deltaDays));
  return formatIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function getIsoWeekday(isoDate: string): number {
  const p = parseIsoDate(isoDate);
  if (!p) throw new Error(`Invalid ISO date: ${isoDate}`);
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay(); // 0=Sun..6=Sat
}

/** Converts a UTC Date to local wall-clock parts in an IANA timezone. */
export function utcToZonedParts(date: Date, timeZone: string): WallClockParts {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(date);
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = Number(p.value);
  }
  return {
    year: map.year ?? 1970,
    month: map.month ?? 1,
    day: map.day ?? 1,
    hour: (map.hour ?? 0) % 24,
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  };
}

/** Computes timezone UTC offset in minutes at a given UTC instant (positive east of UTC, e.g. +330 for Asia/Kolkata). */
export function getTimezoneOffsetMinutes(utcDate: Date, timeZone: string): number {
  const zp = utcToZonedParts(utcDate, timeZone);
  const asUtcMs = Date.UTC(zp.year, zp.month - 1, zp.day, zp.hour, zp.minute, zp.second);
  return Math.round((asUtcMs - utcDate.getTime()) / 60_000);
}

/**
 * Converts local wall-clock date + time in an IANA timezone to UTC while detecting
 * DST nonexistent gaps (spring forward) and ambiguous repeated hours (fall back).
 */
export function localDateTimeToUtc(
  isoDate: string,
  localTime: string,
  timeZone: string,
): LocalToUtcResult {
  const d = parseIsoDate(isoDate);
  const t = /^(\d{2}):(\d{2})$/.exec(localTime.trim());
  if (!d || !t) throw new Error(`Invalid local date/time: ${isoDate} ${localTime}`);
  const hour = Number(t[1]);
  const minute = Number(t[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`Invalid local time: ${localTime}`);
  }

  const targetAsUtcMs = Date.UTC(d.year, d.month - 1, d.day, hour, minute, 0);

  // Probe surrounding offsets (-12h / +12h) to detect DST transitions reliably
  const offsetBefore = getTimezoneOffsetMinutes(new Date(targetAsUtcMs - 6 * 3_600_000), timeZone);
  const offsetAfter = getTimezoneOffsetMinutes(new Date(targetAsUtcMs + 6 * 3_600_000), timeZone);

  const cand1 = new Date(targetAsUtcMs - offsetBefore * 60_000);
  const cand2 = new Date(targetAsUtcMs - offsetAfter * 60_000);

  const matches = (u: Date) => {
    const zp = utcToZonedParts(u, timeZone);
    return (
      zp.year === d.year &&
      zp.month === d.month &&
      zp.day === d.day &&
      zp.hour === hour &&
      zp.minute === minute
    );
  };

  const m1 = matches(cand1);
  const m2 = matches(cand2);

  if (m1 && m2 && cand1.getTime() !== cand2.getTime()) {
    // Repeated local time during DST fall-back
    const earlier = cand1.getTime() < cand2.getTime() ? cand1 : cand2;
    const later = cand1.getTime() < cand2.getTime() ? cand2 : cand1;
    return {
      utc: earlier,
      status: 'ambiguous_dst_overlap',
      alternativeUtc: later,
    };
  }
  if (m1) return { utc: cand1, status: 'exact' };
  if (m2) return { utc: cand2, status: 'exact' };

  // Nonexistent local time during DST spring-forward gap -> compute next valid instant
  const adjusted = new Date(targetAsUtcMs - offsetBefore * 60_000);
  const adjParts = utcToZonedParts(adjusted, timeZone);
  return {
    utc: adjusted,
    status: 'nonexistent_dst_gap',
    adjustedLocalTime: `${pad2(adjParts.hour)}:${pad2(adjParts.minute)}`,
  };
}

/** Standard half-open interval overlap check: adjacent meetings (end === otherStart) do NOT conflict. */
export function intervalsOverlap(
  aStart: Date | number,
  aEnd: Date | number,
  bStart: Date | number,
  bEnd: Date | number,
): boolean {
  const s1 = typeof aStart === 'number' ? aStart : aStart.getTime();
  const e1 = typeof aEnd === 'number' ? aEnd : aEnd.getTime();
  const s2 = typeof bStart === 'number' ? bStart : bStart.getTime();
  const e2 = typeof bEnd === 'number' ? bEnd : bEnd.getTime();
  return s1 < e2 && e1 > s2;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export function timezoneShortLabel(tz: string, atDate: Date = new Date()): string {
  if (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta') return 'IST';
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(atDate);
    return parts.find((p) => p.type === 'timeZoneName')?.value ?? tz;
  } catch {
    return tz;
  }
}

export function formatTime12h(hour: number, minute: number): string {
  const period = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 || 12;
  return minute === 0 ? `${h12} ${period}` : `${h12}:${pad2(minute)} ${period}`;
}

export function formatShortHumanDate(isoDate: string, includeWeekday = false): string {
  const p = parseIsoDate(isoDate);
  if (!p) return isoDate;
  const mon = SHORT_MONTHS[p.month - 1];
  if (includeWeekday) {
    const wd = SHORT_DAYS[getIsoWeekday(isoDate)];
    return `${wd}, ${p.day} ${mon}`;
  }
  return `${p.day} ${mon}`;
}

export function formatReadableRange(
  startUtc: Date,
  endUtc: Date | null,
  timeZone: string,
  includeWeekday = false,
): string {
  const sp = utcToZonedParts(startUtc, timeZone);
  const startDate = formatIsoDate(sp.year, sp.month, sp.day);
  const datePart = formatShortHumanDate(startDate, includeWeekday);
  const tzLabel = timezoneShortLabel(timeZone, startUtc);
  const sTime = formatTime12h(sp.hour, sp.minute);

  if (!endUtc || endUtc.getTime() === startUtc.getTime()) {
    return `${datePart}, ${sTime} ${tzLabel}`;
  }

  const ep = utcToZonedParts(endUtc, timeZone);
  const endDate = formatIsoDate(ep.year, ep.month, ep.day);
  const sPeriod = sp.hour >= 12 ? 'PM' : 'AM';
  const ePeriod = ep.hour >= 12 ? 'PM' : 'AM';
  const eTime = formatTime12h(ep.hour, ep.minute);

  if (startDate === endDate && sPeriod === ePeriod) {
    const sCompact = sp.minute === 0 ? `${sp.hour % 12 || 12}` : `${sp.hour % 12 || 12}:${pad2(sp.minute)}`;
    return `${datePart}, ${sCompact}–${eTime} ${tzLabel}`;
  }
  if (startDate === endDate) {
    return `${datePart}, ${sTime}–${eTime} ${tzLabel}`;
  }
  return `${datePart}, ${sTime} – ${formatShortHumanDate(endDate, includeWeekday)}, ${eTime} ${tzLabel}`;
}

/* ============================================================================
 * MULTILINGUAL TEMPORAL PARSER (English, Hindi, Hinglish + Spoken Variants)
 * ============================================================================ */

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0, sun: 0, ravivaar: 0, ravivar: 0, itvaar: 0, 'रविवार': 0,
  monday: 1, mon: 1, somvaar: 1, somvar: 1, 'सोमवार': 1,
  tuesday: 2, tue: 2, tues: 2, mangalvaar: 2, mangalvar: 2, 'मंगलवार': 2,
  wednesday: 3, wed: 3, budhvaar: 3, budhvar: 3, 'बुधवार': 3,
  thursday: 4, thu: 4, thurs: 4, guruvaar: 4, guruvar: 4, veervar: 4, 'गुरुवार': 4,
  friday: 5, fri: 5, shukravaar: 5, shukravar: 5, 'शुक्रवार': 5,
  saturday: 6, sat: 6, shanivaar: 6, shanivar: 6, 'शनिवार': 6,
};

const HINDI_HOUR_WORD_MAP: Record<string, number> = {
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5,
  chhe: 6, che: 6, saat: 7, aath: 8, nau: 9, das: 10, gyarah: 11, barah: 12,
  'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5,
  'छह': 6, 'सात': 7, 'आठ': 8, 'नौ': 9, 'दस': 10, 'ग्यारह': 11, 'बारह': 12,
};

export interface ParsedTemporalExpression {
  localStartDate: string | null;
  localStartTime: string | null; // HH:mm
  durationMinutes: number | null;
  reminderOffsetMinutes: number | null;
  relativeElapsedMinutes: number | null;
  explicitTimezone: string | null;
  rrule: string | null;
  dateOnly: boolean;
  allDay: boolean;
  ambiguousPeriod: boolean; // e.g., "kal 5 baje" without AM/PM/subah/shaam
  ambiguousHourRaw: number | null;
  invalidDateRaw: string | null;
  isExplicitPastDate: boolean;
  ambiguousNumericDate: boolean;
  rawMatchedSpans: string[];
}

export function parseTemporalExpression(
  rawText: string,
  anchorNowUtc: Date,
  timeZone: string,
): ParsedTemporalExpression {
  const anchorLocal = utcToZonedParts(anchorNowUtc, timeZone);
  const anchorIsoDate = formatIsoDate(anchorLocal.year, anchorLocal.month, anchorLocal.day);
  const rawMatchedSpans: string[] = [];

  let localStartDate: string | null = null;
  let localStartTime: string | null = null;
  let durationMinutes: number | null = null;
  let reminderOffsetMinutes: number | null = null;
  let relativeElapsedMinutes: number | null = null;
  let explicitTimezone: string | null = null;
  let rrule: string | null = null;
  let dateOnly = false;
  let allDay = false;
  let ambiguousPeriod = false;
  let ambiguousHourRaw: number | null = null;
  let invalidDateRaw: string | null = null;
  let ambiguousNumericDate = false;

  // Detect explicit timezone mentions
  if (/\b(?:ist|asia\/kolkata)\b/i.test(rawText)) explicitTimezone = 'Asia/Kolkata';
  else if (/\b(?:utc|gmt)\b/i.test(rawText)) explicitTimezone = 'UTC';
  else if (/\b(?:est|edt|america\/new_york)\b/i.test(rawText)) explicitTimezone = 'America/New_York';
  else if (/\b(?:pst|pdt|america\/los_angeles)\b/i.test(rawText)) explicitTimezone = 'America/Los_Angeles';
  else if (/\b(?:bst|europe\/london)\b/i.test(rawText)) explicitTimezone = 'Europe/London';
  else if (/\b(?:gst|asia\/dubai)\b/i.test(rawText)) explicitTimezone = 'Asia/Dubai';

  // 1) Reminder offset ("15 min pehle remind", "15 minutes before", "30 mins prior")
  const remBeforeMatch =
    /\b(\d{1,3})\s*(?:min(?:ute)?s?|m)\s*(?:before|prior|earlier|pehle|pahle|पहले)\b/i.exec(rawText) ??
    /\b(\d{1,2})\s*(?:hr|hour)s?\s*(?:before|prior|earlier|pehle|pahle|पहले)\b/i.exec(rawText);
  if (remBeforeMatch) {
    rawMatchedSpans.push(remBeforeMatch[0]);
    const val = Number(remBeforeMatch[1]);
    reminderOffsetMinutes = /hr|hour/i.test(remBeforeMatch[0]) ? val * 60 : val;
  }

  // 2) Duration ("30 min ki meeting", "for 45 minutes", "1 hour meeting", "1.5 hours")
  const durMatch =
    /\b(\d{1,3})\s*(?:min(?:ute)?s?)\s*(?:ki|ka|ke|long)?\s*(?:meeting|call|session|demo|sync|briefing|discussion)?\b/i.exec(
      rawText.replace(remBeforeMatch?.[0] ?? '', ' '),
    );
  const textWithoutRem = remBeforeMatch ? rawText.replace(remBeforeMatch[0], ' ') : rawText;

  // Relative elapsed offset ("in 30 minutes", "in half an hour", "in 90 minutes", "30 min mein", "aadhe ghante mein")
  const relHalfHour = /\b(?:in\s+half\s+an\s+hour|aadhe\s+ghante\s+me(?:in)?|आधे\s+घंटे\s+में)\b/i.exec(textWithoutRem);
  const relMinMatch =
    /\b(?:in|after)\s+(\d{1,3})\s*(?:min(?:ute)?s?|mins?)\b/i.exec(textWithoutRem) ??
    /\b(\d{1,3})\s*(?:min(?:ute)?s?|mins?)\s*(?:me(?:in)?|baad|बाद|में)\b/i.exec(textWithoutRem);
  const relHrMatch =
    /\b(?:in|after)\s+(\d{1,2}(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i.exec(textWithoutRem) ??
    /\b(\d{1,2}(?:\.\d+)?)\s*(?:ghante|hour|hours|hrs)\s*(?:me(?:in)?|baad|बाद|में)\b/i.exec(textWithoutRem);

  if (relHalfHour) {
    relativeElapsedMinutes = 30;
    rawMatchedSpans.push(relHalfHour[0]);
  } else if (relMinMatch) {
    relativeElapsedMinutes = Number(relMinMatch[1]);
    rawMatchedSpans.push(relMinMatch[0]);
  } else if (relHrMatch) {
    relativeElapsedMinutes = Math.round(Number(relHrMatch[1]) * 60);
    rawMatchedSpans.push(relHrMatch[0]);
  }

  if (relativeElapsedMinutes !== null && relativeElapsedMinutes > 0) {
    const targetUtc = new Date(anchorNowUtc.getTime() + relativeElapsedMinutes * 60_000);
    const tp = utcToZonedParts(targetUtc, explicitTimezone ?? timeZone);
    localStartDate = formatIsoDate(tp.year, tp.month, tp.day);
    localStartTime = `${pad2(tp.hour)}:${pad2(tp.minute)}`;
  }

  // Extract explicit duration ONLY if not consumed as relative offset
  const textForDur = rawMatchedSpans.reduce((acc, sp) => acc.replace(sp, ' '), rawText);
  const explicitDurMin =
    /\b(?:for\s+)?(\d{1,3})\s*(?:min(?:ute)?s?|mins?)\s*(?:ki|ka|ke|long)?\b/i.exec(textForDur);
  const explicitDurHr =
    /\b(?:for\s+)?(\d{1,2}(?:\.\d+)?)\s*(?:hours?|hrs?|ghante|ghanta)\b/i.exec(textForDur);
  if (explicitDurMin && !(relMinMatch && durMatch?.[0] === relMinMatch[0])) {
    durationMinutes = Number(explicitDurMin[1]);
    rawMatchedSpans.push(explicitDurMin[0]);
  } else if (explicitDurHr) {
    durationMinutes = Math.round(Number(explicitDurHr[1]) * 60);
    rawMatchedSpans.push(explicitDurHr[0]);
  }

  // 3) Explicit calendar dates
  if (!localStartDate) {
    // ISO YYYY-MM-DD
    const isoM = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(rawText);
    if (isoM) {
      const y = Number(isoM[1]);
      const mo = Number(isoM[2]);
      const d = Number(isoM[3]);
      if (isValidCalendarDate(y, mo, d)) {
        localStartDate = formatIsoDate(y, mo, d);
        rawMatchedSpans.push(isoM[0]);
      } else {
        invalidDateRaw = isoM[0];
      }
    }
  }

  if (!localStartDate && !invalidDateRaw) {
    // D/M/YYYY or DD-MM-YYYY
    const dmyM = /\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/.exec(rawText);
    if (dmyM) {
      const first = Number(dmyM[1]);
      const second = Number(dmyM[2]);
      const y = Number(dmyM[3]);
      if (first > 12) {
        if (isValidCalendarDate(y, second, first)) {
          localStartDate = formatIsoDate(y, second, first);
          rawMatchedSpans.push(dmyM[0]);
        } else {
          invalidDateRaw = dmyM[0];
        }
      } else if (second > 12) {
        if (isValidCalendarDate(y, first, second)) {
          localStartDate = formatIsoDate(y, first, second);
          rawMatchedSpans.push(dmyM[0]);
        } else {
          invalidDateRaw = dmyM[0];
        }
      } else if (isValidCalendarDate(y, second, first)) {
        // Both <= 12: default DD/MM/YYYY for India locale but flag ambiguity if first !== second
        localStartDate = formatIsoDate(y, second, first);
        if (first !== second) ambiguousNumericDate = true;
        rawMatchedSpans.push(dmyM[0]);
      } else {
        invalidDateRaw = dmyM[0];
      }
    }
  }

  if (!localStartDate && !invalidDateRaw) {
    // "22 Dec", "22 Dec 2026", "Dec 22", "December 22, 2026"
    const dMonY = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s*,?\s*(20\d{2}))?\b/i.exec(
      rawText,
    );
    const monDY = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(20\d{2}))?\b/i.exec(
      rawText,
    );
    const hit = dMonY
      ? { day: Number(dMonY[1]), monStr: dMonY[2], year: dMonY[3] ? Number(dMonY[3]) : null, raw: dMonY[0] }
      : monDY
        ? { day: Number(monDY[2]), monStr: monDY[1], year: monDY[3] ? Number(monDY[3]) : null, raw: monDY[0] }
        : null;
    if (hit) {
      const mo = MONTH_NAME_MAP[hit.monStr.toLowerCase()];
      const y = hit.year ?? anchorLocal.year;
      if (mo && isValidCalendarDate(y, mo, hit.day)) {
        let candidate = formatIsoDate(y, mo, hit.day);
        // Only if NO year was given and date is earlier in the same year, advance year only when explicitly in the next year? Wait: "Never roll past dates forward silently." Keep same year unless month is January while anchor is December.
        if (!hit.year && candidate < anchorIsoDate && anchorLocal.month === 12 && mo === 1) {
          candidate = formatIsoDate(y + 1, mo, hit.day);
        }
        localStartDate = candidate;
        rawMatchedSpans.push(hit.raw);
      } else {
        invalidDateRaw = hit.raw;
      }
    }
  }

  // Relative day keywords: today/aaj, tomorrow/kal, day after tomorrow/parso, next working day, weekday names
  if (!localStartDate && !invalidDateRaw) {
    if (/\b(?:day\s+after\s+tomorrow|parso|parson)\b|परसों/iu.test(rawText)) {
      localStartDate = addCalendarDays(anchorIsoDate, 2);
      rawMatchedSpans.push('day_after_tomorrow');
    } else if (/\b(?:tomorrow|tmrw|tommorow|kal)\b|कल/iu.test(rawText)) {
      // Note: "kal" in scheduling context (future tense / schedule karo / rakh do / remind) means tomorrow
      localStartDate = addCalendarDays(anchorIsoDate, 1);
      rawMatchedSpans.push('tomorrow');
    } else if (/\b(?:today|tonight|aaj)\b|आज/iu.test(rawText)) {
      localStartDate = anchorIsoDate;
      rawMatchedSpans.push('today');
    } else if (/\b(?:next\s+working\s+day|next\s+business\s+day|agle\s+working\s+day)\b/i.test(rawText)) {
      let next = addCalendarDays(anchorIsoDate, 1);
      while ([0, 6].includes(getIsoWeekday(next))) {
        next = addCalendarDays(next, 1);
      }
      localStartDate = next;
      rawMatchedSpans.push('next_working_day');
    } else {
      const wdMatch =
        /\b(?:(next|this|agle|agla|coming)\s+)?(sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thu|friday|fri|saturday|sat|somvaar|somvar|mangalvaar|mangalvar|budhvaar|budhvar|guruvaar|guruvar|shukravaar|shukravar|shanivaar|shanivar|ravivaar|ravivar)\b|(?:अगले\s+)?(सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार)/iu.exec(
          rawText,
        );
      if (wdMatch) {
        const prefix = (wdMatch[1] ?? '').toLowerCase();
        const dayWord = (wdMatch[2] ?? wdMatch[3] ?? '').toLowerCase();
        const targetWd = WEEKDAY_MAP[dayWord];
        if (targetWd !== undefined) {
          const curWd = getIsoWeekday(anchorIsoDate);
          let delta = (targetWd - curWd + 7) % 7;
          if (delta === 0) delta = 7;
          if ((prefix === 'next' || prefix === 'agle' || prefix === 'agla') && delta <= 2 && curWd !== 0) {
            // If today is Sunday and user says "agle Somvaar" or "next Monday", delta=1 is indeed next Monday
          }
          localStartDate = addCalendarDays(anchorIsoDate, delta);
          rawMatchedSpans.push(wdMatch[0]);
        }
      }
    }
  }

  // 4) Time parsing (only if not already computed via relative offset like "in 30 minutes")
  if (!localStartTime) {
    const periodHint: 'am' | 'pm' | null =
      /\b(?:subah|morning|savere)\b|सुबह/iu.test(rawText)
        ? 'am'
        : /\b(?:shaam|sham|evening|raat|night|afternoon|dopahar)\b|शाम|रात|दोपहर/iu.test(rawText)
          ? 'pm'
          : null;

    // Special Hindi spoken times: "dhai baje" / "ढाई बजे" (2:30), "dedh baje" / "डेढ़ बजे" (1:30), "saadhe teen" (3:30), "sava char" (4:15), "paune paanch" (4:45)
    const dhaiMatch = /\b(?:dhai|dhaai)\s*(?:baje)?\b|ढाई\s*(?:बजे)?/iu.exec(rawText);
    const dedhMatch = /\b(?:dedh)\s*(?:baje)?\b|डेढ़\s*(?:बजे)?/iu.exec(rawText);
    const saadheMatch =
      /\b(?:saadhe|sadhe|साढ़े|साढे)\s+(ek|do|teen|char|chaar|paanch|panch|chhe|che|saat|aath|nau|das|gyarah|barah|\d{1,2}|एक|दो|तीन|चार|पांच|पाँच|छह|सात|आठ|नौ|दस|ग्यारह|बारह)\b/iu.exec(
        rawText,
      );

    // Explicit 12h with AM/PM: "3:30 PM", "4 PM", "10:00 am", "5pm"
    const ampmMatch = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b/i.exec(rawText);
    // Explicit 24h HH:mm (only when not part of date or SKU): "15:30", "09:15"
    const h24Match = /(?:^|[\s,@(])([01]?\d|2[0-3]):([0-5]\d)(?:\b|$)/.exec(rawText);
    // Bare "5 baje" / "at 5" / "5 बजे" without AM/PM
    const bajeMatch =
      /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(?:baje|बजे|o'?clock)\b/iu.exec(rawText) ??
      /\bat\s+(1[0-2]|0?[1-9])(?::([0-5]\d))?\b(?!\s*(?:a\.?m|p\.?m|min|hr|hour|unit|qty|pcs))/i.exec(rawText);

    if (ampmMatch) {
      let hr = Number(ampmMatch[1]);
      const min = ampmMatch[2] ? Number(ampmMatch[2]) : 0;
      const isPm = /^p/i.test(ampmMatch[3]);
      if (isPm && hr < 12) hr += 12;
      if (!isPm && hr === 12) hr = 0;
      localStartTime = `${pad2(hr)}:${pad2(min)}`;
      rawMatchedSpans.push(ampmMatch[0]);
    } else if (dhaiMatch) {
      const hr = periodHint === 'am' ? 2 : 14; // 2:30 PM default business or AM if subah
      if (!periodHint) {
        // Business hours context: 2:30 PM is standard for dhai baje in India unless subah/raat
        localStartTime = `${pad2(hr)}:30`;
      } else {
        localStartTime = `${pad2(hr)}:30`;
      }
      rawMatchedSpans.push(dhaiMatch[0]);
    } else if (dedhMatch) {
      const hr = periodHint === 'am' ? 1 : 13;
      localStartTime = `${pad2(hr)}:30`;
      rawMatchedSpans.push(dedhMatch[0]);
    } else if (saadheMatch) {
      const word = saadheMatch[1].toLowerCase();
      const baseHr = /^\d+$/.test(word) ? Number(word) : (HINDI_HOUR_WORD_MAP[word] ?? null);
      if (baseHr !== null && baseHr >= 1 && baseHr <= 12) {
        let hr = baseHr;
        if (periodHint === 'pm' && hr < 12) hr += 12;
        else if (periodHint === 'am' && hr === 12) hr = 0;
        else if (!periodHint) {
          // 1..6 without hint -> PM in business context for saadhe teen (3:30 PM) unless ambiguous
          if (hr >= 1 && hr <= 6) hr += 12;
        }
        localStartTime = `${pad2(hr)}:30`;
        rawMatchedSpans.push(saadheMatch[0]);
      }
    } else if (h24Match) {
      const hr = Number(h24Match[1]);
      const min = Number(h24Match[2]);
      if (hr >= 13 || hr === 0) {
        localStartTime = `${pad2(hr)}:${pad2(min)}`;
      } else if (periodHint === 'pm' && hr < 12) {
        localStartTime = `${pad2(hr + 12)}:${pad2(min)}`;
      } else if (periodHint === 'am') {
        localStartTime = `${pad2(hr === 12 ? 0 : hr)}:${pad2(min)}`;
      } else {
        localStartTime = `${pad2(hr)}:${pad2(min)}`;
      }
      rawMatchedSpans.push(h24Match[0].trim());
    } else if (bajeMatch) {
      const rawHr = Number(bajeMatch[1]);
      const min = bajeMatch[2] ? Number(bajeMatch[2]) : 0;
      if (periodHint === 'pm') {
        localStartTime = `${pad2(rawHr < 12 ? rawHr + 12 : rawHr)}:${pad2(min)}`;
      } else if (periodHint === 'am') {
        localStartTime = `${pad2(rawHr === 12 ? 0 : rawHr)}:${pad2(min)}`;
      } else {
        // Bare "kal 5 baje" without AM/PM/subah/shaam -> explicitly ambiguous period!
        ambiguousPeriod = true;
        ambiguousHourRaw = rawHr;
      }
      rawMatchedSpans.push(bajeMatch[0]);
    } else if (/\b(?:all\s*day|full\s*day|poore\s*din)\b/i.test(rawText)) {
      allDay = true;
      dateOnly = true;
    }
  }

  // 5) Recurrence extraction (RFC 5545 subset)
  if (/\b(?:every\s+day|daily|roz|rozana|हर\s+दिन)\b/iu.test(rawText)) {
    rrule = 'FREQ=DAILY;INTERVAL=1';
  } else if (/\b(?:every\s+weekday|mon\s*[-to]+\s*fri)\b/i.test(rawText)) {
    rrule = 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR';
  } else if (/\b(?:every\s+week|weekly|har\s+hafte)\b/i.test(rawText)) {
    rrule = 'FREQ=WEEKLY;INTERVAL=1';
  } else if (/\b(?:every\s+month|monthly|har\s+mahine)\b/i.test(rawText)) {
    rrule = 'FREQ=MONTHLY;INTERVAL=1';
  } else if (/\b(?:every\s+year|yearly|annually|har\s+saal)\b/i.test(rawText)) {
    rrule = 'FREQ=YEARLY;INTERVAL=1';
  } else {
    const everyDayMatch =
      /\bevery\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(rawText);
    if (everyDayMatch) {
      const code = everyDayMatch[1].slice(0, 2).toUpperCase();
      rrule = `FREQ=WEEKLY;INTERVAL=1;BYDAY=${code}`;
    }
  }

  // Check if explicit past date (strictly before anchor local date)
  const isExplicitPastDate = Boolean(localStartDate && localStartDate < anchorIsoDate);

  return {
    localStartDate,
    localStartTime,
    durationMinutes,
    reminderOffsetMinutes,
    relativeElapsedMinutes,
    explicitTimezone,
    rrule,
    dateOnly,
    allDay,
    ambiguousPeriod,
    ambiguousHourRaw,
    invalidDateRaw,
    isExplicitPastDate,
    ambiguousNumericDate,
    rawMatchedSpans,
  };
}

import {
  ethiopianToGregorian,
  formatCalendarDate,
  gregorianToEthiopian,
  parseGregorianDateOnly,
  type CalendarDate,
} from "../../../../api/src/shared/ethiopian-calendar.ts";
import type { CalendarDateInput } from "../../../../api/src/shared/ethiopian-calendar.ts";

export type { CalendarDate, CalendarDateInput } from "../../../../api/src/shared/ethiopian-calendar.ts";

const GREGORIAN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ETHIOPIAN_MONTHS_EN = ["Meskerem", "Tikimt", "Hidar", "Tahsas", "Tir", "Yekatit", "Megabit", "Miazia", "Ginbot", "Sene", "Hamle", "Nehase", "Pagume"];
const ETHIOPIAN_MONTHS_AM = ["መስከረም", "ጥቅምት", "ኅዳር", "ታኅሣሥ", "ጥር", "የካቲት", "መጋቢት", "ሚያዝያ", "ግንቦት", "ሰኔ", "ሐምሌ", "ነሐሴ", "ጳጉሜ"];
const gregorianMonthFormatters = new Map<string, Intl.DateTimeFormat>();
const timestampPartFormatter = new Intl.DateTimeFormat("en-CA-u-ca-gregory-nu-latn", {
  timeZone: "Africa/Addis_Ababa", year: "numeric", month: "2-digit", day: "2-digit",
});
const timeFormatters = new Map<string, Intl.DateTimeFormat>();

function gregorianMonthFormatter(language: "en" | "am"): Intl.DateTimeFormat {
  const locale = language === "am" ? "am-ET" : "en-ET";
  let formatter = gregorianMonthFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
    gregorianMonthFormatters.set(locale, formatter);
  }
  return formatter;
}

function localTimeFormatter(language: "en" | "am"): Intl.DateTimeFormat {
  const locale = language === "am" ? "am-ET" : "en-ET";
  let formatter = timeFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { timeZone: "Africa/Addis_Ababa", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    timeFormatters.set(locale, formatter);
  }
  return formatter;
}

export interface DualCalendarDate {
  gregorian: string;
  ethiopian: string;
}

export interface DualCalendarMonth {
  /** Ethiopian calendar date span covered by this Gregorian month. */
  ethiopian: string;
  /** Gregorian accounting month in the locale's month-name format. */
  gregorian: string;
}

function formatDate(date: CalendarDate, calendar: "gregorian" | "ethiopian", language: "en" | "am"): string {
  if (calendar === "gregorian") {
    const month = GREGORIAN_MONTHS[date.month - 1];
    const localizedMonth = gregorianMonthFormatter(language).format(new Date(Date.UTC(2020, date.month - 1, 15)));
    return language === "am" ? `${date.day} ${localizedMonth} ${date.year}` : `${month} ${date.day}, ${date.year}`;
  }
  const months = language === "am" ? ETHIOPIAN_MONTHS_AM : ETHIOPIAN_MONTHS_EN;
  return language === "am" ? `${date.day} ${months[date.month - 1]} ${date.year}` : `${months[date.month - 1]} ${date.day}, ${date.year}`;
}

export function getDualCalendarDate(gregorianDate: string, language: "en" | "am" = "en"): DualCalendarDate {
  const gregorian = parseGregorianDateOnly(gregorianDate);
  const ethiopian = gregorianToEthiopian(gregorian);
  return {
    gregorian: formatDate(gregorian, "gregorian", language),
    ethiopian: formatDate(ethiopian, "ethiopian", language),
  };
}

/**
 * Formats a Gregorian YYYY-MM period in both calendars. The Ethiopian label
 * reports the actual Ethiopian date span, which may cross month and year
 * boundaries instead of incorrectly treating the periods as one-to-one.
 */
export function getDualCalendarMonth(gregorianMonth: string, language: "en" | "am" = "en"): DualCalendarMonth {
  const match = /^(\d{4})-(\d{2})$/.exec(gregorianMonth);
  if (!match) throw new RangeError("Month must use YYYY-MM format");
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || year < 1 || year > 9999 || month < 1 || month > 12) throw new RangeError("Invalid Gregorian month");

  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const endDay = month === 2 ? (leapYear ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  const start = gregorianToEthiopian({ year, month, day: 1 });
  const end = gregorianToEthiopian({ year, month, day: endDay });
  const monthNames = language === "am" ? ETHIOPIAN_MONTHS_AM : ETHIOPIAN_MONTHS_EN;
  const ethiopianDate = (date: CalendarDate) => `${monthNames[date.month - 1]} ${date.day}, ${date.year}`;
  const ethiopian = start.year === end.year && start.month === end.month
    ? `${monthNames[start.month - 1]} ${start.day}–${end.day}, ${start.year}`
    : `${ethiopianDate(start)} – ${ethiopianDate(end)}`;
  const gregorianDate = new Date(0);
  gregorianDate.setUTCFullYear(year, month - 1, 15);
  gregorianDate.setUTCHours(0, 0, 0, 0);
  const gregorian = new Intl.DateTimeFormat(language === "am" ? "am-ET" : "en-ET", {
    calendar: "gregory", numberingSystem: "latn", month: "long", year: "numeric", timeZone: "UTC",
  }).format(gregorianDate);
  return { ethiopian, gregorian };
}

export function getCalendarDateInput(calendar: "GREGORIAN" | "ETHIOPIAN", date: CalendarDate) {
  return { calendar, ...date } as const;
}

export function calendarInputToGregorian(input: CalendarDateInput | null | undefined): string {
  if (input === null || input === undefined || input === "") return "";
  if (typeof input === "string") return formatCalendarDate(parseGregorianDateOnly(input));
  const gregorian = input.calendar === "ETHIOPIAN"
    ? ethiopianToGregorian(input)
    : parseGregorianDateOnly(formatCalendarDate(input));
  return formatCalendarDate(gregorian);
}

/** Formats an instant once in Addis Ababa and reports both calendar dates with its same local time. */
export function formatDualCalendarTimestamp(value: string | number | Date, language: "en" | "am" = "en"): { gregorian: string; ethiopian: string; localTime: string } {
  const instant = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(instant.getTime())) throw new RangeError("Invalid timestamp");
  const parts = timestampPartFormatter.formatToParts(instant);
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
  const date = { year: values.year!, month: values.month!, day: values.day! };
  const dual = getDualCalendarDate(formatCalendarDate(date), language);
  const localTime = localTimeFormatter(language).format(instant);
  return { ...dual, localTime };
}

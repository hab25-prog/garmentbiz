/**
 * Gregorian/Ethiopian calendar primitives shared by the API and web client.
 * Date-only values are represented as calendar components, never as instants.
 */
export interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

export type CalendarDateInput =
  | string
  | { calendar: "GREGORIAN" | "ETHIOPIAN"; year: number; month: number; day: number };

const ETHIOPIAN_EPOCH_JDN = 1_724_221;

function isInteger(value: number): boolean {
  return Number.isSafeInteger(value);
}

export function isValidGregorianDate({ year, month, day }: CalendarDate): boolean {
  if (!isInteger(year) || !isInteger(month) || !isInteger(day) || year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isValidEthiopianDate({ year, month, day }: CalendarDate): boolean {
  if (!isInteger(year) || !isInteger(month) || !isInteger(day) || year < 1 || year > 9999 || month < 1 || month > 13 || day < 1) return false;
  if (month <= 12) return day <= 30;
  return day <= (year % 4 === 3 ? 6 : 5);
}

function gregorianToJdn({ year, month, day }: CalendarDate): number {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return day + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) - 32045;
}

function jdnToGregorian(jdn: number): CalendarDate {
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  return {
    day: e - Math.floor((153 * m + 2) / 5) + 1,
    month: m + 3 - 12 * Math.floor(m / 10),
    year: 100 * b + d - 4800 + Math.floor(m / 10),
  };
}

function ethiopianToJdn({ year, month, day }: CalendarDate): number {
  return ETHIOPIAN_EPOCH_JDN + 365 * (year - 1) + Math.floor(year / 4) + 30 * (month - 1) + day - 1;
}

function jdnToEthiopian(jdn: number): CalendarDate {
  const days = jdn - ETHIOPIAN_EPOCH_JDN;
  const cycle = Math.floor(days / 1461);
  const remainder = days - cycle * 1461;
  const yearOffset = remainder < 365 ? 0 : remainder < 730 ? 1 : remainder < 1096 ? 2 : 3;
  const yearStart = yearOffset === 0 ? 0 : yearOffset === 1 ? 365 : yearOffset === 2 ? 730 : 1096;
  const dayOfYear = remainder - yearStart;
  return { year: cycle * 4 + yearOffset + 1, month: Math.floor(dayOfYear / 30) + 1, day: (dayOfYear % 30) + 1 };
}

export function ethiopianToGregorian(date: CalendarDate): CalendarDate {
  if (!isValidEthiopianDate(date)) throw new RangeError("Invalid Ethiopian calendar date");
  const result = jdnToGregorian(ethiopianToJdn(date));
  if (!isValidGregorianDate(result)) throw new RangeError("Ethiopian date is outside supported Gregorian range");
  return result;
}

export function gregorianToEthiopian(date: CalendarDate): CalendarDate {
  if (!isValidGregorianDate(date)) throw new RangeError("Invalid Gregorian calendar date");
  const result = jdnToEthiopian(gregorianToJdn(date));
  if (!isValidEthiopianDate(result)) throw new RangeError("Gregorian date is outside supported Ethiopian range");
  return result;
}

export function formatCalendarDate({ year, month, day }: CalendarDate): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseGregorianDateOnly(value: string): CalendarDate {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new RangeError("Date must use YYYY-MM-DD format");
  const date = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  if (!isValidGregorianDate(date)) throw new RangeError("Invalid Gregorian calendar date");
  return date;
}

/** Validate and canonicalize either legacy Gregorian date strings or tagged calendar input. */
export function normalizeCalendarDateInput(value: unknown): string {
  if (typeof value === "string") return formatCalendarDate(parseGregorianDateOnly(value));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RangeError("Date must be a Gregorian date string or calendar date object");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !["calendar", "year", "month", "day"].includes(key))) throw new RangeError("Unexpected calendar date field");
  if (input.calendar !== "GREGORIAN" && input.calendar !== "ETHIOPIAN") throw new RangeError("Calendar must be GREGORIAN or ETHIOPIAN");
  if (typeof input.year !== "number" || typeof input.month !== "number" || typeof input.day !== "number") throw new RangeError("Calendar date components must be numbers");
  const date = { year: input.year, month: input.month, day: input.day };
  const gregorian = input.calendar === "ETHIOPIAN"
    ? ethiopianToGregorian(date)
    : isValidGregorianDate(date) ? date : (() => { throw new RangeError("Invalid Gregorian calendar date"); })();
  return formatCalendarDate(gregorian);
}

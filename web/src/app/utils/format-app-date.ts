import { isLanguage, LANGUAGE_STORAGE_KEY } from "../providers/LanguageProvider";
import { formatDualCalendarTimestamp, getDualCalendarDate } from "../calendar/calendar-date";

export function getAppDateLocale(): string {
  try {
    const storedLanguage = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (isLanguage(storedLanguage) && storedLanguage === "am") {
      return Intl.DateTimeFormat.supportedLocalesOf(["am-ET"]).length > 0 ? "am-ET" : "am";
    }
  } catch {
    // Continue with the English default when browser storage is unavailable.
  }
  return "en-ET";
}

export function formatAppDate(
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions = {},
): string {
  const language = getAppDateLocale().startsWith("am") ? "am" : "en";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    try {
      const dual = getDualCalendarDate(value, language);
      return `${dual.gregorian} · ${dual.ethiopian}`;
    } catch { return "—"; }
  }
  try {
    const dual = formatDualCalendarTimestamp(value, language);
    return options.timeStyle || options.hour || options.minute
      ? `${dual.gregorian} · ${dual.ethiopian} · ${dual.localTime}`
      : `${dual.gregorian} · ${dual.ethiopian}`;
  } catch { return "—"; }
}

import { useLanguage } from "../providers/LanguageProvider";
import { getDualCalendarMonth } from "../calendar/calendar-date";
import "./dual-calendar-month.css";

export function DualCalendarMonthDisplay({ month, compact = false }: { month: string; compact?: boolean }) {
  const { language, t } = useLanguage();
  if (!month) return null;

  let formatted: ReturnType<typeof getDualCalendarMonth>;
  try {
    formatted = getDualCalendarMonth(month, language);
  } catch {
    return <span className={compact ? "dual-calendar-month dual-calendar-month-compact" : "dual-calendar-month"}>{month}</span>;
  }

  return (
    <span className={compact ? "dual-calendar-month dual-calendar-month-compact" : "dual-calendar-month"}>
      <strong><span className="dual-calendar-month-calendar">{t("Ethiopian")}:</span> {formatted.ethiopian}</strong>
      <small><span className="dual-calendar-month-calendar">{t("Gregorian")}:</span> {formatted.gregorian}</small>
    </span>
  );
}

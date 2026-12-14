import { useState } from "react";
import "../calendar/calendar-date.css";
import { useLanguage, LocalizedText } from "../providers/LanguageProvider";
import {
  calendarInputToGregorian,
  getDualCalendarDate,
  getCalendarDateInput,
} from "../calendar/calendar-date";
import { gregorianToEthiopian, parseGregorianDateOnly, type CalendarDate, type CalendarDateInput } from "../../../../api/src/shared/ethiopian-calendar.ts";

interface CalendarDateFieldProps {
  label: string;
  value?: string;
  onChange: (date: CalendarDateInput) => void;
  required?: boolean;
  disabled?: boolean;
}

export function CalendarDateField({ label, value = "", onChange, required = false, disabled = false }: CalendarDateFieldProps) {
  const { language, t } = useLanguage();
  const [calendar, setCalendar] = useState<"GREGORIAN" | "ETHIOPIAN">("GREGORIAN");
  const [ethiopianDraft, setEthiopianDraft] = useState<{ gregorian: string; date: Partial<CalendarDate> } | null>(null);
  const [invalid, setInvalid] = useState(false);
  const ethiopian: Partial<CalendarDate> = value && ethiopianDraft?.gregorian === value
    ? ethiopianDraft.date
    : value ? gregorianToEthiopian(parseGregorianDateOnly(value)) : ethiopianDraft?.gregorian === "" ? ethiopianDraft.date : {};

  function changeEthiopian(next: Partial<typeof ethiopian>) {
    const date = { ...ethiopian, ...next };
    setEthiopianDraft({ gregorian: "", date });
    if (!date.year || !date.month || !date.day) { setInvalid(false); return; }
    try {
      const completeDate = date as CalendarDate;
      const iso = calendarInputToGregorian(getCalendarDateInput("ETHIOPIAN", completeDate));
      setEthiopianDraft({ gregorian: iso, date });
      setInvalid(false);
      onChange(getCalendarDateInput("ETHIOPIAN", completeDate));
      return iso;
    } catch {
      setInvalid(true);
      return "";
    }
  }

  const displayedGregorian = value || ethiopianDraft?.gregorian || "";
  const equivalent = displayedGregorian ? (() => { try { return getDualCalendarDate(displayedGregorian, language); } catch { return null; } })() : null;
  const dayLimit = ethiopian.month === 13 && ethiopian.year ? (ethiopian.year % 4 === 3 ? 6 : 5) : ethiopian.month ? 30 : 0;

  return <fieldset className="calendar-date-field" disabled={disabled}>
    <legend>{label}{required ? " *" : ""}</legend>
    <label>
      <LocalizedText text="Calendar" />
      <select aria-label={t("Calendar")} value={calendar} onChange={(event) => setCalendar(event.target.value as "GREGORIAN" | "ETHIOPIAN")}>
        <option value="GREGORIAN"><LocalizedText text="Gregorian" /></option>
        <option value="ETHIOPIAN"><LocalizedText text="Ethiopian" /></option>
      </select>
    </label>
    {calendar === "GREGORIAN" ? <label>
      <LocalizedText text="Gregorian date" />
      <input
        type="date"
        required={required}
        value={value}
        onChange={(event) => {
          if (!event.target.value) {
            setEthiopianDraft(null);
            setInvalid(false);
            onChange("");
            return;
          }
          const date = parseGregorianDateOnly(event.target.value);
          onChange(getCalendarDateInput("GREGORIAN", date));
        }}
      />
    </label> : <div className="ethiopian-date-fields">
      <label><LocalizedText text="Year" /><input type="number" min="1" max="9999" required={required} value={ethiopian.year ?? ""} onChange={(event) => changeEthiopian({ year: event.target.value ? Number(event.target.value) : undefined })} /></label>
      <label><LocalizedText text="Month" /><select required={required} value={ethiopian.month ?? ""} onChange={(event) => changeEthiopian({ month: event.target.value ? Number(event.target.value) : undefined, day: 1 })}>
        <option value=""><LocalizedText text="Select month" /></option>
        {Array.from({ length: 13 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
      </select></label>
      <label><LocalizedText text="Day" /><select required={required} value={ethiopian.day ?? ""} onChange={(event) => changeEthiopian({ day: event.target.value ? Number(event.target.value) : undefined })}>
        <option value=""><LocalizedText text="Select day" /></option>
        {Array.from({ length: dayLimit }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
      </select></label>
    </div>}
    {invalid && <span role="alert"><LocalizedText text="Enter a valid calendar date." /></span>}
    {equivalent && <output className="calendar-date-equivalent">
      <span><LocalizedText text="Gregorian" />: {equivalent.gregorian}</span>
      <span><LocalizedText text="Ethiopian" />: {equivalent.ethiopian}</span>
    </output>}
  </fieldset>;
}

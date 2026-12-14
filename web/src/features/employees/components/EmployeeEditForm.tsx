import { useState, type FormEvent } from "react";
import { LocalizedText, translateCurrent } from "../../../app/providers/LanguageProvider";
import type { Employee, UpdateEmployeeInput } from "../types/employee.types";
import { CalendarDateField } from "../../../app/components/CalendarDateField";
import { calendarInputToGregorian, type CalendarDateInput } from "../../../app/calendar/calendar-date";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SALARY_PATTERN = /^\d{1,10}(?:\.\d{1,2})?$/;

interface EmployeeEditFormProps {
  employee: Employee;
  isSubmitting: boolean;
  errorMessage?: string;
  onCancel: () => void;
  onSubmit: (input: UpdateEmployeeInput) => void;
}

export default function EmployeeEditForm({ employee, isSubmitting, errorMessage, onCancel, onSubmit }: EmployeeEditFormProps) {
  const [fullName, setFullName] = useState(employee.fullName);
  const [email, setEmail] = useState(employee.email ?? "");
  const [phone, setPhone] = useState(employee.phone ?? "");
  const [jobTitle, setJobTitle] = useState(employee.jobTitle ?? "");
  const [hireDate, setHireDate] = useState<CalendarDateInput>(employee.hireDate?.slice(0, 10) ?? "");
  const [monthlySalary, setMonthlySalary] = useState(employee.monthlySalary ?? "0.00");
  const [validationError, setValidationError] = useState("");
  const emailLocked = Boolean(employee.userId);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fullName.trim()) {
      setValidationError("Employee name is required.");
      return;
    }
    const trimmedEmail = email.trim();
    if (!emailLocked && trimmedEmail && (trimmedEmail.length > 320 || !EMAIL_PATTERN.test(trimmedEmail))) {
      setValidationError("Enter a valid employee email address.");
      return;
    }
    const trimmedSalary = monthlySalary.trim();
    if (trimmedSalary && !SALARY_PATTERN.test(trimmedSalary)) {
      setValidationError("Enter a monthly salary with up to 2 decimal places.");
      return;
    }

    const update: UpdateEmployeeInput = {};
    const normalizedName = fullName.trim();
    if (normalizedName !== employee.fullName) update.fullName = normalizedName;
    if (!emailLocked) {
      const oldEmail = employee.email?.trim().toLowerCase() ?? "";
      const newEmail = trimmedEmail.toLowerCase();
      if (newEmail !== oldEmail) update.email = newEmail || null;
    }
    const normalizedPhone = phone.trim();
    if (normalizedPhone !== (employee.phone ?? "")) update.phone = normalizedPhone || null;
    const normalizedJobTitle = jobTitle.trim();
    if (normalizedJobTitle !== (employee.jobTitle ?? "")) update.jobTitle = normalizedJobTitle || null;
    const hireDateGregorian = typeof hireDate === "string" ? hireDate : calendarInputToGregorian(hireDate);
    if (hireDateGregorian !== (employee.hireDate?.slice(0, 10) ?? "")) update.hireDate = hireDate || null;
    if (trimmedSalary && trimmedSalary !== (employee.monthlySalary ?? "0.00")) update.monthlySalary = trimmedSalary;

    if (Object.keys(update).length === 0) {
      setValidationError("Change at least one field before saving.");
      return;
    }
    setValidationError("");
    onSubmit(update);
  }

  return (
    <form className="employee-form" onSubmit={handleSubmit} noValidate aria-label={translateCurrent("Edit employee") }>
      <div className="employee-form-heading">
        <div>
          <h2>{translateCurrent("Edit employee")}: {employee.fullName}</h2>
          <p><LocalizedText text={"Update this employee's personnel details."} /></p>
        </div>
      </div>
      {(validationError || errorMessage) && <p className="employee-field-error" role="alert">{translateCurrent(validationError || errorMessage || "")}</p>}
      <div className="employee-form-grid">
        <label>
          <LocalizedText text={"Full name"} />
          <input value={fullName} maxLength={120} required onChange={(event) => setFullName(event.target.value)} />
        </label>
        <label>
          <LocalizedText text={"Employee email (optional)"} />
          <input type="email" autoComplete="email" maxLength={320} value={email} disabled={emailLocked} onChange={(event) => setEmail(event.target.value)} />
          {emailLocked
            ? <small className="employee-field-help">{translateCurrent("Email is locked after the invitation is accepted so the linked account stays secure.")}</small>
            : <small className="employee-field-help">{translateCurrent("Changing this email cancels any pending invitation. You can send a new invitation afterward.")}</small>}
        </label>
        <label>
          <LocalizedText text={"Phone number"} />
          <input type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} />
        </label>
        <label>
          <LocalizedText text={"Job title / position"} />
          <input value={jobTitle} onChange={(event) => setJobTitle(event.target.value)} />
        </label>
        <CalendarDateField label={translateCurrent("Hire date")} value={hireDate ? typeof hireDate === "string" ? hireDate : calendarInputToGregorian(hireDate) : ""} onChange={setHireDate} />
        <label>
          <LocalizedText text={"Monthly salary (ETB, optional)"} />
          <input type="text" inputMode="decimal" value={monthlySalary} onChange={(event) => setMonthlySalary(event.target.value)} />
          <small className="employee-field-help">{translateCurrent("Enter a monthly salary with up to 2 decimal places.")}</small>
        </label>
      </div>
      <div className="employee-form-actions">
        <button type="button" className="employee-secondary-button" onClick={onCancel} disabled={isSubmitting}>
          <LocalizedText text={"Cancel"} />
        </button>
        <button type="submit" className="primary-button" disabled={isSubmitting}>
          {translateCurrent(isSubmitting ? "Saving…" : "Save changes")}
        </button>
      </div>
    </form>
  );
}

import { LocalizedText, translateCurrent } from "../../../app/providers/LanguageProvider";
import { useState, type FormEvent } from "react";
import type { CreateEmployeeInput } from "../types/employee.types";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SALARY_PATTERN = /^\d{1,10}(?:\.\d{1,2})?$/;

interface EmployeeFormProps {
  onSubmit: (input: CreateEmployeeInput) => void;
  isSubmitting: boolean;
  onCancel: () => void;
}

export default function EmployeeForm({
  onSubmit,
  isSubmitting,
  onCancel,
}: EmployeeFormProps) {
  const [form, setForm] = useState<CreateEmployeeInput>({
    fullName: "",
    email: "",
    employeeCode: "",
    phone: "",
    jobTitle: "",
    hireDate: "",
    monthlySalary: "",
  });
  const [emailError, setEmailError] = useState("");
  const [salaryError, setSalaryError] = useState("");

  function updateField(field: keyof CreateEmployeeInput, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = form.email?.trim() ?? "";
    const monthlySalary = form.monthlySalary?.trim() ?? "";
    const nextEmailError = email && (email.length > 320 || !EMAIL_PATTERN.test(email))
      ? "Enter a valid employee email address."
      : "";
    const nextSalaryError = monthlySalary && !SALARY_PATTERN.test(monthlySalary)
      ? "Enter a monthly salary with up to 2 decimal places."
      : "";
    setEmailError(nextEmailError);
    setSalaryError(nextSalaryError);
    if (nextEmailError || nextSalaryError) return;

    onSubmit({
      fullName: form.fullName.trim(),
      ...(email ? { email: email.toLowerCase() } : {}),
      ...(form.employeeCode?.trim() ? { employeeCode: form.employeeCode.trim() } : {}),
      ...(form.phone?.trim() ? { phone: form.phone.trim() } : {}),
      ...(form.jobTitle?.trim() ? { jobTitle: form.jobTitle.trim() } : {}),
      ...(form.hireDate ? { hireDate: form.hireDate } : {}),
      ...(monthlySalary ? { monthlySalary } : {}),
    });
  }

  return (
    <form className="employee-form" onSubmit={handleSubmit} noValidate>
      <div className="employee-form-heading">
        <div>
          <h2><LocalizedText text={"Register employee"} /></h2>
          <p><LocalizedText text={"Add an employee to your workshop directory."} /></p>
        </div>
      </div>

      <div className="employee-form-grid">
        <label>
          <LocalizedText text={"\n          Full name "} /><span aria-hidden="true">*</span>
          <input
            autoFocus
            required
            value={form.fullName}
            onChange={(event) => updateField("fullName", event.target.value)}
            placeholder={translateCurrent("Enter employee name")}
          />
        </label>
        <label>
          <LocalizedText text={"Employee email (optional)"} />
          <input
            type="email"
            autoComplete="email"
            maxLength={320}
            value={form.email}
            aria-invalid={Boolean(emailError)}
            aria-describedby={emailError ? "employee-email-error" : "employee-email-help"}
            onChange={(event) => {
              updateField("email", event.target.value);
              if (emailError) setEmailError("");
            }}
            placeholder={translateCurrent("employee@example.com")}
          />
          {emailError ? <span id="employee-email-error" className="employee-field-error" role="alert">{translateCurrent(emailError)}</span> : <small id="employee-email-help" className="employee-field-help"><LocalizedText text={"Add an email address to send an employee invitation."} /></small>}
        </label>
        <label>
          <LocalizedText text={"\n          Employee code\n          "} /><input
            value={form.employeeCode}
            onChange={(event) => updateField("employeeCode", event.target.value)}
            placeholder={translateCurrent("e.g. EMP-001")}
          />
        </label>
        <label>
          <LocalizedText text={"\n          Phone number\n          "} /><input
            type="tel"
            value={form.phone}
            onChange={(event) => updateField("phone", event.target.value)}
            placeholder="+251..."
          />
        </label>
        <label>
          <LocalizedText text={"\n          Job title / position\n          "} /><input
            value={form.jobTitle}
            onChange={(event) => updateField("jobTitle", event.target.value)}
            placeholder={translateCurrent("e.g. Sewing operator")}
          />
        </label>
        <label>
          <LocalizedText text={"\n          Hire date\n          "} /><input
            type="date"
            value={form.hireDate}
            onChange={(event) => updateField("hireDate", event.target.value)}
          />
        </label>
        <label>
          <LocalizedText text={"Monthly salary (ETB, optional)"} />
          <input
            type="number"
            min="0"
            step="0.01"
            value={form.monthlySalary}
            aria-invalid={Boolean(salaryError)}
            aria-describedby={salaryError ? "employee-salary-error" : undefined}
            onChange={(event) => {
              updateField("monthlySalary", event.target.value);
              if (salaryError) setSalaryError("");
            }}
            placeholder="0.00"
          />
          {salaryError && <span id="employee-salary-error" className="employee-field-error" role="alert">{translateCurrent(salaryError)}</span>}
        </label>
      </div>

      <div className="employee-form-actions">
        <button
          type="button"
          className="employee-secondary-button"
          onClick={onCancel}
          disabled={isSubmitting}>
          <LocalizedText text={"\n          Cancel\n        "} /></button>
        <button
          type="submit"
          className="primary-button"
          disabled={isSubmitting || !form.fullName.trim()}>
          {translateCurrent(isSubmitting ? "Saving..." : "Save employee")}
        </button>
      </div>
    </form>
  );
}

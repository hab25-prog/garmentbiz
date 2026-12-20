import { LocalizedText, translateCurrent } from "../../../app/providers/LanguageProvider";
import { BriefcaseBusiness, CalendarDays, Mail, Pencil, Phone, RotateCw, Users } from "lucide-react";
import type { Employee } from "../types/employee.types";
import { formatAppDate } from "../../../app/utils/format-app-date";

interface EmployeesTableProps {
  employees: Employee[];
  isLoading: boolean;
  canManage: boolean;
  canDeactivate: boolean;
  canReactivateEmployee: (employee: Employee) => boolean;
  currentUserId?: string;
  deactivatingEmployeeId?: string | null;
  reactivatingEmployeeId?: string | null;
  onInvite: (employee: Employee) => void;
  onEdit: (employee: Employee) => void;
  onDeactivate: (employee: Employee) => void;
  onReactivate: (employee: Employee) => void;
}

function formatHireDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : formatAppDate(date, { dateStyle: "medium", timeZone: "Africa/Addis_Ababa" });
}

function formatMonthlySalary(value: string): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "ETB —";
  return `ETB ${amount.toLocaleString("en-ET", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function EmployeesTable({ employees, isLoading, canManage, canDeactivate, canReactivateEmployee, currentUserId, deactivatingEmployeeId, reactivatingEmployeeId, onInvite, onEdit, onDeactivate, onReactivate }: EmployeesTableProps) {
  return (
    <>
      <div className="employee-table-container">
        <table className="employee-table">
        <thead>
          <tr>
            <th><LocalizedText text={"Employee"} /></th>
            {canManage && <th><LocalizedText text={"Email address"} /></th>}
            <th><LocalizedText text={"Phone"} /></th>
            <th><LocalizedText text={"Position"} /></th>
            <th><LocalizedText text={"Hire date"} /></th>
            {canManage && <th><LocalizedText text={"Monthly salary "} /><span className="employee-readonly-label"><LocalizedText text={"READ ONLY"} /></span></th>}
            <th><LocalizedText text={"Status"} /></th>
            {(canManage || canDeactivate) && <th><LocalizedText text={"Actions"} /></th>}
          </tr>
        </thead>
        <tbody>
          {isLoading ? (
            <tr><td colSpan={canManage || canDeactivate ? 8 : 5} className="employee-table-message" role="status"><LocalizedText text={"Loading employees..."} /></td></tr>
          ) : employees.length === 0 ? (
            <tr>
              <td colSpan={canManage || canDeactivate ? 8 : 5} className="employee-table-message">
                <div className="employee-empty-icon"><Users size={21} /></div>
                <strong><LocalizedText text={"No employees found"} /></strong>
                <span><LocalizedText text={"Try a different search or register an employee."} /></span>
              </td>
            </tr>
          ) : employees.map((employee) => (
            <tr key={employee.id}>
              <td>
                <div className="employee-identity">
                  <span className="employee-avatar" aria-hidden="true">{employee.fullName.trim().charAt(0).toUpperCase()}</span>
                  <div>
                    <strong>{employee.fullName}</strong>
                    <span>{employee.employeeCode || translateCurrent("No employee code")}</span>
                  </div>
                </div>
              </td>
              {canManage && <td>{employee.email ? <span className="employee-contact"><Mail size={14} />{employee.email}</span> : <span className="employee-muted">—</span>}</td>}
              <td>{employee.phone ? <span className="employee-contact"><Phone size={14} />{employee.phone}</span> : <span className="employee-muted">—</span>}</td>
              <td>{employee.jobTitle ? <span className="employee-contact"><BriefcaseBusiness size={14} />{employee.jobTitle}</span> : <span className="employee-muted">—</span>}</td>
              <td>{employee.hireDate ? <span className="employee-contact"><CalendarDays size={14} />{formatHireDate(employee.hireDate)}</span> : <span className="employee-muted">—</span>}</td>
              {canManage && <td><span className="employee-salary-readonly">{formatMonthlySalary(employee.monthlySalary ?? "")}</span></td>}
              <td>
                <span className={`employee-status ${employee.isActive ? "active" : "inactive"}`}>
                  <span />{translateCurrent(employee.isActive ? "Active" : "Inactive")}
                </span>
              </td>
              {(canManage || canDeactivate) && <td className="employee-actions-cell">
                {canManage && <button className="employee-invite-button" type="button" disabled={!employee.email || !employee.isActive || Boolean(employee.userId)} onClick={() => onInvite(employee)} title={!employee.email ? translateCurrent("Add an email address before inviting this employee.") : undefined}><Mail size={14} /> <LocalizedText text={"Invite"} /></button>}
                {canManage && <button className="employee-invite-button" type="button" onClick={() => onEdit(employee)}><Pencil size={14} /> <LocalizedText text={"Edit"} /></button>}
                {canDeactivate && employee.isActive && <button
                  className="employee-deactivate-button"
                  type="button"
                  disabled={deactivatingEmployeeId === employee.id || employee.userId === currentUserId}
                  onClick={() => onDeactivate(employee)}
                  title={employee.userId === currentUserId ? translateCurrent("You cannot deactivate your own employee profile") : undefined}
                >{deactivatingEmployeeId === employee.id ? <LocalizedText text={"Deactivating…"} /> : <LocalizedText text={"Deactivate"} />}</button>}
                {!employee.isActive && canReactivateEmployee(employee) && <button
                  className="employee-reactivate-button"
                  type="button"
                  disabled={reactivatingEmployeeId === employee.id}
                  onClick={() => onReactivate(employee)}
                ><RotateCw size={14} />{reactivatingEmployeeId === employee.id ? <LocalizedText text={"Reactivating…"} /> : <LocalizedText text={"Reactivate"} />}</button>}
              </td>}
            </tr>
          ))}
        </tbody>
        </table>
      </div>

      <div className="employee-mobile-list">
        {isLoading ? (
          <p className="employee-mobile-state" role="status"><LocalizedText text="Loading employees..." /></p>
        ) : employees.length === 0 ? (
          <div className="employee-mobile-state employee-mobile-empty">
            <div className="employee-empty-icon"><Users size={21} /></div>
            <strong><LocalizedText text="No employees found" /></strong>
            <span><LocalizedText text="Try a different search or register an employee." /></span>
          </div>
        ) : employees.map((employee) => (
          <article className="employee-mobile-card" key={employee.id}>
            <header className="employee-mobile-card-heading">
              <span className="employee-avatar" aria-hidden="true">{employee.fullName.trim().charAt(0).toUpperCase()}</span>
              <div className="employee-mobile-identity">
                <h3>{employee.fullName}</h3>
                <span>{employee.employeeCode || translateCurrent("No employee code")}</span>
              </div>
              <span className={`employee-status ${employee.isActive ? "active" : "inactive"}`}>
                <span />{translateCurrent(employee.isActive ? "Active" : "Inactive")}
              </span>
            </header>

            <dl className="employee-mobile-details">
              <div><dt><LocalizedText text="Position" /></dt><dd>{employee.jobTitle || "—"}</dd></div>
              <div><dt><LocalizedText text="Phone" /></dt><dd>{employee.phone || "—"}</dd></div>
              {canManage && <div><dt><LocalizedText text="Email address" /></dt><dd>{employee.email || "—"}</dd></div>}
              <div><dt><LocalizedText text="Hire date" /></dt><dd>{formatHireDate(employee.hireDate)}</dd></div>
              {canManage && <div><dt><LocalizedText text="Monthly salary " /><span className="employee-readonly-label"><LocalizedText text="READ ONLY" /></span></dt><dd className="employee-salary-readonly">{formatMonthlySalary(employee.monthlySalary ?? "")}</dd></div>}
            </dl>

            {(canManage || canDeactivate) && <div className="employee-mobile-actions">
              {canManage && <button className="employee-invite-button" type="button" disabled={!employee.email || !employee.isActive || Boolean(employee.userId)} onClick={() => onInvite(employee)} title={!employee.email ? translateCurrent("Add an email address before inviting this employee.") : undefined}>
                <Mail size={16} aria-hidden="true" /><LocalizedText text="Invite" />
              </button>}
              {canManage && <button className="employee-invite-button" type="button" onClick={() => onEdit(employee)}>
                <Pencil size={16} aria-hidden="true" /><LocalizedText text="Edit" />
              </button>}
              {canDeactivate && employee.isActive && <button
                className="employee-deactivate-button"
                type="button"
                disabled={deactivatingEmployeeId === employee.id || employee.userId === currentUserId}
                onClick={() => onDeactivate(employee)}
                title={employee.userId === currentUserId ? translateCurrent("You cannot deactivate your own employee profile") : undefined}
              >{deactivatingEmployeeId === employee.id ? <LocalizedText text="Deactivating…" /> : <LocalizedText text="Deactivate" />}</button>}
              {!employee.isActive && canReactivateEmployee(employee) && <button
                className="employee-reactivate-button"
                type="button"
                disabled={reactivatingEmployeeId === employee.id}
                onClick={() => onReactivate(employee)}
              ><RotateCw size={16} aria-hidden="true" />{reactivatingEmployeeId === employee.id ? <LocalizedText text="Reactivating…" /> : <LocalizedText text="Reactivate" />}</button>}
            </div>}
          </article>
        ))}
      </div>
    </>
  );
}

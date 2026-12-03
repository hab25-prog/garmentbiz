import { useState, type FormEvent } from "react";
import { Plus, RefreshCw, Search, UserRound } from "lucide-react";
import EmployeeForm from "../components/EmployeeForm";
import EmployeesTable from "../components/EmployeesTable";
import { useCreateEmployee, useCreateEmployeeInvitation, useEmployees } from "../hooks/useEmployees";
import type { CreateEmployeeInput, Employee } from "../types/employee.types";
import "./Employees.css";
import { useLanguage } from "../../../app/providers/LanguageProvider";
import { useAuth } from "../../auth/context/AuthProvider";
import { useToast } from "../../../app/providers/toast-context";
import { getAssignableEmployeeInvitationRoles, type EmployeeInvitationRole } from "../api/employee-invitations.api";

export default function EmployeesPage() {
  const { t } = useLanguage();
  const { membership } = useAuth();
  const toast = useToast();
  const canManageEmployees = membership?.role === "OWNER" || membership?.role === "ADMIN";
  const assignableRoles = getAssignableEmployeeInvitationRoles(membership?.role);
  const [showForm, setShowForm] = useState(false);
  const [employeeToInvite, setEmployeeToInvite] = useState<Employee | null>(null);
  const [invitationRole, setInvitationRole] = useState<EmployeeInvitationRole>("EMPLOYEE");
  const [search, setSearch] = useState("");
  const employeesQuery = useEmployees();
  const createEmployee = useCreateEmployee();
  const createInvitation = useCreateEmployeeInvitation();
  const employees = employeesQuery.data ?? [];

  const filteredEmployees = employees.filter((employee) =>
    `${employee.fullName} ${employee.employeeCode ?? ""} ${employee.email ?? ""} ${employee.phone ?? ""} ${employee.jobTitle ?? ""}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );

  const errorMessage =
    createEmployee.error instanceof Error
      ? createEmployee.error.message
      : employeesQuery.error instanceof Error
        ? employeesQuery.error.message
        : "";

  function handleCreateEmployee(input: CreateEmployeeInput, selectedRole: EmployeeInvitationRole) {
    createEmployee.mutate(input, {
      onSuccess: (employee) => {
        setShowForm(false);
        setInvitationRole(selectedRole);
        setEmployeeToInvite(employee);
      },
    });
  }

  async function handleInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!employeeToInvite || !assignableRoles.includes(invitationRole)) return;
    try {
      const result = await createInvitation.mutateAsync({ employeeId: employeeToInvite.id, role: invitationRole });
      if (result.data.smtpAccepted && result.data.smtpAcceptedAtPersisted) toast.success(result.message);
      else toast.info(result.message);
      setEmployeeToInvite(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to send employee invitation.");
    }
  }

  return (
    <div className="employees-page">
      <div className="employees-heading">
        <div>
          <div className="employees-eyebrow"><UserRound size={14} /> {t("WORKFORCE DIRECTORY")}</div>
          <h1>{t("Employees")}</h1>
          <p>{t("Manage employee profiles and contact information.")}</p>
        </div>
        {canManageEmployees && <button
          className="primary-button"
          onClick={() => {
            createEmployee.reset();
            setShowForm((current) => !current);
          }}>
          <Plus size={18} /> {t("Add employee")}
        </button>}
      </div>

      {createEmployee.isSuccess && !showForm && (
        <div className="employee-success" role="status">
          {t("Employee registered successfully.")} {t("Generated employee code")}: <strong>{createEmployee.data.employeeCode}</strong>
          <button onClick={() => createEmployee.reset()} aria-label={t("Dismiss success message")}>×</button>
        </div>
      )}
      {errorMessage && <div className="employee-error" role="alert">{t(errorMessage)}</div>}

      {showForm && (
        <EmployeeForm
          assignableRoles={assignableRoles}
          isSubmitting={createEmployee.isPending}
          onCancel={() => setShowForm(false)}
          onSubmit={handleCreateEmployee}
        />
      )}

      {employeeToInvite && (
        <form className="employee-invitation-panel" onSubmit={handleInvite} aria-label={t("Invite employee") }>
          <div>
            <h2>{t("Invite employee")}</h2>
            {employeeToInvite.email
              ? <p>{t("Invitation will be sent to {email}", { email: employeeToInvite.email })}</p>
              : <p>{t("Add an email address before inviting this employee.")}</p>}
          </div>
          <label>
            {t("Assigned role")}
            <select aria-label={t("Assigned role")} value={invitationRole} onChange={(event) => setInvitationRole(event.target.value as EmployeeInvitationRole)} required>
              {assignableRoles.map((role) => <option key={role} value={role}>{t(role)}</option>)}
            </select>
          </label>
          {createInvitation.isError && <p className="employee-error" role="alert">{t(createInvitation.error.message)}</p>}
          <div className="employee-form-actions">
            <button type="button" className="employee-secondary-button" onClick={() => setEmployeeToInvite(null)} disabled={createInvitation.isPending}>{t("Cancel")}</button>
            <button type="submit" className="primary-button" disabled={createInvitation.isPending || !employeeToInvite.email}>
              {t(createInvitation.isPending ? "Sending invitation…" : "Send invitation")}
            </button>
          </div>
        </form>
      )}

      <section className="employee-directory" aria-label={t("Employee list")}>
        <div className="employee-directory-heading">
          <div>
            <h2>{t("Employee directory")}</h2>
            <p>{employees.length} {t(employees.length === 1 ? "employee" : "employees")} · {t("includes active and inactive")}</p>
          </div>
          <div className="employee-directory-actions">
            <label className="employee-search">
              <Search size={17} />
              <input
                type="search"
                placeholder={t("Search name, code, phone or job title")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label={t("Search employees by name, employee code, phone or job title")}
              />
            </label>
            <button
              className="employee-refresh"
              onClick={() => void employeesQuery.refetch()}
              disabled={employeesQuery.isFetching}
              aria-label={t("Refresh employee list")}>
              <RefreshCw size={16} />
              <span>{t(employeesQuery.isFetching ? "Refreshing" : "Refresh")}</span>
            </button>
          </div>
        </div>

          <EmployeesTable
            employees={filteredEmployees}
            isLoading={employeesQuery.isLoading}
            canManage={canManageEmployees}
            onInvite={(employee) => { createInvitation.reset(); setInvitationRole("EMPLOYEE"); setEmployeeToInvite(employee); }}
          />
        {!employeesQuery.isLoading && employees.length > 0 && (
          <div className="employee-results-count">{t("Showing")} {filteredEmployees.length} {t("of")} {employees.length} {t("employees")}</div>
        )}
      </section>
    </div>
  );
}

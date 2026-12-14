import { useState, type FormEvent } from "react";
import { Plus, RefreshCw, Search, UserRound } from "lucide-react";
import EmployeeForm from "../components/EmployeeForm";
import EmployeeEditForm from "../components/EmployeeEditForm";
import EmployeesTable from "../components/EmployeesTable";
import { useCreateEmployee, useCreateEmployeeInvitation, useDeactivateEmployee, useEmployees, useReactivateEmployee, useUpdateEmployee } from "../hooks/useEmployees";
import type { CreateEmployeeInput, Employee, UpdateEmployeeInput } from "../types/employee.types";
import "./Employees.css";
import { useLanguage } from "../../../app/providers/LanguageProvider";
import { useAuth } from "../../auth/context/AuthProvider";
import { useToast } from "../../../app/providers/toast-context";
import { getAssignableEmployeeInvitationRoles, type EmployeeInvitationRole } from "../api/employee-invitations.api";
import ConfirmationDialog from "../../../app/components/ConfirmationDialog";

type EmployeeConfirmation = { action: "deactivate" | "reactivate"; employee: Employee };

export default function EmployeesPage() {
  const { t } = useLanguage();
  const { membership, user } = useAuth();
  const toast = useToast();
  const canManageEmployees = membership?.role === "OWNER" || membership?.role === "ADMIN";
  const assignableRoles = getAssignableEmployeeInvitationRoles(membership?.role);
  const [showForm, setShowForm] = useState(false);
  const [employeeToEdit, setEmployeeToEdit] = useState<Employee | null>(null);
  const [employeeToInvite, setEmployeeToInvite] = useState<Employee | null>(null);
  const [employeeConfirmation, setEmployeeConfirmation] = useState<EmployeeConfirmation | null>(null);
  const [invitationRole, setInvitationRole] = useState<EmployeeInvitationRole>("EMPLOYEE");
  const [search, setSearch] = useState("");
  const employeesQuery = useEmployees();
  const createEmployee = useCreateEmployee();
  const createInvitation = useCreateEmployeeInvitation();
  const deactivate = useDeactivateEmployee();
  const reactivate = useReactivateEmployee();
  const updateEmployee = useUpdateEmployee();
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

  function handleDeactivate(employee: Employee) {
    setEmployeeConfirmation({ action: "deactivate", employee });
  }

  async function confirmEmployeeAction() {
    if (!employeeConfirmation) return;
    const { action, employee } = employeeConfirmation;
    try {
      if (action === "deactivate") {
        await deactivate.mutateAsync(employee.id);
        toast.success(t("Employee deactivated. Business access was removed and historical records were preserved."));
      } else {
        await reactivate.mutateAsync(employee.id);
        toast.success(t("Employee reactivated. Previously revoked sessions remain revoked."));
      }
      setEmployeeConfirmation(null);
    } catch (error) {
      const fallback = action === "deactivate" ? "Unable to deactivate this employee." : "Unable to reactivate this employee.";
      toast.error(error instanceof Error ? error.message : t(fallback));
    }
  }

  function handleReactivate(employee: Employee) {
    setEmployeeConfirmation({ action: "reactivate", employee });
  }

  async function handleUpdateEmployee(updates: UpdateEmployeeInput) {
    if (!employeeToEdit || updateEmployee.isPending) return;
    try {
      await updateEmployee.mutateAsync({ employeeId: employeeToEdit.id, updates });
      setEmployeeToEdit(null);
      toast.success(t("Employee details updated."));
    } catch {
      // Keep the form and entered values open so the user can correct or retry.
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
            setEmployeeToEdit(null);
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

      {employeeToEdit && canManageEmployees && <EmployeeEditForm
        key={employeeToEdit.id}
        employee={employeeToEdit}
        isSubmitting={updateEmployee.isPending}
        errorMessage={updateEmployee.error instanceof Error ? updateEmployee.error.message : undefined}
        onCancel={() => { setEmployeeToEdit(null); updateEmployee.reset(); }}
        onSubmit={(updates) => { void handleUpdateEmployee(updates); }}
      />}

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

      <ConfirmationDialog
        open={Boolean(employeeConfirmation)}
        variant={employeeConfirmation?.action === "deactivate" ? "danger" : "default"}
        title={t(employeeConfirmation?.action === "deactivate" ? "Deactivate employee?" : "Reactivate employee?")}
        description={employeeConfirmation?.action === "deactivate"
          ? t("Deactivate {name} from this business? Their business access and active sessions will be revoked, pending invitations will be cancelled, and historical records and their GarmentBiz account will be preserved.", { name: employeeConfirmation.employee.fullName })
          : employeeConfirmation?.employee.userId
            ? t("Reactivate {name}? This restores their business access, but previously revoked sessions remain revoked and they must sign in again.", { name: employeeConfirmation.employee.fullName })
            : t("Reactivate {name} as an active employee?", { name: employeeConfirmation?.employee.fullName ?? "" })}
        confirmLabel={t(employeeConfirmation?.action === "deactivate" ? "Deactivate" : "Reactivate")}
        onCancel={() => setEmployeeConfirmation(null)}
        onConfirm={confirmEmployeeAction}
      />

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
            canDeactivate={membership?.role === "OWNER"}
            canReactivateEmployee={(employee) => membership?.role === "OWNER" || (membership?.role === "ADMIN" && !employee.userId)}
            currentUserId={user?.id}
            deactivatingEmployeeId={deactivate.isPending ? deactivate.variables : null}
            reactivatingEmployeeId={reactivate.isPending ? reactivate.variables : null}
            onInvite={(employee) => { createInvitation.reset(); setInvitationRole("EMPLOYEE"); setEmployeeToInvite(employee); }}
            onEdit={(employee) => { setShowForm(false); updateEmployee.reset(); setEmployeeToEdit(employee); }}
            onDeactivate={(employee) => { void handleDeactivate(employee); }}
            onReactivate={(employee) => { void handleReactivate(employee); }}
          />
        {!employeesQuery.isLoading && employees.length > 0 && (
          <div className="employee-results-count">{t("Showing")} {filteredEmployees.length} {t("of")} {employees.length} {t("employees")}</div>
        )}
      </section>
    </div>
  );
}

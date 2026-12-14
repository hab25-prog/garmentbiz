import type { CalendarDateInput } from "../../../app/calendar/calendar-date";

export interface Employee {
  id: string;
  businessId: string;
  employeeCode: string;
  fullName: string;
  /** The backend omits this field from restricted-role employee rosters. */
  email?: string | null;
  userId?: string | null;
  phone: string | null;
  jobTitle: string | null;
  monthlySalary?: string;
  hireDate: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateEmployeeInput {
  fullName: string;
  email?: string;
  phone?: string;
  jobTitle?: string;
  hireDate?: CalendarDateInput;
  monthlySalary?: string;
}

export interface UpdateEmployeeInput {
  fullName?: string;
  email?: string | null;
  phone?: string | null;
  jobTitle?: string | null;
  hireDate?: CalendarDateInput | null;
  monthlySalary?: string;
}

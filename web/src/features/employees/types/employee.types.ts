export interface Employee {
  id: string;
  businessId: string;
  employeeCode: string | null;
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
  employeeCode?: string;
  phone?: string;
  jobTitle?: string;
  hireDate?: string;
  monthlySalary?: string;
}

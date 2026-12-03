import { apiClient } from "../../../lib/api-client";
import type { CreateEmployeeInput, Employee, UpdateEmployeeInput } from "../types/employee.types";

export const employeesApi = {
  getAll(): Promise<Employee[]> {
    return apiClient.get<Employee[]>("/api/employees");
  },

  create(input: CreateEmployeeInput): Promise<Employee> {
    return apiClient.post<Employee>("/api/employees", input);
  },

  update(employeeId: string, input: UpdateEmployeeInput): Promise<Employee> {
    return apiClient.patch<Employee>(`/api/employees/${encodeURIComponent(employeeId)}`, input);
  },

  deactivate(employeeId: string): Promise<{ id: string; fullName: string; isActive: false }> {
    return apiClient.post<{ id: string; fullName: string; isActive: false }>(
      `/api/employees/${encodeURIComponent(employeeId)}/deactivate`,
      {},
    );
  },

  reactivate(employeeId: string): Promise<{ id: string; fullName: string; isActive: true }> {
    return apiClient.post<{ id: string; fullName: string; isActive: true }>(
      `/api/employees/${encodeURIComponent(employeeId)}/reactivate`,
      {},
    );
  },
};

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { employeesApi } from "../api/employees.api";
import type { CreateEmployeeInput, UpdateEmployeeInput } from "../types/employee.types";
import { createEmployeeInvitation } from "../api/employee-invitations.api";
import type { EmployeeInvitationRole } from "../api/employee-invitations.api";

export const employeeKeys = {
  all: ["employees"] as const,
};

export function useEmployees() {
  return useQuery({
    queryKey: employeeKeys.all,
    queryFn: employeesApi.getAll,
  });
}

export function useCreateEmployee() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CreateEmployeeInput) => employeesApi.create(input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: employeeKeys.all });
    },
  });
}

export function useCreateEmployeeInvitation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { employeeId: string; role: EmployeeInvitationRole }) =>
      createEmployeeInvitation(input.employeeId, input.role),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: employeeKeys.all });
    },
  });
}

export function useDeactivateEmployee() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (employeeId: string) => employeesApi.deactivate(employeeId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: employeeKeys.all });
    },
  });
}

export function useReactivateEmployee() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (employeeId: string) => employeesApi.reactivate(employeeId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: employeeKeys.all });
    },
  });
}

export function useUpdateEmployee() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { employeeId: string; updates: UpdateEmployeeInput }) =>
      employeesApi.update(input.employeeId, input.updates),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: employeeKeys.all });
    },
  });
}

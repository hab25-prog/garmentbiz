import { useQuery } from "@tanstack/react-query";
import { analyticsApi } from "../api/analytics.api";
import type { DashboardPeriod } from "../types/analytics.types";
import type { CalendarDateInput } from "../../../app/calendar/calendar-date";

export const analyticsKeys = {
  all: ["analytics"] as const,
  employee: ["analytics", "employee"] as const,
  operational: (period: DashboardPeriod) => ["analytics", "operational", period] as const,
  financial: (period: DashboardPeriod) => ["analytics", "financial", period] as const,
  summary: (from: CalendarDateInput, to: CalendarDateInput) => ["analytics", "reports", "summary", from, to] as const,
  expenses: (from: CalendarDateInput, to: CalendarDateInput, groupBy: "month" | "category") => ["analytics", "reports", "expenses", from, to, groupBy] as const,
  purchases: (from: CalendarDateInput, to: CalendarDateInput) => ["analytics", "reports", "material-purchases", from, to] as const,
  production: (from: CalendarDateInput, to: CalendarDateInput) => ["analytics", "reports", "production-costs", from, to] as const,
  inventoryValuation: ["analytics", "reports", "inventory-valuation"] as const,
};

export function useEmployeeDashboard(enabled = true) {
  return useQuery({ queryKey: analyticsKeys.employee, queryFn: () => analyticsApi.employee(), enabled });
}

export function useOperationalDashboard(period: DashboardPeriod, enabled = true) {
  return useQuery({ queryKey: analyticsKeys.operational(period), queryFn: () => analyticsApi.operational(period), enabled });
}
export function useFinancialDashboard(period: DashboardPeriod, enabled = true) {
  return useQuery({ queryKey: analyticsKeys.financial(period), queryFn: () => analyticsApi.financial(period), enabled });
}
export function useFinancialSummary(from: CalendarDateInput, to: CalendarDateInput, enabled = true) {
  return useQuery({ queryKey: analyticsKeys.summary(from, to), queryFn: () => analyticsApi.financialSummary(from, to), enabled });
}
export function useExpenseReport(from: CalendarDateInput, to: CalendarDateInput, groupBy: "month" | "category", enabled = true) {
  return useQuery({ queryKey: analyticsKeys.expenses(from, to, groupBy), queryFn: () => analyticsApi.expenses(from, to, groupBy), enabled });
}
export function useMaterialPurchasesReport(from: CalendarDateInput, to: CalendarDateInput, enabled = true) {
  return useQuery({ queryKey: analyticsKeys.purchases(from, to), queryFn: () => analyticsApi.materialPurchases(from, to), enabled });
}
export function useProductionMaterialCostsReport(from: CalendarDateInput, to: CalendarDateInput, enabled = true) {
  return useQuery({ queryKey: analyticsKeys.production(from, to), queryFn: () => analyticsApi.productionMaterialCosts(from, to), enabled });
}
export function useInventoryValuation(enabled = true) {
  return useQuery({ queryKey: analyticsKeys.inventoryValuation, queryFn: () => analyticsApi.inventoryValuation(), enabled });
}

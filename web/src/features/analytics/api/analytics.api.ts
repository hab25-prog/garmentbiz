import { apiClient } from "../../../lib/api-client";
import type { CalendarDateInput } from "../../../app/calendar/calendar-date";
import type {
  DashboardPeriod, EmployeeDashboard, ExpenseReport, FinancialDashboard, FinancialSummaryReport,
  InventoryValuationReport, MaterialPurchasesReport, OperationalDashboard,
  ProductionMaterialCostsReport,
} from "../types/analytics.types";

function queryDate(value: CalendarDateInput) { return typeof value === "string" ? value : JSON.stringify(value); }
function dateQuery(from: CalendarDateInput, to: CalendarDateInput) {
  const query = new URLSearchParams({ from: queryDate(from), to: queryDate(to) });
  return query.toString();
}

export const analyticsApi = {
  employee() {
    return apiClient.get<EmployeeDashboard>("/api/dashboard/employee");
  },
  operational(period: DashboardPeriod) {
    return apiClient.get<OperationalDashboard>(`/api/dashboard/operational?period=${period}`);
  },
  financial(period: DashboardPeriod) {
    return apiClient.get<FinancialDashboard>(`/api/dashboard/financial?period=${period}`);
  },
  financialSummary(from: CalendarDateInput, to: CalendarDateInput) {
    return apiClient.get<FinancialSummaryReport>(`/api/reports/financial/summary?${dateQuery(from, to)}`);
  },
  expenses(from: CalendarDateInput, to: CalendarDateInput, groupBy: "month" | "category") {
    return apiClient.get<ExpenseReport>(`/api/reports/financial/expenses?${dateQuery(from, to)}&groupBy=${groupBy}`);
  },
  materialPurchases(from: CalendarDateInput, to: CalendarDateInput) {
    return apiClient.get<MaterialPurchasesReport>(`/api/reports/financial/material-purchases?${dateQuery(from, to)}`);
  },
  productionMaterialCosts(from: CalendarDateInput, to: CalendarDateInput) {
    return apiClient.get<ProductionMaterialCostsReport>(`/api/reports/financial/production-material-costs?${dateQuery(from, to)}`);
  },
  inventoryValuation() {
    return apiClient.get<InventoryValuationReport>("/api/reports/financial/inventory-valuation");
  },
};

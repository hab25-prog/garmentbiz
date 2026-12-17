import { Prisma } from "../../../generated/prisma/client.js";
import type { ExpenseCategory } from "../../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { getFinancialSummaryForRange } from "../dashboard/financial-dashboard.service.js";
import { parseReportDateRange } from "./reports.date-range.js";

const D = Prisma.Decimal;
const categories: readonly ExpenseCategory[] = ["SALARY", "RENT", "UTILITIES", "TRANSPORT", "MAINTENANCE", "SUPPLIES", "OTHER"];
type Range = ReturnType<typeof parseReportDateRange>;
type MonthRow = { month: string; amount: Prisma.Decimal | string | null; count: bigint | number };
type ExpenseMonthRow = MonthRow & { category: string };
type ProductionRow = {
  month?: string | null; orderId?: string | null; orderNo?: string | null; orderGroup?: number;
  consumptionCost: Prisma.Decimal | string | null;
  wasteCost: Prisma.Decimal | string | null;
  legacyCost: Prisma.Decimal | string | null;
  returnedValue: Prisma.Decimal | string | null;
  heldValue: Prisma.Decimal | string | null;
  unavailableHeldCount: bigint | number;
  reconciledCount: bigint | number; unreconciledCount: bigint | number; activeBatchCount: bigint | number;
};
type ProductionBatchCountRow = { activeBatchCount: bigint | number };

function dec(value: Prisma.Decimal | string | null | undefined) { return value == null ? new D(0) : new D(value); }
function money(value: Prisma.Decimal) { return value.toFixed(2); }
function integer(value: bigint | number | null | undefined) { return typeof value === "bigint" ? Number(value) : value ?? 0; }
function reportPeriod(range: Range) {
  return { from: range.from, to: range.to, timeZone: range.timeZone, start: range.start.toISOString(), endExclusive: range.endExclusive.toISOString() };
}
function monthsInRange(from: string, to: string) {
  const [fy, fm] = from.split("-").map(Number), [ty, tm] = to.split("-").map(Number);
  const result: string[] = [];
  let year = fy!;
  while (year <= ty!) {
    for (let month = year === fy ? fm! : 1; month <= (year === ty ? tm! : 12); month++) {
      result.push(String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0"));
    }
    year++;
  }
  return result;
}
function emptyCategories() {
  return Object.fromEntries(categories.map((category) => [category, new D(0)])) as Record<ExpenseCategory, Prisma.Decimal>;
}
function periodPredicate(column: Prisma.Sql, range: Range) {
  return Prisma.sql`(${column} AT TIME ZONE 'UTC') >= ${range.start} AND (${column} AT TIME ZONE 'UTC') < ${range.endExclusive}`;
}

export async function getFinancialReportSummary(businessId: string, range: Range) {
  const result = await getFinancialSummaryForRange(businessId, range.start, range.endExclusive);
  return {
    period: reportPeriod(range),
    currency: "ETB" as const,
    periodTotals: {
      invoicedSales: result.invoicedSales,
      paymentsReceived: result.paymentsReceived,
      receivedMaterialPurchases: result.receivedMaterialPurchases,
      operatingExpenses: result.operatingExpenses,
      productionMaterialCost: result.productionMaterialCost,
    },
    currentSnapshots: { outstandingCustomerBalances: result.currentOutstandingBalances },
    warnings: result.warnings,
    limitations: result.limitations,
  };
}

export async function getExpenseReport(businessId: string, range: Range, groupBy: "month" | "category") {
  const totals = emptyCategories();
  let total = new D(0);
  if (groupBy === "category") {
    const groups = await prisma.expense.groupBy({
      by: ["category"],
      where: { businessId, voidedAt: null, expenseDate: { gte: range.start, lt: range.endExclusive } },
      _sum: { amount: true }, _count: { _all: true },
    });
    const data = categories.map((category) => {
      const row = groups.find((item) => item.category === category);
      const amount = row?._sum.amount ?? new D(0);
      totals[category] = amount;
      total = total.add(amount);
      return { category, amountETB: money(amount), expenseCount: row?._count._all ?? 0 };
    });
    return {
      period: reportPeriod(range), groupBy, currency: "ETB" as const, totalETB: money(total),
      categoryTotalsETB: Object.fromEntries(categories.map((key) => [key, money(totals[key])])),
      groups: data, source: "Non-voided expenses by expenseDate; material purchases excluded.",
    };
  }
  const rows = await prisma.$queryRaw<ExpenseMonthRow[]>`
    SELECT to_char(date_trunc('month', "expenseDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa'), 'YYYY-MM') AS "month",
           "category"::text AS "category", SUM("amount") AS "amount", COUNT(*) AS "count"
    FROM "Expense"
    WHERE "businessId" = ${businessId} AND "voidedAt" IS NULL
      AND ${periodPredicate(Prisma.sql`"expenseDate"`, range)}
    GROUP BY 1, 2 ORDER BY 1, 2
  `;
  const byMonth = new Map<string, { sum: Prisma.Decimal; count: number; categories: Record<ExpenseCategory, Prisma.Decimal> }>();
  for (const month of monthsInRange(range.from, range.to)) byMonth.set(month, { sum: new D(0), count: 0, categories: emptyCategories() });
  for (const row of rows) {
    if (!categories.includes(row.category as ExpenseCategory)) continue;
    const month = byMonth.get(row.month);
    if (!month) continue;
    const amount = dec(row.amount), category = row.category as ExpenseCategory;
    month.sum = month.sum.add(amount);
    month.count += integer(row.count);
    month.categories[category] = amount;
    totals[category] = totals[category].add(amount);
    total = total.add(amount);
  }
  return {
    period: reportPeriod(range), groupBy, currency: "ETB" as const, totalETB: money(total),
    categoryTotalsETB: Object.fromEntries(categories.map((key) => [key, money(totals[key])])),
    groups: [...byMonth].map(([month, value]) => ({
      month, totalETB: money(value.sum), expenseCount: value.count,
      byCategoryETB: Object.fromEntries(categories.map((key) => [key, money(value.categories[key])])),
    })),
    source: "Non-voided expenses by expenseDate; material purchases excluded.",
  };
}

export async function getMaterialPurchasesReport(businessId: string, range: Range) {
  const rows = await prisma.$queryRaw<MonthRow[]>`
    SELECT to_char(date_trunc('month', COALESCE(p."receivedAt", p."purchaseDate") AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa'), 'YYYY-MM') AS "month",
           SUM(i."totalCost") AS "amount", COUNT(DISTINCT p."id") AS "count"
    FROM "Purchase" p JOIN "PurchaseItem" i ON i."purchaseId" = p."id"
    WHERE p."businessId" = ${businessId} AND p."status" = 'RECEIVED'::"PurchaseStatus"
      AND ${periodPredicate(Prisma.sql`COALESCE(p."receivedAt", p."purchaseDate")`, range)}
    GROUP BY 1 ORDER BY 1
  `;
  const byMonth = new Map(rows.map((row) => [row.month, { amount: dec(row.amount), count: integer(row.count) }]));
  const months = monthsInRange(range.from, range.to).map((month) => ({
    month, amountETB: money(byMonth.get(month)?.amount ?? new D(0)), receivedPurchaseCount: byMonth.get(month)?.count ?? 0,
  }));
  const total = months.reduce((sum, row) => sum.add(row.amountETB), new D(0));
  return {
    period: reportPeriod(range), currency: "ETB" as const, receivedMaterialPurchasesETB: money(total), months,
    source: "PurchaseItem.totalCost for RECEIVED purchases; receivedAt with purchaseDate fallback. Not supplier payments or operating expenses.",
  };
}

export async function getProductionMaterialCostsReport(businessId: string, range: Range) {
  const rows = await prisma.$queryRaw<ProductionRow[]>`
    WITH issue_period AS (
      SELECT to_char(date_trunc('month', u."recordedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa'), 'YYYY-MM') AS "month",
        o."id" AS "orderId", o."orderNo" AS "orderNo", b."id" AS "batchId", b."status" AS "batchStatus",
        CASE WHEN u."issueReference" IS NULL THEN
          CASE WHEN history."hasEvents" THEN GREATEST(0, u."totalCost" - history."eventCost")
               WHEN u."issuedQuantity" = u."consumedQuantity" + u."returnedQuantity" + u."wastedQuantity" THEN u."totalCost"
               ELSE 0 END
          ELSE 0 END AS "legacyCost",
        CASE WHEN u."issueReference" IS NULL THEN GREATEST(0, COALESCE(allReturns."value", 0) - history."eventReturnedValue") ELSE 0 END AS "legacyReturnedValue",
        CASE WHEN u."issueReference" IS NOT NULL THEN GREATEST(0, u."issuedValue" - u."totalCost" - COALESCE(allReturns."value", 0)) ELSE 0 END AS "heldValue",
        CASE WHEN u."issueReference" IS NULL AND u."issuedQuantity" <> u."consumedQuantity" + u."returnedQuantity" + u."wastedQuantity" THEN 1 ELSE 0 END AS "unavailableHeldCount",
        CASE WHEN u."issuedQuantity" = u."consumedQuantity" + u."returnedQuantity" + u."wastedQuantity" THEN 1 ELSE 0 END AS "reconciledCount",
        CASE WHEN u."issuedQuantity" <> u."consumedQuantity" + u."returnedQuantity" + u."wastedQuantity" THEN 1 ELSE 0 END AS "unreconciledCount"
      FROM "ProductionMaterialUsage" u
      JOIN "ProductionBatch" b ON b."id" = u."productionBatchId" AND b."businessId" = u."businessId"
      JOIN "CustomerOrder" o ON o."id" = b."orderId" AND o."businessId" = b."businessId"
      LEFT JOIN LATERAL (
        SELECT EXISTS (SELECT 1 FROM "ProductionMaterialReconciliationEvent" e WHERE e."businessId" = u."businessId" AND e."productionMaterialUsageId" = u."id") AS "hasEvents",
          ROUND(COALESCE(SUM((ra."consumedQuantity" + ra."wastedQuantity") * ra."unitCostSnapshot"), 0), 2) AS "eventCost",
          COALESCE(SUM(ra."returnedQuantity" * ra."unitCostSnapshot"), 0) AS "eventReturnedValue"
        FROM "ProductionMaterialReconciliationEvent" e
        LEFT JOIN "ProductionMaterialReconciliationAllocation" ra ON ra."reconciliationEventId" = e."id"
        WHERE e."businessId" = u."businessId" AND e."productionMaterialUsageId" = u."id"
      ) history ON TRUE
      LEFT JOIN LATERAL (
        SELECT SUM(a."returnedQuantity" * a."unitCostSnapshot") AS "value"
        FROM "MaterialCostAllocation" a WHERE a."businessId" = u."businessId" AND a."productionMaterialUsageId" = u."id"
      ) allReturns ON TRUE
      WHERE u."businessId" = ${businessId} AND b."status" <> 'CANCELLED'::"ProductionStatus"
        AND ${periodPredicate(Prisma.sql`u."recordedAt"`, range)}
    ), event_period AS (
      SELECT to_char(date_trunc('month', e."recordedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Addis_Ababa'), 'YYYY-MM') AS "month",
        o."id" AS "orderId", o."orderNo" AS "orderNo",
        SUM(ra."consumedQuantity" * ra."unitCostSnapshot") AS "consumptionCost",
        SUM(ra."wastedQuantity" * ra."unitCostSnapshot") AS "wasteCost",
        SUM(ra."returnedQuantity" * ra."unitCostSnapshot") AS "returnedValue"
      FROM "ProductionMaterialReconciliationEvent" e
      JOIN "ProductionMaterialReconciliationAllocation" ra ON ra."businessId" = e."businessId"
        AND ra."productionMaterialUsageId" = e."productionMaterialUsageId" AND ra."reconciliationEventId" = e."id"
      JOIN "ProductionMaterialUsage" u ON u."businessId" = e."businessId" AND u."id" = e."productionMaterialUsageId"
      JOIN "ProductionBatch" b ON b."businessId" = u."businessId" AND b."id" = u."productionBatchId"
      JOIN "CustomerOrder" o ON o."businessId" = b."businessId" AND o."id" = b."orderId"
      WHERE e."businessId" = ${businessId} AND b."status" <> 'CANCELLED'::"ProductionStatus"
        AND ${periodPredicate(Prisma.sql`e."recordedAt"`, range)}
      GROUP BY 1, 2, 3
    ), combined AS (
      SELECT "month", "orderId", "orderNo", 0::numeric AS "consumptionCost", 0::numeric AS "wasteCost",
        "legacyCost" AS "legacyCost", "legacyReturnedValue" AS "returnedValue", "heldValue",
        "unavailableHeldCount", "reconciledCount", "unreconciledCount", "batchId", "batchStatus"
      FROM issue_period
      UNION ALL
      SELECT "month", "orderId", "orderNo", "consumptionCost", "wasteCost", 0::numeric,
        "returnedValue", 0::numeric, 0, 0, 0, NULL::text, NULL::"ProductionStatus"
      FROM event_period
    )
    SELECT "month", "orderId", "orderNo", GROUPING("month") AS "orderGroup",
      COALESCE(SUM("consumptionCost"), 0) AS "consumptionCost",
      COALESCE(SUM("wasteCost"), 0) AS "wasteCost",
      COALESCE(SUM("legacyCost"), 0) AS "legacyCost",
      COALESCE(SUM("returnedValue"), 0) AS "returnedValue",
      COALESCE(SUM("heldValue"), 0) AS "heldValue",
      COALESCE(SUM("unavailableHeldCount"), 0) AS "unavailableHeldCount",
      COALESCE(SUM("reconciledCount"), 0) AS "reconciledCount",
      COALESCE(SUM("unreconciledCount"), 0) AS "unreconciledCount",
      COUNT(DISTINCT "batchId") FILTER (WHERE "batchStatus" IN ('PLANNED'::"ProductionStatus", 'IN_PROGRESS'::"ProductionStatus")) AS "activeBatchCount"
    FROM combined
    GROUP BY GROUPING SETS (("month"), ("orderId", "orderNo"))
    ORDER BY "orderGroup", "month", "orderNo"
  `;
  const [batchCount] = await prisma.$queryRaw<ProductionBatchCountRow[]>`
    SELECT COUNT(DISTINCT b."id") FILTER (WHERE b."status" IN ('PLANNED'::"ProductionStatus", 'IN_PROGRESS'::"ProductionStatus")) AS "activeBatchCount"
    FROM "ProductionMaterialUsage" u
    JOIN "ProductionBatch" b ON b."id" = u."productionBatchId" AND b."businessId" = u."businessId"
    WHERE u."businessId" = ${businessId} AND b."status" <> 'CANCELLED'::"ProductionStatus"
      AND ${periodPredicate(Prisma.sql`u."recordedAt"`, range)}
  `;
  const monthRows = rows.filter((row) => row.orderGroup === 0 && row.month);
  const orderRows = rows.filter((row) => row.orderGroup === 1 && row.orderId);
  const toMetrics = (row: ProductionRow) => {
    const consumption = dec(row.consumptionCost), waste = dec(row.wasteCost), legacy = dec(row.legacyCost);
    const held = dec(row.heldValue), returned = dec(row.returnedValue);
    return {
      recognizedConsumptionCostETB: money(consumption), recognizedWasteCostETB: money(waste),
      legacyReconciledCostETB: money(legacy), reconciledActualETB: money(consumption.add(waste).add(legacy)),
      returnedInventoryValueETB: money(returned), heldMaterialValueETB: money(held),
      // Compatibility alias. New consumers should use heldMaterialValueETB.
      unreconciledUsageCostETB: money(held),
      heldValueUnavailableUsageCount: integer(row.unavailableHeldCount),
      reconciledUsageCount: integer(row.reconciledCount), unreconciledUsageCount: integer(row.unreconciledCount),
      activeBatchCountWithUsage: integer(row.activeBatchCount),
    };
  };
  const months = monthsInRange(range.from, range.to).map((month) => {
    const row = monthRows.find((candidate) => candidate.month === month);
    return {
      month, ...toMetrics(row ?? { consumptionCost: null, wasteCost: null, legacyCost: null, returnedValue: null, heldValue: null,
        unavailableHeldCount: 0, reconciledCount: 0, unreconciledCount: 0, activeBatchCount: 0 }),
    };
  });
  const sumMetric = (key: "recognizedConsumptionCostETB" | "recognizedWasteCostETB" | "legacyReconciledCostETB" | "returnedInventoryValueETB" | "heldMaterialValueETB") =>
    months.reduce((sum, row) => sum.add(row[key]), new D(0)).toFixed(2);
  const unreconciled = months.reduce((sum, row) => sum + row.unreconciledUsageCount, 0);
  const active = integer(batchCount?.activeBatchCount);
  return {
    period: reportPeriod(range), currency: "ETB" as const,
    recognizedConsumptionCostETB: sumMetric("recognizedConsumptionCostETB"),
    recognizedWasteCostETB: sumMetric("recognizedWasteCostETB"),
    legacyReconciledCostETB: sumMetric("legacyReconciledCostETB"),
    reconciledActualETB: months.reduce((sum, row) => sum.add(row.reconciledActualETB), new D(0)).toFixed(2),
    returnedInventoryValueETB: sumMetric("returnedInventoryValueETB"),
    heldMaterialValueETB: sumMetric("heldMaterialValueETB"),
    // Compatibility alias. This value is provisional held inventory, not expense.
    unreconciledUsageCostETB: sumMetric("heldMaterialValueETB"),
    heldValueUnavailableUsageCount: months.reduce((sum, row) => sum + row.heldValueUnavailableUsageCount, 0),
    reconciledUsageCount: months.reduce((sum, row) => sum + row.reconciledUsageCount, 0),
    unreconciledUsageCount: unreconciled, activeBatchCountWithUsage: active,
    isProvisional: unreconciled > 0 || active > 0, months,
    byOrder: orderRows.map((row) => ({ orderId: row.orderId, orderNumber: row.orderNo, ...toMetrics(row) })),
    source: "Event-backed consumed and wasted FIFO costs use reconciliation event recordedAt. Legacy aggregate cost without events, and any preserved pre-event legacy cost portion, use the original issue recordedAt and are shown as legacy reconciled cost. Returned FIFO value restores inventory and is not production expense. Held material value is provisional, uses current issue snapshots, and is not recognized cost. Cancelled batches excluded; ProductionCostSheet.materialCost is not added.",
  };
}

export async function getInventoryValuation(businessId: string) {
  const [materials, movements, layerRows] = await Promise.all([
    prisma.material.findMany({
      where: { businessId },
      select: { id: true, name: true, sku: true, isActive: true, reorderLevel: true, unit: { select: { name: true, code: true } } },
      orderBy: { name: "asc" },
    }),
    prisma.stockMovement.groupBy({ by: ["materialId"], where: { businessId }, _sum: { quantity: true } }),
    prisma.$queryRaw<Array<{ materialId: string; quantity: Prisma.Decimal | string | null; value: Prisma.Decimal | string | null }>>`
      SELECT "materialId", COALESCE(SUM("remainingQty"), 0) AS "quantity",
        COALESCE(SUM("remainingQty" * "unitCost"), 0) AS "value"
      FROM "MaterialCostLayer" WHERE "businessId" = ${businessId}
        AND "status" = 'OPEN'::"CostLayerStatus"
      GROUP BY "materialId"
    `,
  ]);
  const movementByMaterial = new Map(movements.map((row) => [row.materialId, row._sum.quantity ?? new D(0)]));
  const fifoByMaterial = new Map(layerRows.map((row) => [row.materialId, { quantity: dec(row.quantity), value: dec(row.value) }]));
  let movementTotal = new D(0), fifoTotal = new D(0), valueTotal = new D(0), discrepancyCount = 0;
  const byMaterial = materials.map((material) => {
    const movement = movementByMaterial.get(material.id) ?? new D(0);
    const layer = fifoByMaterial.get(material.id) ?? { quantity: new D(0), value: new D(0) };
    const consistent = movement.equals(layer.quantity);
    if (!consistent) discrepancyCount++;
    movementTotal = movementTotal.add(movement);
    fifoTotal = fifoTotal.add(layer.quantity);
    valueTotal = valueTotal.add(layer.value);
    return {
      materialId: material.id, materialName: material.name, sku: material.sku, unit: material.unit,
      isActive: material.isActive,
      reorderLevel: material.reorderLevel.toFixed(3), movementBalance: movement.toFixed(3),
      fifoLayerQuantity: layer.quantity.toFixed(3), discrepancyQuantity: movement.sub(layer.quantity).toFixed(3),
      inventoryValueETB: money(layer.value), isConsistent: consistent,
    };
  });
  return {
    snapshot: "current" as const, currency: "ETB" as const, materialCount: materials.length,
    totalMovementBalance: movementTotal.toFixed(3), totalFifoLayerQuantity: fifoTotal.toFixed(3),
    totalInventoryValueETB: money(valueTotal), discrepancyCount, byMaterial,
    note: "Current FIFO-layer valuation, not cash and not a historical valuation.",
  };
}

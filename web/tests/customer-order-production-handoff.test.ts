import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const orders = readFileSync(new URL("../src/features/orders/pages/OrdersPage.tsx", import.meta.url), "utf8");
const production = readFileSync(new URL("../src/features/production/pages/ProductionPage.tsx", import.meta.url), "utf8");
const translations = readFileSync(new URL("../src/app/providers/LanguageProvider.tsx", import.meta.url), "utf8");

test("Production empty state offers order creation only to orders.manage roles", () => {
  assert.match(app, /const canManageOrders = \["OWNER", "ADMIN", "MANAGER"\]/);
  assert.match(app, /onCreateOrder=\{canManageOrders \? \(\) => openOrderCreation\(\) : undefined\}/);
  assert.match(production, /orders\.isSuccess && eligibleOrders\.length === 0/);
  assert.match(production, /An order must be confirmed before production can start/);
  assert.match(production, /\{onCreateOrder && <button type="button" onClick=\{onCreateOrder\}><LocalizedText text="Create Order" \/><\/button>\}/);
  assert.doesNotMatch(app.match(/const canManageOrders = ([^;]+);/)?.[1] ?? "", /PRODUCTION_MANAGER/);
});

test("Create Order handoff opens the existing order form once and keeps customer-specific selection optional", () => {
  assert.match(app, /setOrderCreateRequest\(\{ requestId: orderCreateRequestId\.current, \.\.\.\(customerId \? \{ customerId \} : \{\}\) \}\)/);
  assert.match(app, /onCreateForCustomerRequestHandled=\{\(\) => setOrderCreateRequest\(null\)\}/);
  assert.match(orders, /interface CreateForCustomerRequest \{ requestId: number; customerId\?: string \}/);
  assert.match(orders, /handledRequestId\.current===createForCustomerRequest\.requestId/);
  assert.match(orders, /setSelectedCustomerId\(createForCustomerRequest\.customerId\?\?""\)/);
  assert.match(orders, /setCreating\(true\)/);
});

test("eligible order detail action hands off its order ID to the existing production batch form", () => {
  assert.match(orders, /orderQ\.data\.status==="CONFIRMED"\|\|orderQ\.data\.status==="IN_PRODUCTION"/);
  assert.match(orders, /onCreateProduction\(orderQ\.data!\.id\)/);
  assert.match(app, /setProductionCreateRequest\(\{ requestId: productionCreateRequestId\.current, orderId \}\)/);
  assert.match(app, /onCreateForOrderRequestHandled=\{\(\) => setProductionCreateRequest\(null\)\}/);
  assert.match(production, /handledCreateRequestId\.current === createForOrderRequest\.requestId/);
  assert.match(production, /setInitialBatchOrderId\(createForOrderRequest\.orderId\)/);
  assert.match(production, /initialOrderId=\{initialBatchOrderId\}/);
  assert.match(production, /const \[orderId, setOrderId\] = useState\(initialOrderId \?\? ""\)/);
  assert.match(production, /eligibleOrders\.map\(\(order\)/);
});

test("new workflow messages have Amharic translations", () => {
  for (const key of [
    "Create Order",
    "No confirmed orders are ready for production",
    "An order must be confirmed before production can start. New orders remain pending until an authorized user confirms them.",
    "Create Production Batch",
  ]) assert.ok(translations.includes(`"${key}"`), `Missing Amharic translation: ${key}`);
});

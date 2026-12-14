import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { formatInvoiceEtb } from "../src/features/invoices/utils/invoice-format.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("invoice route is protected and login returns to the originally requested route", () => {
  const app = read("../src/App.tsx");
  const protectedRoute = read("../src/features/auth/components/ProtectedRoute.tsx");
  const authProvider = read("../src/features/auth/context/AuthProvider.tsx");
  assert.match(app, /path="\/app\/invoices\/:invoiceId" element={<ProtectedRoute><InvoicePrintPage \/><\/ProtectedRoute>}\s*\/>/);
  assert.match(protectedRoute, /state=\{\{ from: location \}\}/);
  assert.match(app, /from\?\.pathname/);
  assert.match(app, /to=\{destination\}/);
  assert.match(authProvider, /const requested = .*location\.state/);
  assert.match(authProvider, /navigate\(safePath, \{ replace: true \}\)/);
  assert.match(authProvider, /!requested\.pathname\.startsWith\("\/\/"\)/);
});

test("invoice print page uses the authorized invoice API, shows stored totals and current payment summary", () => {
  const page = read("../src/features/invoices/pages/InvoicePrintPage.tsx");
  const hook = read("../src/features/invoices/hooks/useOrderInvoice.ts");
  assert.match(hook, /invoicesApi\.getById\(invoiceId!\)/);
  for (const field of ["subtotal", "discount", "tax", "totalAmount", "totalPaid", "outstandingBalance", "paymentStatus"]) {
    assert.ok(page.includes(`invoice.${field}`) || page.includes(`invoice.paymentSummary.${field}`), `Missing ${field}`);
  }
  assert.match(page, /Current Payment Summary/);
  assert.match(page, /not necessarily the invoice issue date/);
  assert.doesNotMatch(page, /invoice\.payments/);
});

test("QR contains only the protected invoice page URL and print refreshes before invoking browser print", () => {
  const page = read("../src/features/invoices/pages/InvoicePrintPage.tsx");
  assert.match(page, /QRCodeSVG value=\{verificationUrl\}/);
  assert.match(page, /\$\{window\.location\.origin\}\/app\/invoices\/\$\{invoice\.id\}/);
  assert.match(page, /await invoiceQuery\.refetch\(\)/);
  assert.match(page, /window\.print\(\)/);
});

test("Vite resolves the QR component against the application's single React instance", () => {
  const vite = read("../vite.config.ts");
  assert.match(vite, /dedupe: \["react", "react-dom"\]/);
  assert.match(vite, /exclude: \["qrcode\.react"\]/);
});

test("A5 print styles allow additional pages, repeat table headers, and keep item rows together", () => {
  const css = read("../src/features/invoices/pages/invoice-print-page.css");
  assert.match(css, /@page\{size:A5 portrait/);
  assert.match(css, /thead\{display:table-header-group\}/);
  assert.match(css, /break-inside:avoid/);
  assert.doesNotMatch(css, /max-height:[^;]+;[^}]*overflow:hidden/);
  assert.match(css, /\.invoice-preview-controls,\.invoice-print-error\{display:none!important\}/);
});

test("invoice print labels have Amharic translations", () => {
  const dictionary = read("../src/app/providers/LanguageProvider.tsx");
  for (const label of ["Print / Save as PDF", "Current Payment Summary", "Payment figures reflect the current recorded state, not necessarily the invoice issue date.", "Thank you for your business.", "Scan to open this invoice in GarmentBiz"]) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(dictionary, new RegExp(`"${escaped}"\\s*:\\s*"[^"]+"`), `Missing Amharic translation for ${label}`);
  }
});

test("invoice amount formatting preserves decimal strings and supports large totals", () => {
  assert.equal(formatInvoiceEtb("30"), "ETB 30.00");
  assert.equal(formatInvoiceEtb("30.5"), "ETB 30.50");
  assert.equal(formatInvoiceEtb("30.25"), "ETB 30.25");
  assert.equal(formatInvoiceEtb("999999999999999999999.99"), "ETB 999,999,999,999,999,999,999.99");
});

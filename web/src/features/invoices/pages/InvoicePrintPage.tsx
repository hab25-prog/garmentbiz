import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import { useLanguage } from "../../../app/providers/LanguageProvider";
import { formatAppDate } from "../../../app/utils/format-app-date";
import { useInvoice } from "../hooks/useOrderInvoice";
import type { Invoice } from "../types/invoice.types";
import { formatInvoiceEtb } from "../utils/invoice-format";
import "./invoice-print-page.css";
import "./invoice-print-language.css";

function InvoiceDocument({ invoice }: { invoice: Invoice }) {
  const { t, language } = useLanguage();
  const verificationUrl = `${window.location.origin}/app/invoices/${invoice.id}`;
  return (
    <article className="invoice-paper" lang={language === "am" ? "am-ET" : "en"} aria-label={t("Printable invoice")}>
      <header className="invoice-paper-header">
        <div className="invoice-business">
          <div>
            <h1>{invoice.business?.name ?? t("Business details unavailable")}</h1>
            {invoice.business?.phone && <p>{invoice.business.phone}</p>}
            {invoice.business?.email && <p>{invoice.business.email}</p>}
            {invoice.business?.address && <p>{invoice.business.address}</p>}
          </div>
        </div>
        <div className="invoice-heading-block">
          <p>{t("INVOICE")}</p>
          <strong>{invoice.invoiceNo}</strong>
          <span className={`invoice-print-status status-${invoice.status.toLowerCase()}`}>{t(invoice.status.replaceAll("_", " "))}</span>
        </div>
      </header>

      <section className="invoice-document-meta" aria-label={t("Invoice details")}>
        <div><span>{t("Issue date")}</span><strong>{formatAppDate(invoice.issueDate)}</strong></div>
        {invoice.dueDate && <div><span>{t("Due date")}</span><strong>{formatAppDate(invoice.dueDate)}</strong></div>}
      </section>

      <section className="invoice-customer-block" aria-label={t("Bill to")}>
        <h2>{t("Bill to")}</h2>
        <strong>{invoice.customer?.name ?? t("Customer details unavailable")}</strong>
        {invoice.customer?.phone && <span>{t("Phone")}: {invoice.customer.phone}</span>}
        {invoice.customer?.email && <span>{invoice.customer.email}</span>}
        {invoice.customer?.address && <span>{invoice.customer.address}</span>}
      </section>

      <div className="invoice-print-table-wrap">
        <table className="invoice-print-table">
          <thead><tr><th>{t("Description")}</th><th>{t("Quantity")}</th><th>{t("Unit price")}</th><th>{t("Line total")}</th></tr></thead>
          <tbody>{invoice.items.map((item) => (
            <tr key={item.id}>
              <td>{item.description}</td><td>{item.quantity}</td><td>{formatInvoiceEtb(item.unitPrice)}</td><td>{formatInvoiceEtb(item.lineTotal)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>

      <section className="invoice-summary-area">
        <div className="invoice-totals">
          <div><span>{t("Subtotal")}</span><strong>{formatInvoiceEtb(invoice.subtotal)}</strong></div>
          <div><span>{t("Discount")}</span><strong>{formatInvoiceEtb(invoice.discount)}</strong></div>
          <div><span>{t("Tax")}</span><strong>{formatInvoiceEtb(invoice.tax)}</strong></div>
          <div className="invoice-grand-total"><span>{t("Grand total")}</span><strong>{formatInvoiceEtb(invoice.totalAmount)}</strong></div>
        </div>
        <div className="invoice-current-payments">
          <h2>{t("Current Payment Summary")}</h2>
          <p>{t("Payment figures reflect the current recorded state, not necessarily the invoice issue date.")}</p>
          {invoice.paymentSummary ? <>
            <div><span>{t("Amount paid")}</span><strong>{formatInvoiceEtb(invoice.paymentSummary.totalPaid)}</strong></div>
            <div><span>{t("Remaining balance")}</span><strong>{formatInvoiceEtb(invoice.paymentSummary.outstandingBalance)}</strong></div>
            <div><span>{t("Payment status")}</span><strong>{t(invoice.paymentSummary.paymentStatus.replaceAll("_", " "))}</strong></div>
          </> : <p>{t("Current payment summary is unavailable.")}</p>}
        </div>
      </section>

      <footer className="invoice-paper-footer">
        <p>{t("Thank you for your business.")}</p>
        <div className="invoice-qr-block">
          <QRCodeSVG value={verificationUrl} size={76} level="M" title={t("Open this invoice page")} />
          <span>{t("Scan to open this invoice in GarmentBiz")}</span>
        </div>
      </footer>
    </article>
  );
}

export default function InvoicePrintPage() {
  const { invoiceId } = useParams<{ invoiceId: string }>();
  const { t } = useLanguage();
  const invoiceQuery = useInvoice(invoiceId ?? null);
  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState("");

  async function printInvoice() {
    if (!invoiceId || printing) return;
    setPrinting(true);
    setPrintError("");
    try {
      const refreshed = await invoiceQuery.refetch();
      if (refreshed.isError || !refreshed.data) throw refreshed.error ?? new Error("Unable to load invoice.");
      if ("fonts" in document) await document.fonts.ready;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      window.print();
    } catch {
      setPrintError(t("Unable to refresh invoice details before printing. Please try again."));
    } finally {
      setPrinting(false);
    }
  }

  if (invoiceQuery.isLoading) return <main className="invoice-page-message"><p role="status">{t("Loading invoice…")}</p></main>;
  if (invoiceQuery.isError || !invoiceQuery.data) return (
    <main className="invoice-page-message">
      <p role="alert">{t(invoiceQuery.error?.message ?? "Invoice not found")}</p>
      <Link to="/app">{t("Back to GarmentBiz")}</Link>
    </main>
  );

  return (
    <main className="invoice-print-page">
      <div className="invoice-preview-controls">
        <Link to="/app">{t("Back to GarmentBiz")}</Link>
        <button type="button" onClick={() => void printInvoice()} disabled={printing || invoiceQuery.isFetching}>
          {t(printing || invoiceQuery.isFetching ? "Preparing print…" : "Print / Save as PDF")}
        </button>
      </div>
      {printError && <p className="invoice-print-error" role="alert">{printError}</p>}
      <InvoiceDocument invoice={invoiceQuery.data} />
    </main>
  );
}

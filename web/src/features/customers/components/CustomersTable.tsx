import { LocalizedText, translateCurrent } from "../../../app/providers/LanguageProvider";
import { Mail, MapPin, Phone, ShoppingCart, Users } from "lucide-react";
import type { Customer } from "../types/customer.types";

interface CustomersTableProps {
  customers: Customer[];
  isLoading: boolean;
  onViewReceivables: (customer: Customer) => void;
  onCreateOrder: (customer: Customer) => void;
}

export default function CustomersTable({
  customers,
  isLoading,
  onViewReceivables,
  onCreateOrder,
}: CustomersTableProps) {
  return (
    <>
      <div className="customer-table-container">
        <table className="customer-table">
        <thead>
          <tr>
            <th><LocalizedText text={"Customer"} /></th>
            <th><LocalizedText text={"Customer code"} /></th>
            <th><LocalizedText text={"Phone"} /></th>
            <th><LocalizedText text={"Email"} /></th>
            <th><LocalizedText text={"Address"} /></th>
            <th><LocalizedText text={"Status"} /></th>
            <th><LocalizedText text={"Receivables"} /></th>
            <th><LocalizedText text={"Orders"} /></th>
          </tr>
        </thead>
        <tbody>
          {isLoading ? (
            <tr>
              <td colSpan={8} className="customer-table-message" role="status">
                <LocalizedText text={"\n                Loading customers...\n              "} /></td>
            </tr>
          ) : customers.length === 0 ? (
            <tr>
              <td colSpan={8} className="customer-table-message">
                <div className="customer-empty-icon"><Users size={21} /></div>
                <strong><LocalizedText text={"No customers found"} /></strong>
                <span><LocalizedText text={"Try another search or add a customer to get started."} /></span>
              </td>
            </tr>
          ) : (
            customers.map((customer) => (
              <tr key={customer.id}>
                <td>
                  <div className="customer-identity">
                    <span className="customer-avatar" aria-hidden="true">
                      {customer.name.trim().charAt(0).toUpperCase()}
                    </span>
                    <strong>{customer.name}</strong>
                  </div>
                </td>
                <td>{customer.customerCode}</td>
                <td>
                  {customer.phone ? (
                    <span className="customer-contact"><Phone size={14} />{customer.phone}</span>
                  ) : <span className="customer-muted">—</span>}
                </td>
                <td>
                  {customer.email ? (
                    <span className="customer-contact"><Mail size={14} />{customer.email}</span>
                  ) : <span className="customer-muted">—</span>}
                </td>
                <td>
                  {customer.address ? (
                    <span className="customer-contact"><MapPin size={14} />{customer.address}</span>
                  ) : <span className="customer-muted">—</span>}
                </td>
                <td>
                  <span className={`customer-status ${customer.isActive ? "active" : "inactive"}`}>
                    <span />{translateCurrent(customer.isActive ? "Active" : "Inactive")}
                  </span>
                </td>
                <td>
                  <button className="customer-receivables-button" type="button" onClick={() => onViewReceivables(customer)}>
                    <LocalizedText text={"\n                    View receivables\n                  "} /></button>
                </td>
                <td>
                  {customer.isActive ? (
                    <button className="customer-create-order-button" type="button" onClick={() => onCreateOrder(customer)}>
                      <ShoppingCart size={14} aria-hidden="true" />
                      <LocalizedText text={"Create order"} />
                    </button>
                  ) : (
                    <span className="customer-muted"><LocalizedText text={"Active customers only"} /></span>
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
        </table>
      </div>

      <div className="customer-mobile-list">
        {isLoading ? (
          <p className="customer-mobile-state" role="status"><LocalizedText text="Loading customers..." /></p>
        ) : customers.length === 0 ? (
          <div className="customer-mobile-state customer-mobile-empty">
            <div className="customer-empty-icon"><Users size={21} /></div>
            <strong><LocalizedText text="No customers found" /></strong>
            <span><LocalizedText text="Try another search or add a customer to get started." /></span>
          </div>
        ) : customers.map((customer) => (
          <article className="customer-mobile-card" key={customer.id}>
            <header className="customer-mobile-card-heading">
              <span className="customer-avatar" aria-hidden="true">
                {customer.name.trim().charAt(0).toUpperCase()}
              </span>
              <h3>{customer.name}</h3>
              <span className={`customer-status ${customer.isActive ? "active" : "inactive"}`}>
                <span />{translateCurrent(customer.isActive ? "Active" : "Inactive")}
              </span>
            </header>
            <dl className="customer-mobile-details">
              <div><dt><LocalizedText text="Customer code" /></dt><dd>{customer.customerCode}</dd></div>
              <div><dt><LocalizedText text="Phone" /></dt><dd>{customer.phone || "—"}</dd></div>
              {customer.email && <div><dt><LocalizedText text="Email" /></dt><dd>{customer.email}</dd></div>}
              {customer.address && <div><dt><LocalizedText text="Address" /></dt><dd>{customer.address}</dd></div>}
            </dl>
            <div className="customer-mobile-actions">
              <button className="customer-receivables-button" type="button" onClick={() => onViewReceivables(customer)}>
                <LocalizedText text="View receivables" />
              </button>
              {customer.isActive ? (
                <button className="customer-create-order-button" type="button" onClick={() => onCreateOrder(customer)}>
                  <ShoppingCart size={16} aria-hidden="true" />
                  <LocalizedText text="Create order" />
                </button>
              ) : (
                <span className="customer-muted customer-mobile-order-note"><LocalizedText text="Active customers only" /></span>
              )}
            </div>
          </article>
        ))}
      </div>
    </>
  );
}

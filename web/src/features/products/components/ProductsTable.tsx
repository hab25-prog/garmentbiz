import { LocalizedText, translateCurrent } from "../../../app/providers/LanguageProvider";
import { Package, Tag } from "lucide-react";
import type { Product } from "../types/product.types";

interface ProductsTableProps {
  products: Product[];
  isLoading: boolean;
  onManageRequirements: (product: Product) => void;
  onManageSizes: (product: Product) => void;
}

function formatEtbPrice(value: string | null): string {
  if (value === null) return "—";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return `ETB ${amount.toLocaleString("en-ET", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function ProductsTable({ products, isLoading, onManageRequirements, onManageSizes }: ProductsTableProps) {
  return (
    <div className="product-table-container">
      <table className="product-table">
        <thead>
          <tr><th><LocalizedText text={"Product"} /></th><th><LocalizedText text={"Product code"} /></th><th><LocalizedText text={"Category"} /></th><th><LocalizedText text={"Base selling price"} /></th><th><LocalizedText text={"Status"} /></th><th><LocalizedText text={"Material requirements"} /></th><th><LocalizedText text={"Action"} /></th></tr>
        </thead>
        <tbody>
          {isLoading ? (
            <tr><td colSpan={7} className="product-table-message" role="status"><LocalizedText text={"Loading products..."} /></td></tr>
          ) : products.length === 0 ? (
            <tr>
              <td colSpan={7} className="product-table-message">
                <div className="product-empty-icon"><Package size={21} /></div>
                <strong><LocalizedText text={"No products found"} /></strong>
                <span><LocalizedText text={"Try another search or add a product to the catalog."} /></span>
              </td>
            </tr>
          ) : products.map((product) => (
            <tr key={product.id}>
              <td>
                <div className="product-identity">
                  <span className="product-avatar" aria-hidden="true"><Package size={16} /></span>
                  <div><strong>{product.name}</strong>{product.description && <span>{product.description}</span>}</div>
                </div>
              </td>
              <td>{product.sku || <span className="product-muted">—</span>}</td>
              <td>{product.category ? <span className="product-category"><Tag size={13} />{product.category}</span> : <span className="product-muted">—</span>}</td>
              <td><strong className="product-price">{formatEtbPrice(product.basePrice)}</strong></td>
              <td><span className={`product-status ${product.isActive ? "active" : "inactive"}`}><span />{translateCurrent(product.isActive ? "Active" : "Inactive")}</span></td>
              <td>{product._count?.materialRequirements ? `${product._count.materialRequirements} configured` : <span className="product-muted"><LocalizedText text={"Not configured"} /></span>}</td>
              <td><div className="product-table-actions"><button type="button" className="product-secondary-button" onClick={() => onManageRequirements(product)}><LocalizedText text={"Manage BOM"} /></button><button type="button" className="product-secondary-button" onClick={() => onManageSizes(product)}><LocalizedText text={"Manage sizes"} /></button></div></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

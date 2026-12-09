import { LocalizedText, translateCurrent, useLanguage } from "../../../app/providers/LanguageProvider";
import { useAuth } from "../../auth/context/AuthProvider";
import type { Product, ProductSize } from "../../products/types/product.types";
import {
  ORDER_MEASUREMENT_FIELDS,
  createEmptyGarment,
  type OrderDraftLine,
  type OrderDraftGarment,
  getOrderLineQuantityPreview,
  isValidMeasurement,
  resetOrderLineForProduct,
  canOverrideUnitPrice,
} from "../utils/order-sizing";

interface OrderItemSizingEditorProps {
  line: OrderDraftLine;
  index: number;
  products: Product[];
  unavailableProductIds: Set<string>;
  sizes: ProductSize[];
  sizesLoading: boolean;
  sizesError: boolean;
  onRetrySizes: () => void;
  onChange: (next: OrderDraftLine) => void;
  onRemove: () => void;
  submitting: boolean;
}

function updateGarment(
  garments: OrderDraftGarment[],
  garmentId: string,
  update: (garment: OrderDraftGarment) => OrderDraftGarment,
) {
  return garments.map((garment) => garment.id === garmentId ? update(garment) : garment);
}

export default function OrderItemSizingEditor({
  line,
  index,
  products,
  unavailableProductIds,
  sizes,
  sizesLoading,
  sizesError,
  onRetrySizes,
  onChange,
  onRemove,
  submitting,
}: OrderItemSizingEditorProps) {
  const { t } = useLanguage();
  const { membership } = useAuth();
  const selectedProduct = products.find((product) => product.id === line.productId);
  const quantityPreview = getOrderLineQuantityPreview(line);
  const mayOverridePrice = canOverrideUnitPrice(membership?.role);

  return (
    <fieldset className="order-item-editor">
      <legend>{translateCurrent("Product line {number}", { number: index + 1 })}</legend>
      <div className="order-item-editor-heading">
        <label>
          <LocalizedText text="Product" />
          <select
            value={line.productId}
            onChange={(event) => {
              const product = products.find((entry) => entry.id === event.target.value);
              if (product) onChange(resetOrderLineForProduct(line, product));
              else onChange({ ...line, productId: "", sizeQuantities: {}, garments: [createEmptyGarment()], unitPrice: "", description: "" });
            }}
            disabled={submitting}
            required
          >
            <option value=""><LocalizedText text="Select a product" /></option>
            {products.filter((product) => product.id === line.productId || !unavailableProductIds.has(product.id)).map((product) => (
              <option key={product.id} value={product.id}>{product.name}{product.sku ? ` · ${product.sku}` : ""}</option>
            ))}
          </select>
        </label>
        <button type="button" className="order-remove-line" onClick={onRemove} disabled={submitting}>
          <LocalizedText text="Remove product line" />
        </button>
      </div>

      {selectedProduct && (
        <>
          <div className="order-item-commercial-fields">
            <label>
              <LocalizedText text="Unit price" />
              <input
                type="text"
                inputMode="decimal"
                value={mayOverridePrice ? line.unitPrice : selectedProduct.basePrice ?? ""}
                onChange={(event) => onChange({ ...line, unitPrice: event.target.value })}
                placeholder={selectedProduct.basePrice ? undefined : t("Required")}
                disabled={submitting || !mayOverridePrice}
              />
            </label>
            {!mayOverridePrice ? <small className="order-price-help"><LocalizedText text="Managers use the product's default price." /></small> : null}
            <label>
              <LocalizedText text="Description" />
              <input value={line.description} onChange={(event) => onChange({ ...line, description: event.target.value })} disabled={submitting} />
            </label>
          </div>

          <label className="order-sizing-method">
            <LocalizedText text="Sizing method" />
            <select
              value={line.sizingMethod}
              onChange={(event) => onChange({ ...line, sizingMethod: event.target.value as OrderDraftLine["sizingMethod"] })}
              disabled={submitting}
            >
              <option value="STANDARD"><LocalizedText text="Standard sizes" /></option>
              <option value="CUSTOM"><LocalizedText text="Custom measurements" /></option>
            </select>
          </label>

          {line.sizingMethod === "STANDARD" ? (
            <section className="order-standard-sizes" aria-label={t("Standard size quantities")}>
              <h4><LocalizedText text="Select sizes and quantities" /></h4>
              {sizesLoading ? <p role="status"><LocalizedText text="Loading product sizes…" /></p> : null}
              {sizesError ? (
                <div role="alert" className="order-sizing-error">
                  <p><LocalizedText text="Unable to load product sizes." /></p>
                  <button type="button" onClick={onRetrySizes} disabled={submitting}><LocalizedText text="Retry" /></button>
                </div>
              ) : null}
              {!sizesLoading && !sizesError && sizes.length === 0 ? (
                <p className="order-sizing-empty"><LocalizedText text="No active sizes are configured for this product. Add sizes in Products or choose custom measurements." /></p>
              ) : null}
              {!sizesLoading && !sizesError && sizes.length > 0 ? (
                <div className="order-size-grid">
                  {sizes.map((size) => (
                    <label key={size.id}>
                      <span>{size.label}</span>
                      <input
                        aria-label={t("Quantity for size {size}", { size: size.label })}
                        type="number"
                        min="1"
                        max="2147483647"
                        step="1"
                        inputMode="numeric"
                        placeholder="—"
                        value={line.sizeQuantities[size.id] ?? ""}
                        onChange={(event) => onChange({
                          ...line,
                          sizeQuantities: { ...line.sizeQuantities, [size.id]: event.target.value },
                        })}
                        disabled={submitting}
                      />
                    </label>
                  ))}
                </div>
              ) : null}
            </section>
          ) : (
            <section className="order-custom-garments" aria-label={t("Custom garment measurements")}>
              <div className="order-sizing-section-heading">
                <div>
                  <h4><LocalizedText text="Individual garment measurements" /></h4>
                  <p><LocalizedText text="Enter measurements for each finished garment. Values are saved in centimeters." /></p>
                </div>
                <button type="button" onClick={() => onChange({ ...line, garments: [...line.garments, createEmptyGarment()] })} disabled={submitting}>
                  <LocalizedText text="Add garment" />
                </button>
              </div>
              {line.garments.map((garment, garmentIndex) => {
                const hasMeasurements = Object.values(garment.measurements).some((value) => value.trim() !== "");
                return (
                  <fieldset className="order-garment-card" key={garment.id}>
                    <legend>{translateCurrent("Garment {number}", { number: garmentIndex + 1 })}</legend>
                    <div className="order-garment-heading">
                      <label>
                        <LocalizedText text="Input and display unit" />
                        <select
                          value={garment.measurementUnit}
                          onChange={(event) => onChange({
                            ...line,
                            garments: updateGarment(line.garments, garment.id, (current) => ({ ...current, measurementUnit: event.target.value as OrderDraftGarment["measurementUnit"] })),
                          })}
                          disabled={submitting || hasMeasurements}
                        >
                          <option value="CENTIMETER"><LocalizedText text="Centimeters (cm)" /></option>
                          <option value="METER"><LocalizedText text="Meters (m)" /></option>
                        </select>
                      </label>
                      {hasMeasurements ? <small><LocalizedText text="Clear this garment's measurements before changing the unit." /></small> : null}
                      <button type="button" className="order-remove-garment" onClick={() => onChange({ ...line, garments: line.garments.filter((entry) => entry.id !== garment.id) })} disabled={submitting}>
                        <LocalizedText text="Remove garment" />
                      </button>
                    </div>
                    <p className="order-unit-help">
                      {garment.measurementUnit === "METER"
                        ? t("Enter values in meters (m), from 0.01 to 3.00. The API stores the equivalent centimeters.")
                        : t("Enter values in centimeters (cm), from 0.01 to 300.00. The API stores them in centimeters.")}
                    </p>
                    <div className="order-measurement-grid">
                      {ORDER_MEASUREMENT_FIELDS.map(({ key, label }) => {
                        const value = garment.measurements[key];
                        const invalid = value.trim() !== "" && !isValidMeasurement(value, garment.measurementUnit);
                        return (
                          <label key={key}>
                            <LocalizedText text={label} />
                            <input
                              type="text"
                              inputMode="decimal"
                              value={value}
                              onChange={(event) => onChange({
                                ...line,
                                garments: updateGarment(line.garments, garment.id, (current) => ({ ...current, measurements: { ...current.measurements, [key]: event.target.value } })),
                              })}
                              aria-invalid={invalid}
                              aria-describedby={invalid ? `${garment.id}-${key}-error` : undefined}
                              disabled={submitting}
                            />
                            {invalid ? <small id={`${garment.id}-${key}-error`} className="order-field-error"><LocalizedText text="Use a positive value with up to two decimal places within the selected unit's limit." /></small> : null}
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                );
              })}
            </section>
          )}
          <p className="order-line-quantity"><LocalizedText text="Product line quantity draft preview" />: <strong>{quantityPreview.quantity ?? "—"}</strong></p>
          {quantityPreview.error ? <p className="order-sizing-validation" role="status">{translateCurrent(quantityPreview.error)}</p> : null}
        </>
      )}
    </fieldset>
  );
}

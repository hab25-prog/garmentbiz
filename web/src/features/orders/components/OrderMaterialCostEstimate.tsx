import { LocalizedText, translateCurrent } from "../../../app/providers/LanguageProvider";
import { formatAppDate } from "../../../app/utils/format-app-date";
import { useState } from "react";
import { useCreateOrderMaterialEstimate, useOrderMaterialEstimate, useOrderMaterialEstimates } from "../hooks/useOrders";
import type { MaterialEstimateLineStatus, OrderMaterialEstimateBasis } from "../types/orders.types";
import { formatEstimateDecimal, formatEstimateEtb, getEstimateComponentDisplay, getEstimateMissingSizeLabel, isPositiveEstimateDecimal } from "../utils/material-estimate-format";
import "./order-material-estimate.css";

const statusText: Record<MaterialEstimateLineStatus, string> = {
  COMPLETE: "Cost covered",
  INSUFFICIENT_STOCK: "Insufficient stock",
  NO_COST_LAYERS: "No FIFO cost layers",
  INVENTORY_DISCREPANCY: "Inventory discrepancy",
};

const basisText: Record<OrderMaterialEstimateBasis, string> = {
  STANDARD_SIZE_BOM: "STANDARD — size-specific BOM",
  GENERAL_BOM: "CUSTOM — general product BOM",
  LEGACY_GENERAL_BOM: "LEGACY — general product BOM",
};

export default function OrderMaterialCostEstimate({ orderId }: { orderId: string }) {
  const estimatesQuery = useOrderMaterialEstimates(orderId);
  const generate = useCreateOrderMaterialEstimate();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [success, setSuccess] = useState("");
  const [generationError, setGenerationError] = useState("");
  const latest = estimatesQuery.data?.[0];
  const activeId = selectedId && estimatesQuery.data?.some((estimate) => estimate.id === selectedId) ? selectedId : latest?.id ?? null;
  const detailQuery = useOrderMaterialEstimate(orderId, activeId);

  async function createEstimate() {
    setGenerationError(""); setSuccess("");
    try {
      const result = await generate.mutateAsync(orderId);
      setSelectedId(result.id);
      setSuccess("A new material estimate snapshot was saved.");
    } catch (error) {
      setGenerationError(error instanceof Error ? error.message : "Could not generate the estimate.");
    }
  }

  const materialsById = new Map(detailQuery.data?.materials.map((material) => [material.id, material]) ?? []);

  return <section className="order-material-estimate" aria-labelledby="material-estimate-title">
    <div className="estimate-heading">
      <div><h3 id="material-estimate-title"><LocalizedText text={"Estimated material costing"} /></h3><p><LocalizedText text={"Read-only estimate using this order's BOM and current FIFO inventory layers."} /></p></div>
      <button type="button" onClick={() => void createEstimate()} disabled={generate.isPending || estimatesQuery.isLoading}>{translateCurrent(generate.isPending ? "Estimating…" : latest ? "Generate new estimate" : "Generate estimate")}</button>
    </div>
    <p className="estimate-revision-note"><LocalizedText text={"Each recalculation creates a new saved revision. Earlier estimates remain available."} /></p>
    {success && <p className="estimate-success" role="status">{translateCurrent(success)}</p>}
    {generationError && <p className="estimate-error" role="alert">{translateCurrent(generationError)}</p>}
    {estimatesQuery.isLoading ? <p role="status"><LocalizedText text={"Loading saved estimates…"} /></p>
      : estimatesQuery.isError ? <p className="estimate-error" role="alert">{translateCurrent(estimatesQuery.error.message)}</p>
        : !latest ? <div className="estimate-empty"><strong><LocalizedText text={"No material estimate saved"} /></strong><span><LocalizedText text={"Generate an estimate to snapshot this order's BOM requirements and current FIFO costs. This does not reserve or issue stock."} /></span></div>
          : <>
            <label className="estimate-history"><LocalizedText text={"Saved estimate"} /><select value={activeId ?? ""} onChange={(event) => setSelectedId(event.target.value)} aria-label={translateCurrent("Choose a saved material estimate")}>
                {estimatesQuery.data?.map((estimate, index) => <option key={estimate.id} value={estimate.id}>{translateCurrent("Revision {revision}", { revision: estimate.revision })} · {translateCurrent(index === 0 ? "Latest" : "Previous")} · {formatAppDate(estimate.estimatedAt, { dateStyle: "short", timeStyle: "short", timeZone: "Africa/Addis_Ababa" })} · {translateCurrent(estimate.status)}</option>)}
              </select>
            </label>
            {detailQuery.isLoading ? <p role="status"><LocalizedText text={"Loading estimate details…"} /></p>
              : detailQuery.isError ? <p className="estimate-error" role="alert">{translateCurrent(detailQuery.error.message)}</p>
                : detailQuery.data && <>
                  <div className={`estimate-summary ${detailQuery.data.status === "COMPLETE" ? "complete" : "incomplete"}`}>
                    <div><span><LocalizedText text={"Revision"} /></span><strong>{detailQuery.data.revision}</strong></div>
                    <div><span><LocalizedText text={"Status"} /></span><strong>{translateCurrent(detailQuery.data.status === "COMPLETE" ? "Complete" : "Incomplete")}</strong></div>
                    <div><span><LocalizedText text={"Total estimated material cost"} /></span><strong>{translateCurrent(detailQuery.data.status === "COMPLETE" ? formatEstimateEtb(detailQuery.data.totalMaterialCost) : "Not available — requirements or stock coverage are incomplete")}</strong></div>
                    <div><span><LocalizedText text={"Estimated"} /></span><strong>{formatAppDate(detailQuery.data.estimatedAt, { dateStyle: "short", timeStyle: "short", timeZone: "Africa/Addis_Ababa" })}</strong></div>
                  </div>
                  <h4><LocalizedText text={"Products and calculation components"} /></h4>
                  {detailQuery.data.items.some((item) => item.missingSizeBoms.length > 0) && <div className="estimate-missing-warning" role="alert">
                    <strong><LocalizedText text={"Incomplete: one or more selected sizes have no size-specific BOM."} /></strong>
                    <span><LocalizedText text={"No general-BOM fallback was used. Valid component calculations are still shown below."} /></span>
                  </div>}
                  <ul className="estimate-products">{detailQuery.data.items.map((item) => <li key={item.id}>
                    <strong>{item.productNameSnapshot}</strong>
                    <span><LocalizedText text={"Ordered quantity: "} />{item.orderedQuantity}</span>
                    {item.missingSizeBoms.map((missing) => <div className="estimate-missing-size" key={missing.id}>
                      <strong><LocalizedText text={"Missing size-specific BOM"} />: {getEstimateMissingSizeLabel(missing)}</strong>
                      <span>{translateCurrent("No size-specific BOM is configured for {product}, size {size}.", { product: item.productNameSnapshot, size: getEstimateMissingSizeLabel(missing) })}</span>
                    </div>)}
                    {item.calculationComponents.length > 0 ? <ul className="estimate-components">{item.calculationComponents.map((component) => {
                      const componentDisplay = getEstimateComponentDisplay(component, materialsById.get(component.materialEstimateId));
                      return <li key={component.id}>
                        <div className="estimate-component-heading"><strong>{componentDisplay.materialName ?? translateCurrent("Material")}</strong><span>{componentDisplay.unitName}</span></div>
                        <span className="estimate-component-basis">{translateCurrent(basisText[componentDisplay.basis])}</span>
                        {componentDisplay.basis === "STANDARD_SIZE_BOM" && <span>{translateCurrent("Size: {size}", { size: componentDisplay.sizeLabel ?? "—" })} · {translateCurrent("Garments: {quantity}", { quantity: componentDisplay.garmentQuantity })} · {translateCurrent("BOM per garment: {quantity} {unit}", { quantity: formatEstimateDecimal(componentDisplay.quantityPerGarment), unit: componentDisplay.unitCode })}</span>}
                        {componentDisplay.basis === "GENERAL_BOM" && <span>{translateCurrent("Custom garments: {quantity}", { quantity: componentDisplay.garmentQuantity })} · {translateCurrent("General BOM per garment: {quantity} {unit}", { quantity: formatEstimateDecimal(componentDisplay.quantityPerGarment), unit: componentDisplay.unitCode })}</span>}
                        {componentDisplay.basis === "LEGACY_GENERAL_BOM" && <><span>{translateCurrent("Legacy order item; sizing was not recorded.")}</span><span>{translateCurrent("Garments: {quantity}", { quantity: componentDisplay.garmentQuantity })} · {translateCurrent("General BOM per garment: {quantity} {unit}", { quantity: formatEstimateDecimal(componentDisplay.quantityPerGarment), unit: componentDisplay.unitCode })}</span></>}
                        <span className="estimate-component-total">{translateCurrent("Calculated material quantity: {quantity} {unit}", { quantity: formatEstimateDecimal(componentDisplay.requiredQuantity), unit: componentDisplay.unitCode })}</span>
                      </li>;
                    })}</ul> : item.missingSizeBoms.length === 0 && <em><LocalizedText text={item.hasBom ? "No component details were saved for this item." : "No material requirements configured; estimate is incomplete."} /></em>}
                  </li>)}</ul>
                  <h4><LocalizedText text={"Material and FIFO breakdown"} /></h4>
                  {detailQuery.data.materials.length === 0 ? <p className="estimate-empty"><LocalizedText text={"No BOM material rows were available for the saved estimate."} /></p> : <div className="estimate-material-list">{detailQuery.data.materials.map((material) => <article className="estimate-material" key={material.id}>
                    <header><div><strong>{material.materialNameSnapshot}</strong><span>{material.baseUnitNameSnapshot} ({material.baseUnitCodeSnapshot}) · {translateCurrent(statusText[material.status])}</span></div><strong>{translateCurrent(material.status === "COMPLETE" ? formatEstimateEtb(material.estimatedCost) : "Cost unavailable")}</strong></header>
                    <div className="estimate-quantities"><span><LocalizedText text={"Required "} /><strong>{formatEstimateDecimal(material.requiredQuantity)} {material.baseUnitCodeSnapshot}</strong></span><span><LocalizedText text={"Available stock "} /><strong>{formatEstimateDecimal(material.availableQuantity)} {material.baseUnitCodeSnapshot}</strong></span><span><LocalizedText text={"FIFO layer quantity "} /><strong>{formatEstimateDecimal(material.fifoAvailableQuantity)} {material.baseUnitCodeSnapshot}</strong></span>{isPositiveEstimateDecimal(material.shortageQuantity) && <span className="estimate-shortage"><LocalizedText text={"Shortage "} /><strong>{formatEstimateDecimal(material.shortageQuantity)} {material.baseUnitCodeSnapshot}</strong></span>}</div>
                    {material.fifoLayers.length > 0 ? <div className="estimate-layers"><strong><LocalizedText text={"Simulated FIFO layers"} /></strong><div className="estimate-layer-heading"><span><LocalizedText text={"Received"} /></span><span><LocalizedText text={"Layer qty"} /></span><span><LocalizedText text={"Used"} /></span><span><LocalizedText text={"Unit cost"} /></span><span><LocalizedText text={"Layer cost"} /></span></div>{material.fifoLayers.map((layer, index) => <div className="estimate-layer-row" key={`${material.id}-${index}`}><span>{formatAppDate(layer.layerReceivedAtSnapshot, { dateStyle: "medium" })}</span><span>{formatEstimateDecimal(layer.layerAvailableQuantity)}</span><span>{formatEstimateDecimal(layer.allocatedQuantity)}</span><span>{formatEstimateEtb(layer.unitCostSnapshot)}</span><span>{formatEstimateEtb(layer.estimatedCost)}</span></div>)}</div> : <p className="estimate-empty"><LocalizedText text={"No available FIFO cost layers were found for this material."} /></p>}
                    {material.status === "INVENTORY_DISCREPANCY" && <p className="estimate-error"><LocalizedText text={"Movement balance and remaining FIFO layer quantities do not reconcile. Review inventory before relying on this estimate."} /></p>}
                  </article>)}</div>}
                </>}
          </>}
  </section>;
}

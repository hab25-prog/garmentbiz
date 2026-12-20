import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { LocalizedText, translateCurrent } from "../../../app/providers/LanguageProvider";
import { formatAppDate } from "../../../app/utils/format-app-date";
import { useToast } from "../../../app/providers/toast-context";
import ConfirmationDialog from "../../../app/components/ConfirmationDialog";
import { useAccessibleDialog } from "../../../app/hooks/useAccessibleDialog";
import { useAuth } from "../../auth/context/AuthProvider";
import { useEmployees } from "../../employees/hooks/useEmployees";
import { useOrder, useOrders } from "../../orders/hooks/useOrders";
import type { Order } from "../../orders/types/orders.types";
import {
  useCalculateProductionCost,
  useCreateBatch,
  useIssueMaterial,
  useProduction,
  useProductionCost,
  useProductionDetail,
  useProductionMaterialSuggestions,
  useProductionUsage,
  useReconcileUsage,
  useReconcileUsageEvent,
  useSaveProductionCost,
  useUpdateProductionStatus,
} from "../hooks/useProduction";
import type {
  CostSheetInput,
  MaterialUsage,
  ProductionBatch,
  ProductionMaterialSuggestion,
  ProductionStatus,
} from "../types/production.types";
import {
  buildStandardBatchAllocation,
  getDraftPlannedQuantity,
  getSizeAllocationAvailability,
  isPositiveMaterialQuantity,
  materialSuggestionWarning,
  reconciliationAmountsMatch,
  reconciliationDeltasWithinAvailable,
  remainingMaterialQuantity,
} from "../utils/batch-sizing";
import { clearProductionMaterialRetry, prepareProductionMaterialRetry, readPendingProductionMaterialRequests, type PendingProductionMaterialRequest, type ProductionMaterialRetryPayload } from "../utils/production-material-retry";
import "./production.css";

const transitions: Record<ProductionStatus, ProductionStatus[]> = {
  PLANNED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};
const productionManagerRoles = new Set(["OWNER", "ADMIN", "MANAGER", "PRODUCTION_MANAGER"]);
const money = (value: string) => {
  const amount = Number(value);
  return Number.isFinite(amount) ? new Intl.NumberFormat("en-ET", { style: "currency", currency: "ETB" }).format(amount) : "ETB 0.00";
};

interface CreateProductionRequest { requestId: number; orderId: string }

export default function ProductionPage({
  initialDetailTab = "Overview",
  onCreateOrder,
  createForOrderRequest = null,
  onCreateForOrderRequestHandled,
}: {
  initialDetailTab?: string;
  onCreateOrder?: () => void;
  createForOrderRequest?: CreateProductionRequest | null;
  onCreateForOrderRequestHandled?: () => void;
}) {
  const query = useProduction();
  const orders = useOrders();
  const employees = useEmployees();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [initialBatchOrderId, setInitialBatchOrderId] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const handledCreateRequestId = useRef<number | null>(null);
  const batches = useMemo(() => query.data ?? [], [query.data]);
  const filtered = useMemo(() => batches.filter((batch) =>
    (!filter || batch.status === filter) && `${batch.batchNo} ${batch.order.orderNo}`.toLowerCase().includes(search.toLowerCase()),
  ), [batches, filter, search]);
  const eligibleOrders = (orders.data ?? []).filter((order) => order.status === "CONFIRMED" || order.status === "IN_PRODUCTION");
  useEffect(() => {
    if (!createForOrderRequest || handledCreateRequestId.current === createForOrderRequest.requestId) return;
    handledCreateRequestId.current = createForOrderRequest.requestId;
    setInitialBatchOrderId(createForOrderRequest.orderId);
    setCreating(true);
    onCreateForOrderRequestHandled?.();
  }, [createForOrderRequest, onCreateForOrderRequestHandled]);
  const active = batches.filter((batch) => batch.status === "PLANNED" || batch.status === "IN_PROGRESS");
  const planned = active.reduce((sum, batch) => sum + batch.plannedQuantity, 0);
  const completed = batches.reduce((sum, batch) => sum + batch.completedQuantity, 0);
  const done = batches.filter((batch) => batch.status === "COMPLETED").length;

  return (
    <main className="production-page">
      <header className="production-heading">
        <div>
          <h1><LocalizedText text="Production" /></h1>
          <p><LocalizedText text="Monitor batches, materials, progress, and direct production costs." /></p>
        </div>
        <button onClick={() => setCreating((value) => !value)}>{translateCurrent(creating ? "Close" : "+ New batch")}</button>
      </header>

      <section className="production-stats">
        <article><span><LocalizedText text="Active batches" /></span><strong>{active.length}</strong></article>
        <article><span><LocalizedText text="Planned units" /></span><strong>{planned.toLocaleString()}</strong></article>
        <article><span><LocalizedText text="Completed units" /></span><strong>{completed.toLocaleString()}</strong></article>
        <article><span><LocalizedText text="Awaiting materials" /></span><strong>{active.filter((batch) => (batch.materialUsages ?? []).length === 0).length}</strong></article>
        <article><span><LocalizedText text="Completed batches" /></span><strong>{done}</strong></article>
      </section>

      {creating && (
        <CreateBatchForm
          eligibleOrders={eligibleOrders}
          batches={batches}
          employees={(employees.data ?? []).filter((employee) => employee.isActive)}
          initialOrderId={initialBatchOrderId}
          onCreated={() => { setCreating(false); setInitialBatchOrderId(""); }}
          onCancel={() => { setCreating(false); setInitialBatchOrderId(""); }}
        />
      )}

      {orders.isSuccess && eligibleOrders.length === 0 && (
        <section className="production-order-empty-state" aria-labelledby="production-order-empty-title">
          <h2 id="production-order-empty-title"><LocalizedText text="No confirmed orders are ready for production" /></h2>
          <p><LocalizedText text="An order must be confirmed before production can start. New orders remain pending until an authorized user confirms them." /></p>
          {onCreateOrder && <button type="button" onClick={onCreateOrder}><LocalizedText text="Create Order" /></button>}
        </section>
      )}

      <div className="production-controls">
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={translateCurrent("Search batch or order")} aria-label={translateCurrent("Search batches")} />
        <select value={filter} onChange={(event) => setFilter(event.target.value)} aria-label={translateCurrent("Filter production status")}>
          <option value=""><LocalizedText text="All statuses" /></option>
          {Object.keys(transitions).map((status) => <option key={status} value={status}>{translateCurrent(status.replaceAll("_", " "))}</option>)}
        </select>
      </div>

      {query.isLoading ? <p><LocalizedText text="Loading production batches…" /></p>
        : query.isError ? <p role="alert">{translateCurrent(query.error.message)}</p>
          : filtered.length === 0 ? <p><LocalizedText text="No production batches found." /></p>
            : (
              <>
              <div className="production-table-wrap">
                <table>
                  <thead><tr><th><LocalizedText text="Batch" /></th><th><LocalizedText text="Order" /></th><th><LocalizedText text="Product" /></th><th><LocalizedText text="Planned" /></th><th><LocalizedText text="Completed" /></th><th><LocalizedText text="Status" /></th><th><LocalizedText text="Start date" /></th><th /></tr></thead>
                  <tbody>{filtered.map((batch) => (
                    <tr key={batch.id}>
                      <td>{batch.batchNo}</td><td>{batch.order.orderNo}</td><td>{batch.orderItem?.product.name ?? "—"}</td>
                      <td>{batch.plannedQuantity}</td><td>{batch.completedQuantity}</td>
                      <td><span className={`production-badge status-${batch.status.toLowerCase()}`}>{translateCurrent(batch.status.replaceAll("_", " "))}</span></td>
                      <td>{batch.startDate ? formatAppDate(batch.startDate, { dateStyle: "medium" }) : "—"}</td>
                      <td><button onClick={() => setSelected(batch.id)}><LocalizedText text="Open" /></button></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <div className="production-mobile-list">
                {filtered.map((batch) => (
                  <article className="production-mobile-card" key={batch.id}>
                    <header className="production-mobile-card-heading">
                      <h2>{batch.batchNo}</h2>
                      <span className={`production-badge status-${batch.status.toLowerCase()}`}>{translateCurrent(batch.status.replaceAll("_", " "))}</span>
                    </header>
                    <p className="production-mobile-order"><LocalizedText text="Order" />: {batch.order.orderNo}</p>
                    <p className="production-mobile-product">{batch.orderItem?.product.name ?? "—"}</p>
                    <div className="production-mobile-progress-label">
                      <span><LocalizedText text="Completed" /></span>
                      <strong>{batch.completedQuantity} / {batch.plannedQuantity}</strong>
                    </div>
                    <progress aria-label={translateCurrent("Production progress")} max={batch.plannedQuantity || 1} value={Math.min(batch.completedQuantity, batch.plannedQuantity)} />
                    <dl className="production-mobile-details">
                      <div><dt><LocalizedText text="Planned" /></dt><dd>{batch.plannedQuantity}</dd></div>
                      <div><dt><LocalizedText text="Start date" /></dt><dd>{batch.startDate ? formatAppDate(batch.startDate, { dateStyle: "medium" }) : "—"}</dd></div>
                      <div><dt><LocalizedText text="Employee" /></dt><dd>{batch.employee?.fullName ?? translateCurrent("Unassigned")}</dd></div>
                    </dl>
                    <button className="production-mobile-open" type="button" onClick={() => setSelected(batch.id)}><LocalizedText text="Open" /></button>
                  </article>
                ))}
              </div>
              </>
            )}

      {selected && <BatchDialog id={selected} onClose={() => setSelected(null)} initialTab={initialDetailTab} />}
    </main>
  );
}

function CreateBatchForm({
  eligibleOrders,
  batches,
  employees,
  onCreated,
  onCancel,
  initialOrderId,
}: {
  eligibleOrders: Order[];
  batches: ProductionBatch[];
  employees: Array<{ id: string; fullName: string; isActive: boolean }>;
  onCreated: () => void;
  onCancel: () => void;
  initialOrderId?: string;
}) {
  const toast = useToast();
  const create = useCreateBatch();
  const [orderId, setOrderId] = useState(initialOrderId ?? "");
  const [orderItemId, setOrderItemId] = useState("");
  const [sizeDrafts, setSizeDrafts] = useState<Record<string, string>>({});
  const [sizeTouched, setSizeTouched] = useState(false);
  const [formError, setFormError] = useState("");
  const orderDetail = useOrder(orderId || null);
  const orderItem = orderDetail.data?.items.find((item) => item.id === orderItemId);
  const isStandard = orderItem?.sizingMethod === "STANDARD";
  const sizeAvailability = isStandard && orderItem
    ? getSizeAllocationAvailability(orderItem.sizeQuantities ?? [], batches, orderItem.id)
    : [];
  const standardPayload = isStandard ? buildStandardBatchAllocation(sizeAvailability, sizeDrafts) : null;
  const plannedPreview = isStandard ? getDraftPlannedQuantity(sizeDrafts) : 0;

  function chooseOrder(nextOrderId: string) {
    setOrderId(nextOrderId);
    setOrderItemId("");
    setSizeDrafts({});
    setSizeTouched(false);
    setFormError("");
  }

  function chooseOrderItem(nextOrderItemId: string) {
    setOrderItemId(nextOrderItemId);
    setSizeDrafts({});
    setSizeTouched(false);
    setFormError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    const form = new FormData(event.currentTarget);
    if (!orderId || !orderItem) {
      setFormError("Choose an order and order item before setting batch size.");
      return;
    }

    let plannedQuantity: number;
    let sizeAllocations: Array<{ orderItemSizeId: string; quantity: number }> | undefined;
    if (orderItem.sizingMethod === "STANDARD") {
      setSizeTouched(true);
      if (!standardPayload?.ok) {
        setFormError(standardPayload?.error ?? "Allocate at least one garment size.");
        return;
      }
      plannedQuantity = standardPayload.plannedQuantity;
      sizeAllocations = standardPayload.sizeAllocations;
    } else {
      const rawQuantity = String(form.get("plannedQuantity") ?? "").trim();
      if (!/^\d+$/.test(rawQuantity) || !Number.isSafeInteger(Number(rawQuantity)) || Number(rawQuantity) <= 0) {
        setFormError("Planned quantity must be a positive whole number.");
        return;
      }
      plannedQuantity = Number(rawQuantity);
    }

    try {
      await create.mutateAsync({
        orderId,
        orderItemId: orderItem.id,
        plannedQuantity,
        ...(sizeAllocations ? { sizeAllocations } : {}),
        ...(String(form.get("employeeId") ?? "") ? { employeeId: String(form.get("employeeId")) } : {}),
        ...(String(form.get("notes") ?? "").trim() ? { notes: String(form.get("notes")).trim() } : {}),
      });
      toast.success("Production batch created.");
      onCreated();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create batch");
    }
  }

  return (
    <form className="production-card production-form" onSubmit={(event) => void submit(event)}>
      <div className="production-form-heading"><h2><LocalizedText text="Create production batch" /></h2><button type="button" className="production-secondary" onClick={onCancel}><LocalizedText text="Close" /></button></div>
      <div className="production-fields">
        <label><LocalizedText text="Eligible order" />
          <select required value={orderId} onChange={(event) => chooseOrder(event.target.value)}>
            <option value=""><LocalizedText text="Select order" /></option>
            {eligibleOrders.map((order) => <option key={order.id} value={order.id}>{order.orderNo} · {order.customer.name}</option>)}
          </select>
        </label>
        <label><LocalizedText text="Order item" />
          <select required value={orderItemId} disabled={!orderId || orderDetail.isLoading || orderDetail.isError} onChange={(event) => chooseOrderItem(event.target.value)}>
            <option value=""><LocalizedText text="Select an order item" /></option>
            {(orderDetail.data?.items ?? []).map((item) => {
              const activePlanned = batches.filter((batch) => batch.orderItemId === item.id && batch.status !== "CANCELLED").reduce((sum, batch) => sum + batch.plannedQuantity, 0);
              const remaining = Math.max(0, item.quantity - activePlanned);
              return <option key={item.id} value={item.id} disabled={remaining === 0}>{item.product.name} · {translateCurrent("Remaining allocatable")}: {remaining} / {item.quantity}</option>;
            })}
          </select>
        </label>
        {orderId && orderDetail.isLoading && <p className="production-inline-note"><LocalizedText text="Order details are loading before size information can be shown." /></p>}
        {orderId && orderDetail.isError && <p className="production-error" role="alert">{translateCurrent(orderDetail.error.message || "Could not load order details.")}</p>}

        {orderItem && orderItem.sizingMethod === "STANDARD" ? (
          <section className="production-size-allocation" aria-labelledby="allocation-title">
            <h3 id="allocation-title"><LocalizedText text="Standard sizes for this order item" /></h3>
            {sizeAvailability.length === 0 ? <p role="alert"><LocalizedText text="This order item has no saved size quantities." /></p> : (
              <>
              <div className="production-size-table-wrap">
                <table className="production-size-table">
                  <thead><tr><th><LocalizedText text="Size" /></th><th><LocalizedText text="Ordered quantity" /></th><th><LocalizedText text="Allocated to other batches" /></th><th><LocalizedText text="Remaining allocatable" /></th><th><LocalizedText text="Batch allocation" /></th></tr></thead>
                  <tbody>{sizeAvailability.map((size) => (
                    <tr key={size.id}>
                      <td>{size.sizeLabelSnapshot}</td><td>{size.quantity}</td><td>{size.allocatedQuantity}</td><td>{size.remainingQuantity}</td>
                      <td><input aria-label={`${translateCurrent("Batch allocation")} ${size.sizeLabelSnapshot}`} type="number" min="1" max={size.remainingQuantity} step="1" disabled={size.remainingQuantity === 0 || create.isPending} value={sizeDrafts[size.id] ?? ""} onChange={(event) => { setSizeTouched(true); setFormError(""); setSizeDrafts((drafts) => ({ ...drafts, [size.id]: event.target.value })); }} /></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <div className="production-size-mobile-list">
                {sizeAvailability.map((size) => (
                  <article className="production-size-mobile-card" key={size.id}>
                    <h4>{size.sizeLabelSnapshot}</h4>
                    <dl>
                      <div><dt><LocalizedText text="Ordered quantity" /></dt><dd>{size.quantity}</dd></div>
                      <div><dt><LocalizedText text="Allocated to other batches" /></dt><dd>{size.allocatedQuantity}</dd></div>
                      <div><dt><LocalizedText text="Remaining allocatable" /></dt><dd>{size.remainingQuantity}</dd></div>
                    </dl>
                    <label><LocalizedText text="Batch allocation" /><input aria-label={`${translateCurrent("Batch allocation")} ${size.sizeLabelSnapshot}`} type="number" min="1" max={size.remainingQuantity} step="1" disabled={size.remainingQuantity === 0 || create.isPending} value={sizeDrafts[size.id] ?? ""} onChange={(event) => { setSizeTouched(true); setFormError(""); setSizeDrafts((drafts) => ({ ...drafts, [size.id]: event.target.value })); }} /></label>
                  </article>
                ))}
              </div>
              </>
            )}
            <p className="production-inline-note"><LocalizedText text="Batch quantity is calculated from the size quantities below." /></p>
            <p className="production-quantity-preview"><span><LocalizedText text="Draft planned quantity" /></span><strong>{plannedPreview}</strong></p>
            {sizeTouched && standardPayload && !standardPayload.ok && <p className="production-error" role="alert">{translateCurrent(standardPayload.error)}</p>}
          </section>
        ) : orderItem ? (
          <label><LocalizedText text="Planned quantity" /><input name="plannedQuantity" type="number" min="1" step="1" required disabled={create.isPending} /></label>
        ) : null}

        <label><LocalizedText text="Employee (optional)" />
          <select name="employeeId" defaultValue="" disabled={create.isPending}><option value=""><LocalizedText text="Unassigned" /></option>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.fullName}</option>)}</select>
        </label>
      </div>
      <label className="production-notes-field"><LocalizedText text="Notes" /><textarea name="notes" disabled={create.isPending} /></label>
      {formError && <p className="production-error" role="alert">{translateCurrent(formError)}</p>}
      <button disabled={create.isPending || eligibleOrders.length === 0 || !orderItem || (isStandard && (!standardPayload?.ok || sizeAvailability.length === 0))}>
        {translateCurrent(create.isPending ? "Creating…" : "Create batch")}
      </button>
      {eligibleOrders.length === 0 && <small><LocalizedText text="Confirm an order before creating production." /></small>}
    </form>
  );
}

function BatchDialog({ id, onClose, initialTab = "Overview" }: { id: string; onClose: () => void; initialTab?: string }) {
  const toast = useToast();
  const { membership, user } = useAuth();
  const [tab, setTab] = useState(initialTab);
  const q = useProductionDetail(id);
  const usage = useProductionUsage(id);
  const suggestions = useProductionMaterialSuggestions(id, tab === "Materials");
  const cost = useProductionCost(id);
  const statusMutation = useUpdateProductionStatus();
  const [progressStatus, setProgressStatus] = useState("");
  const [progressQuantity, setProgressQuantity] = useState<string | null>(null);
  const issue = useIssueMaterial();
  const reconcile = useReconcileUsage();
  const reconcileEvent = useReconcileUsageEvent();
  const save = useSaveProductionCost();
  const calculate = useCalculateProductionCost();
  const retryScope = membership?.business.id && user?.id ? `${membership.business.id}:${user.id}:${id}` : "";
  const [reconcileError, setReconcileError] = useState<string | null>(null);
  const [issueQuantities, setIssueQuantities] = useState<Record<string, string>>({});
  const [issueConfirmation, setIssueConfirmation] = useState<{ material: ProductionMaterialSuggestion; quantity: string; notes: string } | null>(null);
  const [pendingMaterialState, setPendingMaterialState] = useState(() => readPendingProductionMaterialRequests(retryScope));
  const pendingMaterialRequests = pendingMaterialState.ok ? pendingMaterialState.requests : [];
  const retryStorageWarning = pendingMaterialState.ok ? null : "Saved production requests could not be read. Do not clear browser storage; retry storage must be recovered first.";
  const issueLock = useRef(false);
  const reconcileLock = useRef(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const { onKeyDown } = useAccessibleDialog({ open: true, dialogRef, onEscape: onClose });
  const batch = q.data;
  const canManageProduction = productionManagerRoles.has(membership?.role ?? "");
  const canIssueMaterials = canManageProduction && Boolean(batch && ["PLANNED", "IN_PROGRESS"].includes(batch.status));

  function refreshPendingMaterialRequests() {
    if (!retryScope) return;
    const result = readPendingProductionMaterialRequests(retryScope);
    setPendingMaterialState(result);
  }

  async function sendSavedMaterialRequest(request: PendingProductionMaterialRequest) {
    if (issueLock.current || reconcileLock.current) return;
    if (request.payload.kind === "issue") issueLock.current = true;
    else reconcileLock.current = true;
    try {
      if (request.payload.kind === "issue") {
        await issue.mutateAsync({ id, materialId: request.payload.materialId, quantity: request.payload.quantity, ...(request.payload.notes ? { notes: request.payload.notes } : {}), idempotencyKey: request.key });
      } else {
        await reconcileEvent.mutateAsync({ id, usageId: request.payload.usageId, consumedQuantity: request.payload.consumedQuantity, returnedQuantity: request.payload.returnedQuantity, wastedQuantity: request.payload.wastedQuantity, ...(request.payload.notes ? { notes: request.payload.notes } : {}), idempotencyKey: request.key });
      }
      const cleared = clearProductionMaterialRetry(retryScope, request.key);
      refreshPendingMaterialRequests();
      toast.success(request.payload.kind === "issue" ? "Material issue recorded." : "Material reconciliation recorded.");
      if (!cleared) toast.info("The request succeeded, but its saved retry record could not be cleared. Resolve it below before repeating the same operation.");
      if (request.payload.kind === "issue") {
        const materialId = request.payload.materialId;
        setIssueQuantities((current) => { const next = { ...current }; delete next[materialId]; return next; });
        setIssueConfirmation(null);
      }
    } catch (error) {
      refreshPendingMaterialRequests();
      toast.error(error instanceof Error ? error.message : "The request result is uncertain. Retry the saved request without changing its details.");
    } finally {
      issueLock.current = false;
      reconcileLock.current = false;
    }
  }

  async function statusSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const selectedStatus = String(form.get("status") ?? "");
    const completedQuantity = Number(form.get("completedQuantity"));
    if (selectedStatus === "COMPLETED" && completedQuantity !== batch?.plannedQuantity) {
      toast.error("Completed quantity must equal planned quantity before completing this batch.");
      return;
    }
    try {
      const updated = await statusMutation.mutateAsync({ id, ...(selectedStatus ? { status: selectedStatus as ProductionStatus } : {}), completedQuantity });
      setProgressStatus("");
      setProgressQuantity(String(updated.completedQuantity));
      toast.success("Production progress updated.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to update production status");
    }
  }

  async function issueSubmit(event: FormEvent<HTMLFormElement>, material: ProductionMaterialSuggestion) {
    event.preventDefault();
    if (issueLock.current) return;
    const form = new FormData(event.currentTarget);
    const quantity = String(form.get("quantity") ?? "").trim();
    if (!isPositiveMaterialQuantity(quantity)) {
      toast.error("Enter a positive quantity with up to three decimal places.");
      return;
    }
    const notes = String(form.get("notes") ?? "").trim();
    setIssueConfirmation({ material, quantity, notes });
  }

  async function confirmIssue() {
    if (!issueConfirmation || issueLock.current || !retryScope) return;
    const payload: ProductionMaterialRetryPayload = { kind: "issue", materialId: issueConfirmation.material.materialId, quantity: issueConfirmation.quantity, notes: issueConfirmation.notes };
    const prepared = prepareProductionMaterialRetry(retryScope, payload);
    if (!prepared.ok) {
      toast.error(prepared.error === "storage-unavailable" ? "Retry storage is unavailable. The issue was not submitted." : prepared.error === "malformed-storage" ? "A saved production retry record is invalid. The issue was not submitted." : prepared.error === "secure-crypto-unavailable" ? "Secure retry protection is unavailable. The issue was not submitted." : "The material issue request is invalid.");
      return;
    }
    if (prepared.reused) {
      toast.info("This exact issue already has an unresolved saved request. Retry that request below before creating another issue with the same details.");
      return;
    }
    refreshPendingMaterialRequests();
    await sendSavedMaterialRequest(prepared.request);
  }

  async function reconcileSubmit(event: FormEvent<HTMLFormElement>, record: MaterialUsage) {
    event.preventDefault();
    if (reconcileLock.current || !retryScope) return;
    setReconcileError(null);
    const form = new FormData(event.currentTarget);
    const consumed = String(form.get("consumed") ?? "").trim();
    const returned = String(form.get("returned") ?? "").trim();
    const wasted = String(form.get("wasted") ?? "").trim();
    if (record.isLegacyIssue) {
      if (!reconciliationAmountsMatch(record.issuedQuantity, consumed, returned, wasted)) {
        setReconcileError("For a legacy issue, cumulative consumed, returned, and wasted totals must add up to the issued quantity.");
        return;
      }
      reconcileLock.current = true;
      try {
        await reconcile.mutateAsync({ id, usageId: record.id, consumedQuantity: consumed, returnedQuantity: returned, wastedQuantity: wasted });
        toast.success("Legacy material usage reconciled.");
      } catch (error) { toast.error(error instanceof Error ? error.message : "Unable to reconcile usage"); }
      finally { reconcileLock.current = false; }
      return;
    }
    const held = remainingMaterialQuantity(record.issuedQuantity, record.consumedQuantity, record.returnedQuantity, record.wastedQuantity);
    if (!held || !reconciliationDeltasWithinAvailable(held, consumed, returned, wasted)) {
      setReconcileError("Enter positive reconciliation changes that do not exceed this issue's held quantity.");
      return;
    }
    const payload: ProductionMaterialRetryPayload = { kind: "reconciliation", usageId: record.id, consumedQuantity: consumed, returnedQuantity: returned, wastedQuantity: wasted, notes: String(form.get("notes") ?? "").trim() };
    const prepared = prepareProductionMaterialRetry(retryScope, payload);
    if (!prepared.ok) {
      setReconcileError(prepared.error === "storage-unavailable" ? "Retry storage is unavailable. The reconciliation was not submitted." : prepared.error === "malformed-storage" ? "A saved production retry record is invalid. The reconciliation was not submitted." : "Secure retry protection is unavailable. The reconciliation was not submitted.");
      return;
    }
    if (prepared.reused) {
      setReconcileError("This exact reconciliation already has an unresolved saved request. Retry that request below before creating it again.");
      return;
    }
    refreshPendingMaterialRequests();
    await sendSavedMaterialRequest(prepared.request);
  }

  async function saveCost(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input: CostSheetInput = {
      laborCost: String(form.get("laborCost")),
      otherDirectCost: String(form.get("otherDirectCost")),
      costedQuantity: Number(form.get("costedQuantity")),
      markupPercent: String(form.get("markupPercent")),
      ...(String(form.get("notes") ?? "").trim() ? { notes: String(form.get("notes")).trim() } : {}),
    };
    try {
      await save.mutateAsync({ id, input });
      toast.success("Production costs saved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to save costs");
    }
  }

  return (
    <div className="production-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialogRef} className="production-dialog" role="dialog" aria-modal="true" aria-labelledby="batch-title" tabIndex={-1} onKeyDown={onKeyDown}>
        <button className="dialog-close" onClick={onClose}><LocalizedText text="Close" /></button>
        {q.isLoading ? <p><LocalizedText text="Loading batch…" /></p>
          : q.isError ? <p role="alert">{translateCurrent(q.error.message)}</p>
            : batch && (
              <>
                <h2 id="batch-title">{batch.batchNo}</h2>
                <p>{batch.order.orderNo} · {batch.orderItem?.product.name ?? translateCurrent("Production batch")} · {translateCurrent(batch.status)}</p>
                <nav className="production-tabs" aria-label={translateCurrent("Production batch sections")}>{["Overview", "Materials", "Progress", "Costing"].map((name) => <button type="button" className={tab === name ? "selected" : ""} key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>{translateCurrent(name)}</button>)}</nav>
                {tab === "Overview" && <section className="production-card">
                  <h3><LocalizedText text="Batch overview" /></h3>
                  <p><LocalizedText text="Customer: " />{batch.order.customer.name}</p>
                  <p><LocalizedText text="Planned: " />{batch.plannedQuantity}<LocalizedText text=" · Completed: " />{batch.completedQuantity}</p>
                  <progress max={batch.plannedQuantity || 1} value={Math.min(batch.completedQuantity, batch.plannedQuantity)} />
                  <p><LocalizedText text="Start date: " />{batch.startDate ? formatAppDate(batch.startDate, { dateStyle: "medium" }) : translateCurrent("Not started")}<LocalizedText text=" · Employee: " />{batch.employee?.fullName ?? translateCurrent("Unassigned")}</p>
                  <p>{batch.notes ?? translateCurrent("No batch notes")}</p>
                </section>}
                {tab === "Materials" && (
                  <section className="production-card production-material-suggestions">
                    <h3><LocalizedText text="Material issue suggestions" /></h3>
                    <p className="production-inline-note"><LocalizedText text="Material suggestions are refreshed after an issue is recorded." /></p>
                    {suggestions.isLoading ? <p><LocalizedText text="Loading materials…" /></p>
                      : suggestions.isError ? <p role="alert">{translateCurrent(suggestions.error.message || "Unable to load material suggestions.")}</p>
                        : suggestions.data && <>
                          {!suggestions.data.complete && <p className="production-warning" role="status"><LocalizedText text="These material suggestions are incomplete. Review the warnings before issuing materials." /></p>}
                          {suggestions.data.calculationBasis !== "UNAVAILABLE" && <p className="production-basis"><LocalizedText text={suggestions.data.calculationBasis === "STANDARD_SIZE_BOM" ? "Standard-size BOM" : suggestions.data.calculationBasis === "GENERAL_BOM" ? "General product BOM" : "Legacy general BOM"} /></p>}
                          {suggestions.data.warnings.length > 0 && <div className="production-suggestion-warnings" role="status">
                            {suggestions.data.warnings.map((warning, index) => {
                              const translation = materialSuggestionWarning(warning);
                              return <p key={`${warning.code}-${warning.sizeLabel ?? warning.materialName ?? index}`}>{translateCurrent(translation.key, translation.values)}</p>;
                            })}
                          </div>}
                          {suggestions.data.materials.length === 0 ? <p><LocalizedText text="No material suggestions are available for this batch." /></p> : (
                            <div className="production-suggestion-list">
                              {suggestions.data.materials.map((material) => (
                                <article className="production-suggestion-card" key={material.materialId}>
                                  <div className="production-suggestion-heading">
                                    <div><h4>{material.materialName}</h4><span>{material.unit.name} · {material.unit.code}</span></div>
                                    <span className={`production-badge reconciliation-${material.reconciliationStatus.toLowerCase()}`}>{translateCurrent(material.reconciliationStatus)}</span>
                                  </div>
                                  {material.status === "INSUFFICIENT_STOCK" && <p className="production-warning" role="status"><LocalizedText text="Available inventory is below the required quantity. Reduce the issue amount or replenish stock before continuing." /></p>}
                                  <dl className="production-suggestion-metrics">
                                    <QuantityMetric label="Required quantity" value={material.requiredQuantity} unit={material.unit.code} />
                                    <QuantityMetric label="Previously issued (gross)" value={material.previouslyIssuedQuantity} unit={material.unit.code} />
                                    <QuantityMetric label="Consumed" value={material.consumedQuantity} unit={material.unit.code} />
                                    <QuantityMetric label="Returned quantity" value={material.returnedQuantity} unit={material.unit.code} />
                                    <QuantityMetric label="Wasted quantity" value={material.wastedQuantity} unit={material.unit.code} />
                                    <QuantityMetric label="Unreconciled / still held" value={material.unreconciledQuantity} unit={material.unit.code} />
                                    <QuantityMetric label="Additional suggested issue" value={material.remainingSuggestedIssueQuantity} unit={material.unit.code} emphasized />
                                    <QuantityMetric label="Current stock (movement balance)" value={material.currentStockMovementBalance} unit={material.unit.code} />
                                    <QuantityMetric label="Available FIFO stock" value={material.availableFifoLayerQuantity} unit={material.unit.code} />
                                    {material.shortageQuantity !== "0.000" && <QuantityMetric label="Shortage quantity" value={material.shortageQuantity} unit={material.unit.code} />}
                                  </dl>
                                  {material.inventoryDiscrepancy && <p className="production-warning" role="status"><LocalizedText text="Inventory discrepancy: movement balance and FIFO stock do not match. Review inventory before issuing." /></p>}
                                  {canIssueMaterials && <form className="production-issue-form" onSubmit={(event) => void issueSubmit(event, material)}>
                                    <label><LocalizedText text="Issue quantity" />
                                      <input name="quantity" type="number" min="0.001" step="0.001" required value={issueQuantities[material.materialId] ?? material.remainingSuggestedIssueQuantity} onChange={(event) => setIssueQuantities((current) => ({ ...current, [material.materialId]: event.target.value }))} />
                                    </label>
                                    <label><LocalizedText text="Notes" /><input name="notes" /></label>
                                    <button disabled={issue.isPending || material.status === "INVENTORY_DISCREPANCY" && material.availableFifoLayerQuantity === "0.000"}>
                                      {translateCurrent(issue.isPending ? "Issuing…" : "Confirm issue")}
                                    </button>
                                  </form>}
                                </article>
                              ))}
                            </div>
                          )}
                        </>}
                  </section>
                )}
                {tab === "Materials" && (retryStorageWarning || pendingMaterialRequests.length > 0) && (
                  <section className="production-card production-pending-requests" aria-labelledby="production-pending-title">
                    <h3 id="production-pending-title"><LocalizedText text="Unresolved material requests" /></h3>
                    {retryStorageWarning && <p role="alert"><LocalizedText text={retryStorageWarning} /></p>}
                    <p className="production-inline-note"><LocalizedText text="A saved request may already have succeeded. Retry it with its original details and key; changed requests use separate keys and do not erase this record." /></p>
                    {pendingMaterialRequests.map((request) => {
                      const issuePayload = request.payload.kind === "issue" ? request.payload : null;
                      const reconciliationPayload = request.payload.kind === "reconciliation" ? request.payload : null;
                      return <article key={request.key} className="production-pending-request">
                        <div>
                          <strong><LocalizedText text={request.payload.kind === "issue" ? "Material issue retry" : "Reconciliation retry"} /></strong>
                          <p>{issuePayload
                            ? `${issuePayload.quantity} · ${suggestions.data?.materials.find((material) => material.materialId === issuePayload.materialId)?.materialName ?? usage.data?.find((record) => record.materialId === issuePayload.materialId)?.material.name ?? issuePayload.materialId}`
                            : `${translateCurrent("Consumed")}: ${reconciliationPayload?.consumedQuantity} · ${translateCurrent("Returned quantity")}: ${reconciliationPayload?.returnedQuantity} · ${translateCurrent("Wasted quantity")}: ${reconciliationPayload?.wastedQuantity}`}</p>
                          <small>{translateCurrent("Saved request key")}: <code>{request.key}</code></small>
                        </div>
                        <button type="button" disabled={issue.isPending || reconcileEvent.isPending} onClick={() => void sendSavedMaterialRequest(request)}>
                          <LocalizedText text={issue.isPending || reconcileEvent.isPending ? "Retrying…" : "Retry saved request"} />
                        </button>
                      </article>;
                    })}
                  </section>
                )}
                {tab === "Materials" && (
                  <section className="production-card">
                    <h3><LocalizedText text="Material usage" /></h3>
                    {usage.isLoading ? <p><LocalizedText text="Loading usage…" /></p>
                      : usage.isError ? <p role="alert">{translateCurrent(usage.error.message)}</p>
                        : (usage.data ?? []).length === 0 ? <p><LocalizedText text="No materials issued yet." /></p>
                          : <>
                            {reconcileError && <p role="alert">{translateCurrent(reconcileError)}</p>}
                            {(usage.data ?? []).map((record) => {
                              const held = remainingMaterialQuantity(record.issuedQuantity, record.consumedQuantity, record.returnedQuantity, record.wastedQuantity);
                              return <article className="usage-row" key={record.id}>
                                <div className="production-issue-title">
                                  <strong>{record.issueReference ?? translateCurrent("Legacy material issue")} · {record.material.name}</strong>
                                  <span>{record.issuedQuantity} {record.material.unit.name} · {record.issuedAt ? formatAppDate(record.issuedAt, { dateStyle: "medium", timeStyle: "short" }) : translateCurrent("Issue time unavailable")}</span>
                                </div>
                                <dl className="production-issue-metrics">
                                  <QuantityMetric label="Gross issued" value={record.issuedQuantity} unit={record.material.unit.code} />
                                  <QuantityMetric label="Issued value" value={record.issuedValue ? money(record.issuedValue) : translateCurrent("Unavailable")} unit="" />
                                  <QuantityMetric label="Issued by" value={record.issuedByName ?? translateCurrent("Unavailable")} unit="" />
                                  <QuantityMetric label="Consumed" value={record.consumedQuantity} unit={record.material.unit.code} />
                                  <QuantityMetric label="Returned quantity" value={record.returnedQuantity} unit={record.material.unit.code} />
                                  <QuantityMetric label="Wasted quantity" value={record.wastedQuantity} unit={record.material.unit.code} />
                                  <QuantityMetric label="Unreconciled / still held" value={held ?? translateCurrent("Inconsistent")} unit={held ? record.material.unit.code : ""} emphasized />
                                </dl>
                                {(record.costAllocations ?? []).length > 0 && <details className="production-fifo-details">
                                  <summary><LocalizedText text="FIFO issue allocations" /></summary>
                                  {record.costAllocations!.map((allocation) => <p key={allocation.id}>
                                    {allocation.materialCostLayer?.receivedAt ? `${translateCurrent("Layer received")}: ${formatAppDate(allocation.materialCostLayer.receivedAt, { dateStyle: "medium" })} · ` : ""}
                                    <LocalizedText text="Allocated" /> {allocation.allocatedQuantity} · <LocalizedText text="Returned quantity" /> {allocation.returnedQuantity} {record.material.unit.code}
                                  </p>)}
                                </details>}
                                {record.isLegacyIssue && <p className="production-inline-note"><LocalizedText text="Legacy issue record: its saved cumulative reconciliation totals are preserved." /></p>}
                                {(record.reconciliationEvents ?? []).length > 0 && <div className="production-event-history">
                                  <h4><LocalizedText text="Reconciliation history" /></h4>
                                  {record.reconciliationEvents!.map((event) => <article key={event.id}>
                                    <strong>{formatAppDate(event.recordedAt, { dateStyle: "medium", timeStyle: "short" })} · {event.actorName}</strong>
                                    <span><LocalizedText text="Consumed" /> {event.consumedQuantity} · <LocalizedText text="Returned quantity" /> {event.returnedQuantity} · <LocalizedText text="Wasted quantity" /> {event.wastedQuantity} {record.material.unit.code}</span>
                                    {event.notes && <p>{event.notes}</p>}
                                    {(event.costAllocations ?? []).length > 0 && <details><summary><LocalizedText text="FIFO allocation details" /></summary>
                                      {event.costAllocations!.map((allocation) => <p key={allocation.id}><LocalizedText text="Allocation" /> {allocation.materialCostAllocationId}: <LocalizedText text="Consumed" /> {allocation.consumedQuantity}, <LocalizedText text="Returned quantity" /> {allocation.returnedQuantity}, <LocalizedText text="Wasted quantity" /> {allocation.wastedQuantity} · {money(allocation.unitCostSnapshot)}/{record.material.unit.code}</p>)}
                                    </details>}
                                  </article>)}
                                </div>}
                                {canManageProduction && held !== null && (record.isLegacyIssue || held !== "0.000") && <form className="usage-reconciliation-form" onSubmit={(event) => void reconcileSubmit(event, record)}>
                                  <h4><LocalizedText text={record.isLegacyIssue ? "Update legacy reconciliation totals" : "Record reconciliation changes"} /></h4>
                                  {!record.isLegacyIssue && <p className="production-inline-note"><LocalizedText text="Enter additional quantities for this issue. They are changes, not cumulative totals." /> <LocalizedText text="Available held quantity:" /> {held} {record.material.unit.code}</p>}
                                  <div className="production-fields">
                                    <label><LocalizedText text={record.isLegacyIssue ? "Cumulative consumed" : "Additional consumed"} /><input name="consumed" type="number" min="0" max={record.isLegacyIssue ? record.issuedQuantity : held} step="0.001" defaultValue={record.isLegacyIssue ? record.consumedQuantity : "0"} required /></label>
                                    <label><LocalizedText text={record.isLegacyIssue ? "Cumulative returned" : "Additional returned"} /><input name="returned" type="number" min="0" max={record.isLegacyIssue ? record.issuedQuantity : held} step="0.001" defaultValue={record.isLegacyIssue ? record.returnedQuantity : "0"} required /></label>
                                    <label><LocalizedText text={record.isLegacyIssue ? "Cumulative wasted" : "Additional wasted"} /><input name="wasted" type="number" min="0" max={record.isLegacyIssue ? record.issuedQuantity : held} step="0.001" defaultValue={record.isLegacyIssue ? record.wastedQuantity : "0"} required /></label>
                                    {!record.isLegacyIssue && <label><LocalizedText text="Notes" /><input name="notes" /></label>}
                                  </div>
                                  <button disabled={reconcile.isPending || reconcileEvent.isPending}><LocalizedText text={reconcile.isPending || reconcileEvent.isPending ? "Saving reconciliation…" : "Save reconciliation"} /></button>
                                </form>}
                              </article>;
                            })}
                          </>}
                  </section>
                )}
                {tab === "Progress" && <section className="production-card">
                  <h3><LocalizedText text="Production progress" /></h3>
                  <progress max={batch.plannedQuantity || 1} value={Math.min(batch.completedQuantity, batch.plannedQuantity)} />
                  <p>{batch.completedQuantity}<LocalizedText text=" of " />{batch.plannedQuantity}<LocalizedText text=" completed" /></p>
                  <form className="production-fields" onSubmit={(event) => void statusSubmit(event)}>
                    <label><LocalizedText text="Next status" /><select name="status" value={progressStatus} required={batch.status !== "IN_PROGRESS"} onChange={(event) => setProgressStatus(event.target.value)}>
                      <option value="" disabled={batch.status !== "IN_PROGRESS"}><LocalizedText text={batch.status === "IN_PROGRESS" ? "Keep current status" : "Select transition"} /></option>
                      {transitions[batch.status].map((status) => <option key={status} value={status} disabled={status === "COMPLETED" && Number(progressQuantity ?? batch.completedQuantity) !== batch.plannedQuantity}>{translateCurrent(status.replaceAll("_", " "))}</option>)}
                    </select></label>
                    <label><LocalizedText text="Completed quantity" /><input name="completedQuantity" type="number" min="0" max={batch.plannedQuantity} step="1" required value={progressQuantity ?? String(batch.completedQuantity)} onChange={(event) => setProgressQuantity(event.target.value)} /></label>
                    <button disabled={statusMutation.isPending || transitions[batch.status].length === 0}>{translateCurrent(statusMutation.isPending ? "Saving…" : "Update progress")}</button>
                  </form>
                </section>}
                {tab === "Costing" && <section className="production-card">
                  <h3><LocalizedText text="Direct production cost" /></h3>
                  {cost.isLoading ? <p><LocalizedText text="Loading cost sheet…" /></p>
                    : cost.isError && (cost.error as Error).message?.includes("404") ? <p><LocalizedText text="No cost sheet saved yet." /></p>
                      : cost.isError ? <p role="alert">{translateCurrent(cost.error.message)}</p>
                        : cost.data && <div className="cost-grid">{[
                          ["Material cost", cost.data.materialCost], ["Labor cost", cost.data.laborCost], ["Other direct costs", cost.data.otherDirectCost], ["Total direct cost", cost.data.totalDirectCost],
                          ["Costed quantity", String(cost.data.costedQuantity)], ["Break-even unit price", cost.data.breakEvenUnitPrice], ["Markup percentage", `${cost.data.markupPercent}%`], ["Markup amount per unit", cost.data.markupAmount], ["Suggested unit price", cost.data.suggestedUnitPrice],
                        ].map(([label, value]) => <p key={label}><span>{translateCurrent(label)}</span><strong>{label === "Costed quantity" || label === "Markup percentage" ? value : money(value)}</strong></p>)}</div>}
                  <form className="production-fields" onSubmit={(event) => void saveCost(event)}>
                    <label><LocalizedText text="Labor cost (ETB)" /><input name="laborCost" type="number" min="0" step="0.01" defaultValue={cost.data?.laborCost ?? "0"} /></label>
                    <label><LocalizedText text="Other direct costs (ETB)" /><input name="otherDirectCost" type="number" min="0" step="0.01" defaultValue={cost.data?.otherDirectCost ?? "0"} /></label>
                    <label><LocalizedText text="Costed quantity" /><input name="costedQuantity" type="number" min="1" step="1" defaultValue={cost.data?.costedQuantity ?? (batch.completedQuantity || batch.plannedQuantity)} /></label>
                    <label><LocalizedText text="Markup %" /><input name="markupPercent" type="number" min="0" step="0.01" defaultValue={cost.data?.markupPercent ?? "20"} /></label>
                    <label><LocalizedText text="Notes" /><input name="notes" defaultValue={cost.data?.notes ?? ""} /></label>
                    <button disabled={save.isPending}>{translateCurrent(save.isPending ? "Saving…" : "Save cost sheet")}</button>
                    <button type="button" disabled={calculate.isPending || !cost.data} onClick={() => void calculate.mutateAsync(id).then(() => toast.success("Production cost sheet recalculated.")).catch((error: unknown) => toast.error(error instanceof Error ? error.message : "Unable to calculate costs"))}>{translateCurrent(calculate.isPending ? "Calculating…" : "Recalculate")}</button>
                  </form>
                </section>}
              </>
            )}
        <ConfirmationDialog
          open={Boolean(issueConfirmation)}
          variant="warning"
          title={translateCurrent("Issue materials to production?")}
          description={translateCurrent("Confirm material issue of {quantity} {unit} of {material} to this batch?", {
            quantity: issueConfirmation?.quantity ?? "",
            unit: issueConfirmation?.material.unit.code ?? "",
            material: issueConfirmation?.material.materialName ?? "",
          })}
          confirmLabel={translateCurrent("Confirm issue")}
          onCancel={() => setIssueConfirmation(null)}
          onConfirm={confirmIssue}
        />
      </section>
    </div>
  );
}

function QuantityMetric({ label, value, unit, emphasized = false }: { label: string; value: string; unit: string; emphasized?: boolean }) {
  return <div className={emphasized ? "quantity-metric quantity-metric-emphasized" : "quantity-metric"}>
    <dt><LocalizedText text={label} /></dt><dd>{value} {unit}</dd>
  </div>;
}

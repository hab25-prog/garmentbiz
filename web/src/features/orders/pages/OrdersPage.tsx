import { LocalizedText, translateCurrent } from "../../../app/providers/LanguageProvider";
import { formatAppDate } from "../../../app/utils/format-app-date";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQueries } from "@tanstack/react-query";
import { useCustomers, useCreateCustomer } from "../../customers/hooks/useCustomers";
import CustomerForm from "../../customers/components/CustomerForm";
import type { CreateCustomerInput, Customer } from "../../customers/types/customer.types";
import { productSizesQueryOptions, useProducts } from "../../products/hooks/useProducts";
import OrderItemSizingEditor from "../components/OrderItemSizingEditor";
import { useCreateOrder, useOrder, useOrders, useUpdateOrderStatus } from "../hooks/useOrders";
import type { CreateOrderInput, OrderItem, OrderMeasurementField, OrderStatus } from "../types/orders.types";
import OrderMaterialCostEstimate from "../components/OrderMaterialCostEstimate";
import OrderMinimumSellingPrice from "../components/OrderMinimumSellingPrice";
import OrderProductionProgress from "../components/OrderProductionProgress";
import OrderActualMaterialCost from "../components/OrderActualMaterialCost";
import OrderEstimatedVsActualMaterialCost from "../components/OrderEstimatedVsActualMaterialCost";
import OrderInvoiceSection from "../../invoices/components/OrderInvoiceSection";
import { useToast } from "../../../app/providers/toast-context";
import { useAccessibleDialog } from "../../../app/hooks/useAccessibleDialog";
import { useAuth } from "../../auth/context/AuthProvider";
import { CalendarDateField } from "../../../app/components/CalendarDateField";
import { calendarInputToGregorian, type CalendarDateInput } from "../../../app/calendar/calendar-date";
import { applyOrderPriceRole, buildOrderItems, createEmptyOrderLine, getOrderQuantityPreview, ORDER_MEASUREMENT_FIELDS, formatStoredMeasurement, type OrderDraftLine } from "../utils/order-sizing";
import "./orders.css";

const nextStatus: Record<OrderStatus, OrderStatus[]> = { PENDING: ["CONFIRMED", "CANCELLED"], CONFIRMED: ["IN_PRODUCTION", "CANCELLED"], IN_PRODUCTION: ["COMPLETED"], COMPLETED: ["DELIVERED"], DELIVERED: [], CANCELLED: [] };
const money = (n: number) => `ETB ${n.toFixed(2)}`;
const cents = (value: string) => { if (!/^\d+(\.\d{0,2})?$/.test(value)) return 0; const [a,b=""]=value.split("."); return Number(a)*100+Number((b+"00").slice(0,2)); };
type MeasurementColumn = "chestCm"|"waistCm"|"hipCm"|"shoulderCm"|"sleeveLengthCm"|"garmentLengthCm"|"neckCm"|"inseamCm"|"thighCm"|"wristCm";
const measurementColumns: Record<OrderMeasurementField, MeasurementColumn> = { chest:"chestCm",waist:"waistCm",hip:"hipCm",shoulder:"shoulderCm",sleeveLength:"sleeveLengthCm",garmentLength:"garmentLengthCm",neck:"neckCm",inseam:"inseamCm",thigh:"thighCm",wrist:"wristCm" };

function addisToday(): string {
 const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Addis_Ababa", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
 const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
 return `${values.year}-${values.month}-${values.day}`;
}


export interface CreateForCustomerRequest { requestId: number; customerId?: string }
interface OrdersPageProps {
 createForCustomerRequest?: CreateForCustomerRequest | null;
 onCreateForCustomerRequestHandled?: () => void;
 onCreateProduction?: (orderId: string) => void;
}

function OrderSizingDetails({ item }: { item: OrderItem }) {
 if(!item.sizingMethod)return <span className="order-legacy-sizing"><LocalizedText text={"Sizing not recorded on this legacy order."} /></span>;
 if(item.sizingMethod==="STANDARD")return <div className="order-saved-sizing"><strong><LocalizedText text={"Standard sizes"} /></strong>{(item.sizeQuantities??[]).map(size=><span key={size.id}>{size.sizeLabelSnapshot}: {size.quantity}</span>)}</div>;
 return <div className="order-saved-sizing"><strong><LocalizedText text={"Custom measurements"} /></strong>{(item.measurements??[]).map(garment=><div className="order-saved-garment" key={garment.id}><strong>{translateCurrent("Garment {number}",{number:garment.garmentNumber})}</strong><span className="order-saved-measurements">{ORDER_MEASUREMENT_FIELDS.flatMap(({key,label})=>{const centimeters=garment[measurementColumns[key]];const value=formatStoredMeasurement(centimeters,garment.measurementUnit);return value===null?[]:[<span key={key}><LocalizedText text={label}/> {value} <LocalizedText text={garment.measurementUnit==="METER"?"m":"cm"}/></span>];})}</span></div>)}</div>;
}

export default function OrdersPage({ createForCustomerRequest = null, onCreateForCustomerRequestHandled, onCreateProduction }: OrdersPageProps) {
 const toast=useToast();
 const { membership }=useAuth();
 const canManageProduction=["OWNER","ADMIN","MANAGER","PRODUCTION_MANAGER"].includes(membership?.role??"");
 const ordersQ=useOrders(), customersQ=useCustomers(), productsQ=useProducts(), create=useCreateOrder(), createCustomer=useCreateCustomer(), update=useUpdateOrderStatus();
 const [search,setSearch]=useState(""), [status,setStatus]=useState(""), [selected,setSelected]=useState<string|null>(null), [creating,setCreating]=useState(false);
 const [selectedCustomerId,setSelectedCustomerId]=useState(""), [createdCustomer,setCreatedCustomer]=useState<Customer|null>(null), [showCustomerForm,setShowCustomerForm]=useState(false);
 const [orderDate,setOrderDate]=useState<CalendarDateInput>(()=>({calendar:"GREGORIAN",...(()=>{const [year,month,day]=addisToday().split("-").map(Number);return {year:year!,month:month!,day:day!};})()}));
 const [dueDate,setDueDate]=useState<CalendarDateInput>("");
 const [orderLines,setOrderLines]=useState<OrderDraftLine[]>([createEmptyOrderLine()]), [orderValidationError,setOrderValidationError]=useState("");
 const [preparingOrder,setPreparingOrder]=useState(false), submissionGuard=useRef(false);
 const orderDialogRef=useRef<HTMLElement|null>(null);
 const {onKeyDown:handleOrderDialogKeyDown}=useAccessibleDialog({open:Boolean(selected),dialogRef:orderDialogRef,onEscape:()=>setSelected(null)});
 const sizeQueries=useQueries({queries:orderLines.map(line=>productSizesQueryOptions(line.productId))});
 const orderQ=useOrder(selected);
 const handledRequestId=useRef<number|null>(null), addCustomerButtonRef=useRef<HTMLButtonElement>(null), customerDialogRef=useRef<HTMLElement>(null);
 useEffect(()=>{if(!createForCustomerRequest||handledRequestId.current===createForCustomerRequest.requestId)return;handledRequestId.current=createForCustomerRequest.requestId;setSelectedCustomerId(createForCustomerRequest.customerId??"");setOrderLines([createEmptyOrderLine()]);setOrderValidationError("");setCreating(true);onCreateForCustomerRequestHandled?.();},[createForCustomerRequest,onCreateForCustomerRequestHandled]);
 useEffect(()=>{if(!showCustomerForm)return;const trigger=addCustomerButtonRef.current;const dialog=customerDialogRef.current;const first=dialog?.querySelector<HTMLElement>('input:not([disabled]),button:not([disabled]),select:not([disabled]),textarea:not([disabled])');(first??dialog)?.focus();return()=>trigger?.focus();},[showCustomerForm]);
 const list=useMemo(()=> (ordersQ.data??[]).filter(o=>(!status||o.status===status)&&`${o.orderNo} ${o.customer.name}`.toLowerCase().includes(search.toLowerCase())),[ordersQ.data,status,search]);
 const activeCustomers=useMemo(()=>{const customers=(customersQ.data??[]).filter(c=>c.isActive);if(createdCustomer?.isActive&&!customers.some(c=>c.id===createdCustomer.id))customers.push(createdCustomer);return customers;},[customersQ.data,createdCustomer]);
 async function submit(e: React.FormEvent<HTMLFormElement>) {
  e.preventDefault();
  // React's currentTarget is only guaranteed while the submit event is dispatching.
  // Snapshot the form before any size-query awaits so STANDARD sizing keeps the submitted fields.
  const form=e.currentTarget;
  const formData=new FormData(form);
  if(create.isPending||submissionGuard.current)return;
  submissionGuard.current=true;
  setPreparingOrder(true);
  try {
   const activeSizeIds=new Map<string,Set<string>>();
   for(const [index,line] of orderLines.entries()){
    if(line.productId&&line.sizingMethod==="STANDARD"){
     const query=sizeQueries[index];
     if(!query){setOrderValidationError("Unable to load product sizes. Retry before creating this order.");return;}
     const refreshed=await query.refetch();
     if(refreshed.isError){setOrderValidationError("Unable to load product sizes. Retry before creating this order.");return;}
     activeSizeIds.set(line.id,new Set((refreshed.data??[]).map(size=>size.id)));
    }
   }
   const linesForSubmission=applyOrderPriceRole(orderLines,productsQ.data??[],membership?.role);
   const built=buildOrderItems(linesForSubmission,activeSizeIds);
   if(!built.ok){setOrderValidationError(built.error);return;}
   const notes=String(formData.get("notes")??"").trim();
   const input:CreateOrderInput={customerId:selectedCustomerId,orderDate,...(dueDate?{dueDate}:{}),...(notes?{notes}:{}),items:built.items};
   setOrderValidationError("");
   await create.mutateAsync(input);
   setCreating(false);setSelectedCustomerId("");setOrderLines([createEmptyOrderLine()]);toast.success("Order created successfully.");
  } catch(err) { toast.error(err instanceof Error?err.message:"Unable to create order."); }
  finally {submissionGuard.current=false;setPreparingOrder(false);}
 }
 function submitCustomer(input:CreateCustomerInput){if(createCustomer.isPending)return;createCustomer.mutate(input,{onSuccess:(customer)=>{setCreatedCustomer(customer);setSelectedCustomerId(customer.id);setShowCustomerForm(false);toast.success("Customer saved successfully.");},onError:(error)=>toast.error(error instanceof Error?error.message:"Failed to create customer")});}
 function closeCustomerForm(){if(createCustomer.isPending)return;createCustomer.reset();setShowCustomerForm(false);}
 function handleCustomerDialogKeyDown(event:KeyboardEvent<HTMLElement>){if(event.key==="Escape"){event.preventDefault();closeCustomerForm();return;}if(event.key!=="Tab")return;const focusable=customerDialogRef.current?.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])');if(!focusable?.length){event.preventDefault();customerDialogRef.current?.focus();return;}const first=focusable[0],last=focusable[focusable.length-1];if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
 function toggleOrderForm(){if(create.isPending||preparingOrder)return;if(creating){setCreating(false);setSelectedCustomerId("");setOrderLines([createEmptyOrderLine()]);setOrderValidationError("");}else{setOrderLines([createEmptyOrderLine()]);setOrderValidationError("");setCreating(true);}}
 function changeOrderLine(lineId:string,next:OrderDraftLine){setOrderLines(current=>current.map(line=>line.id===lineId?next:line));setOrderValidationError("");}
 function totalOrderQuantity(){return getOrderQuantityPreview(orderLines);}
 async function changeStatus(s:OrderStatus) { if(!selected)return; try { await update.mutateAsync({id:selected,status:s}); toast.success("Order status updated."); } catch(err) { toast.error(err instanceof Error?err.message:"Unable to update status."); } }
 return <div className="orders-page"><header><div><h1><LocalizedText text={"Orders"} /></h1><p><LocalizedText text={"Manage customer orders and production workflow."} /></p></div><button type="button" onClick={toggleOrderForm}>{translateCurrent(creating?"Close":"+ New Order")}</button></header>
 {creating&&<form className="order-form" onSubmit={submit}>
  <h2><LocalizedText text={"Create order"} /></h2>
  <div className="order-fields">
   <div className="order-customer-field">
    <label htmlFor="order-customer-select"><LocalizedText text={"Customer"} /></label>
    <select id="order-customer-select" name="customerId" required value={selectedCustomerId} onChange={e=>setSelectedCustomerId(e.target.value)} disabled={create.isPending||preparingOrder}>
     <option value="" disabled><LocalizedText text={"Select customer"} /></option>
     {activeCustomers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
    <button ref={addCustomerButtonRef} className="order-add-customer" type="button" onClick={()=>{createCustomer.reset();setShowCustomerForm(true);}} disabled={createCustomer.isPending||create.isPending||preparingOrder}>
     <span aria-hidden="true">+</span> <LocalizedText text={"Add customer"} />
    </button>
   </div>
   <CalendarDateField label={translateCurrent("Order date")} value={calendarInputToGregorian(orderDate) || addisToday()} onChange={setOrderDate} required disabled={create.isPending||preparingOrder}/>
   <CalendarDateField label={translateCurrent("Due date")} value={calendarInputToGregorian(dueDate)} onChange={setDueDate} disabled={create.isPending||preparingOrder}/>
  </div>
  {customersQ.isLoading?<p role="status"><LocalizedText text={"Loading customers…"} /></p>:null}
  {customersQ.isError?<div role="alert" className="order-sizing-error"><p><LocalizedText text={"Unable to load customers."} /></p><button type="button" onClick={()=>void customersQ.refetch()} disabled={customersQ.isFetching}><LocalizedText text={"Retry"} /></button></div>:null}
  {productsQ.isLoading?<p role="status"><LocalizedText text={"Loading products…"} /></p>:null}
  {productsQ.isError?<div role="alert" className="order-sizing-error"><p><LocalizedText text={"Unable to load products."} /></p><button type="button" onClick={()=>void productsQ.refetch()} disabled={productsQ.isFetching}><LocalizedText text={"Retry"} /></button></div>:null}
  {!productsQ.isLoading&&!productsQ.isError&&(productsQ.data??[]).filter(product=>product.isActive).length===0?<p className="order-sizing-empty"><LocalizedText text={"No active products are available."} /></p>:null}
  <div className="order-lines-heading"><h3><LocalizedText text={"Products in this order"} /></h3><button type="button" onClick={()=>setOrderLines(current=>[...current,createEmptyOrderLine()])} disabled={create.isPending||preparingOrder||productsQ.isLoading||productsQ.isError||!(productsQ.data??[]).some(product=>product.isActive&&!orderLines.some(line=>line.productId===product.id))}><LocalizedText text={"Add product line"} /></button></div>
  <div className="order-product-lines">
   {orderLines.map((line,index)=>{
    const query=sizeQueries[index];
    const activeProducts=(productsQ.data??[]).filter(product=>product.isActive);
    const unavailableProductIds=new Set(orderLines.filter(other=>other.id!==line.id).map(other=>other.productId).filter(Boolean));
    return <OrderItemSizingEditor key={line.id} line={line} index={index} products={activeProducts} unavailableProductIds={unavailableProductIds} sizes={query?.data??[]} sizesLoading={Boolean(query?.isLoading)} sizesError={Boolean(query?.isError)} onRetrySizes={()=>{void query?.refetch();}} onChange={next=>changeOrderLine(line.id,next)} onRemove={()=>setOrderLines(current=>current.filter(item=>item.id!==line.id))} submitting={create.isPending||preparingOrder}/>;
   })}
  </div>
  <p className="order-total-quantity"><LocalizedText text={"Total order quantity draft preview"} />: <strong>{totalOrderQuantity() ?? "—"}</strong></p>
  <label><LocalizedText text={"Notes"} /><textarea name="notes" disabled={create.isPending||preparingOrder}/></label>
  {orderValidationError?<p className="order-form-validation" role="alert">{translateCurrent(orderValidationError)}</p>:null}
  <button type="submit" disabled={create.isPending||preparingOrder||customersQ.isLoading||customersQ.isError||!activeCustomers.length||productsQ.isLoading||productsQ.isError||!orderLines.length} aria-busy={create.isPending||preparingOrder}>{translateCurrent(create.isPending?"Saving…":preparingOrder?"Checking sizes…":"Create order")}</button>
 </form>}
 {showCustomerForm&&<div className="order-customer-overlay" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)closeCustomerForm();}}><section ref={customerDialogRef} className="order-customer-dialog" role="dialog" aria-modal="true" aria-label={translateCurrent("Add a customer to this order")} aria-describedby="order-customer-dialog-description" tabIndex={-1} onKeyDown={handleCustomerDialogKeyDown}><p id="order-customer-dialog-description" className="order-customer-dialog-description"><LocalizedText text={"Create a customer and continue this order without losing entered details."} /></p><CustomerForm isSubmitting={createCustomer.isPending} onCancel={closeCustomerForm} onSubmit={submitCustomer}/></section></div>}
 <div className="order-tools"><input aria-label={translateCurrent("Search orders")} placeholder={translateCurrent("Search order or customer")} value={search} onChange={e=>setSearch(e.target.value)}/><select aria-label={translateCurrent("Filter status")} value={status} onChange={e=>setStatus(e.target.value)}><option value=""><LocalizedText text={"All statuses"} /></option>{Object.keys(nextStatus).map(s=><option key={s}>{translateCurrent(s.replaceAll("_", " "))}</option>)}</select></div>
 {ordersQ.isLoading?<p><LocalizedText text={"Loading orders…"} /></p>:ordersQ.isError?<p role="alert">{translateCurrent(ordersQ.error.message)}</p>:list.length===0?<p><LocalizedText text={"No orders found."} /></p>:<>
  <div className="orders-table-wrap"><table><thead><tr><th><LocalizedText text={"Order"} /></th><th><LocalizedText text={"Customer"} /></th><th><LocalizedText text={"Order date"} /></th><th><LocalizedText text={"Due date"} /></th><th><LocalizedText text={"Items"} /></th><th><LocalizedText text={"Total"} /></th><th><LocalizedText text={"Status"} /></th><th/></tr></thead><tbody>{list.map(o=><tr key={o.id}><td>{o.orderNo}</td><td>{o.customer.name}</td><td>{formatAppDate(o.orderDate, { dateStyle: "medium" })}</td><td>{o.dueDate?formatAppDate(o.dueDate, { dateStyle: "medium" }):"—"}</td><td>{o.items.length}</td><td>{money(cents(o.totalAmount)/100)}</td><td><span className="order-status">{translateCurrent(o.status.replaceAll("_"," "))}</span></td><td><button onClick={()=>setSelected(o.id)}><LocalizedText text={"Details"} /></button></td></tr>)}</tbody></table></div>
  <div className="orders-mobile-list">
   {list.map(o=><article className="order-mobile-card" key={o.id}>
    <header className="order-mobile-card-heading"><h2>{o.orderNo}</h2><span className="order-status">{translateCurrent(o.status.replaceAll("_"," "))}</span></header>
    <p className="order-mobile-customer">{o.customer.name}</p>
    <dl className="order-mobile-details">
     <div><dt><LocalizedText text="Order date" /></dt><dd>{formatAppDate(o.orderDate, { dateStyle: "medium" })}</dd></div>
     <div><dt><LocalizedText text="Due date" /></dt><dd>{o.dueDate?formatAppDate(o.dueDate, { dateStyle: "medium" }):"—"}</dd></div>
     <div><dt><LocalizedText text="Items" /></dt><dd>{o.items.length}</dd></div>
     <div className="order-mobile-total"><dt><LocalizedText text="Total" /></dt><dd>{money(cents(o.totalAmount)/100)}</dd></div>
    </dl>
    <button className="order-mobile-details-button" type="button" onClick={()=>setSelected(o.id)}><LocalizedText text="Details" /></button>
   </article>)}
  </div>
 </>}
 {selected&&<div className="order-overlay" role="presentation" onClick={e=>{if(e.target===e.currentTarget)setSelected(null)}}><section ref={orderDialogRef} className="order-dialog" role="dialog" aria-modal="true" aria-labelledby="order-title" tabIndex={-1} onKeyDown={handleOrderDialogKeyDown}><button className="order-close" type="button" onClick={()=>setSelected(null)}><LocalizedText text={"Close"} /></button>{orderQ.isLoading?<p><LocalizedText text={"Loading…"} /></p>:orderQ.isError?<p role="alert">{translateCurrent(orderQ.error.message)}</p>:orderQ.data&&<><h2 id="order-title">{orderQ.data.orderNo}</h2><p>{orderQ.data.customer.name} · {translateCurrent(orderQ.data.status.replaceAll("_"," "))}</p><p><LocalizedText text={"Ordered "} />{formatAppDate(orderQ.data.orderDate, { dateStyle: "medium" })} <LocalizedText text={" · Due "} />{orderQ.data.dueDate?formatAppDate(orderQ.data.dueDate, { dateStyle: "medium" }):"—"}</p><table><thead><tr><th><LocalizedText text={"Product"} /></th><th><LocalizedText text={"Qty"} /></th><th><LocalizedText text={"Sizing details"} /></th><th><LocalizedText text={"Unit price"} /></th><th><LocalizedText text={"Line total"} /></th></tr></thead><tbody>{orderQ.data.items.map(i=><tr key={i.id}><td>{i.product.name}{i.description?` — ${i.description}`:""}</td><td>{i.quantity}</td><td><OrderSizingDetails item={i}/></td><td>{money(cents(i.unitPrice)/100)}</td><td>{money(cents(i.lineTotal)/100)}</td></tr>)}</tbody></table><strong><LocalizedText text={"Total "} />{money(cents(orderQ.data.totalAmount)/100)}</strong><OrderProductionProgress order={orderQ.data}/><OrderActualMaterialCost order={orderQ.data}/><OrderEstimatedVsActualMaterialCost order={orderQ.data}/><OrderMaterialCostEstimate orderId={orderQ.data.id}/><OrderMinimumSellingPrice orderId={orderQ.data.id}/><OrderInvoiceSection orderId={orderQ.data.id}/>{orderQ.data.notes&&<p>{orderQ.data.notes}</p>}<label><LocalizedText text={"Update status "} /><select disabled={update.isPending||nextStatus[orderQ.data.status].length===0} value="" onChange={e=>void changeStatus(e.target.value as OrderStatus)}><option value="" disabled><LocalizedText text={"Choose next status"} /></option>{nextStatus[orderQ.data.status].map(s=><option key={s} value={s}>{translateCurrent(s.replaceAll("_"," "))}</option>)}</select></label>{onCreateProduction&&canManageProduction&&(orderQ.data.status==="CONFIRMED"||orderQ.data.status==="IN_PRODUCTION")&&<button className="order-production-action" type="button" onClick={()=>onCreateProduction(orderQ.data!.id)}><LocalizedText text="Create Production Batch" /></button>}</>}</section></div>}
 </div>;
}

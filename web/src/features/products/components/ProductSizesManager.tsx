import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, ChevronDown, ChevronUp, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { LocalizedText, translateCurrent, useLanguage } from "../../../app/providers/LanguageProvider";
import { isPositiveSizeBomQuantity, parseOptionalSizeSortOrder } from "../utils/product-size-management";
import { useBomMaterials, useAddProductSizeRequirement, useApplyProductSizeTemplate, useCreateProductSize, useDeleteProductSize, useProductSizeRequirements, useProductSizeTemplates, useProductSizesForManagement, useRemoveProductSizeRequirement, useUpdateProductSize, useUpdateProductSizeRequirement } from "../hooks/useProducts";
import type { ApplyProductSizeTemplateResult, ProductSize, ProductSizeMaterialRequirement, ProductSizeTemplate } from "../types/product.types";
import ConfirmationDialog from "../../../app/components/ConfirmationDialog";

interface ProductSizesManagerProps {
  productId: string;
  productName: string;
  canManage: boolean;
  onClose: () => void;
}

function errorText(error: unknown, fallback: string): string {
  return translateCurrent(error instanceof Error ? error.message : fallback);
}

function SizeRequirements({ productId, size, canManage, onError, onSuccess }: {
  productId: string;
  size: ProductSize;
  canManage: boolean;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}) {
  const { t } = useLanguage();
  const requirementsQuery = useProductSizeRequirements(productId, size.id);
  const materialsQuery = useBomMaterials();
  const add = useAddProductSizeRequirement();
  const update = useUpdateProductSizeRequirement();
  const remove = useRemoveProductSizeRequirement();
  const [materialId, setMaterialId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [validation, setValidation] = useState("");
  const [requirementToRemove, setRequirementToRemove] = useState<ProductSizeMaterialRequirement | null>(null);
  const materials = (materialsQuery.data ?? []).filter((material) => material.isActive !== false);
  const requirements = requirementsQuery.data ?? [];
  const availableMaterials = materials.filter((material) => !requirements.some((requirement) => requirement.materialId === material.id));
  const selectedMaterial = materials.find((material) => material.id === materialId);
  const pending = add.isPending || update.isPending || remove.isPending;

  async function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidation("");
    if (!materialId) { setValidation("Select a material."); return; }
    if (!isPositiveSizeBomQuantity(quantity)) { setValidation("Enter a quantity greater than zero with up to three decimal places."); return; }
    onError("");
    try {
      await add.mutateAsync({ productId, sizeId: size.id, materialId, quantityPerUnit: quantity.trim() });
      setMaterialId(""); setQuantity(""); onSuccess("Size material requirement added.");
    } catch (cause) { onError(errorText(cause, "Could not add this material requirement.")); }
  }

  async function handleUpdate(requirement: ProductSizeMaterialRequirement) {
    const value = edits[requirement.id] ?? requirement.quantityPerUnit;
    setValidation("");
    if (!isPositiveSizeBomQuantity(value)) { setValidation("Enter a quantity greater than zero with up to three decimal places."); return; }
    onError("");
    try {
      await update.mutateAsync({ productId, sizeId: size.id, requirementId: requirement.id, quantityPerUnit: value.trim() });
      setEdits((current) => { const next = { ...current }; delete next[requirement.id]; return next; });
      onSuccess("Size material requirement updated.");
    } catch (cause) { onError(errorText(cause, "Could not update this requirement.")); }
  }

  async function handleRemove(requirement: ProductSizeMaterialRequirement) {
    setRequirementToRemove(requirement);
  }

  async function confirmRemoveRequirement() {
    if (!requirementToRemove) return;
    onError("");
    try {
      await remove.mutateAsync({ productId, sizeId: size.id, requirementId: requirementToRemove.id });
      onSuccess("Size material requirement removed.");
      setRequirementToRemove(null);
    } catch (cause) { onError(errorText(cause, "Could not remove this requirement.")); }
  }

  return <section className="size-bom-panel" aria-label={t("Material requirements for {size}", { size: size.label })}>
    <h4><LocalizedText text={"Size-specific material requirements"} /> <small><LocalizedText text={"Quantities are per finished garment."} /></small></h4>
    {requirementsQuery.isLoading ? <p role="status"><LocalizedText text={"Loading material requirements…"} /></p>
      : requirementsQuery.isError ? <div className="product-error" role="alert">{errorText(requirementsQuery.error, "Could not load material requirements.")}<button type="button" className="product-secondary-button" onClick={() => void requirementsQuery.refetch()}><LocalizedText text={"Retry"} /></button></div>
        : requirements.length === 0 ? <p className="size-empty"><LocalizedText text={"No size-specific material requirements configured."} /></p>
          : <div className="size-requirement-list">{requirements.map((requirement) => {
            const value = edits[requirement.id] ?? requirement.quantityPerUnit;
            const changed = value !== requirement.quantityPerUnit;
            return <div className="size-requirement-row" key={requirement.id}>
              <div className="size-material-name"><strong>{requirement.material.name}</strong><small>{requirement.material.sku || requirement.material.unit.name}</small></div>
              <label className="size-quantity-field"><span className="sr-only"><LocalizedText text={"Quantity per finished garment for"} /> {requirement.material.name}</span><input inputMode="decimal" value={value} onChange={(event) => setEdits((current) => ({ ...current, [requirement.id]: event.target.value }))} disabled={!canManage || pending} /><span>{requirement.material.unit.code || requirement.material.unit.name}</span></label>
              {canManage && <div className="size-row-actions"><button type="button" className="product-secondary-button" disabled={!changed || pending} onClick={() => void handleUpdate(requirement)}><LocalizedText text={"Save"} /></button><button type="button" className="size-delete-button" disabled={pending} onClick={() => void handleRemove(requirement)}><Trash2 size={14} /><LocalizedText text={"Remove"} /></button></div>}
            </div>;
          })}</div>}
    {validation && <p className="product-error" role="alert">{translateCurrent(validation)}</p>}
    {materialsQuery.isError && <p className="product-error" role="alert"><LocalizedText text={"Could not load materials: "} />{errorText(materialsQuery.error, "Could not load materials.")}</p>}
    {canManage && <form className="size-requirement-add" onSubmit={(event) => void handleAdd(event)}>
      <label><LocalizedText text={"Material"} /><select value={materialId} onChange={(event) => setMaterialId(event.target.value)} disabled={materialsQuery.isLoading || pending || availableMaterials.length === 0} required><option value="">{translateCurrent(materialsQuery.isLoading ? "Loading materials…" : "Select material")}</option>{availableMaterials.map((material) => <option key={material.id} value={material.id}>{material.name} · {material.unit.code || material.unit.name}</option>)}</select></label>
      <label><LocalizedText text={"Quantity per finished garment"} /><span className="size-unit-hint">{selectedMaterial?.unit.code || selectedMaterial?.unit.name || translateCurrent("Material base unit")}</span><input inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} placeholder={translateCurrent("e.g. 1.250")} disabled={pending || availableMaterials.length === 0} required /><small><LocalizedText text={"Positive quantity; up to three decimal places."} /></small></label>
      <button type="submit" className="primary-button" disabled={pending || materialsQuery.isLoading || availableMaterials.length === 0}><Plus size={15} />{translateCurrent(add.isPending ? "Adding…" : "Add requirement")}</button>
      {!materialsQuery.isLoading && availableMaterials.length === 0 && <small className="size-no-materials"><LocalizedText text={"No additional active materials are available for this size."} /></small>}
    </form>}
    <ConfirmationDialog
      open={Boolean(requirementToRemove)}
      variant="danger"
      title={t("Remove material requirement?")}
      description={t("Remove {name} from this size's material requirements?", { name: requirementToRemove?.material.name ?? "" })}
      confirmLabel={t("Remove")}
      onCancel={() => setRequirementToRemove(null)}
      onConfirm={confirmRemoveRequirement}
    />
  </section>;
}

export default function ProductSizesManager({ productId, productName, canManage, onClose }: ProductSizesManagerProps) {
  const { t } = useLanguage();
  const dialogRef = useRef<HTMLElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const sizesQuery = useProductSizesForManagement(productId);
  const templatesQuery = useProductSizeTemplates();
  const create = useCreateProductSize();
  const update = useUpdateProductSize();
  const remove = useDeleteProductSize();
  const apply = useApplyProductSizeTemplate();
  const [label, setLabel] = useState("");
  const [sortOrder, setSortOrder] = useState("");
  const [edits, setEdits] = useState<Record<string, { label: string; sortOrder: string }>>({});
  const [templateId, setTemplateId] = useState("");
  const [selectedEntries, setSelectedEntries] = useState<string[]>([]);
  const [openSizeId, setOpenSizeId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [validation, setValidation] = useState("");
  const [feedback, setFeedback] = useState("");
  const [sizeToDelete, setSizeToDelete] = useState<ProductSize | null>(null);
  const [templateResult, setTemplateResult] = useState<ApplyProductSizeTemplateResult | null>(null);
  const pending = create.isPending || update.isPending || remove.isPending || apply.isPending;
  const sizes = sizesQuery.data ?? [];
  const templates = templatesQuery.data ?? [];
  const selectedTemplate = templates.find((template) => template.id === templateId);

  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')?.focus();
    return () => returnFocusRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") { if (!pending) onClose(); return; }
      if (event.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;
      const items = Array.from(root.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      if (items.length === 0) { event.preventDefault(); root.focus(); return; }
      const first = items[0]; const last = items[items.length - 1];
      if (!root.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, pending]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setValidation(""); setError(""); setFeedback("");
    const parsedSort = parseOptionalSizeSortOrder(sortOrder);
    if (!label.trim()) { setValidation("Size label is required."); return; }
    if (parsedSort === null) { setValidation("Sort order must be a non-negative whole number."); return; }
    try {
      await create.mutateAsync({ productId, label: label.trim(), ...(parsedSort !== undefined ? { sortOrder: parsedSort } : {}) });
      setLabel(""); setSortOrder(""); setFeedback("Product size added.");
    } catch (cause) { setError(errorText(cause, "Could not add this product size.")); }
  }

  async function handleSaveSize(size: ProductSize) {
    const edit = edits[size.id] ?? { label: size.label, sortOrder: String(size.sortOrder) };
    const parsedSort = parseOptionalSizeSortOrder(edit.sortOrder);
    setValidation(""); setError(""); setFeedback("");
    if (!edit.label.trim()) { setValidation("Size label is required."); return; }
    if (parsedSort === undefined || parsedSort === null) { setValidation("Sort order must be a non-negative whole number."); return; }
    const changes: { label?: string; sortOrder?: number } = {};
    if (edit.label.trim() !== size.label) changes.label = edit.label.trim();
    if (parsedSort !== size.sortOrder) changes.sortOrder = parsedSort;
    if (Object.keys(changes).length === 0) return;
    try {
      await update.mutateAsync({ productId, sizeId: size.id, changes });
      setEdits((current) => { const next = { ...current }; delete next[size.id]; return next; });
      setFeedback("Product size updated.");
    } catch (cause) { setError(errorText(cause, "Could not update this product size.")); }
  }

  async function handleToggleActive(size: ProductSize) {
    setError(""); setFeedback("");
    try {
      await update.mutateAsync({ productId, sizeId: size.id, changes: { isActive: !size.isActive } });
      setFeedback(size.isActive ? "Product size deactivated." : "Product size activated.");
    } catch (cause) { setError(errorText(cause, "Could not update this product size.")); }
  }

  async function handleDelete(size: ProductSize) {
    if (size._count?.orderItemSizes) return;
    setSizeToDelete(size);
  }

  async function confirmDeleteSize() {
    if (!sizeToDelete) return;
    setError(""); setFeedback("");
    try { await remove.mutateAsync({ productId, sizeId: sizeToDelete.id }); setFeedback("Product size deleted."); setSizeToDelete(null); }
    catch (cause) { setError(errorText(cause, "Could not delete this product size.")); }
  }

  async function handleApplyTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setValidation(""); setError(""); setFeedback(""); setTemplateResult(null);
    if (!selectedTemplate) { setValidation("Select a size template."); return; }
    if (selectedEntries.length === 0) { setValidation("Select at least one template size."); return; }
    try {
      const result = await apply.mutateAsync({ productId, templateId: selectedTemplate.id, entryIds: selectedEntries });
      setTemplateResult(result as ApplyProductSizeTemplateResult);
      setSelectedEntries([]);
      setFeedback("Template application completed. Review the created and skipped sizes below.");
    } catch (cause) { setError(errorText(cause, "Could not apply this size template.")); }
  }

  return <div className="bom-overlay size-manager-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !pending) onClose(); }}>
    <section className="bom-dialog size-manager-dialog" role="dialog" aria-modal="true" aria-labelledby="size-manager-title" aria-describedby="size-manager-description" tabIndex={-1} ref={dialogRef}>
      <header className="bom-heading"><div><div className="products-eyebrow"><LocalizedText text={"PRODUCT SETUP"} /></div><h2 id="size-manager-title"><LocalizedText text={"Product sizes"} /></h2><p id="size-manager-description">{productName} · <LocalizedText text={"Sizes are product-specific. Template entries are copied; material requirements are configured separately."} /></p></div><button type="button" className="product-secondary-button" onClick={onClose} aria-label={t("Close product size management")}><X size={16} /><LocalizedText text={"Close"} /></button></header>
      {feedback && <p className="product-success" role="status">{translateCurrent(feedback)}</p>}
      {error && <p className="product-error" role="alert">{error}</p>}
      {validation && <p className="product-error" role="alert">{translateCurrent(validation)}</p>}

      <section className="size-manager-section" aria-labelledby="configured-sizes-title">
        <div className="size-section-heading"><div><h3 id="configured-sizes-title"><LocalizedText text={"Configured sizes"} /></h3><p><LocalizedText text={"Active and inactive sizes are listed. Used sizes cannot be renamed or deleted."} /></p></div><button type="button" className="product-refresh" onClick={() => void sizesQuery.refetch()} disabled={sizesQuery.isFetching} aria-label={t("Refresh product sizes")}><RefreshCw size={15} /><span><LocalizedText text={sizesQuery.isFetching ? "Refreshing" : "Refresh"} /></span></button></div>
        {sizesQuery.isLoading ? <p role="status"><LocalizedText text={"Loading product sizes…"} /></p>
          : sizesQuery.isError ? <div className="product-error" role="alert">{errorText(sizesQuery.error, "Could not load product sizes.")}<button type="button" className="product-secondary-button" onClick={() => void sizesQuery.refetch()}><LocalizedText text={"Retry"} /></button></div>
            : sizes.length === 0 ? <div className="size-empty"><strong><LocalizedText text={"No sizes configured"} /></strong><span><LocalizedText text={"Add a custom size or copy selected sizes from a template."} /></span></div>
              : <div className="size-list">{sizes.map((size) => {
                const edit = edits[size.id] ?? { label: size.label, sortOrder: String(size.sortOrder) };
                const changed = edit.label !== size.label || edit.sortOrder !== String(size.sortOrder);
                const used = (size._count?.orderItemSizes ?? 0) > 0;
                const expanded = openSizeId === size.id;
                return <article className={`size-card ${size.isActive ? "" : "is-inactive"}`} key={size.id}>
                  <div className="size-card-main">
                    <div className="size-card-label"><span className={`product-status ${size.isActive ? "active" : "inactive"}`}><span />{translateCurrent(size.isActive ? "Active" : "Inactive")}</span><strong>{size.label}</strong>{used && <small>{t("Used in {count} order(s)", { count: size._count?.orderItemSizes ?? 0 })}</small>}</div>
                    {canManage && <div className="size-edit-fields"><label><LocalizedText text={"Size label"} /><input value={edit.label} maxLength={80} onChange={(event) => setEdits((current) => ({ ...current, [size.id]: { ...edit, label: event.target.value } }))} disabled={pending || used} /></label><label><LocalizedText text={"Display order"} /><input inputMode="numeric" value={edit.sortOrder} onChange={(event) => setEdits((current) => ({ ...current, [size.id]: { ...edit, sortOrder: event.target.value } }))} disabled={pending} /></label><div className="size-row-actions"><button type="button" className="product-secondary-button" disabled={!changed || pending} onClick={() => void handleSaveSize(size)}><LocalizedText text={"Save"} /></button><button type="button" className="product-secondary-button" disabled={pending} onClick={() => void handleToggleActive(size)}><LocalizedText text={size.isActive ? "Deactivate" : "Activate"} /></button><button type="button" className="size-delete-button" disabled={pending || used} title={used ? t("Used sizes cannot be deleted") : undefined} onClick={() => void handleDelete(size)}><Trash2 size={14} /><LocalizedText text={"Delete"} /></button></div></div>}
                    <button type="button" className="size-bom-toggle" aria-expanded={expanded} onClick={() => setOpenSizeId(expanded ? null : size.id)}>{expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}<LocalizedText text={"Size material requirements"} /></button>
                  </div>
                  {expanded && <SizeRequirements productId={productId} size={size} canManage={canManage} onError={setError} onSuccess={(message) => { setError(""); setFeedback(message); }} />}
                </article>;
              })}</div>}
      </section>

      {canManage && <>
        <form className="size-add-form" onSubmit={(event) => void handleCreate(event)}>
          <h3><LocalizedText text={"Add a custom size"} /></h3>
          <label><LocalizedText text={"Size label"} /><input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder={t("e.g. Petite or 42")}/></label>
          <label><LocalizedText text={"Display order (optional)"} /><input inputMode="numeric" value={sortOrder} onChange={(event) => setSortOrder(event.target.value)} placeholder={t("Automatically assigned if blank")}/></label>
          <button type="submit" className="primary-button" disabled={pending}><Plus size={15} />{translateCurrent(create.isPending ? "Adding…" : "Add size")}</button>
        </form>

        <form className="size-template-form" onSubmit={(event) => void handleApplyTemplate(event)}>
          <h3><LocalizedText text={"Apply a size template"} /></h3>
          {templatesQuery.isLoading ? <p role="status"><LocalizedText text={"Loading size templates…"} /></p>
            : templatesQuery.isError ? <p className="product-error" role="alert">{errorText(templatesQuery.error, "Could not load size templates.")}<button type="button" className="product-secondary-button" onClick={() => void templatesQuery.refetch()}><LocalizedText text={"Retry"} /></button></p>
              : templates.length === 0 ? <p className="size-empty"><LocalizedText text={"No size templates are available."} /></p>
                : <>
                  <label className="size-template-select"><LocalizedText text={"Template"} /><select value={templateId} onChange={(event) => { setTemplateId(event.target.value); setSelectedEntries([]); setTemplateResult(null); }}><option value="">{translateCurrent("Select a size template")}</option>{templates.map((template) => <option key={template.id} value={template.id}>{templateName(template)}</option>)}</select></label>
                  {selectedTemplate && <fieldset className="size-template-entries"><legend><LocalizedText text={"Choose template sizes to copy"} /></legend>{selectedTemplate.entries.map((entry) => <label key={entry.id}><input type="checkbox" checked={selectedEntries.includes(entry.id)} onChange={(event) => setSelectedEntries((current) => event.target.checked ? [...current, entry.id] : current.filter((id) => id !== entry.id))} disabled={pending} /><span>{entry.label}</span></label>)}</fieldset>}
                  <p className="size-template-note"><LocalizedText text={"Applying a template copies only selected labels. Existing matching sizes, including inactive sizes, are skipped and are not reactivated."} /></p>
                  <button type="submit" className="primary-button" disabled={pending || !selectedTemplate || selectedEntries.length === 0}><Check size={15} />{translateCurrent(apply.isPending ? "Applying…" : "Apply selected sizes")}</button>
                </>}
        </form>
        {templateResult && <section className="size-template-results" aria-live="polite"><h3><LocalizedText text={"Template application results"} /></h3><p><strong>{templateResult.created.length}</strong> <LocalizedText text={"created"} /> · <strong>{templateResult.skipped.length}</strong> <LocalizedText text={"skipped"} /></p>{templateResult.created.length > 0 && <p><LocalizedText text={"Created sizes:"} /> {templateResult.created.map((size) => size.label).join(", ")}</p>}{templateResult.skipped.length > 0 && <ul>{templateResult.skipped.map((entry) => <li key={entry.templateEntryId}><strong>{entry.label}</strong> — {translateCurrent(entry.reason === "inactive_size" ? "Matching inactive size exists; it was left inactive." : "Matching size already exists.")}</li>)}</ul>}</section>}
      </>}
      {!canManage && <p className="size-readonly-note"><LocalizedText text={"You can view sizes and their material requirements. Contact an owner or administrator to make changes."} /></p>}
      <ConfirmationDialog
        open={Boolean(sizeToDelete)}
        variant="danger"
        title={t("Delete product size?")}
        description={t("Delete size {size}? This cannot be undone.", { size: sizeToDelete?.label ?? "" })}
        confirmLabel={t("Delete")}
        onCancel={() => setSizeToDelete(null)}
        onConfirm={confirmDeleteSize}
      />
    </section>
  </div>;
}

function templateName(template: ProductSizeTemplate): string {
  const known: Record<string, string> = {
    "ADULT_ALPHA": "Adult Alpha",
    "TROUSER_WAIST": "Trouser Waist",
    "CHILDRENS_AGE": "Children's Age",
    "SHOE_SIZE": "Shoe Size",
  };
  return translateCurrent(known[template.code] ?? template.name);
}

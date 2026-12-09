import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildOrderItems,
  applyOrderPriceRole,
  canOverrideUnitPrice,
  createEmptyGarment,
  createEmptyOrderLine,
  formatStoredMeasurement,
  getOrderLineQuantity,
  getOrderLineQuantityPreview,
  getOrderQuantityPreview,
  isValidMeasurement,
  resetOrderLineForProduct,
  type OrderDraftLine,
} from "../src/features/orders/utils/order-sizing.js";

function line(overrides: Partial<OrderDraftLine> = {}): OrderDraftLine {
  return { ...createEmptyOrderLine(), ...overrides };
}

test("builds multiple product lines with independent standard and custom sizing payloads", () => {
  const standard = line({
    productId: "product-standard",
    sizeQuantities: { sizeS: "2", sizeM: "3" },
    unitPrice: "125.50",
  });
  const garment = createEmptyGarment();
  garment.measurementUnit = "METER";
  garment.measurements.chest = "0.95";
  garment.measurements.sleeveLength = "0.62";
  const custom = line({
    productId: "product-custom",
    sizingMethod: "CUSTOM",
    garments: [garment],
    description: "Made to measure",
  });

  const result = buildOrderItems([standard, custom], new Map([
    [standard.id, new Set(["sizeS", "sizeM"])],
  ]));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.totalQuantity, 6);
  assert.deepEqual(result.items[0], {
    productId: "product-standard",
    sizingMethod: "STANDARD",
    sizes: [
      { productSizeId: "sizeS", quantity: 2 },
      { productSizeId: "sizeM", quantity: 3 },
    ],
    unitPrice: "125.50",
  });
  assert.deepEqual(result.items[1], {
    productId: "product-custom",
    sizingMethod: "CUSTOM",
    garments: [{
      measurementUnit: "METER",
      measurements: { chest: "0.95", sleeveLength: "0.62" },
    }],
    description: "Made to measure",
  });
  assert.equal("quantity" in result.items[0]!, false);
  assert.equal("quantity" in result.items[1]!, false);
});

test("standard size quantity and custom garment count are derived for display", () => {
  const standard = line({ productId: "p1", sizeQuantities: { a: "4", b: "6" } });
  const first = createEmptyGarment(); first.measurements.chest = "90";
  const second = createEmptyGarment(); second.measurements.waist = "70";
  const custom = line({ productId: "p2", sizingMethod: "CUSTOM", garments: [first, second] });
  assert.equal(getOrderLineQuantity(standard), 10);
  assert.equal(getOrderLineQuantity(custom), 2);
});

test("changing product clears standard and custom sizing drafts but preserves sizing method", () => {
  const garment = createEmptyGarment();
  garment.measurements.chest = "96";
  const previous = line({
    productId: "old-product",
    sizingMethod: "CUSTOM",
    sizeQuantities: { oldSize: "4" },
    garments: [garment],
  });
  const changed = resetOrderLineForProduct(previous, { id: "new-product", basePrice: "125.00" });

  assert.equal(changed.productId, "new-product");
  assert.equal(changed.sizingMethod, "CUSTOM");
  assert.deepEqual(changed.sizeQuantities, {});
  assert.equal(changed.garments.length, 1);
  assert.equal(Object.values(changed.garments[0]!.measurements).every((value) => value === ""), true);
  assert.equal(changed.unitPrice, "125.00");
});

test("MANAGER uses the default product price while override-capable roles retain their entered price", () => {
  const draft = line({ productId: "p1", unitPrice: "99.50" });
  const products = [{ id: "p1", basePrice: "125.00" }];
  assert.equal(canOverrideUnitPrice("MANAGER"), false);
  assert.equal(canOverrideUnitPrice("OWNER"), true);
  assert.equal(canOverrideUnitPrice("ADMIN"), true);
  assert.equal(canOverrideUnitPrice("ACCOUNTANT"), true);
  assert.equal(applyOrderPriceRole([draft], products, "MANAGER")[0]?.unitPrice, "125.00");
  assert.equal(applyOrderPriceRole([draft], products, "OWNER")[0]?.unitPrice, "99.50");
});

test("incomplete custom garments and invalid standard quantities have no valid quantity preview", () => {
  const blankCustom = line({ productId: "p1", sizingMethod: "CUSTOM", garments: [createEmptyGarment()] });
  const customPreview = getOrderLineQuantityPreview(blankCustom);
  assert.equal(customPreview.quantity, null);
  assert.match(customPreview.error ?? "", /needs at least one measurement/);
  assert.equal(getOrderQuantityPreview([blankCustom]), null);

  const invalidStandard = line({ productId: "p2", sizeQuantities: { sizeM: "1.5" } });
  const standardPreview = getOrderLineQuantityPreview(invalidStandard);
  assert.equal(standardPreview.quantity, null);
  assert.match(standardPreview.error ?? "", /positive whole-number/);
  assert.equal(getOrderQuantityPreview([invalidStandard]), null);
});

test("requires selected products, unique product lines, and an active size selection", () => {
  assert.deepEqual(buildOrderItems([], new Map()), { ok: false, error: "Add at least one product line." });
  assert.equal(buildOrderItems([line()], new Map()).ok, false);
  assert.equal(buildOrderItems([line({ productId: "same" }), line({ productId: "same" })], new Map()).ok, false);

  const standard = line({ productId: "p1", sizeQuantities: { inactive: "2" } });
  const result = buildOrderItems([standard], new Map([[standard.id, new Set(["active"])]]));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /no longer active/);

  assert.equal(buildOrderItems([line({ productId: "p1" })], new Map([["unused", new Set()]] )).ok, false);
});

test("custom garments require measurements and validate decimals and unit limits", () => {
  const garment = createEmptyGarment();
  const custom = line({ productId: "p1", sizingMethod: "CUSTOM", garments: [garment] });
  assert.equal(buildOrderItems([custom], new Map()).ok, false);

  assert.equal(isValidMeasurement("0.01", "METER"), true);
  assert.equal(isValidMeasurement("3.00", "METER"), true);
  assert.equal(isValidMeasurement("3.01", "METER"), false);
  assert.equal(isValidMeasurement("300.00", "CENTIMETER"), true);
  assert.equal(isValidMeasurement("300.01", "CENTIMETER"), false);
  assert.equal(isValidMeasurement("1.001", "CENTIMETER"), false);
  assert.equal(isValidMeasurement("0", "CENTIMETER"), false);
  assert.equal(isValidMeasurement("-1", "CENTIMETER"), false);

  garment.measurements.chest = "1.001";
  assert.equal(buildOrderItems([custom], new Map()).ok, false);
});

test("removing lines or garments removes them from the outgoing payload", () => {
  const removedLine = line({ productId: "removed" });
  const keptLine = line({ productId: "kept", sizeQuantities: { sizeS: "1" } });
  const active = new Map([[keptLine.id, new Set(["sizeS"])]]);
  const afterLineRemoval = buildOrderItems([keptLine], active);
  assert.equal(afterLineRemoval.ok, true);
  if (afterLineRemoval.ok) assert.deepEqual(afterLineRemoval.items.map((item) => item.productId), ["kept"]);

  const first = createEmptyGarment();
  first.measurements.chest = "90";
  const second = createEmptyGarment();
  second.measurements.waist = "70";
  const custom = line({ productId: "custom", sizingMethod: "CUSTOM", garments: [first, second] });
  const afterGarmentRemoval = buildOrderItems([{ ...custom, garments: [second] }], new Map());
  assert.equal(afterGarmentRemoval.ok, true);
  if (afterGarmentRemoval.ok && afterGarmentRemoval.items[0]?.sizingMethod === "CUSTOM") {
    assert.equal(afterGarmentRemoval.items[0].garments.length, 1);
    assert.deepEqual(afterGarmentRemoval.items[0].garments[0]?.measurements, { waist: "70" });
  }
  assert.notEqual(removedLine.id, keptLine.id);
});

test("normalized centimeter details are formatted in the saved display unit without Number conversion", () => {
  assert.equal(formatStoredMeasurement("95", "METER"), "0.95");
  assert.equal(formatStoredMeasurement("72.5", "METER"), "0.725");
  assert.equal(formatStoredMeasurement("72.50", "CENTIMETER"), "72.5");
  assert.equal(formatStoredMeasurement(null, "METER"), null);
});

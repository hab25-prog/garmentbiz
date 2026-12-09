import type {
  OrderMaterialEstimateComponentSnapshot,
  OrderMaterialEstimateMissingSizeBomSnapshot,
  OrderMaterialEstimateMaterialSnapshot,
} from "../types/orders.types";

/** Formats a decimal string for display without converting it to a JS number. */
export function formatEstimateDecimal(value: string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const match = /^(-?)(\d+)(\.\d+)?$/.exec(value);
  if (!match) return "—";
  const [, sign, integer, fraction = ""] = match;
  const groupedInteger = integer!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${groupedInteger}${fraction}`;
}

export function formatEstimateEtb(value: string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return "—";
  const [, sign, rawInteger, rawFraction = ""] = match;
  let integer = rawInteger!;
  const cents = rawFraction.padEnd(2, "0").slice(0, 2).split("");
  const nextDigit = (digit: string) => "0123456789"["0123456789".indexOf(digit) + 1]!;

  // Round extra decimal places using string digits only; monetary values never
  // pass through JavaScript Number, even when the integer part is very large.
  if (rawFraction.length > 2 && rawFraction[2]! >= "5") {
    if (cents[1] !== "9") cents[1] = nextDigit(cents[1]!);
    else {
      cents[1] = "0";
      if (cents[0] !== "9") cents[0] = nextDigit(cents[0]!);
      else {
        cents[0] = "0";
        const digits = integer.split("");
        let index = digits.length - 1;
        while (index >= 0 && digits[index] === "9") {
          digits[index] = "0";
          index -= 1;
        }
        if (index >= 0) digits[index] = nextDigit(digits[index]!);
        else digits.unshift("1");
        integer = digits.join("");
      }
    }
  }

  const groupedInteger = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const isZero = /^0+$/.test(integer) && cents[0] === "0" && cents[1] === "0";
  return `ETB ${!isZero && sign === "-" ? "-" : ""}${groupedInteger}.${cents.join("")}`;
}

/** Exact positivity check for non-negative inventory quantity snapshots. */
export function isPositiveEstimateDecimal(value: string): boolean {
  const match = /^\+?(\d+)(\.\d+)?$/.exec(value);
  if (!match) return false;
  const integer = match[1]!.replace(/^0+/, "");
  const fraction = (match[2] ?? "").slice(1).replace(/0+$/, "");
  return integer.length > 0 || fraction.length > 0;
}
export function getEstimateComponentDisplay(component: OrderMaterialEstimateComponentSnapshot, material: OrderMaterialEstimateMaterialSnapshot | undefined) {
  return {
    basis: component.basis,
    materialName: material?.materialNameSnapshot ?? null,
    unitCode: material?.baseUnitCodeSnapshot ?? "",
    unitName: material ? `${material.baseUnitNameSnapshot} (${material.baseUnitCodeSnapshot})` : "",
    sizeLabel: component.sizeLabelSnapshot,
    garmentQuantity: component.garmentQuantity,
    quantityPerGarment: component.quantityPerGarment,
    requiredQuantity: component.requiredQuantity,
  };
}

export function getEstimateMissingSizeLabel(snapshot: OrderMaterialEstimateMissingSizeBomSnapshot): string {
  return snapshot.sizeLabelSnapshot;
}

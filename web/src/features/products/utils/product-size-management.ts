const quantityPattern = /^\d+(?:\.\d{1,3})?$/;

/** Validate a positive decimal string without converting it to a JS number. */
export function isPositiveSizeBomQuantity(value: string): boolean {
  const normalized = value.trim();
  return quantityPattern.test(normalized) && /[1-9]/.test(normalized);
}

export function parseOptionalSizeSortOrder(value: string): number | undefined | null {
  if (!value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 2_147_483_647 ? parsed : null;
}

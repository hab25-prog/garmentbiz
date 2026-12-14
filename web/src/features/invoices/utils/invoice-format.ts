const decimalSeparator = new Intl.NumberFormat("en-ET").formatToParts(1.5).find((part) => part.type === "decimal")?.value ?? ".";

export function formatInvoiceEtb(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return `ETB ${value}`;
  const [, sign, whole, fraction = ""] = match;
  const grouped = new Intl.NumberFormat("en-ET", { maximumFractionDigits: 0 }).format(BigInt(whole));
  return `ETB ${sign}${grouped}${decimalSeparator}${fraction.padEnd(2, "0").slice(0, 2)}`;
}

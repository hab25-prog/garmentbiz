import { isIP } from "node:net";

// Keep trusted proxy ranges narrow enough that ordinary client networks cannot
// be trusted accidentally. Configure the actual proxy addresses for the host.
const MIN_TRUSTED_PREFIX: Record<4 | 6, number> = { 4: 16, 6: 48 };
export const MAX_TRUSTED_PROXY_HOPS = 10;

export type TrustedProxySetting = string[] | number | false;

export function parseTrustedProxyIps(value: string | undefined, required = false): string[] | false {
  const entries = value?.split(",").map((entry) => entry.trim()).filter(Boolean) ?? [];
  if (entries.length === 0) {
    if (required) throw new Error("TRUSTED_PROXY_IPS must be configured in production");
    return false;
  }

  for (const entry of entries) {
    const [address, prefix, extra] = entry.split("/");
    const version = isIP(address ?? "");
    if (version !== 4 && version !== 6) {
      throw new Error("TRUSTED_PROXY_IPS must contain explicit IP addresses or narrow CIDR ranges");
    }
    const maxPrefix = version === 4 ? 32 : 128;
    if (extra !== undefined) {
      throw new Error("TRUSTED_PROXY_IPS must contain explicit IP addresses or narrow CIDR ranges");
    }
    if (prefix !== undefined) {
      if (!/^\d+$/.test(prefix)) {
        throw new Error("TRUSTED_PROXY_IPS must contain explicit IP addresses or narrow CIDR ranges");
      }
      const length = Number(prefix);
      if (length > maxPrefix || length < MIN_TRUSTED_PREFIX[version]) {
        throw new Error("TRUSTED_PROXY_IPS CIDR ranges are too broad");
      }
    }
  }
  return entries;
}

export function parseTrustedProxyHops(value: string | undefined): number | undefined {
  const normalized = value?.trim();
  if (!normalized) return undefined;
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`TRUSTED_PROXY_HOPS must be a whole number between 1 and ${MAX_TRUSTED_PROXY_HOPS}`);
  }
  const hops = Number(normalized);
  if (!Number.isSafeInteger(hops) || hops < 1 || hops > MAX_TRUSTED_PROXY_HOPS) {
    throw new Error(`TRUSTED_PROXY_HOPS must be a whole number between 1 and ${MAX_TRUSTED_PROXY_HOPS}`);
  }
  return hops;
}

/** Resolve exactly one trust mode; production must configure an explicit boundary. */
export function resolveTrustedProxySetting(
  trustedProxyIps: string | undefined,
  trustedProxyHops: string | undefined,
  required = false,
): TrustedProxySetting {
  const ipsConfigured = Boolean(trustedProxyIps?.split(",").some((entry) => entry.trim()));
  const hopsConfigured = Boolean(trustedProxyHops?.trim());
  if (ipsConfigured && hopsConfigured) {
    throw new Error("Configure only one of TRUSTED_PROXY_IPS or TRUSTED_PROXY_HOPS");
  }
  if (hopsConfigured) return parseTrustedProxyHops(trustedProxyHops)!;
  if (ipsConfigured) return parseTrustedProxyIps(trustedProxyIps);
  if (required) {
    throw new Error("TRUSTED_PROXY_IPS or TRUSTED_PROXY_HOPS must be configured in production");
  }
  return false;
}

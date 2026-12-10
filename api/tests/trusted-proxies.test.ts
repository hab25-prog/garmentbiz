import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_TRUSTED_PROXY_HOPS,
  parseTrustedProxyHops,
  parseTrustedProxyIps,
  resolveTrustedProxySetting,
} from "../src/config/trusted-proxies.js";

test("proxy trust is disabled in development when no configuration is present", () => {
  assert.equal(resolveTrustedProxySetting(undefined, undefined), false);
  assert.equal(parseTrustedProxyIps(undefined), false);
  assert.throws(() => resolveTrustedProxySetting(undefined, undefined, true), /must be configured in production/);
});

test("explicit trusted proxy addresses and narrow CIDRs remain supported", () => {
  const ips = ["192.0.2.10", "198.51.100.0/24", "2001:db8::/48"];
  assert.deepEqual(parseTrustedProxyIps(ips.join(", ")), ips);
  assert.deepEqual(resolveTrustedProxySetting(ips.join(","), undefined, true), ips);
});

test("numeric trusted proxy hops are accepted, including the Render one-hop setting", () => {
  assert.equal(parseTrustedProxyHops("1"), 1);
  assert.equal(resolveTrustedProxySetting(undefined, "1", true), 1);
  assert.equal(parseTrustedProxyHops(String(MAX_TRUSTED_PROXY_HOPS)), MAX_TRUSTED_PROXY_HOPS);
});

test("invalid, negative, fractional, zero, and excessive hop counts fail closed", () => {
  for (const value of ["not-a-number", "-1", "1.5", "1e0", "0", String(MAX_TRUSTED_PROXY_HOPS + 1), "999999999999999999999999"]) {
    assert.throws(() => parseTrustedProxyHops(value), /TRUSTED_PROXY_HOPS/);
    assert.throws(() => resolveTrustedProxySetting(undefined, value, true), /TRUSTED_PROXY_HOPS/);
  }
});

test("production accepts either trust mode but rejects missing or ambiguous configuration", () => {
  assert.equal(resolveTrustedProxySetting(undefined, "1", true), 1);
  assert.deepEqual(resolveTrustedProxySetting("192.0.2.10", undefined, true), ["192.0.2.10"]);
  assert.throws(() => resolveTrustedProxySetting(undefined, undefined, true), /TRUSTED_PROXY_IPS or TRUSTED_PROXY_HOPS/);
  assert.throws(() => resolveTrustedProxySetting("192.0.2.10", "1", true), /Configure only one/);
});

test("trusted proxy parser rejects broad CIDRs and malformed IP entries", () => {
  for (const value of ["0.0.0.0/0", "10.0.0.0/8", "::/0", "2001:db8::/32"]) {
    assert.throws(() => parseTrustedProxyIps(value), /CIDR ranges are too broad/);
  }
  for (const value of ["example.com", "192.0.2.1/33", "2001:db8::/129", "192.0.2.1/24/1"]) {
    assert.throws(() => parseTrustedProxyIps(value));
  }
});

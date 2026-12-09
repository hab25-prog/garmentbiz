import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTrustedProxyIps } from "../src/config/trusted-proxies.js";

test("proxy trust is disabled when no explicit proxy addresses are configured", () => {
  assert.equal(parseTrustedProxyIps(undefined), false);
  assert.equal(parseTrustedProxyIps("  "), false);
  assert.throws(() => parseTrustedProxyIps(undefined, true), /must be configured in production/);
});

test("trusted proxy parser accepts host addresses and narrow CIDR ranges", () => {
  assert.deepEqual(parseTrustedProxyIps("192.0.2.10, 198.51.100.0/24, 2001:db8::/48"), [
    "192.0.2.10", "198.51.100.0/24", "2001:db8::/48",
  ]);
});

test("trusted proxy parser rejects broad IPv4 and IPv6 networks", () => {
  for (const value of ["0.0.0.0/0", "10.0.0.0/8", "::/0", "2001:db8::/32"]) {
    assert.throws(() => parseTrustedProxyIps(value), /CIDR ranges are too broad/);
  }
});

test("trusted proxy parser rejects malformed or non-IP entries", () => {
  for (const value of ["example.com", "192.0.2.1/33", "2001:db8::/129", "192.0.2.1/24/1"]) {
    assert.throws(() => parseTrustedProxyIps(value));
  }
});

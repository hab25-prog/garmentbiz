# Trusted proxy configuration

The API uses Express `trust proxy` so `req.ip` reflects the client address used by Express middleware, including `express-rate-limit`. Configure exactly one of these environment variables:

- `TRUSTED_PROXY_HOPS`: a whole-number hop count from 1 through 10. On the Render web service, configure `TRUSTED_PROXY_HOPS=1`, matching Render's documented single load-balancer hop.
- `TRUSTED_PROXY_IPS`: comma-separated explicit IP addresses or narrow CIDRs for deployments where the proxy addresses are known and stable. Existing CIDR width checks remain enabled.

Do not set both variables. Do not use `trust proxy: true`, broad CIDRs, or a hop count larger than the actual trusted proxy chain. Hop-count configuration is safe only when the service is reached through the expected proxy topology and that proxy controls forwarded headers. Keep the service inaccessible through alternate direct paths that would change that topology.

In production, startup fails unless one trust mode is configured. In non-production environments, omitting both leaves proxy trust disabled. `TRUSTED_PROXY_HOPS=0`, negative, fractional, malformed, and values above 10 are rejected.

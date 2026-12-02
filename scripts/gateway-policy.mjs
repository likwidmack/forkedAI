/** Pure gateway bind/auth policy helpers. */

export function isLoopbackBind(address) {
  const value = String(address ?? "127.0.0.1").trim().toLowerCase();
  return (
    value === "" ||
    value === "127.0.0.1" ||
    value === "localhost" ||
    value === "::1" ||
    value === "0:0:0:0:0:0:0:1"
  );
}

/**
 * Minimal dotenv parser for the subset Docker Compose reads from `.env`:
 * `KEY=VALUE`, optional `export `, single or double quotes, and ` #` comments
 * on unquoted values. Later keys win.
 */
export function parseDotenv(text) {
  const result = {};
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2];
    const quote = value[0];
    const close = quote === '"' || quote === "'" ? value.indexOf(quote, 1) : -1;
    value = close > 0 ? value.slice(1, close) : value.replace(/\s+#.*$/, "").trim();
    result[match[1]] = value;
  }
  return result;
}

/**
 * The bind address Docker Compose will interpolate: the process environment
 * wins (even when empty), then the project `.env`, then the
 * `${GAIC_BIND_ADDRESS:-127.0.0.1}` default, where empty counts as unset.
 */
export function effectiveBindAddress(processEnv, dotenv) {
  const value = Object.hasOwn(processEnv ?? {}, "GAIC_BIND_ADDRESS")
    ? processEnv.GAIC_BIND_ADDRESS
    : dotenv?.GAIC_BIND_ADDRESS;
  return value ? value : "127.0.0.1";
}

/** Drop Caddyfile comments (`#` at line start or after whitespace). */
function stripCaddyComments(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)#.*$/, "$1"))
    .join("\n");
}

/**
 * True only when an uncommented `basic_auth` (or deprecated `basicauth`)
 * directive opens a block holding at least one `user hash` credential line.
 */
export function gatewayAuthSnippetHasBasicAuth(text) {
  return /(^|\s)basic_?auth\b[^{\n]*\{[ \t]*\r?\n?\s*[^\s{}]+[ \t]+[^\s{}]+/i.test(stripCaddyComments(text));
}

/**
 * Non-loopback binds require a runtime auth snippet that enables basic_auth.
 * Loopback keeps the no-op empty snippet.
 */
export function assertGatewayAuthForBind({ bindAddress, authSnippetText }) {
  if (isLoopbackBind(bindAddress)) return;
  if (!gatewayAuthSnippetHasBasicAuth(authSnippetText)) {
    throw new Error(
      `GAIC_BIND_ADDRESS=${bindAddress} is not loopback. Install hashed gateway basic_auth in RUNTIME_ROOT/caddy/gateway-auth.caddy (see docker/gateway-auth.basicauth.example.caddy and docs/network-security.md) before exposing the gateway.`
    );
  }
}

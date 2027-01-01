const KV_ROUTES = new Set(["module-kv", "widget-kv"]);
const ACTION_CALLBACK_ROUTES = new Set(["module-callback", "widget-callback"]);

export type RexCallbackKind = "kv" | "action";

export interface ParsedRexCallback {
  url: URL;
  kind: RexCallbackKind;
}

function isPrivateIPv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * 只接受 Rex 的 KV 或模块回调地址，避免登录令牌被带到第三方站点。
 * iOS / macOS：rex:// 或 rexnow:// 的 module-kv / widget-kv / module-callback / widget-callback，
 * 以及 https://rexnow.tv/<route>；
 * tvOS：局域网 http://<电视 IP>:<端口>/kv 或 /callback。
 */
export function parseRexCallback(raw: string | null | undefined): ParsedRexCallback | null {
  if (!raw) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) {
    return null;
  }
  if (url.protocol === "rex:" || url.protocol === "rexnow:") {
    if (KV_ROUTES.has(url.host)) return { url, kind: "kv" };
    if (ACTION_CALLBACK_ROUTES.has(url.host)) return { url, kind: "action" };
    return null;
  }
  if (url.protocol === "https:" && url.host === "rexnow.tv") {
    const route = url.pathname.slice(1);
    if (KV_ROUTES.has(route)) return { url, kind: "kv" };
    if (ACTION_CALLBACK_ROUTES.has(route)) return { url, kind: "action" };
    return null;
  }
  if (url.protocol === "http:" && isPrivateIPv4(url.hostname)) {
    if (url.pathname === "/kv") return { url, kind: "kv" };
    if (url.pathname === "/callback") return { url, kind: "action" };
    return null;
  }
  return null;
}

/** 兼容旧调用，仅接受 Rex KV 回调 */
export function parseRexKvCallback(raw: string | null | undefined): URL | null {
  const parsed = parseRexCallback(raw);
  return parsed?.kind === "kv" ? parsed.url : null;
}

/** 保留回调原有参数（如 id、action、tvOS 的 k），追加要回传给 Rex 的键值 */
export function buildRexKvRedirect(callback: URL, values: Record<string, string>): string {
  const target = new URL(callback.href);
  for (const [key, value] of Object.entries(values)) {
    target.searchParams.set(key, value);
  }
  return target.href;
}

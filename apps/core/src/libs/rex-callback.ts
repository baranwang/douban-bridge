const KV_ROUTES = new Set(["module-kv", "widget-kv"]);

function isPrivateIPv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * 只接受 Rex 的 KV 回调地址，避免登录令牌被带到第三方站点。
 * iOS / macOS：rex:// 或 rexnow:// 的 module-kv / widget-kv，以及 https://rexnow.tv/module-kv；
 * tvOS：局域网 http://<电视 IP>:<端口>/kv。
 */
export function parseRexKvCallback(raw: string | null | undefined): URL | null {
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
    return KV_ROUTES.has(url.host) ? url : null;
  }
  if (url.protocol === "https:" && url.host === "rexnow.tv") {
    return KV_ROUTES.has(url.pathname.slice(1)) ? url : null;
  }
  if (url.protocol === "http:" && isPrivateIPv4(url.hostname) && url.pathname === "/kv") {
    return url;
  }
  return null;
}

/** 保留回调原有参数（如 id、tvOS 的 k），追加要写入插件 Widget.storage 的键值 */
export function buildRexKvRedirect(callback: URL, values: Record<string, string>): string {
  const target = new URL(callback.href);
  for (const [key, value] of Object.entries(values)) {
    target.searchParams.set(key, value);
  }
  return target.href;
}

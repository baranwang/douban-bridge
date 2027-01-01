import { generateFrodoDeviceId } from "@douban-bridge/contracts/frodo";

export const DOUBAN_LOGIN_URL = "https://douban-bridge.baran.wang/rex/login";

export const STORAGE_KEYS = {
  /** 由 douban-bridge /rex/login 登录页通过 rex://module-kv 直接写入 */
  loginSession: "douban:loginSession",
  loginExpired: "douban:loginExpired",
  deviceId: "douban:udid",
  interestMap: "douban:interestMap",
} as const;

export type CachedInterestStatus = "mark" | "doing" | "done";

const MAX_INTEREST_CACHE_ENTRIES = 2000;

/** 官方客户端策略：每 60 天刷新一次 */
export const TOKEN_REFRESH_INTERVAL_MS = 60 * 24 * 60 * 60 * 1000;
/** 距离过期不足 24 小时提前刷新 */
export const TOKEN_EXPIRY_MARGIN_MS = 24 * 60 * 60 * 1000;
/** 缺少 expires_in 时的默认有效期（90 天） */
export const DEFAULT_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export interface DoubanLoginSession {
  accessToken: string;
  refreshToken: string;
  /** 毫秒时间戳 */
  expiresAt: number;
  /** 最近登录或刷新时间戳（毫秒） */
  refreshedAt: number;
  userId: string;
  userName: string;
  udid: string;
}

const DEVICE_ID_RE = /^[0-9a-f]{32}$/i;

function safeI18n(text: string): string {
  try {
    if (typeof Widget !== "undefined" && typeof Widget.i18n === "function") {
      return Widget.i18n(text);
    }
  } catch {
    /* ignore */
  }
  return text;
}

export { safeI18n };

async function readStorage<T>(key: string): Promise<T | null> {
  try {
    const raw = await Widget.storage?.get<T | string>(key);
    if (raw === null || raw === undefined) return null;
    if (typeof raw === "string") {
      try {
        return JSON.parse(raw) as T;
      } catch {
        return raw as unknown as T;
      }
    }
    return raw;
  } catch {
    return null;
  }
}

async function writeStorage(key: string, value: unknown): Promise<void> {
  try {
    await Widget.storage?.set(key, typeof value === "string" ? value : JSON.stringify(value));
  } catch {
    /* 忽略宿主存储异常 */
  }
}

async function removeStorage(key: string): Promise<void> {
  try {
    await Widget.storage?.remove(key);
  } catch {
    /* 忽略宿主存储异常 */
  }
}

let memoryDeviceId = "";

export async function getOrCreateDeviceId(): Promise<string> {
  if (DEVICE_ID_RE.test(memoryDeviceId)) return memoryDeviceId;
  const stored = await readStorage<string>(STORAGE_KEYS.deviceId);
  if (typeof stored === "string" && DEVICE_ID_RE.test(stored.trim())) {
    memoryDeviceId = stored.trim().toLowerCase();
    return memoryDeviceId;
  }
  const generated = generateFrodoDeviceId();
  memoryDeviceId = generated;
  await writeStorage(STORAGE_KEYS.deviceId, generated);
  return generated;
}

export function clearMemoryDeviceId(): void {
  memoryDeviceId = "";
}

export function normalizeExpiresAt(raw: unknown, now = Date.now()): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    return now + DEFAULT_TOKEN_TTL_MS;
  }
  if (value > 1_000_000_000_000) {
    return value;
  }
  if (value > 1_000_000_000) {
    return value * 1000;
  }
  return now + value * 1000;
}

export async function getLoginSession(): Promise<DoubanLoginSession | null> {
  const raw = await readStorage<Partial<DoubanLoginSession>>(STORAGE_KEYS.loginSession);
  if (!raw || typeof raw !== "object") return null;
  const accessToken = typeof raw.accessToken === "string" ? raw.accessToken.trim() : "";
  const userId = raw.userId !== undefined && raw.userId !== null ? String(raw.userId).trim() : "";
  if (!accessToken || !userId) return null;
  const udid =
    typeof raw.udid === "string" && DEVICE_ID_RE.test(raw.udid.trim())
      ? raw.udid.trim().toLowerCase()
      : await getOrCreateDeviceId();
  const expiresAt = Number(raw.expiresAt);
  const refreshedAt = Number(raw.refreshedAt);
  return {
    accessToken,
    refreshToken: typeof raw.refreshToken === "string" ? raw.refreshToken.trim() : "",
    expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : Date.now() + DEFAULT_TOKEN_TTL_MS,
    refreshedAt: Number.isFinite(refreshedAt) && refreshedAt > 0 ? refreshedAt : Date.now(),
    userId,
    userName: typeof raw.userName === "string" ? raw.userName.trim() : "",
    udid,
  };
}

export async function saveLoginSession(session: DoubanLoginSession): Promise<void> {
  await writeStorage(STORAGE_KEYS.loginSession, session);
  await removeStorage(STORAGE_KEYS.loginExpired);
  if (DEVICE_ID_RE.test(session.udid)) {
    memoryDeviceId = session.udid.toLowerCase();
    await writeStorage(STORAGE_KEYS.deviceId, memoryDeviceId);
  }
}

export async function clearLoginSession(expired = false): Promise<void> {
  await removeStorage(STORAGE_KEYS.loginSession);
  await removeStorage(STORAGE_KEYS.interestMap);
  if (expired) {
    await writeStorage(STORAGE_KEYS.loginExpired, true);
  } else {
    await removeStorage(STORAGE_KEYS.loginExpired);
  }
}

export async function isLoginExpired(): Promise<boolean> {
  return (await readStorage<unknown>(STORAGE_KEYS.loginExpired)) === true;
}

export function needsProactiveRefresh(session: DoubanLoginSession, now = Date.now()): boolean {
  if (!session.refreshToken) return false;
  if (now - session.refreshedAt >= TOKEN_REFRESH_INTERVAL_MS) return true;
  if (session.expiresAt - TOKEN_EXPIRY_MARGIN_MS <= now) return true;
  return false;
}

interface StoredInterestMap {
  userId: string;
  statuses: Record<string, CachedInterestStatus>;
}

function isInterestStatus(value: unknown): value is CachedInterestStatus {
  return value === "mark" || value === "doing" || value === "done";
}

export async function getInterestStatusMap(userId: string): Promise<Record<string, CachedInterestStatus>> {
  if (!userId) return {};
  const raw = await readStorage<Partial<StoredInterestMap>>(STORAGE_KEYS.interestMap);
  if (!raw || typeof raw !== "object" || raw.userId !== userId || !raw.statuses || typeof raw.statuses !== "object") {
    return {};
  }
  const result: Record<string, CachedInterestStatus> = {};
  for (const [id, status] of Object.entries(raw.statuses)) {
    if (isInterestStatus(status)) {
      result[id] = status;
    }
  }
  return result;
}

export async function updateInterestStatusMap(
  userId: string,
  updates: Record<string, CachedInterestStatus | null>,
): Promise<void> {
  if (!userId) return;
  const entries = Object.entries(updates);
  if (entries.length === 0) return;

  const map = await getInterestStatusMap(userId);
  for (const [id, status] of entries) {
    if (!id) continue;
    delete map[id];
    if (status) {
      map[id] = status;
    }
  }

  const keys = Object.keys(map);
  if (keys.length > MAX_INTEREST_CACHE_ENTRIES) {
    for (const staleKey of keys.slice(0, keys.length - MAX_INTEREST_CACHE_ENTRIES)) {
      delete map[staleKey];
    }
  }
  await writeStorage(STORAGE_KEYS.interestMap, { userId, statuses: map } satisfies StoredInterestMap);
}

export async function clearInterestStatusCache(): Promise<void> {
  await removeStorage(STORAGE_KEYS.interestMap);
}

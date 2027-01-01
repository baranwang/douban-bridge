import { generateFrodoDeviceId } from "@douban-bridge/contracts/frodo";

export const DOUBAN_LOGIN_URL = "https://douban-bridge.baran.wang/rex/login";
export const DOUBAN_SESSION_GLOBAL_PARAM = "doubanSession";
export const DOUBAN_CALLBACK_SESSION_PARAM = "session";

export const STORAGE_KEYS = {
  /** 本机活态登录会话（可由 module-kv 或 globalParams 同步种子写入，自动刷新时原地更新） */
  loginSession: "douban:loginSession",
  /** 最近一次已与本机对齐过的 globalParams.doubanSession 原文，用于区分远端变化与本机续期 */
  syncedSeed: "douban:syncedSeed",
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

async function readStringStorage(key: string): Promise<string | null> {
  try {
    const raw = await Widget.storage?.get<unknown>(key);
    if (typeof raw === "string") return raw;
    return null;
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

export function parseLoginSession(raw: unknown, fallbackUdid?: string): DoubanLoginSession | null {
  let obj: unknown = raw;
  if (typeof obj === "string") {
    const trimmed = obj.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const record = obj as Partial<DoubanLoginSession>;
  const accessToken = typeof record.accessToken === "string" ? record.accessToken.trim() : "";
  const userId = record.userId !== undefined && record.userId !== null ? String(record.userId).trim() : "";
  if (!accessToken || !userId) return null;
  const rawUdid = typeof record.udid === "string" ? record.udid.trim().toLowerCase() : "";
  const udid = DEVICE_ID_RE.test(rawUdid)
    ? rawUdid
    : fallbackUdid && DEVICE_ID_RE.test(fallbackUdid.trim())
      ? fallbackUdid.trim().toLowerCase()
      : "";
  const expiresAt = Number(record.expiresAt);
  const refreshedAt = Number(record.refreshedAt);
  return {
    accessToken,
    refreshToken: typeof record.refreshToken === "string" ? record.refreshToken.trim() : "",
    expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : Date.now() + DEFAULT_TOKEN_TTL_MS,
    refreshedAt: Number.isFinite(refreshedAt) && refreshedAt > 0 ? refreshedAt : Date.now(),
    userId,
    userName: typeof record.userName === "string" ? record.userName.trim() : "",
    udid,
  };
}

export function serializeLoginSession(session: DoubanLoginSession): string {
  return JSON.stringify({
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    expiresAt: session.expiresAt,
    refreshedAt: session.refreshedAt,
    userId: session.userId,
    userName: session.userName,
    udid: session.udid,
  });
}

export function createLoggedOutMarker(now = Date.now()): string {
  return JSON.stringify({ loggedOutAt: now });
}

export function isLoggedOutMarker(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = JSON.parse(trimmed) as { loggedOutAt?: unknown; accessToken?: unknown };
    return (
      !!parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof parsed.loggedOutAt === "number" &&
      Number.isFinite(parsed.loggedOutAt) &&
      !parsed.accessToken
    );
  } catch {
    return false;
  }
}

function extractQueryParamFromUrl(url: string, name: string): string | null {
  const qIndex = url.indexOf("?");
  if (qIndex < 0) return null;
  const hashIndex = url.indexOf("#", qIndex);
  const query = hashIndex >= 0 ? url.slice(qIndex + 1, hashIndex) : url.slice(qIndex + 1);
  for (const part of query.split("&")) {
    if (!part) continue;
    const eqIndex = part.indexOf("=");
    const rawKey = eqIndex >= 0 ? part.slice(0, eqIndex) : part;
    const rawVal = eqIndex >= 0 ? part.slice(eqIndex + 1) : "";
    try {
      const key = decodeURIComponent(rawKey.replace(/\+/g, " "));
      if (key === name) {
        return decodeURIComponent(rawVal.replace(/\+/g, " "));
      }
    } catch {
      /* 忽略非法编码 */
    }
  }
  return null;
}

export function extractCallbackSessionParam(params: Record<string, string | undefined>): string | null {
  const direct = params[DOUBAN_CALLBACK_SESSION_PARAM] ?? params[STORAGE_KEYS.loginSession];
  if (typeof direct === "string" && direct.trim()) {
    return direct;
  }
  const callbackUrl = params.callbackUrl;
  if (typeof callbackUrl === "string" && callbackUrl.trim()) {
    return (
      extractQueryParamFromUrl(callbackUrl, DOUBAN_CALLBACK_SESSION_PARAM) ??
      extractQueryParamFromUrl(callbackUrl, STORAGE_KEYS.loginSession)
    );
  }
  return null;
}

export async function getLoginSession(): Promise<DoubanLoginSession | null> {
  const raw = await readStorage<Partial<DoubanLoginSession>>(STORAGE_KEYS.loginSession);
  const parsed = parseLoginSession(raw);
  if (!parsed) return null;
  const udid = parsed.udid || (await getOrCreateDeviceId());
  return { ...parsed, udid };
}

export async function setSyncedSeed(seed: string | null): Promise<void> {
  const trimmed = seed?.trim();
  if (trimmed) {
    await writeStorage(STORAGE_KEYS.syncedSeed, trimmed);
  } else {
    await removeStorage(STORAGE_KEYS.syncedSeed);
  }
}

export async function saveLoginSession(session: DoubanLoginSession, syncedSeed?: string): Promise<void> {
  await enqueueInterestCacheOp(async () => {
    const existingInterest = await readStorage<Partial<StoredInterestMap>>(STORAGE_KEYS.interestMap);
    if (existingInterest && existingInterest.userId !== session.userId) {
      await removeStorage(STORAGE_KEYS.interestMap);
    }
  });
  await writeStorage(STORAGE_KEYS.loginSession, session);
  await removeStorage(STORAGE_KEYS.loginExpired);
  if (syncedSeed !== undefined) {
    await setSyncedSeed(syncedSeed);
  }
  if (DEVICE_ID_RE.test(session.udid)) {
    memoryDeviceId = session.udid.toLowerCase();
    await writeStorage(STORAGE_KEYS.deviceId, memoryDeviceId);
  }
}

export async function clearLoginSession(expired = false): Promise<void> {
  await removeStorage(STORAGE_KEYS.loginSession);
  await clearInterestStatusCache();
  if (expired) {
    await writeStorage(STORAGE_KEYS.loginExpired, true);
  } else {
    await removeStorage(STORAGE_KEYS.loginExpired);
  }
}

/**
 * 将 Rex 跨设备同步过来的 globalParams.doubanSession 种子与本机 Widget.storage 对齐：
 * - 种子未变化时保留本机活态会话（含后台自动刷新后的新 Token 或本机已过期状态）
 * - 种子变为新会话时覆盖本机登录态，实现手机登录 → TV 免登 / 切换账号 / 过期恢复
 * - 种子变为退出标记或显式清空时同步退出本机
 */
export async function syncLoginSessionFromGlobalParams(raw?: string): Promise<boolean> {
  if (raw === undefined) return false;
  const incoming = raw.trim();
  const lastSynced = await readStringStorage(STORAGE_KEYS.syncedSeed);

  if (!incoming) {
    if (lastSynced && !isLoggedOutMarker(lastSynced)) {
      await clearLoginSession(false);
      await setSyncedSeed(null);
      return true;
    }
    return false;
  }

  if (incoming === lastSynced) {
    return false;
  }

  if (isLoggedOutMarker(incoming)) {
    await clearLoginSession(false);
    await setSyncedSeed(incoming);
    return true;
  }

  const parsed = parseLoginSession(incoming);
  if (!parsed) return false;
  const udid = parsed.udid || (await getOrCreateDeviceId());
  await saveLoginSession({ ...parsed, udid }, incoming);
  return true;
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
  /** 按最近写入顺序排列的 [doubanId, status] 对，避免 JS 对象数字键按数值排序导致误淘汰 */
  entries?: Array<[string, CachedInterestStatus]>;
  /** 兼容旧版存储结构 */
  statuses?: Record<string, CachedInterestStatus>;
}

function isInterestStatus(value: unknown): value is CachedInterestStatus {
  return value === "mark" || value === "doing" || value === "done";
}

let interestCacheQueue: Promise<void> = Promise.resolve();

function enqueueInterestCacheOp(task: () => Promise<void>): Promise<void> {
  const next = interestCacheQueue.then(task, task);
  interestCacheQueue = next.catch(() => {});
  return next;
}

async function readOrderedInterestEntries(userId: string): Promise<Map<string, CachedInterestStatus>> {
  const ordered = new Map<string, CachedInterestStatus>();
  if (!userId) return ordered;
  const raw = await readStorage<Partial<StoredInterestMap>>(STORAGE_KEYS.interestMap);
  if (!raw || typeof raw !== "object" || raw.userId !== userId) {
    return ordered;
  }
  if (Array.isArray(raw.entries)) {
    for (const pair of raw.entries) {
      if (Array.isArray(pair) && typeof pair[0] === "string" && pair[0] && isInterestStatus(pair[1])) {
        ordered.delete(pair[0]);
        ordered.set(pair[0], pair[1]);
      }
    }
    return ordered;
  }
  if (raw.statuses && typeof raw.statuses === "object") {
    for (const [id, status] of Object.entries(raw.statuses)) {
      if (id && isInterestStatus(status)) {
        ordered.set(id, status);
      }
    }
  }
  return ordered;
}

export async function getInterestStatusMap(userId: string): Promise<Record<string, CachedInterestStatus>> {
  const ordered = await readOrderedInterestEntries(userId);
  const result: Record<string, CachedInterestStatus> = {};
  for (const [id, status] of ordered) {
    result[id] = status;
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

  await enqueueInterestCacheOp(async () => {
    const ordered = await readOrderedInterestEntries(userId);
    for (const [id, status] of entries) {
      if (!id) continue;
      ordered.delete(id);
      if (status) {
        ordered.set(id, status);
      }
    }

    while (ordered.size > MAX_INTEREST_CACHE_ENTRIES) {
      const oldestKey = ordered.keys().next().value;
      if (oldestKey === undefined) break;
      ordered.delete(oldestKey);
    }
    await writeStorage(STORAGE_KEYS.interestMap, {
      userId,
      entries: Array.from(ordered.entries()),
    } satisfies StoredInterestMap);
  });
}

export async function clearInterestStatusCache(): Promise<void> {
  await enqueueInterestCacheOp(async () => {
    await removeStorage(STORAGE_KEYS.interestMap);
  });
}

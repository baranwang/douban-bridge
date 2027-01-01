import {
  type DoubanDoulistList,
  type DoubanDoulistPosts,
  type DoubanSubjectCollectionItem,
  type DoubanUserInterests,
  type DoubanUserItemList,
  doubanAuthTokenSchema,
  doubanDoulistListSchema,
  doubanDoulistPostsSchema,
  doubanInterestActionSchema,
  doubanModulesSchema,
  doubanRecommendSchema,
  doubanSearchSchema,
  doubanSubjectCollectionInfoSchema,
  doubanSubjectCollectionSchema,
  doubanUserInterestsSchema,
  doubanUserItemListSchema,
} from "@douban-bridge/contracts/douban";
import {
  buildFrodoHeaders,
  buildFrodoSignedParams,
  classifyFrodoError,
  encodeFormBody,
  extractFrodoError,
  FRODO_API_BASE,
  FRODO_APP_VERSION,
  FRODO_AUTH_TOKEN_URL,
  FRODO_KEY,
  FRODO_REDIRECT_URI,
  FRODO_SECRET,
} from "@douban-bridge/contracts/frodo";
import type { z } from "zod/v4";
import {
  type CachedInterestStatus,
  clearLoginSession,
  type DoubanLoginSession,
  getLoginSession,
  getOrCreateDeviceId,
  isLoginExpired,
  needsProactiveRefresh,
  normalizeExpiresAt,
  safeI18n,
  saveLoginSession,
  updateInterestStatusMap,
} from "./auth";

export class FrodoApiError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

export type DoubanInterestStatus = "mark" | "doing" | "done";
export type DoubanCollectAction = DoubanInterestStatus | "unmark";
export type DoubanDoulistKind = "created" | "following";

interface RawHttpResult {
  statusCode: number;
  data: unknown;
}

function isHttpAuthError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\bHTTP\s+(?:401|403)\b/i.test(message);
}

async function rawFrodoCall(options: {
  method: "GET" | "POST";
  baseUrl: string;
  path: string;
  signPath: string;
  params?: Record<string, string | number | boolean | undefined>;
  accessToken?: string;
  udid: string;
}): Promise<RawHttpResult> {
  const signedParams = buildFrodoSignedParams({
    method: options.method,
    path: options.signPath,
    params: options.params,
    accessToken: options.accessToken,
    udid: options.udid,
    version: FRODO_APP_VERSION,
  });
  const headers = buildFrodoHeaders(options.accessToken);
  const query = encodeFormBody(signedParams);

  if (options.method === "POST") {
    const response = await Widget.http.post(`${options.baseUrl}${options.path}`, query, {
      headers: {
        ...headers,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    });
    return { statusCode: response.statusCode, data: response.data };
  }

  const response = await Widget.http.get(`${options.baseUrl}${options.path}?${query}`, {
    headers,
  });
  return { statusCode: response.statusCode, data: response.data };
}

function isSameSession(a: DoubanLoginSession | null, b: DoubanLoginSession): boolean {
  return a !== null && a.accessToken === b.accessToken && a.refreshToken === b.refreshToken && a.userId === b.userId;
}

async function clearSessionIfCurrent(expected: DoubanLoginSession): Promise<void> {
  const current = await getLoginSession();
  if (isSameSession(current, expected)) {
    await clearLoginSession(true);
  }
}

export async function refreshDoubanSession(session: DoubanLoginSession, now = Date.now()): Promise<DoubanLoginSession> {
  if (!session.refreshToken) {
    await clearSessionIfCurrent(session);
    throw new FrodoApiError(safeI18n("豆瓣登录已失效，请重新登录"), 119);
  }

  let response: RawHttpResult;
  try {
    response = await rawFrodoCall({
      method: "POST",
      baseUrl: "https://frodo.douban.com",
      path: "/service/auth2/token",
      signPath: "/service/auth2/token",
      params: {
        client_id: FRODO_KEY,
        client_secret: FRODO_SECRET,
        redirect_uri: FRODO_REDIRECT_URI,
        disable_account_create: "false",
        grant_type: "refresh_token",
        refresh_token: session.refreshToken,
      },
      udid: session.udid,
    });
  } catch (error) {
    if (isHttpAuthError(error)) {
      await clearSessionIfCurrent(session);
      throw new FrodoApiError(safeI18n("豆瓣登录已失效，请重新登录"), 119);
    }
    throw new FrodoApiError(safeI18n("豆瓣登录续期失败，请稍后重试"));
  }

  const apiErr = extractFrodoError(response.data);
  if (apiErr) {
    const action = classifyFrodoError(apiErr.code);
    if (action === "relogin" || action === "refresh") {
      await clearSessionIfCurrent(session);
      throw new FrodoApiError(safeI18n("豆瓣登录已失效，请重新登录"), apiErr.code);
    }
    throw new FrodoApiError(apiErr.localized_message || apiErr.msg || safeI18n("豆瓣登录续期失败"), apiErr.code);
  }

  if (response.statusCode !== 200 || response.data == null) {
    throw new FrodoApiError(safeI18n("豆瓣登录续期失败"));
  }

  const parsed = doubanAuthTokenSchema.parse(response.data);
  const next: DoubanLoginSession = {
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token || session.refreshToken,
    expiresAt: normalizeExpiresAt(parsed.expires_in, now),
    refreshedAt: now,
    userId: parsed.douban_user_id || session.userId,
    userName: parsed.douban_user_name || session.userName,
    udid: session.udid,
  };

  // 防止刷新期间用户切换或退出账号后把旧会话写回
  const current = await getLoginSession();
  if (isSameSession(current, session)) {
    await saveLoginSession(next);
  }
  return next;
}

async function resolveSession(auth: "none" | "optional" | "required"): Promise<DoubanLoginSession | null> {
  if (auth === "none") return null;
  let session = await getLoginSession();
  if (!session) {
    if (auth === "required") {
      const expired = await isLoginExpired();
      throw new FrodoApiError(safeI18n(expired ? "豆瓣登录已失效，请重新登录" : "请先在插件设置中登录豆瓣账号"), 103);
    }
    return null;
  }

  if (needsProactiveRefresh(session)) {
    try {
      session = await refreshDoubanSession(session);
    } catch (error) {
      // 如果是终端失效（如 119 / 123），必需登录的接口直接抛出；普通网络抖动且未完全过期时继续尝试原 token
      if (
        error instanceof FrodoApiError &&
        (error.code === 119 || error.code === 123 || error.code === 103 || error.code === 106)
      ) {
        if (auth === "required") throw error;
        return null;
      }
      if (session.expiresAt <= Date.now()) {
        if (auth === "required") throw error;
        return null;
      }
    }
  }
  return session;
}

async function frodo<T extends z.ZodType>(options: {
  method?: "GET" | "POST";
  path: string;
  params?: Record<string, string | number | boolean | undefined>;
  schema: T;
  auth?: "none" | "optional" | "required";
}): Promise<z.output<T>> {
  const method = options.method ?? "GET";
  const auth = options.auth ?? "none";
  let session = await resolveSession(auth);
  const udid = session?.udid ?? (await getOrCreateDeviceId());

  const execute = async (activeSession: DoubanLoginSession | null): Promise<RawHttpResult> =>
    rawFrodoCall({
      method,
      baseUrl: FRODO_API_BASE,
      path: options.path,
      signPath: `/api/v2${options.path}`,
      params: options.params,
      accessToken: activeSession?.accessToken,
      udid: activeSession?.udid ?? udid,
    });

  let response: RawHttpResult;
  const publicFallbackMsg = !session && auth !== "required";
  try {
    response = await execute(session);
  } catch (error) {
    if (session?.refreshToken && isHttpAuthError(error)) {
      const refreshed = await refreshDoubanSession(session);
      try {
        response = await execute(refreshed);
      } catch {
        throw new FrodoApiError(publicFallbackMsg ? "Douban request failed" : safeI18n("豆瓣请求失败，请稍后重试"));
      }
    } else {
      throw new FrodoApiError(publicFallbackMsg ? "Douban request failed" : safeI18n("豆瓣请求失败，请稍后重试"));
    }
  }

  let apiErr = extractFrodoError(response.data);
  if (apiErr && session) {
    const action = classifyFrodoError(apiErr.code);
    if (action === "refresh" && session.refreshToken) {
      const refreshed = await refreshDoubanSession(session);
      session = refreshed;
      try {
        response = await execute(refreshed);
      } catch {
        throw new FrodoApiError(safeI18n("豆瓣请求失败，请稍后重试"));
      }
      apiErr = extractFrodoError(response.data);
    } else if (action === "relogin" || action === "refresh") {
      await clearSessionIfCurrent(session);
      throw new FrodoApiError(safeI18n("豆瓣登录已失效，请重新登录"), apiErr.code);
    }
  }

  if (apiErr) {
    const action = classifyFrodoError(apiErr.code);
    if (session && (action === "relogin" || action === "refresh")) {
      await clearSessionIfCurrent(session);
      throw new FrodoApiError(safeI18n("豆瓣登录已失效，请重新登录"), apiErr.code);
    }
    if (publicFallbackMsg) {
      throw new FrodoApiError("Douban request failed", apiErr.code);
    }
    throw new FrodoApiError(apiErr.localized_message || apiErr.msg || safeI18n("豆瓣请求失败"), apiErr.code);
  }

  if (response.statusCode !== 200 || response.data == null) {
    throw new FrodoApiError(publicFallbackMsg ? "Douban request failed" : safeI18n("豆瓣请求失败"));
  }

  try {
    return options.schema.parse(response.data);
  } catch {
    throw new FrodoApiError(publicFallbackMsg ? "Douban request failed" : safeI18n("豆瓣数据解析失败"));
  }
}

async function syncItemsInterestCache(items: DoubanSubjectCollectionItem[]): Promise<void> {
  const session = await getLoginSession();
  if (!session || items.length === 0) return;
  const updates: Record<string, CachedInterestStatus | null> = {};
  for (const item of items) {
    if (item.interestStatus) {
      updates[String(item.id)] = item.interestStatus;
    } else if (item.interest === null) {
      updates[String(item.id)] = null;
    }
  }
  await updateInterestStatusMap(session.userId, updates);
}

export async function fetchSubjectCollectionItems(collectionId: string, skip = 0) {
  const result = await frodo({
    path: `/subject_collection/${collectionId}/items`,
    params: { start: skip, count: 20 },
    schema: doubanSubjectCollectionSchema,
    auth: "optional",
  });
  await syncItemsInterestCache(result.subject_collection_items);
  return result;
}

export async function fetchSearchItems(query: string, skip = 0): Promise<DoubanSubjectCollectionItem[]> {
  const q = query.trim();
  if (!q) throw new Error(safeI18n("搜索关键词不能为空"));
  const { items } = await frodo({
    path: "/search/subjects",
    params: { q, type: "movie", need_types: 0, start: skip, count: 20 },
    schema: doubanSearchSchema,
    auth: "optional",
  });
  await syncItemsInterestCache(items);
  return items;
}

export async function fetchRecommendItems(
  type: "movie" | "tv",
  tags: string,
  sort: string,
  skip = 0,
): Promise<DoubanSubjectCollectionItem[]> {
  const { items } = await frodo({
    path: `/${type}/recommend`,
    params: { tags, start: skip, count: 20, sort },
    schema: doubanRecommendSchema,
    auth: "optional",
  });
  await syncItemsInterestCache(items);
  return items;
}

export async function fetchSubjectCollectionInfo(collectionId: string) {
  return frodo({
    path: `/subject_collection/${encodeURIComponent(collectionId)}`,
    params: { for_mobile: 1 },
    schema: doubanSubjectCollectionInfoSchema,
  });
}

export async function fetchDoubanModules(type: "movie" | "tv") {
  return frodo({
    path: `/${type}/modules`,
    schema: doubanModulesSchema,
  });
}

export async function fetchUserItemList(): Promise<DoubanUserItemList> {
  const session = await resolveSession("required");
  if (!session) {
    throw new FrodoApiError(safeI18n("请先在插件设置中登录豆瓣账号"), 103);
  }
  return frodo({
    path: `/user/${encodeURIComponent(session.userId)}/itemlist`,
    schema: doubanUserItemListSchema,
    auth: "required",
  });
}

export async function fetchUserInterests(options: {
  status: DoubanInterestStatus;
  mediaType?: "all" | "movie" | "tv";
  skip?: number;
  count?: number;
}): Promise<DoubanUserInterests> {
  const session = await resolveSession("required");
  if (!session) {
    throw new FrodoApiError(safeI18n("请先在插件设置中登录豆瓣账号"), 103);
  }
  const params: Record<string, string | number | undefined> = {
    type: "movie",
    status: options.status,
    start: options.skip ?? 0,
    count: options.count ?? 20,
  };
  if (options.mediaType === "movie" || options.mediaType === "tv") {
    params.subtype_tag = options.mediaType;
  }
  const result = await frodo({
    path: `/user/${encodeURIComponent(session.userId)}/interests`,
    params,
    schema: doubanUserInterestsSchema,
    auth: "required",
  });
  const updates: Record<string, CachedInterestStatus | null> = {};
  for (const entry of result.interests) {
    updates[String(entry.subject.id)] = options.status;
  }
  await updateInterestStatusMap(session.userId, updates);
  return result;
}

export async function markDoubanSubject(options: {
  itemType: "movie" | "tv";
  doubanId: number | string;
  action: DoubanCollectAction;
  rating?: number;
  tags?: string;
  comment?: string;
}) {
  const id = String(options.doubanId).trim();
  if (!/^\d+$/.test(id)) {
    throw new FrodoApiError(safeI18n("无效的豆瓣条目 ID"));
  }
  const params: Record<string, string | number | undefined> = {};
  if (options.action !== "unmark") {
    if (options.rating !== undefined) params.rating = options.rating;
    if (options.tags) params.tags = options.tags;
    if (options.comment) params.comment = options.comment;
  }
  const res = await frodo({
    method: "POST",
    path: `/${options.itemType}/${id}/${options.action}`,
    params,
    schema: doubanInterestActionSchema,
    auth: "required",
  });
  const session = await getLoginSession();
  if (session) {
    await updateInterestStatusMap(session.userId, {
      [id]: options.action === "unmark" ? null : options.action,
    });
  }
  return res;
}

export async function fetchUserDoulists(kind: DoubanDoulistKind, skip = 0, count = 50): Promise<DoubanDoulistList> {
  const session = await resolveSession("required");
  if (!session) {
    throw new FrodoApiError(safeI18n("请先在插件设置中登录豆瓣账号"), 103);
  }
  const endpoint = kind === "created" ? "owned_doulists" : "following_doulists";
  return frodo({
    path: `/user/${encodeURIComponent(session.userId)}/${endpoint}`,
    params: { start: skip, count },
    schema: doubanDoulistListSchema,
    auth: "required",
  });
}

export async function fetchDoulistPosts(doulistId: string, skip = 0, count = 20): Promise<DoubanDoulistPosts> {
  const result = await frodo({
    path: `/doulist/${encodeURIComponent(doulistId)}/posts`,
    params: { start: skip, count },
    schema: doubanDoulistPostsSchema,
    auth: "optional",
  });
  await syncItemsInterestCache(result.items);
  return result;
}

export async function fetchRelatedDoulists(
  itemType: "movie" | "tv",
  doubanId: number | string,
  skip = 0,
  count = 20,
): Promise<DoubanDoulistList> {
  return frodo({
    path: `/${itemType}/${encodeURIComponent(String(doubanId))}/related_doulists`,
    params: { start: skip, count },
    schema: doubanDoulistListSchema,
    auth: "optional",
  });
}

export { FRODO_AUTH_TOKEN_URL };

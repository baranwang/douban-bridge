import { createHmac } from "node:crypto";
import { FRODO_KEY, FRODO_SECRET, FRODO_USER_AGENT, rfc3986Encode } from "@douban-bridge/contracts/frodo";
import { afterEach, beforeEach, describe, expect, rs, test } from "@rstest/core";
import { buildDoubanItemActions, handleCollectDoubanItem } from "../src/actions";
import {
  clearMemoryDeviceId,
  DOUBAN_LOGIN_URL,
  type DoubanLoginSession,
  getLoginSession,
  isLoginExpired,
  saveLoginSession,
  TOKEN_REFRESH_INTERVAL_MS,
} from "../src/auth";
import { clearDynamicOptionsCache } from "../src/dynamic-options";
import { fetchSubjectCollectionItems, refreshDoubanSession } from "../src/frodo";
import "../src/index";

const SESSION: DoubanLoginSession = {
  accessToken: "tok_active_123",
  refreshToken: "ref_token_456",
  expiresAt: Date.now() + 80 * 24 * 60 * 60 * 1000,
  refreshedAt: Date.now() - 1000,
  userId: "149027265",
  userName: "Baran",
  udid: "0123456789abcdef0123456789abcdef",
};

describe("Frodo signed client, login, collections, and doulists", () => {
  beforeEach(() => {
    clearDynamicOptionsCache();
    clearMemoryDeviceId();
    Widget.storage.clear();
  });

  afterEach(() => {
    rs.restoreAllMocks();
    clearDynamicOptionsCache();
    clearMemoryDeviceId();
    Widget.storage.clear();
  });

  test("public Frodo requests use HMAC-SHA1 signature and Frodo User-Agent", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> | undefined;
    rs.spyOn(Widget.http, "get").mockImplementation(async (url, opts) => {
      capturedUrl = url;
      capturedHeaders = opts?.headers;
      return {
        statusCode: 200,
        headers: {},
        data: { subject_collection_items: [], total: 0 },
      } as never;
    });

    await fetchSubjectCollectionItems("movie_top250", 20);
    const parsed = new URL(capturedUrl);
    expect(parsed.origin).toBe("https://frodo.douban.com");
    expect(parsed.pathname).toBe("/api/v2/subject_collection/movie_top250/items");
    expect(parsed.searchParams.get("apikey")).toBe(FRODO_KEY);
    expect(parsed.searchParams.get("apiKey")).toBeNull();
    expect(parsed.searchParams.get("alt")).toBe("json");
    expect(parsed.searchParams.get("start")).toBe("20");
    expect(parsed.searchParams.get("count")).toBe("20");
    expect(parsed.searchParams.get("udid")).toMatch(/^[0-9a-f]{32}$/);
    expect(parsed.searchParams.get("douban_udid")).toBe(parsed.searchParams.get("udid"));

    const ts = parsed.searchParams.get("_ts") ?? "";
    const expectedSig = createHmac("sha1", FRODO_SECRET)
      .update(`GET&${rfc3986Encode(parsed.pathname)}&${ts}`)
      .digest("base64");
    expect(parsed.searchParams.get("_sig")).toBe(expectedSig);
    expect(capturedHeaders?.["User-Agent"]).toBe(FRODO_USER_AGENT);
    expect(capturedHeaders?.Referer).toBeUndefined();
  });

  test("loginDouban opens unified auth WebView and logoutDouban clears session", async () => {
    const openSpy = rs.spyOn(Widget, "openWebView").mockResolvedValue(undefined);
    await loginDouban({ moduleId: "douban.bridge", actionId: "login", sk: "", userId: "" });
    expect(openSpy).toHaveBeenCalledWith({ url: DOUBAN_LOGIN_URL, title: "登录豆瓣" });

    const whenLoggedOut = await logoutDouban({ moduleId: "douban.bridge", actionId: "logout", sk: "", userId: "" });
    expect(whenLoggedOut?.message).toContain("未登录");

    await saveLoginSession(SESSION);
    const whenLoggedIn = await logoutDouban({ moduleId: "douban.bridge", actionId: "logout", sk: "", userId: "" });
    expect(whenLoggedIn?.refresh).toBe(true);
    expect(await getLoginSession()).toBeNull();
  });

  test("loadMyCollections requires login and paginates user interests with Bearer token signature", async () => {
    await expect(loadMyCollections({ status: "mark", type: "all", page: "1", sk: "", userId: "" })).rejects.toThrow(
      "登录豆瓣",
    );

    await saveLoginSession(SESSION);
    let capturedUrl = "";
    let capturedAuth = "";
    rs.spyOn(Widget.http, "get").mockImplementation(async (url, opts) => {
      capturedUrl = url;
      capturedAuth = opts?.headers?.Authorization ?? "";
      return {
        statusCode: 200,
        headers: {},
        data: {
          start: 20,
          count: 20,
          total: 25,
          interests: [
            {
              id: 1,
              status: "doing",
              subject: {
                id: "36640248",
                type: "tv",
                title: "美顺与长生",
                year: "2026",
                cover_url: "https://img.example/tv.jpg",
                rating: { value: 8.5 },
              },
            },
          ],
        },
      } as never;
    });
    rs.spyOn(Widget.tmdb, "get").mockRejectedValue(new Error("skip"));

    const items = await loadMyCollections({ status: "doing", type: "tv", page: "2", sk: "", userId: "" });
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe("美顺与长生");
    // In "doing" list, "doing" action is omitted while mark/done/unmark remain
    expect(items[0]?.actions?.map((a) => a.id)).toEqual(["mark:tv:36640248", "done:tv:36640248", "unmark:tv:36640248"]);

    const parsed = new URL(capturedUrl);
    expect(parsed.pathname).toBe(`/api/v2/user/${SESSION.userId}/interests`);
    expect(parsed.searchParams.get("type")).toBe("movie");
    expect(parsed.searchParams.get("status")).toBe("doing");
    expect(parsed.searchParams.get("subtype_tag")).toBe("tv");
    expect(parsed.searchParams.get("start")).toBe("20");
    expect(capturedAuth).toBe(`Bearer ${SESSION.accessToken}`);

    const ts = parsed.searchParams.get("_ts") ?? "";
    const expectedSig = createHmac("sha1", FRODO_SECRET)
      .update(`GET&${rfc3986Encode(parsed.pathname)}&${SESSION.accessToken}&${ts}`)
      .digest("base64");
    expect(parsed.searchParams.get("_sig")).toBe(expectedSig);
  });

  test("collectDoubanItem posts signed form body for mark/doing/done/unmark", async () => {
    const unauth = await handleCollectDoubanItem({ actionId: "mark:movie:1292052", itemId: "278" });
    expect(unauth.message).toContain("登录豆瓣");

    await saveLoginSession(SESSION);
    const calls: Array<{ url: string; body: string; headers?: Record<string, string> }> = [];
    rs.spyOn(Widget.http, "post").mockImplementation(async (url, data, opts) => {
      calls.push({ url, body: String(data ?? ""), headers: opts?.headers });
      return { statusCode: 200, headers: {}, data: { status: "mark" } } as never;
    });

    const markRes = await collectDoubanItem({
      actionId: "mark:movie:1292052",
      itemId: "278",
      sk: "",
      userId: "",
    });
    expect(markRes).toEqual({ message: "已标记为想看", refresh: true });
    expect(calls[0]?.url).toBe("https://frodo.douban.com/api/v2/movie/1292052/mark");
    expect(calls[0]?.headers?.Authorization).toBe(`Bearer ${SESSION.accessToken}`);
    expect(calls[0]?.headers?.["Content-Type"]).toBe("application/x-www-form-urlencoded");

    const form = new URLSearchParams(calls[0]?.body ?? "");
    const ts = form.get("_ts") ?? "";
    const expectedSig = createHmac("sha1", FRODO_SECRET)
      .update(`POST&${rfc3986Encode("/api/v2/movie/1292052/mark")}&${SESSION.accessToken}&${ts}`)
      .digest("base64");
    expect(form.get("_sig")).toBe(expectedSig);

    const unmarkRes = await collectDoubanItem({
      actionId: "unmark:tv:36640248",
      itemId: "1396",
      sk: "",
      userId: "",
    });
    expect(unmarkRes).toEqual({ message: "已取消收藏", refresh: true });
    expect(calls[1]?.url).toBe("https://frodo.douban.com/api/v2/tv/36640248/unmark");
  });

  test("loadMyDoulists and loadMyDoulistCatalog distinguish created vs following and handle doulists & charts", async () => {
    await saveLoginSession(SESSION);
    const urls: string[] = [];
    rs.spyOn(Widget.http, "get").mockImplementation(async (url) => {
      urls.push(url);
      if (url.includes("/owned_doulists")) {
        return {
          statusCode: 200,
          headers: {},
          data: {
            start: 0,
            count: 50,
            total: 2,
            doulists: [
              { id: "1001", type: "doulist", title: "我的科幻片单", category: "movie", items_count: 12 },
              { id: "1002", type: "doulist", title: "我的书单", category: "book", items_count: 5 },
            ],
          },
        } as never;
      }
      if (url.includes("/following_doulists")) {
        return {
          statusCode: 200,
          headers: {},
          data: {
            start: 0,
            count: 50,
            total: 1,
            doulists: [
              {
                id: "ECJUO3L7I",
                type: "chart",
                title: "美国悬疑片榜",
                uri: "douban://douban.com/subject_collection/ECJUO3L7I",
                category: "movie",
                items_count: 20,
              },
            ],
          },
        } as never;
      }
      if (url.includes("/doulist/1001/posts")) {
        return {
          statusCode: 200,
          headers: {},
          data: {
            start: 0,
            count: 20,
            total: 1,
            items: [
              {
                id: "p1",
                content: {
                  subject: { id: "1292052", type: "movie", title: "肖申克的救赎", year: "1994" },
                },
              },
            ],
          },
        } as never;
      }
      if (url.includes("/subject_collection/ECJUO3L7I/items")) {
        return {
          statusCode: 200,
          headers: {},
          data: {
            subject_collection_items: [{ id: 1291546, type: "movie", title: "霸王别姬", year: "1993" }],
            total: 1,
          },
        } as never;
      }
      throw new Error(`unexpected url: ${url}`);
    });
    rs.spyOn(Widget.tmdb, "get").mockRejectedValue(new Error("skip"));

    const createdOptions = await loadMyDoulists({ kind: "created", doulistId: "", page: "1", sk: "", userId: "" });
    expect(createdOptions).toEqual([{ title: "我的科幻片单", value: "doulist:1001" }]);

    const createdItems = await loadMyDoulistCatalog({
      kind: "created",
      doulistId: "",
      page: "1",
      sk: "",
      userId: "",
    });
    expect(createdItems.map((i) => i.title)).toEqual(["肖申克的救赎"]);

    const followingOptions = await loadMyDoulists({ kind: "following", doulistId: "", page: "1", sk: "", userId: "" });
    expect(followingOptions).toEqual([{ title: "美国悬疑片榜", value: "collection:ECJUO3L7I" }]);

    // Passing stale created doulistId when kind switched to following falls back to first following doulist
    const followingItems = await loadMyDoulistCatalog({
      kind: "following",
      doulistId: "doulist:1001",
      page: "1",
      sk: "",
      userId: "",
    });
    expect(followingItems.map((i) => i.title)).toEqual(["霸王别姬"]);
    expect(urls.some((u) => u.includes("/owned_doulists"))).toBe(true);
    expect(urls.some((u) => u.includes("/following_doulists"))).toBe(true);
  });

  test("automatically refreshes token on code 106 and clears session on code 119", async () => {
    await saveLoginSession({
      ...SESSION,
      refreshedAt: Date.now() - TOKEN_REFRESH_INTERVAL_MS - 1000,
    });

    let refreshCalls = 0;
    rs.spyOn(Widget.http, "post").mockImplementation(async (url) => {
      if (url === "https://frodo.douban.com/service/auth2/token") {
        refreshCalls += 1;
        return {
          statusCode: 200,
          headers: {},
          data: {
            access_token: "tok_refreshed_999",
            refresh_token: "ref_refreshed_999",
            expires_in: 7776000,
            douban_user_id: SESSION.userId,
            douban_user_name: SESSION.userName,
          },
        } as never;
      }
      throw new Error(`unexpected post: ${url}`);
    });
    let authUsed = "";
    rs.spyOn(Widget.http, "get").mockImplementation(async (_url, opts) => {
      authUsed = opts?.headers?.Authorization ?? "";
      return { statusCode: 200, headers: {}, data: { start: 0, count: 20, total: 0, interests: [] } } as never;
    });

    await loadMyCollections({ status: "mark", type: "all", page: "1", sk: "", userId: "" });
    expect(refreshCalls).toBe(1);
    expect(authUsed).toBe("Bearer tok_refreshed_999");
    expect((await getLoginSession())?.accessToken).toBe("tok_refreshed_999");

    // Reactive refresh fails with 119 -> clears session and marks expired
    rs.restoreAllMocks();
    rs.spyOn(Widget.http, "get").mockResolvedValue({
      statusCode: 200,
      headers: {},
      data: { code: 106, msg: "access_token_has_expired" },
    } as never);
    rs.spyOn(Widget.http, "post").mockResolvedValue({
      statusCode: 200,
      headers: {},
      data: { code: 119, msg: "invalid_refresh_token" },
    } as never);

    await expect(loadMyCollections({ status: "mark", type: "all", page: "1", sk: "", userId: "" })).rejects.toThrow(
      "失效",
    );
    expect(await getLoginSession()).toBeNull();
    expect(await isLoginExpired()).toBe(true);
  });

  test("stale refresh failure does not delete a newly stored session", async () => {
    const newerSession: DoubanLoginSession = {
      ...SESSION,
      accessToken: "tok_new_account",
      refreshToken: "ref_new_account",
      userId: "999888777",
      userName: "NewUser",
    };
    await saveLoginSession(SESSION);
    rs.spyOn(Widget.http, "post").mockImplementation(async () => {
      // Simulate user signing into a new account while the old refresh is in flight
      await saveLoginSession(newerSession);
      return {
        statusCode: 200,
        headers: {},
        data: { code: 119, msg: "invalid_refresh_token" },
      } as never;
    });

    await expect(refreshDoubanSession(SESSION)).rejects.toThrow("失效");
    expect(await getLoginSession()).toMatchObject({
      accessToken: "tok_new_account",
      userId: "999888777",
    });
    expect(await isLoginExpired()).toBe(false);
  });

  test("buildDoubanItemActions hides actions when logged out and only shows unmark when collected", () => {
    expect(buildDoubanItemActions(1292052, "movie", { loggedIn: false })).toBeUndefined();
    expect(buildDoubanItemActions(1292052, "movie")).toBeUndefined();

    // Logged in, not collected: no unmark action
    expect(buildDoubanItemActions(1292052, "movie", { loggedIn: true })?.map((a) => a.id)).toEqual([
      "mark:movie:1292052",
      "done:movie:1292052",
    ]);
    expect(buildDoubanItemActions(36640248, "tv", { loggedIn: true })?.map((a) => a.id)).toEqual([
      "mark:tv:36640248",
      "doing:tv:36640248",
      "done:tv:36640248",
    ]);

    // Logged in, already collected: mutually exclusive states + unmark
    expect(
      buildDoubanItemActions(1292052, "movie", { loggedIn: true, currentStatus: "mark" })?.map((a) => a.id),
    ).toEqual(["done:movie:1292052", "unmark:movie:1292052"]);
    expect(
      buildDoubanItemActions(1292052, "movie", { loggedIn: true, currentStatus: "done" })?.map((a) => a.id),
    ).toEqual(["mark:movie:1292052", "unmark:movie:1292052"]);
    expect(
      buildDoubanItemActions(36640248, "tv", { loggedIn: true, currentStatus: "doing" })?.map((a) => a.id),
    ).toEqual(["mark:tv:36640248", "done:tv:36640248", "unmark:tv:36640248"]);
  });

  test("local interest cache syncs after mark/unmark and reflects in subsequent catalog actions", async () => {
    await saveLoginSession(SESSION);
    rs.spyOn(Widget.http, "post").mockResolvedValue({
      statusCode: 200,
      headers: {},
      data: { status: "mark" },
    } as never);
    rs.spyOn(Widget.http, "get").mockResolvedValue({
      statusCode: 200,
      headers: {},
      data: {
        subject_collection_items: [
          { id: 1292052, type: "movie", title: "肖申克的救赎", year: "1994" },
          { id: 1291546, type: "movie", title: "霸王别姬", year: "1993", interest: { status: "done" } },
        ],
        total: 2,
      },
    } as never);
    rs.spyOn(Widget.tmdb, "get").mockRejectedValue(new Error("skip"));

    // Mark 1292052 as wish -> cached locally
    await collectDoubanItem({ actionId: "mark:movie:1292052", itemId: "1292052", sk: "", userId: "" });
    const items = await loadDefaultCatalog({ collectionId: "movie_top250", page: "1", sk: "", userId: "" });
    expect(items[0]?.actions?.map((a) => a.id)).toEqual(["done:movie:1292052", "unmark:movie:1292052"]);
    expect(items[1]?.actions?.map((a) => a.id)).toEqual(["mark:movie:1291546", "unmark:movie:1291546"]);

    // Unmark 1292052 -> removed from cache -> unmark disappears
    await collectDoubanItem({ actionId: "unmark:movie:1292052", itemId: "1292052", sk: "", userId: "" });
    const afterUnmark = await loadDefaultCatalog({ collectionId: "movie_top250", page: "1", sk: "", userId: "" });
    expect(afterUnmark[0]?.actions?.map((a) => a.id)).toEqual(["mark:movie:1292052", "done:movie:1292052"]);
  });
});

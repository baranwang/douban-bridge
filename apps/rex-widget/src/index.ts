import { catalogQuerySchema } from "@douban-bridge/contracts";
import {
  COLLECTION_CONFIGS,
  MOVIE_GENRE_CONFIGS,
  MOVIE_YEARLY_RANKING_ID,
  TV_GENRE_CONFIGS,
  TV_YEARLY_RANKING_ID,
  YEARLY_RANKINGS,
  type YearlyRankingId,
} from "@douban-bridge/contracts/collections";
import { handleCollectDoubanItem } from "./actions";
import {
  clearLoginSession,
  createLoggedOutMarker,
  DOUBAN_CALLBACK_SESSION_PARAM,
  DOUBAN_LOGIN_URL,
  DOUBAN_SESSION_GLOBAL_PARAM,
  extractCallbackSessionParam,
  getLoginSession,
  getOrCreateDeviceId,
  isLoginExpired,
  parseLoginSession,
  STORAGE_KEYS,
  safeI18n,
  saveLoginSession,
  serializeLoginSession,
  setSyncedSeed,
  syncLoginSessionFromGlobalParams,
} from "./auth";
import {
  loadCatalog,
  loadMyCollections as loadMyCollectionsFromCloud,
  loadMyDoulistItems,
  loadRecommend,
  loadSearch as searchFromCloud,
} from "./cloud";
import {
  clearMyDoulistsCache,
  fetchMyDoulistOptions,
  fetchSelectedCollectionOptions,
  fetchSubCollectionOptions,
  fetchYearlyRankingOptions,
  resolveMyDoulistTarget,
  resolveSelectedCollectionId,
  resolveSubCollectionId,
} from "./dynamic-options";
import { type DoubanDoulistKind, type DoubanInterestStatus, FrodoApiError, refreshDoubanSession } from "./frodo";

const widgetVersion = (() => {
  if (process.env.NODE_ENV === "production") {
    return process.env.PACKAGE_VERSION || "0.1.0";
  }
  const date = new Date();
  return `0.0.0-${[date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()]
    .map((item) => item.toString().padStart(2, "0"))
    .join("")}`;
})();

const TV_RECOMMEND_SUB_GENRES = new Map<string, WidgetModuleParamOption[]>([
  [
    "电视剧",
    [
      { title: "全部", value: "电视剧" },
      ...[
        "喜剧",
        "爱情",
        "悬疑",
        "动画",
        "武侠",
        "古装",
        "家庭",
        "犯罪",
        "科幻",
        "恐怖",
        "历史",
        "战争",
        "动作",
        "冒险",
        "传记",
        "剧情",
        "奇幻",
        "惊悚",
        "灾难",
        "歌舞",
        "音乐",
      ].map((item) => ({ title: item, value: item })),
    ],
  ],
  [
    "综艺",
    [
      { title: "全部", value: "综艺" },
      ...["真人秀", "脱口秀", "音乐", "歌舞"].map((item) => ({ title: item, value: item })),
    ],
  ],
]);

function pageSkip(page?: string | number) {
  const value = Number(page ?? 1);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error("Invalid page");
  return (value - 1) * 20;
}

async function queryFromParams(params: { collectionId: string; subCollectionId?: string; page?: string | number }) {
  const skip = pageSkip(params.page);
  const targetId = await resolveSubCollectionId(params.collectionId, params.subCollectionId);
  return catalogQuerySchema.parse({ collectionId: targetId, skip });
}

async function syncGlobalSession(raw?: string): Promise<void> {
  if (await syncLoginSessionFromGlobalParams(raw)) {
    clearMyDoulistsCache();
  }
}

const loadCatalogForWidget = async (
  params: DoubanBridge.GlobalParams & {
    collectionId: string;
    subCollectionId?: string;
    page?: string | number;
  },
) => {
  await syncGlobalSession(params.doubanSession);
  return loadCatalog(await queryFromParams(params), (params.sk ?? "").trim(), params.userId ?? "");
};

loadDefaultCatalog = loadCatalogForWidget;
loadGenreCatalog = loadCatalogForWidget;
loadYearlyCatalog = loadCatalogForWidget;

loadSelectedCatalog = async (params) => {
  await syncGlobalSession(params.doubanSession);
  const skip = pageSkip(params.page);
  const type: "movie" | "tv" = params.type === "tv" ? "tv" : "movie";
  const collectionId = await resolveSelectedCollectionId(type, params.collectionId);
  if (!collectionId) return [];
  return loadCatalog(catalogQuerySchema.parse({ collectionId, skip }), (params.sk ?? "").trim(), params.userId ?? "");
};

loadMovieYearlyRankings = () => fetchYearlyRankingOptions(MOVIE_YEARLY_RANKING_ID);
loadTvYearlyRankings = () => fetchYearlyRankingOptions(TV_YEARLY_RANKING_ID);

loadSubCollections = async (params) => fetchSubCollectionOptions(params.collectionId);

loadSelectedCollections = async (params) => fetchSelectedCollectionOptions(params.type === "tv" ? "tv" : "movie");

loadTvRecommendSubGenres = (params) => TV_RECOMMEND_SUB_GENRES.get(String(params.genre ?? "").trim()) ?? [];

function recommendTags(params: { genre?: string; subGenre?: string; region?: string; year?: string; tag?: string }) {
  const genre = String(params.genre ?? "").trim();
  const subGenre = String(params.subGenre ?? "").trim();
  const allowedSubGenres = TV_RECOMMEND_SUB_GENRES.get(genre);
  const primaryGenre = allowedSubGenres
    ? allowedSubGenres.some((option) => option.value === subGenre)
      ? subGenre
      : genre
    : genre;
  return [primaryGenre, params.region, params.year, params.tag]
    .flatMap((value) => String(value ?? "").split(/[,，]/))
    .map((item) => item.trim())
    .filter(Boolean)
    .join(",");
}

const loadRecommendForWidget = async (
  type: "movie" | "tv",
  params: DoubanBridge.GlobalParams & (LoadMovieRecommendCatalogParams | LoadTvRecommendCatalogParams),
) => {
  await syncGlobalSession(params.doubanSession);
  return loadRecommend(
    type,
    recommendTags(params),
    String(params.sort ?? "T").trim() || "T",
    pageSkip(params.page),
    (params.sk ?? "").trim(),
    params.userId ?? "",
  );
};

loadMovieRecommendCatalog = (params) => loadRecommendForWidget("movie", params);
loadTvRecommendCatalog = (params) => loadRecommendForWidget("tv", params);

loadSearch = async (params) => {
  await syncGlobalSession(params.doubanSession);
  return searchFromCloud(
    (params.keyword || String(Reflect.get(params, "query") ?? "")).trim(),
    (params.sk ?? "").trim(),
    params.userId ?? "",
  );
};

function normalizeInterestStatus(value?: string): DoubanInterestStatus {
  if (value === "doing" || value === "done" || value === "mark") return value;
  if (value === "do") return "doing";
  if (value === "collect") return "done";
  return "mark";
}

function normalizeCollectionType(value?: string): "all" | "movie" | "tv" {
  if (value === "movie" || value === "tv") return value;
  return "all";
}

function normalizeDoulistKind(value?: string): DoubanDoulistKind {
  return value === "following" ? "following" : "created";
}

loadMyCollections = async (params) => {
  await syncGlobalSession(params.doubanSession);
  return loadMyCollectionsFromCloud(
    normalizeInterestStatus(params.status),
    normalizeCollectionType(params.type),
    pageSkip(params.page),
    (params.sk ?? "").trim(),
    params.userId ?? "",
  );
};

loadMyDoulists = async (params) => {
  await syncGlobalSession(params.doubanSession);
  return fetchMyDoulistOptions(normalizeDoulistKind(params.kind));
};

loadMyDoulistCatalog = async (params) => {
  await syncGlobalSession(params.doubanSession);
  const session = await getLoginSession();
  if (!session) {
    const expired = await isLoginExpired();
    throw new Error(safeI18n(expired ? "豆瓣登录已失效，请重新登录" : "请先在插件设置中登录豆瓣账号"));
  }
  const kind = normalizeDoulistKind(params.kind);
  const target = await resolveMyDoulistTarget(kind, params.doulistId);
  if (!target) return [];
  return loadMyDoulistItems(target, pageSkip(params.page), (params.sk ?? "").trim(), params.userId ?? "");
};

refreshMyDoulists = async (params) => {
  await syncGlobalSession(params?.doubanSession);
  clearMyDoulistsCache();
  return { message: safeI18n("已刷新豆列列表"), refresh: true };
};

loginDouban = async (params) => {
  const record = (params ?? {}) as Record<string, string | undefined>;
  const isCallback = Boolean(
    record.callbackUrl ||
      record[DOUBAN_CALLBACK_SESSION_PARAM] !== undefined ||
      record[STORAGE_KEYS.loginSession] !== undefined,
  );
  if (isCallback) {
    const rawSession = extractCallbackSessionParam(record);
    const parsed = parseLoginSession(rawSession);
    if (!parsed) {
      return { message: safeI18n("登录回调数据无效，请重新登录") };
    }
    const session = { ...parsed, udid: parsed.udid || (await getOrCreateDeviceId()) };
    const serialized = serializeLoginSession(session);
    await saveLoginSession(session, serialized);
    clearMyDoulistsCache();
    return {
      globalParams: { [DOUBAN_SESSION_GLOBAL_PARAM]: serialized },
      refresh: true,
      message: session.userName ? `${safeI18n("已登录豆瓣账号")}：${session.userName}` : safeI18n("已登录豆瓣账号"),
    };
  }

  clearMyDoulistsCache();
  return {
    openUrl: DOUBAN_LOGIN_URL,
    title: safeI18n("登录豆瓣"),
    callbackAction: "login",
  };
};

refreshDoubanLogin = async (params) => {
  await syncGlobalSession(params?.doubanSession);
  const session = await getLoginSession();
  if (!session) {
    const expired = await isLoginExpired();
    return { message: safeI18n(expired ? "豆瓣登录已失效，请重新登录" : "当前未登录豆瓣账号") };
  }
  try {
    const refreshed = await refreshDoubanSession(session);
    const serialized = serializeLoginSession(refreshed);
    await saveLoginSession(refreshed, serialized);
    clearMyDoulistsCache();
    return {
      globalParams: { [DOUBAN_SESSION_GLOBAL_PARAM]: serialized },
      refresh: true,
      message: safeI18n("已刷新并同步豆瓣登录态"),
    };
  } catch (error) {
    if (
      error instanceof FrodoApiError &&
      (error.code === 119 || error.code === 123 || error.code === 103 || error.code === 106)
    ) {
      const marker = createLoggedOutMarker();
      await setSyncedSeed(marker);
      clearMyDoulistsCache();
      return {
        globalParams: { [DOUBAN_SESSION_GLOBAL_PARAM]: marker },
        refresh: true,
        message: error.message,
      };
    }
    return {
      message: error instanceof Error ? error.message : safeI18n("豆瓣登录续期失败，请稍后重试"),
    };
  }
};

logoutDouban = async (params) => {
  await syncGlobalSession(params?.doubanSession);
  const session = await getLoginSession();
  const hasGlobalSession = Boolean(parseLoginSession(params?.doubanSession));
  if (!session && !hasGlobalSession) {
    return { message: safeI18n("当前未登录豆瓣账号") };
  }
  const marker = createLoggedOutMarker();
  await clearLoginSession(false);
  await setSyncedSeed(marker);
  clearMyDoulistsCache();
  return {
    globalParams: { [DOUBAN_SESSION_GLOBAL_PARAM]: marker },
    message: safeI18n("已退出豆瓣登录"),
    refresh: true,
  };
};

collectDoubanItem = async (params) => {
  await syncGlobalSession(params.doubanSession);
  return handleCollectDoubanItem(params);
};

function enumOptions(items: { id: string; name: string }[]) {
  return items.map((item) => ({ title: item.name, value: item.id }));
}

const i18n = {
  "zh-Hant": {
    密钥: "密鑰",
    榜单: "排行榜",
    页码: "頁碼",
    分类: "分類",
    年度: "年度",
    最新年度: "最新年度",
    类型: "類型",
    电影: "電影",
    剧集: "劇集",
    全部影视: "全部影視",
    状态: "狀態",
    想看: "想看",
    在看: "在看",
    看过: "看過",
    豆瓣榜单: "豆瓣排行榜",
    "豆瓣电影、剧集排行榜": "豆瓣電影、劇集排行榜",
    电影类型榜: "電影類型排行榜",
    剧集类型榜: "劇集類型排行榜",
    豆瓣年度评分最高电影: "豆瓣年度最高評分電影",
    豆瓣年度评分最高剧集: "豆瓣年度最高評分劇集",
    豆瓣精选榜单: "豆瓣精選排行榜",
    我的收藏: "我的收藏",
    我的豆列: "我的豆列",
    豆列: "豆列",
    我创建的: "我建立的",
    我关注的: "我關注的",
    刷新豆列: "重新整理豆列",
    豆瓣登录态: "豆瓣登入狀態",
    登录豆瓣: "登入豆瓣",
    刷新豆瓣登录: "重新整理豆瓣登入",
    退出豆瓣登录: "登出豆瓣",
    已登录豆瓣账号: "已登入豆瓣帳號",
    已刷新并同步豆瓣登录态: "已重新整理並同步豆瓣登入狀態",
    "登录回调数据无效，请重新登录": "登入回呼資料無效，請重新登入",
    "豆瓣登录续期失败，请稍后重试": "豆瓣登入續期失敗，請稍後重試",
    标为想看: "標為想看",
    标为在看: "標為在看",
    标为看过: "標為看過",
    取消收藏: "取消收藏",
    已标记为想看: "已標記為想看",
    已标记为在看: "已標記為在看",
    已标记为看过: "已標記為看過",
    已取消收藏: "已取消收藏",
    已刷新豆列列表: "已重新整理豆列清單",
    当前未登录豆瓣账号: "目前未登入豆瓣帳號",
    已退出豆瓣登录: "已登出豆瓣帳號",
    请先在插件设置中登录豆瓣账号: "請先在插件設定中登入豆瓣帳號",
    "豆瓣登录已失效，请重新登录": "豆瓣登入已失效，請重新登入",
    搜索: "搜尋",
    搜索关键词: "搜尋關鍵字",
    自定义标签: "自訂標籤",
  },
  en: {
    密钥: "Secret Key",
    榜单: "Chart",
    页码: "Page",
    分类: "Category",
    年度: "Year",
    最新年度: "Latest",
    类型: "Type",
    电影: "Movies",
    剧集: "TV Shows",
    全部影视: "All Video",
    状态: "Status",
    想看: "Wish",
    在看: "Watching",
    看过: "Watched",
    豆瓣榜单: "Douban Charts",
    "豆瓣电影、剧集排行榜": "Douban movie and TV charts",
    电影类型榜: "Movies by Genre",
    剧集类型榜: "TV Shows by Genre",
    豆瓣年度评分最高电影: "Douban's Top-Rated Movies by Year",
    豆瓣年度评分最高剧集: "Douban's Top-Rated TV Shows by Year",
    豆瓣精选榜单: "Douban Featured Charts",
    我的收藏: "My Collections",
    我的豆列: "My Doulists",
    豆列: "Doulist",
    我创建的: "Created by Me",
    我关注的: "Following",
    刷新豆列: "Refresh Doulists",
    豆瓣登录态: "Douban Session",
    登录豆瓣: "Sign in to Douban",
    刷新豆瓣登录: "Refresh Douban Login",
    退出豆瓣登录: "Sign out of Douban",
    已登录豆瓣账号: "Signed in to Douban",
    已刷新并同步豆瓣登录态: "Douban session refreshed and synced",
    "登录回调数据无效，请重新登录": "Invalid login callback data, please sign in again",
    "豆瓣登录续期失败，请稍后重试": "Failed to refresh Douban session, please try again later",
    标为想看: "Mark as Wish",
    标为在看: "Mark as Watching",
    标为看过: "Mark as Watched",
    取消收藏: "Remove from Collection",
    已标记为想看: "Marked as Wish",
    已标记为在看: "Marked as Watching",
    已标记为看过: "Marked as Watched",
    已取消收藏: "Removed from Collection",
    已刷新豆列列表: "Doulists refreshed",
    当前未登录豆瓣账号: "Not signed in to Douban",
    已退出豆瓣登录: "Signed out of Douban",
    请先在插件设置中登录豆瓣账号: "Please sign in to Douban in widget settings first",
    "豆瓣登录已失效，请重新登录": "Douban session expired, please sign in again",
    搜索: "Search",
    搜索关键词: "Search Query",
    自定义标签: "Custom Tag",
  },
};

const RECOMMEND_REGION = [
  { title: "全部", value: "" },
  ...[
    "华语",
    "欧美",
    "国外",
    "韩国",
    "日本",
    "大陆",
    "香港",
    "美国",
    "英国",
    "泰国",
    "台湾",
    "意大利",
    "法国",
    "德国",
    "西班牙",
    "俄罗斯",
    "瑞典",
    "巴西",
    "丹麦",
    "印度",
    "加拿大",
    "爱尔兰",
    "澳大利亚",
  ].map((item) => ({ title: item, value: item })),
];

const RECOMMEND_SORT = [
  { title: "综合排序", value: "T" },
  { title: "近期热度", value: "U" },
  { title: "首播时间", value: "R" },
  { title: "高分优先", value: "S" },
];

const RECOMMEND_YEAR = [
  { title: "全部", value: "" },
  ...[
    "2020年代",
    "2026",
    "2025",
    "2024",
    "2023",
    "2022",
    "2021",
    "2020",
    "2019",
    "2010年代",
    "2000年代",
    "90年代",
    "80年代",
    "70年代",
    "60年代",
    "更早",
  ].map((item) => ({ title: item, value: item })),
];

const PAGE = { name: "page", title: "页码", type: "page", value: "1" } satisfies WidgetModuleParam;
const SUB_COLLECTION_PARAM = {
  name: "subCollectionId",
  title: "分类",
  type: "enumeration",
  dynamicOptions: {
    functionName: "loadSubCollections",
    dependsOn: ["collectionId"],
  },
} satisfies WidgetModuleParam;

const RECOMMEND_FILTERS: WidgetModuleParam[] = [
  { name: "region", title: "地区", type: "enumeration", enumOptions: RECOMMEND_REGION },
  { name: "sort", title: "排序", type: "enumeration", value: "T", enumOptions: RECOMMEND_SORT },
  { name: "year", title: "年代", type: "enumeration", enumOptions: RECOMMEND_YEAR },
  {
    name: "tag",
    title: "自定义标签",
    description: "多个标签用逗号分隔",
    type: "input",
  },
  PAGE,
];

function genreModule(id: string, title: string, configs: { id: string; name: string }[]): WidgetModule {
  return {
    id,
    title,
    functionName: "loadGenreCatalog",
    params: [
      {
        name: "collectionId",
        title: "榜单",
        type: "enumeration",
        value: configs[0]?.id,
        enumOptions: enumOptions(configs),
      },
      SUB_COLLECTION_PARAM,
      PAGE,
    ],
  };
}

function yearlyModule(
  id: string,
  title: string,
  rankingId: YearlyRankingId,
  optionsLoader: "loadMovieYearlyRankings" | "loadTvYearlyRankings",
): WidgetModule {
  const rankings = YEARLY_RANKINGS[rankingId];
  return {
    id,
    title,
    functionName: "loadYearlyCatalog",
    params: [
      {
        name: "collectionId",
        title: "年度",
        type: "enumeration",
        value: rankingId,
        enumOptions: [{ title: "最新年度", value: rankingId }, ...enumOptions(rankings)],
        dynamicOptions: {
          functionName: optionsLoader,
        },
      },
      SUB_COLLECTION_PARAM,
      PAGE,
    ],
  };
}

WidgetMetadata = {
  id: "douban.bridge",
  title: process.env.NODE_ENV === "production" ? "豆瓣榜单" : "豆瓣榜单 (测试)",
  description: "豆瓣电影、剧集排行榜、我的收藏与我的豆列",
  author: "Baran",
  site: "https://douban-bridge.baran.wang/rex",
  version: widgetVersion,
  requiredVersion: "0.0.6",
  iconurl: "https://fastly.jsdelivr.net/gh/baranwang/douban-bridge@main/icon.png",
  globalParams: [
    { name: "sk", title: "密钥", description: "点击上方网站获取密钥，开启完整功能", type: "input" },
    {
      name: "userId",
      title: "用户 ID",
      type: "userId",
    },
    {
      name: DOUBAN_SESSION_GLOBAL_PARAM,
      title: "豆瓣登录态",
      type: "input",
      belongTo: {
        paramName: "sk",
        value: ["__douban_internal_session__"],
      },
    },
  ],
  globalActions: [
    { id: "login", title: "登录豆瓣", functionName: "loginDouban" },
    { id: "refreshLogin", title: "刷新豆瓣登录", functionName: "refreshDoubanLogin" },
    { id: "logout", title: "退出豆瓣登录", functionName: "logoutDouban" },
  ],
  i18n,
  modules: [
    ...COLLECTION_CONFIGS.filter((item) => !item.hasGenre).map<WidgetModule>((item) => ({
      id: item.id,
      title: item.name,
      functionName: "loadDefaultCatalog",
      params: [{ name: "collectionId", title: "榜单", type: "constant", value: item.id }, PAGE],
    })),
    genreModule("movie_genre", "电影类型榜", MOVIE_GENRE_CONFIGS),
    genreModule("tv_genre", "剧集类型榜", TV_GENRE_CONFIGS),
    yearlyModule("movie_yearly", "豆瓣年度评分最高电影", MOVIE_YEARLY_RANKING_ID, "loadMovieYearlyRankings"),
    yearlyModule("tv_yearly", "豆瓣年度评分最高剧集", TV_YEARLY_RANKING_ID, "loadTvYearlyRankings"),
    {
      id: "selected_collections",
      title: "豆瓣精选榜单",
      functionName: "loadSelectedCatalog",
      params: [
        {
          name: "type",
          title: "类型",
          type: "enumeration",
          value: "movie",
          enumOptions: [
            { title: "电影", value: "movie" },
            { title: "剧集", value: "tv" },
          ],
        },
        {
          name: "collectionId",
          title: "榜单",
          type: "enumeration",
          dynamicOptions: {
            functionName: "loadSelectedCollections",
            dependsOn: ["type"],
          },
        },
        PAGE,
      ],
    },
    {
      id: "my_collections",
      title: "我的收藏",
      functionName: "loadMyCollections",
      cacheDuration: 60,
      params: [
        {
          name: "status",
          title: "状态",
          type: "enumeration",
          value: "mark",
          enumOptions: [
            { title: "想看", value: "mark" },
            { title: "在看", value: "doing" },
            { title: "看过", value: "done" },
          ],
        },
        {
          name: "type",
          title: "类型",
          type: "enumeration",
          value: "all",
          enumOptions: [
            { title: "全部影视", value: "all" },
            { title: "电影", value: "movie" },
            { title: "剧集", value: "tv" },
          ],
        },
        PAGE,
      ],
    },
    {
      id: "my_doulists",
      title: "我的豆列",
      functionName: "loadMyDoulistCatalog",
      cacheDuration: 120,
      editActions: [{ id: "refresh_doulists", title: "刷新豆列", functionName: "refreshMyDoulists" }],
      params: [
        {
          name: "kind",
          title: "分类",
          type: "enumeration",
          value: "created",
          enumOptions: [
            { title: "我创建的", value: "created" },
            { title: "我关注的", value: "following" },
          ],
        },
        {
          name: "doulistId",
          title: "豆列",
          type: "enumeration",
          dynamicOptions: {
            functionName: "loadMyDoulists",
            dependsOn: ["kind"],
          },
        },
        PAGE,
      ],
    },
    {
      id: "movie_recommend",
      title: "电影推荐",
      functionName: "loadMovieRecommendCatalog",
      params: [
        {
          name: "genre",
          title: "类型",
          type: "enumeration",
          enumOptions: [
            { title: "全部", value: "" },
            ...[
              "喜剧",
              "爱情",
              "动作",
              "科幻",
              "动画",
              "悬疑",
              "犯罪",
              "惊悚",
              "冒险",
              "音乐",
              "历史",
              "奇幻",
              "恐怖",
              "战争",
              "传记",
              "歌舞",
              "武侠",
              "灾难",
              "西部",
              "纪录片",
              "短片",
            ].map((item) => ({ title: item, value: item })),
          ],
        },
        ...RECOMMEND_FILTERS,
      ],
    },
    {
      id: "tv_recommend",
      title: "剧集推荐",
      functionName: "loadTvRecommendCatalog",
      params: [
        {
          name: "genre",
          title: "类型",
          type: "enumeration",
          value: "",
          enumOptions: [
            { title: "全部", value: "" },
            { title: "剧集", value: "电视剧" },
            { title: "综艺", value: "综艺" },
          ],
        },
        {
          name: "subGenre",
          title: "分类",
          type: "enumeration",
          belongTo: {
            paramName: "genre",
            value: ["电视剧", "综艺"],
          },
          dynamicOptions: {
            functionName: "loadTvRecommendSubGenres",
            dependsOn: ["genre"],
          },
        },
        ...RECOMMEND_FILTERS,
      ],
    },
  ],
  search: {
    id: "search",
    title: "搜索",
    functionName: "loadSearch",
    params: [{ name: "keyword", title: "搜索关键词", type: "input" }],
  },
};

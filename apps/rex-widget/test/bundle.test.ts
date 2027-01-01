import { readFile } from "node:fs/promises";
import { createContext, runInContext } from "node:vm";
import {
  COLLECTION_CONFIGS,
  MOVIE_YEARLY_RANKING_ID,
  TV_YEARLY_RANKING_ID,
} from "@douban-bridge/contracts/collections";
import { describe, expect, test } from "@rstest/core";

const DEFAULT_CATALOG_IDS = COLLECTION_CONFIGS.filter((item) => !item.hasGenre).map((item) => item.id);

const SECRETS = [
  "DOUBAN_API_KEY",
  "TRAKT_CLIENT_SECRET",
  "TMDB_API_KEY",
  "FANART_API_KEY",
  "JWT_SECRET",
  "GITHUB_CLIENT_SECRET",
];

describe("compiled Rex bundle", () => {
  test("Rex bundle has no ESM import, require, core secrets, or Node builtins", async () => {
    const code = await readFile(new URL("../dist/douban-bridge.js", import.meta.url), "utf8");
    expect(/\bimport\s+|require\s*\(/.test(code)).toBe(false);
    for (const name of SECRETS) {
      expect(code.includes(name)).toBe(false);
    }
    expect(/\bfrom\s+["']node:/.test(code)).toBe(false);
    expect(/\brequire\s*\(\s*["'](?:node:|fs|path|http|crypto)/.test(code)).toBe(false);
  });

  test("VM globals, Stremio catalog order, dynamicOptions loaders, and empty cloud page", async () => {
    const code = await readFile(new URL("../dist/douban-bridge.js", import.meta.url), "utf8");
    let local = 0;
    const storage = new Map<string, unknown>();
    const context = createContext({
      console,
      Widget: {
        http: {
          get: async (url: string, options?: { headers?: Record<string, string> }) => {
            if (url.startsWith("https://douban-bridge.baran.wang/")) {
              expect(options?.headers?.Authorization).toBe("Bearer sk_test");
              expect(options?.headers?.["X-User-Id"]).toBe("user-1");
              return { statusCode: 200, data: { items: [] }, headers: {} };
            }
            if (url.includes("/subject_collection/ECIFGECAA")) {
              return {
                statusCode: 200,
                data: {
                  category_tabs: [
                    {
                      category: "2027",
                      items: [
                        { current: false, id: "EC_2027_MOVIE", name: "华语" },
                        { current: false, id: "EC_2027_FOREIGN", name: "外语" },
                      ],
                    },
                    {
                      category: "2026",
                      items: [
                        { current: true, id: "ECIFGECAA", name: "华语" },
                        { current: false, id: "ECFVF7N6I", name: "外语" },
                      ],
                    },
                  ],
                },
                headers: {},
              };
            }
            if (url.includes("/movie/modules")) {
              return {
                statusCode: 200,
                data: {
                  modules: [
                    {
                      module_name: "movie_selected_chart_collections",
                      data: {
                        selected_collections: [
                          { id: "EC_VM_1", title: "精选专题", is_merged_cover: true, is_official: true },
                        ],
                      },
                    },
                  ],
                },
                headers: {},
              };
            }
            local += 1;
            return { statusCode: 200, data: { items: [] }, headers: {} };
          },
        },
        tmdb: {
          get: async () => {
            local += 1;
            throw new Error("tmdb");
          },
        },
        storage: {
          get: (key: string) => storage.get(key) ?? null,
          set: (key: string, value: unknown) => {
            storage.set(key, value);
          },
          remove: (key: string) => {
            storage.delete(key);
          },
        },
      },
    }) as Record<string, unknown>;

    runInContext(code, context);

    const metadata = context.WidgetMetadata as WidgetMetadata;
    expect(metadata).toBeDefined();
    expect(metadata.requiredVersion).toBe("0.0.6");
    expect(typeof context.loadDefaultCatalog).toBe("function");
    expect(typeof context.loadGenreCatalog).toBe("function");
    expect(typeof context.loadYearlyCatalog).toBe("function");
    expect(typeof context.loadSelectedCatalog).toBe("function");
    expect(typeof context.loadMovieRecommendCatalog).toBe("function");
    expect(typeof context.loadTvRecommendCatalog).toBe("function");
    expect(typeof context.loadSearch).toBe("function");
    expect(typeof context.loadMovieYearlyRankings).toBe("function");
    expect(typeof context.loadTvYearlyRankings).toBe("function");
    expect(typeof context.loadSubCollections).toBe("function");
    expect(typeof context.loadSelectedCollections).toBe("function");
    expect(typeof context.loadTvRecommendSubGenres).toBe("function");
    expect(typeof context.loadMyCollections).toBe("function");
    expect(typeof context.loadMyDoulists).toBe("function");
    expect(typeof context.loadMyDoulistCatalog).toBe("function");
    expect(typeof context.refreshMyDoulists).toBe("function");
    expect(typeof context.loginDouban).toBe("function");
    expect(typeof context.refreshDoubanLogin).toBe("function");
    expect(typeof context.logoutDouban).toBe("function");
    expect(typeof context.collectDoubanItem).toBe("function");
    expect(context.loadDetail).toBeUndefined();
    expect(metadata.search?.functionName).toBe("loadSearch");
    expect(metadata.globalActions?.map((a) => a.functionName)).toEqual([
      "loginDouban",
      "refreshDoubanLogin",
      "logoutDouban",
    ]);
    expect(metadata.globalParams?.some((p) => p.name === "doubanSession" && p.belongTo)).toBe(true);
    expect(metadata.modules.some((m) => m.id === "my_collections")).toBe(true);
    expect(metadata.modules.some((m) => m.id === "my_doulists")).toBe(true);

    const catalogIds = metadata.modules.filter((mod) => mod.functionName === "loadDefaultCatalog").map((mod) => mod.id);
    expect(catalogIds).toEqual(DEFAULT_CATALOG_IDS);

    const movieYearly = metadata.modules.find((mod) => mod.id === "movie_yearly");
    const collectionId = movieYearly?.params?.find((param) => param.name === "collectionId");
    expect(
      collectionId?.enumOptions?.some(
        (option) => option.value === MOVIE_YEARLY_RANKING_ID && option.title === "最新年度",
      ),
    ).toBe(true);
    expect(collectionId?.dynamicOptions).toEqual({ functionName: "loadMovieYearlyRankings" });
    const tvCollectionId = metadata.modules
      .find((mod) => mod.id === "tv_yearly")
      ?.params?.find((param) => param.name === "collectionId");
    expect(tvCollectionId?.enumOptions?.some((option) => option.value === TV_YEARLY_RANKING_ID)).toBe(true);
    expect(tvCollectionId?.dynamicOptions).toEqual({ functionName: "loadTvYearlyRankings" });

    const loadDefault = context.loadDefaultCatalog as (params: Record<string, unknown>) => Promise<VideoItem[]>;
    const items = await loadDefault({ collectionId: "movie_top250", sk: "sk_test", userId: "user-1" });
    expect(items).toHaveLength(0);
    expect(local).toBe(0);

    const loadMovieYears = context.loadMovieYearlyRankings as (
      params: Record<string, unknown>,
    ) => Promise<WidgetModuleParamOption[]>;
    const movieYearOptions = await loadMovieYears({});
    expect(movieYearOptions[0]).toEqual({ title: "最新年度", value: MOVIE_YEARLY_RANKING_ID });
    expect(movieYearOptions[1]).toEqual({ title: "豆瓣 2027 评分最高电影", value: "EC_2027_MOVIE" });

    const loadSub = context.loadSubCollections as (
      params: Record<string, unknown>,
    ) => Promise<WidgetModuleParamOption[]>;
    const subOptions = await loadSub({ collectionId: MOVIE_YEARLY_RANKING_ID });
    expect(subOptions).toEqual([
      { title: "华语", value: "EC_2027_MOVIE" },
      { title: "外语", value: "EC_2027_FOREIGN" },
    ]);

    const loadSelected = context.loadSelectedCollections as (
      params: Record<string, unknown>,
    ) => Promise<WidgetModuleParamOption[]>;
    const selectedOptions = await loadSelected({ type: "movie" });
    expect(selectedOptions).toEqual([{ title: "精选专题", value: "EC_VM_1" }]);

    const loadTvSub = context.loadTvRecommendSubGenres as (
      params: Record<string, unknown>,
    ) => WidgetModuleParamOption[];
    expect(loadTvSub({ genre: "综艺" })[0]).toEqual({ title: "全部", value: "综艺" });
  });
});

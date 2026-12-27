import assert from "node:assert/strict";
import test, { describe, mock } from "node:test";
import { app } from "../src/app";
import { api } from "../src/libs/api";
import { TmdbAPI } from "../src/libs/api/tmdb";
import { getCatalogs } from "../src/libs/catalog";
import { MOVIE_YEARLY_RANKING_ID, TV_YEARLY_RANKING_ID } from "../src/libs/collections";
import { getCatalogPage } from "../src/services/catalog";
import { withTestContext } from "./context";

const origin = "https://douban-bridge.baran.wang";

describe("catalog service", { concurrency: false }, () => {
  test("fills only missing mappings and keeps source order", async () => {
    await withTestContext(async (env) => {
      try {
        await env.KV.put("mediaref:lead:1", JSON.stringify({ tmdbId: 101, imdbId: null, traktId: null }));
        const items = [
          { id: 2, type: "movie", title: "第二项", cover: undefined, year: "2024", description: undefined },
          { id: 1, type: "movie", title: "第一项", cover: undefined, year: "2023", description: undefined },
        ];
        const requested: number[] = [];
        mock.method(api.doubanAPI, "getSubjectCollectionItems", async () => ({
          subject_collection_items: items,
          total: 2,
        }));
        mock.method(api, "findExternalId", async ({ doubanId }: { doubanId: number }) => {
          requested.push(doubanId);
          return { doubanId, tmdbId: null, imdbId: null, traktId: null };
        });
        const result = await getCatalogPage(
          { collectionId: "movie_top250", skip: 0 },
          {
            providers: [],
            origin,
          },
        );
        assert.deepEqual(requested, [2]);
        assert.deepEqual(
          result.map((item) => item.doubanId),
          [2, 1],
        );
        assert.equal(result[1].tmdbId, 101);
        assert.equal(result[0].tmdbId, null);
        assert.deepEqual(result[0].images, { poster: null, background: null, logo: null });
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("empty pages do not call fetchIdMapping", async () => {
    await withTestContext(async () => {
      try {
        let fetchCalls = 0;
        mock.method(api.doubanAPI, "getSubjectCollectionItems", async () => ({
          subject_collection_items: [],
          total: 0,
        }));
        mock.method(api, "fetchIdMapping", async (ids: number[]) => {
          fetchCalls += 1;
          return { mappingCache: new Map(), missingIds: ids };
        });
        const result = await getCatalogPage({ collectionId: "movie_top250", skip: 0 }, { providers: [], origin });
        assert.deepEqual(result, []);
        assert.equal(fetchCalls, 0);
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("a failed match keeps the source item", async () => {
    await withTestContext(async () => {
      try {
        mock.method(api.doubanAPI, "getSubjectCollectionItems", async () => ({
          subject_collection_items: [
            { id: 3, type: "movie", title: "第三项", cover: undefined, year: "2022", description: undefined },
          ],
          total: 1,
        }));
        mock.method(api, "findExternalId", async () => {
          throw new Error("match failed");
        });
        const result = await getCatalogPage({ collectionId: "movie_top250", skip: 0 }, { providers: [], origin });
        assert.equal(result.length, 1);
        assert.equal(result[0].doubanId, 3);
        assert.equal(result[0].title, "第三项");
        assert.equal(result[0].tmdbId, null);
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("tmdb-only config with no image results leaves images null", async () => {
    await withTestContext(async (env) => {
      try {
        await env.KV.put("mediaref:lead:1", JSON.stringify({ tmdbId: 101, imdbId: null, traktId: null }));
        mock.method(api.doubanAPI, "getSubjectCollectionItems", async () => ({
          subject_collection_items: [
            {
              id: 1,
              type: "movie",
              title: "第一项",
              cover: "https://img.example.com/poster.jpg",
              year: "2023",
              description: undefined,
            },
          ],
          total: 1,
        }));
        mock.method(TmdbAPI.prototype, "getSubjectImages", async () => ({
          posters: [],
          backdrops: [],
          logos: [],
        }));
        const result = await getCatalogPage(
          { collectionId: "movie_top250", skip: 0 },
          {
            providers: [{ provider: "tmdb", extra: { apiKey: "test" } }],
            origin,
          },
        );
        assert.equal(result.length, 1);
        assert.deepEqual(result[0].images, { poster: null, background: null, logo: null });
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("a failed TMDB provider falls back without logging a handled error", async () => {
    await withTestContext(async (env) => {
      try {
        let errorCount = 0;
        await env.KV.put("mediaref:lead:1", JSON.stringify({ tmdbId: 101, imdbId: null, traktId: null }));
        mock.method(api.doubanAPI, "getSubjectCollectionItems", async () => ({
          subject_collection_items: [
            {
              id: 1,
              type: "movie",
              title: "第一项",
              cover: "https://img.example.com/poster.jpg",
              year: "2023",
              description: undefined,
            },
          ],
          total: 1,
        }));
        mock.method(console, "error", () => {
          errorCount += 1;
        });
        mock.method(TmdbAPI.prototype, "getSubjectImages", async () => {
          throw new Error("invalid TMDB token");
        });
        const result = await getCatalogPage(
          { collectionId: "movie_top250", skip: 0 },
          {
            providers: [
              { provider: "tmdb", extra: { apiKey: "test" } },
              { provider: "douban", extra: {} },
            ],
            origin,
          },
        );
        assert.equal(result[0].images.poster, "https://img.example.com/poster.jpg");
        assert.equal(result[0].images.background, null);
        assert.equal(result[0].images.logo, null);
        assert.equal(errorCount, 0);
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("cached empty mappings are not rematched on this request", async () => {
    await withTestContext(async (env) => {
      try {
        await env.KV.put("mediaref:lead:1", JSON.stringify({ tmdbId: null, imdbId: null, traktId: null }));
        const requested: number[] = [];
        mock.method(api.doubanAPI, "getSubjectCollectionItems", async () => ({
          subject_collection_items: [
            { id: 1, type: "movie", title: "第一项", cover: undefined, year: "2023", description: undefined },
          ],
          total: 1,
        }));
        mock.method(api, "findExternalId", async ({ doubanId }: { doubanId: number }) => {
          requested.push(doubanId);
          return { doubanId, tmdbId: 999, imdbId: "tt999", traktId: null };
        });
        const result = await getCatalogPage({ collectionId: "movie_top250", skip: 0 }, { providers: [], origin });
        assert.deepEqual(requested, []);
        assert.equal(result[0].tmdbId, null);
        assert.equal(result[0].imdbId, null);
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("yearly ranking virtual ids resolve dynamically from category_tabs and fall back to static enum", async () => {
    await withTestContext(async (env) => {
      try {
        env.DOUBAN_API_KEY = "test-douban-key";
        const requestedCollections: string[] = [];
        mock.method(api.doubanAPI, "getSubjectCollection", async (collectionId: string) => {
          assert.equal(collectionId, "ECIFGECAA");
          return {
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
                items: [{ current: true, id: "ECIFGECAA", name: "华语" }],
              },
            ],
          };
        });
        mock.method(api.doubanAPI, "getSubjectCollectionItems", async (collectionId: string) => {
          requestedCollections.push(collectionId);
          return { subject_collection_items: [], total: 0 };
        });

        await getCatalogPage({ collectionId: MOVIE_YEARLY_RANKING_ID, skip: 0 }, { providers: [], origin });
        assert.deepEqual(requestedCollections, ["EC_2027_MOVIE"]);

        mock.restoreAll();
        mock.method(api.doubanAPI, "getSubjectCollection", async () => {
          throw new Error("douban unavailable");
        });
        mock.method(api.doubanAPI, "getSubjectCollectionItems", async (collectionId: string) => {
          requestedCollections.push(collectionId);
          return { subject_collection_items: [], total: 0 };
        });

        await getCatalogPage({ collectionId: MOVIE_YEARLY_RANKING_ID, skip: 0 }, { providers: [], origin });
        assert.deepEqual(requestedCollections, ["EC_2027_MOVIE", "ECIFGECAA"]);
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("Stremio getCatalogs resolves dynamic latest yearly ranking and unseen dynamic year ids", async () => {
    await withTestContext(async () => {
      try {
        const categoryRequested: string[] = [];
        mock.method(api.doubanAPI, "getYearlyRankings", async (rankingId: string) => {
          if (rankingId === MOVIE_YEARLY_RANKING_ID) {
            return [
              { id: "EC_2027_MOVIE", year: 2027, name: "豆瓣 2027 评分最高电影" },
              { id: "ECIFGECAA", year: 2026, name: "豆瓣 2026 评分最高电影" },
            ];
          }
          return [{ id: "EC_2027_TV", year: 2027, name: "豆瓣 2027 评分最高剧集" }];
        });
        mock.method(api.doubanAPI, "getSubjectCollectionCategory", async (collectionId: string) => {
          categoryRequested.push(collectionId);
          return {
            category: "2027",
            items: [
              { current: true, id: collectionId, name: "华语" },
              { current: false, id: "EC_2027_FOREIGN", name: "外语" },
            ],
          };
        });

        const catalogs = await getCatalogs({
          catalogIds: [MOVIE_YEARLY_RANKING_ID, "EC_2027_TV"],
          dynamicCollections: false,
          imageProviders: [],
        });

        assert.equal(catalogs.length, 2);
        assert.equal(catalogs[0]?.id, MOVIE_YEARLY_RANKING_ID);
        assert.equal(catalogs[0]?.name, "豆瓣 2027 评分最高电影");
        assert.deepEqual(categoryRequested, ["EC_2027_MOVIE"]);
        assert.deepEqual(catalogs[0]?.extra?.find((extra) => extra.name === "genre")?.options, ["华语", "外语"]);
        assert.equal(catalogs[1]?.id, "EC_2027_TV");
        assert.equal(catalogs[1]?.name, "豆瓣 2027 评分最高剧集");
        assert.equal(catalogs[1]?.type, "series");
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("configure SSR embeds dynamically fetched yearly rankings", async () => {
    await withTestContext(async (env, ctx) => {
      try {
        mock.method(api.doubanAPI, "getYearlyRankings", async (rankingId: string) => {
          if (rankingId === MOVIE_YEARLY_RANKING_ID) {
            return [{ id: "EC_2027_MOVIE", year: 2027, name: "豆瓣 2027 评分最高电影" }];
          }
          if (rankingId === TV_YEARLY_RANKING_ID) {
            return [{ id: "EC_2027_TV", year: 2027, name: "豆瓣 2027 评分最高剧集" }];
          }
          return [];
        });

        const response = await app.fetch(new Request(`${env.STREMIO_ORIGIN}/configure`), env, ctx);
        assert.equal(response.status, 200);
        const body = await response.text();
        assert.equal(body.includes("EC_2027_MOVIE"), true);
        assert.equal(body.includes("豆瓣 2027 评分最高电影"), true);
        assert.equal(body.includes("EC_2027_TV"), true);
      } finally {
        mock.restoreAll();
      }
    });
  });
});

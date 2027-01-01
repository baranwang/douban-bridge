import {
  buildFrodoSignedParams,
  encodeFormBody,
  FRODO_API_BASE,
  FRODO_APP_VERSION,
  FRODO_KEY,
  FRODO_SECRET,
  FRODO_USER_AGENT,
  generateFrodoDeviceId,
  isFrodoSignHost,
} from "@douban-bridge/contracts/frodo";
import axios from "axios";
import { load as cheerioLoad } from "cheerio";
import { z } from "zod/v4";
import {
  getLatestYearlyRanking,
  mergeYearlyRankingsFromTabs,
  YEARLY_RANKINGS,
  type YearlyRankingId,
  type YearlyRankingItem,
} from "../../collections";
import { SECONDS_PER_DAY, SECONDS_PER_HOUR, SECONDS_PER_WEEK } from "../../constants";
import { BaseAPI, CacheType } from "../base";
import {
  type DoubanSubjectCollectionCategory,
  doubanModulesSchema,
  doubanSearchSchema,
  doubanSubjectCollectionCategorySchema,
  doubanSubjectCollectionInfoSchema,
  doubanSubjectCollectionSchema,
  doubanSubjectDetailSchema,
} from "./schema";

export class DoubanAPI extends BaseAPI {
  static PAGE_SIZE = 20;

  static BASE_HEADERS = {
    Accept: "application/json",
    "User-Agent": FRODO_USER_AGENT,
  };

  private readonly udid = generateFrodoDeviceId();

  constructor() {
    super({
      baseURL: FRODO_API_BASE,
      headers: {
        ...DoubanAPI.BASE_HEADERS,
      },
    });
    this.axios.interceptors.request.use(async (config) => {
      const finalUri = axios.getUri(config);
      let parsed: URL;
      try {
        parsed = new URL(finalUri);
      } catch {
        return config;
      }
      if (!isFrodoSignHost(parsed.hostname)) {
        return config;
      }
      const method = (config.method ?? "GET").toUpperCase();
      const authHeader =
        typeof config.headers?.Authorization === "string"
          ? config.headers.Authorization
          : typeof config.headers?.authorization === "string"
            ? config.headers.authorization
            : undefined;
      const accessToken = authHeader?.replace(/^Bearer\s+/i, "").trim() || undefined;
      const apiKey = this.apiKey;
      const secret = this.apiSecret;

      if (method === "POST") {
        const existingBody =
          config.data && typeof config.data === "object" && !(config.data instanceof URLSearchParams)
            ? (config.data as Record<string, string | number | boolean | undefined>)
            : {};
        const signed = buildFrodoSignedParams({
          method,
          path: parsed.pathname,
          params: existingBody,
          accessToken,
          udid: this.udid,
          apiKey,
          secret,
          version: FRODO_APP_VERSION,
        });
        config.data = encodeFormBody(signed);
        config.headers.set("Content-Type", "application/x-www-form-urlencoded");
      } else {
        const existingParams =
          config.params && typeof config.params === "object"
            ? (config.params as Record<string, string | number | boolean | undefined>)
            : {};
        config.params = buildFrodoSignedParams({
          method,
          path: parsed.pathname,
          params: existingParams,
          accessToken,
          udid: this.udid,
          apiKey,
          secret,
          version: FRODO_APP_VERSION,
        });
      }
      return config;
    });
  }

  private get apiKey() {
    try {
      return this.context.env.DOUBAN_API_KEY || process.env.DOUBAN_API_KEY || FRODO_KEY;
    } catch {
      return process.env.DOUBAN_API_KEY || FRODO_KEY;
    }
  }

  private get apiSecret() {
    return FRODO_SECRET;
  }

  async search(query: string) {
    const resp = await this.request({
      url: "/search/subjects",
      params: { q: query, type: "movie", need_types: 0, start: 0, count: 12 },
      cache: { type: CacheType.LOCAL, key: `feedback:douban-search:${encodeURIComponent(query)}`, ttl: 300 },
    });
    return doubanSearchSchema.parse(resp).items;
  }

  async getSubjectCollection(collectionId: string) {
    const resp = await this.request({
      url: `/subject_collection/${collectionId}`,
      params: {
        for_mobile: 1,
      },
      cache: {
        key: `subject_collection_info:${collectionId}`,
        ttl: SECONDS_PER_DAY,
      },
    });
    return doubanSubjectCollectionInfoSchema.parse(resp);
  }

  async getYearlyRankings(rankingId: YearlyRankingId): Promise<YearlyRankingItem[]> {
    const fallback = [...YEARLY_RANKINGS[rankingId]];
    const seedId = fallback[0]?.id;
    if (!seedId || !this.apiKey) {
      return fallback;
    }
    try {
      const info = await this.getSubjectCollection(seedId);
      return mergeYearlyRankingsFromTabs(rankingId, info.category_tabs);
    } catch {
      return fallback;
    }
  }

  async getLatestYearlyRanking(rankingId: YearlyRankingId): Promise<YearlyRankingItem | undefined> {
    const items = await this.getYearlyRankings(rankingId);
    return items[0] ?? getLatestYearlyRanking(rankingId);
  }

  async getSubjectCollectionCategory(collectionId: string) {
    const getCacheKey = (collectionId: string) => `subject_collection_category:${collectionId}`;

    const cached = await this.getCache<DoubanSubjectCollectionCategory>(getCacheKey(collectionId), {
      type: CacheType.LOCAL,
    });
    if (cached) {
      return doubanSubjectCollectionCategorySchema.parse(cached);
    }

    // 获取 collection 信息
    const info = await this.getSubjectCollection(collectionId).catch(() => null);
    const tabs = info?.category_tabs ?? [];
    if (tabs.length === 0) {
      return null;
    }

    let category: DoubanSubjectCollectionCategory = null;
    for (const tab of tabs) {
      const isCurrent = tab?.items?.some((item) => item.current);
      if (isCurrent) {
        category = tab;
        break; // 找到当前 category 后不再预热其他 category
      }

      for (const item of tab?.items ?? []) {
        if (item.id) {
          this.setCache(getCacheKey(item.id), tab, {
            type: CacheType.LOCAL,
            ttl: SECONDS_PER_WEEK * 4,
          });
        }
      }
    }

    return category;
  }

  async getSubjectCollectionItems(collectionId: string, skip: string | number = 0) {
    const resp = await this.request({
      url: `/subject_collection/${collectionId}/items`,
      params: {
        start: skip,
        count: DoubanAPI.PAGE_SIZE,
      },
      cache: {
        type: CacheType.LOCAL,
        key: `subject_collection:${collectionId}:${skip}`,
        ttl: SECONDS_PER_HOUR * 2,
      },
    });
    return doubanSubjectCollectionSchema.parse(resp);
  }

  async getSubjectDetail(subjectId: string | number) {
    const resp = await this.request({
      url: `/subject/${subjectId}`,
      cache: {
        type: CacheType.LOCAL,
        key: `subject_detail:${subjectId}`,
        ttl: SECONDS_PER_DAY,
      },
    });
    return doubanSubjectDetailSchema.parse(resp);
  }

  async getSubjectDetailDesc(subjectId: string | number) {
    const resp = await this.request<{ html: string }>({
      url: `/subject/${subjectId}/desc`,
      cache: {
        key: `subject_detail_desc:${subjectId}`,
        ttl: SECONDS_PER_DAY,
        type: CacheType.LOCAL,
      },
    });
    const $ = cheerioLoad(resp.html);
    const info = Array.from($(".subject-desc table").find("tr")).map((el) => {
      const $el = $(el);
      const key = $el.find("td:first-child").text().trim();
      const value = $el.find("td:last-child").text().trim();
      return [key, value];
    });
    return Object.fromEntries(info) as Record<string, string>;
  }

  async getIdByImdbId(imdbId: string) {
    const resp = await this.request<{ id: string }>({
      url: `https://api.douban.com/v2/movie/imdb/${imdbId}`,
      method: "POST",
      data: {},
      cache: {
        key: `douban_id_by_imdb_id:${imdbId}`,
        ttl: SECONDS_PER_DAY,
      },
    });
    return z.coerce.number().parse(resp.id?.split("/")?.pop());
  }

  async getModules(type: "movie" | "tv") {
    const resp = await this.request({
      url: `/${type}/modules`,
      cache: {
        type: CacheType.LOCAL,
        key: `douban_${type}_modules`,
        ttl: SECONDS_PER_DAY,
      },
    });
    return doubanModulesSchema.parse(resp);
  }
}

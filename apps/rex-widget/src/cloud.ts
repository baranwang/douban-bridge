import type { BridgeItem, CatalogQuery } from "@douban-bridge/contracts";
import { catalogQuerySchema, catalogResponseSchema } from "@douban-bridge/contracts";
import type { DoubanSubjectCollectionItem } from "@douban-bridge/contracts/douban";
import { buildDoubanItemActions } from "./actions";
import {
  fetchDoulistPosts,
  fetchRecommendItems,
  fetchSearchItems,
  fetchUserInterests,
  getBasicCatalog,
  type ItemActionContext,
  resolveItemActionContext,
  toVideoItem as toBasicVideoItem,
} from "./basic";
import type { DoubanInterestStatus } from "./frodo";
import { rexFetch } from "./http";

const API_ORIGIN = "https://douban-bridge.baran.wang";
const TMDB_ORIGINAL = "https://image.tmdb.org/t/p/original";

function hostImagePath(url?: string | null) {
  return url?.startsWith(TMDB_ORIGINAL) ? url.slice(TMDB_ORIGINAL.length) : (url ?? undefined);
}

function toVideoItem(
  item: BridgeItem,
  actionContext: ItemActionContext,
  currentStatus?: DoubanInterestStatus,
): VideoItem {
  const resolvedStatus = currentStatus ?? actionContext.interestMap[String(item.doubanId)];
  const actions = buildDoubanItemActions(item.doubanId, item.mediaType, {
    loggedIn: actionContext.loggedIn,
    currentStatus: resolvedStatus,
  });
  return {
    id: String(item.tmdbId ?? item.imdbId ?? item.doubanId),
    type: item.tmdbId ? "tmdb" : item.imdbId ? "imdb" : "douban",
    title: item.title,
    mediaType: item.mediaType,
    posterPath: hostImagePath(item.images.poster),
    backdropPath: hostImagePath(item.images.background),
    rating: item.rating === undefined ? undefined : String(item.rating),
    releaseDate: item.year,
    genreTitle: item.genres?.filter(Boolean).join(", ") || undefined,
    ...(actions ? { actions } : {}),
  };
}

function cloudHeaders(sk: string, userId: string) {
  const user = userId.trim();
  return {
    Authorization: `Bearer ${sk}`,
    ...(user ? { "X-User-Id": user } : {}),
  };
}

export async function loadCatalog(query: CatalogQuery, sk: string, userId = ""): Promise<VideoItem[]> {
  if (sk) {
    try {
      const response = await rexFetch.get(`${API_ORIGIN}/v1/catalog/${encodeURIComponent(query.collectionId)}`, {
        params: { skip: query.skip },
        headers: cloudHeaders(sk, userId),
        successStatus: [200],
        schema: catalogResponseSchema,
      });
      if (!response.data) throw new Error("Cloud unavailable");
      const ctx = await resolveItemActionContext();
      return response.data.items.map((item) => toVideoItem(item, ctx));
    } catch {
      /* 使用本次调用的基础模式 */
    }
  }
  return await getBasicCatalog(query);
}

async function enrichItems(
  sources: DoubanSubjectCollectionItem[],
  sk: string,
  userId = "",
  currentStatus?: DoubanInterestStatus,
): Promise<VideoItem[]> {
  if (sources.length === 0) return [];
  const ctx = await resolveItemActionContext();
  if (sk) {
    try {
      const response = await rexFetch.post(
        `${API_ORIGIN}/v1/items`,
        { ids: sources.map((item) => item.id) },
        {
          headers: cloudHeaders(sk, userId),
          successStatus: [200],
          schema: catalogResponseSchema,
        },
      );
      if (!response.data) throw new Error("Cloud unavailable");
      const sourceStatusById = new Map(sources.map((item) => [item.id, item.interestStatus]));
      const matched = new Map(
        response.data.items.map((item) => [
          item.doubanId,
          toVideoItem(item, ctx, currentStatus ?? sourceStatusById.get(item.doubanId)),
        ]),
      );
      return Promise.all(
        sources.map(async (item) => matched.get(item.id) ?? (await toBasicVideoItem(item, currentStatus, ctx))),
      );
    } catch {
      /* 使用本次调用的基础模式 */
    }
  }
  return Promise.all(sources.map((item) => toBasicVideoItem(item, currentStatus, ctx)));
}

export async function loadSearch(query: string, sk: string, userId = ""): Promise<VideoItem[]> {
  return enrichItems(await fetchSearchItems(query), sk, userId);
}

export async function loadRecommend(
  type: "movie" | "tv",
  tags: string,
  sort: string,
  skip: number,
  sk: string,
  userId = "",
): Promise<VideoItem[]> {
  return enrichItems(await fetchRecommendItems(type, tags, sort, skip), sk, userId);
}

export async function loadMyCollections(
  status: DoubanInterestStatus,
  mediaType: "all" | "movie" | "tv",
  skip: number,
  sk: string,
  userId = "",
): Promise<VideoItem[]> {
  const result = await fetchUserInterests({ status, mediaType, skip, count: 20 });
  const subjects = result.interests.map((entry) => entry.subject);
  return enrichItems(subjects, sk, userId, status);
}

export type MyDoulistTarget = { kind: "doulist"; id: string } | { kind: "collection"; id: string };

export async function loadMyDoulistItems(
  target: MyDoulistTarget,
  skip: number,
  sk: string,
  userId = "",
): Promise<VideoItem[]> {
  if (target.kind === "collection") {
    return loadCatalog(catalogQuerySchema.parse({ collectionId: target.id, skip }), sk, userId);
  }
  const posts = await fetchDoulistPosts(target.id, skip, 20);
  return enrichItems(posts.items, sk, userId);
}

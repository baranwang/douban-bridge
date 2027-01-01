import { type CatalogQuery, catalogQuerySchema } from "@douban-bridge/contracts";
import type { DoubanSubjectCollectionItem } from "@douban-bridge/contracts/douban";
import { z } from "zod/v4";
import { buildDoubanItemActions } from "./actions";
import { type CachedInterestStatus, getInterestStatusMap, getLoginSession } from "./auth";
import { resolveYearlyRankingId } from "./dynamic-options";
import { type DoubanInterestStatus, fetchSubjectCollectionItems } from "./frodo";

export {
  fetchDoubanModules,
  fetchDoulistPosts,
  fetchRecommendItems,
  fetchRelatedDoulists,
  fetchSearchItems,
  fetchSubjectCollectionInfo,
  fetchUserDoulists,
  fetchUserInterests,
  fetchUserItemList,
} from "./frodo";

const tmdbSearchSchema = z.object({
  results: z.array(
    z.object({
      id: z.number(),
      title: z.string().optional(),
      name: z.string().optional(),
      original_title: z.string().optional(),
      original_name: z.string().optional(),
      release_date: z.string().optional(),
      first_air_date: z.string().optional(),
      poster_path: z.string().nullish(),
      backdrop_path: z.string().nullish(),
    }),
  ),
});

export type BasicTmdbMatch = { id: number; poster_path?: string | null; backdrop_path?: string | null };
export type BasicTmdbSource = {
  type: "movie" | "tv";
  title: string;
  original_title?: string | null;
  year?: string | null;
};

function projectImages(
  source: {
    cover?: string | null;
    cover_url?: string | null;
    photos?: string[] | null;
    pic?: { large?: string | null; normal?: string | null } | null;
  },
  match: BasicTmdbMatch | null,
) {
  return {
    poster:
      match?.poster_path ?? source.cover ?? source.cover_url ?? source.pic?.large ?? source.pic?.normal ?? undefined,
    background: match?.backdrop_path ?? source.photos?.[0] ?? undefined,
  };
}

export async function findBasicTmdb(source: BasicTmdbSource): Promise<BasicTmdbMatch | null> {
  try {
    const { results } = tmdbSearchSchema.parse(
      await Widget.tmdb.get(`search/${source.type}`, { params: { query: source.title, language: "zh-CN" } }),
    );
    const normalize = (value: string) => value.trim().toLocaleLowerCase();
    const titles = new Set([source.title, source.original_title].filter((v): v is string => !!v).map(normalize));
    const candidates = results.filter((item) => {
      const names = [item.title, item.name, item.original_title, item.original_name].filter(
        (v): v is string => typeof v === "string",
      );
      const date = item.release_date ?? item.first_air_date;
      const year = typeof date === "string" ? date.slice(0, 4) : "";
      return (
        Number.isSafeInteger(item.id) &&
        item.id > 0 &&
        names.some((name) => titles.has(normalize(name))) &&
        (!source.year || !year || source.year === year)
      );
    });
    return candidates.length === 1 ? candidates[0] : null;
  } catch {
    return null;
  }
}

export interface ItemActionContext {
  loggedIn: boolean;
  interestMap: Record<string, CachedInterestStatus>;
}

export async function resolveItemActionContext(): Promise<ItemActionContext> {
  const session = await getLoginSession();
  if (!session) return { loggedIn: false, interestMap: {} };
  return {
    loggedIn: true,
    interestMap: await getInterestStatusMap(session.userId),
  };
}

export async function toVideoItem(
  item: DoubanSubjectCollectionItem,
  currentStatus?: DoubanInterestStatus,
  actionContext?: ItemActionContext,
): Promise<VideoItem> {
  const ctx = actionContext ?? (await resolveItemActionContext());
  const match = await findBasicTmdb({
    type: item.type,
    title: item.title,
    original_title: item.original_title,
    year: item.year,
  }).catch(() => null);
  const images = projectImages(item, match);
  const resolvedStatus = currentStatus ?? item.interestStatus ?? ctx.interestMap[String(item.id)];
  const actions = buildDoubanItemActions(item.id, item.type, {
    loggedIn: ctx.loggedIn,
    currentStatus: resolvedStatus,
  });
  return {
    id: String(match?.id ?? item.id),
    type: match ? "tmdb" : "douban",
    mediaType: item.type,
    title: item.title,
    releaseDate: item.year,
    rating: item.rating?.value === undefined ? undefined : String(item.rating.value),
    posterPath: images.poster,
    backdropPath: images.background,
    ...(actions ? { actions } : {}),
  };
}

export async function getBasicCatalog(query: CatalogQuery): Promise<VideoItem[]> {
  const parsed = catalogQuerySchema.parse(query);
  const collectionId = await resolveYearlyRankingId(parsed.collectionId);
  const { subject_collection_items: items } = await fetchSubjectCollectionItems(collectionId, parsed.skip);
  if (items.length === 0) return [];
  const ctx = await resolveItemActionContext();
  return Promise.all(items.map((item) => toVideoItem(item, undefined, ctx)));
}

import { catalogQuerySchema } from "@douban-bridge/contracts";
import {
  getLatestYearlyRanking,
  isYearlyRankingId,
  MOVIE_YEARLY_RANKING_ID,
  mergeYearlyRankings,
  parseYearlyRankingsFromTabs,
  TV_YEARLY_RANKING_ID,
  YEARLY_RANKINGS,
  type YearlyRankingId,
  type YearlyRankingItem,
  type YearlyRankingTabInput,
} from "@douban-bridge/contracts/collections";
import { getLoginSession } from "./auth";
import type { MyDoulistTarget } from "./cloud";
import { type DoubanDoulistKind, fetchDoubanModules, fetchSubjectCollectionInfo, fetchUserDoulists } from "./frodo";

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MY_DOULIST_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_DOULIST_PAGES = 3;
const DOULIST_PAGE_SIZE = 50;
const SUB_COLLECTION_STORAGE_PREFIX = "douban.bridge.sub_collections:";
const SELECTED_COLLECTION_STORAGE_PREFIX = "douban.bridge.selected_collections:";
const YEARLY_RANKING_STORAGE_PREFIX = "douban.bridge.yearly_rankings:";

const STATIC_YEARLY_PRIMARY_IDS = new Set([
  ...YEARLY_RANKINGS[MOVIE_YEARLY_RANKING_ID].map((item) => item.id),
  ...YEARLY_RANKINGS[TV_YEARLY_RANKING_ID].map((item) => item.id),
]);

type CacheEntry<T> = {
  expiresAt: number;
  value: T;
};

const subCollectionCache = new Map<string, CacheEntry<WidgetModuleParamOption[]>>();
const selectedCollectionCache = new Map<"movie" | "tv", CacheEntry<WidgetModuleParamOption[]>>();
const yearlyRankingCache = new Map<YearlyRankingId, CacheEntry<YearlyRankingItem[]>>();
const myDoulistCache = new Map<string, CacheEntry<WidgetModuleParamOption[]>>();

function isValidOption(item: unknown): item is WidgetModuleParamOption {
  return (
    !!item &&
    typeof item === "object" &&
    typeof (item as { title?: unknown }).title === "string" &&
    typeof (item as { value?: unknown }).value === "string"
  );
}

function isValidYearlyRankingItem(item: unknown): item is YearlyRankingItem {
  return (
    !!item &&
    typeof item === "object" &&
    typeof (item as { id?: unknown }).id === "string" &&
    (item as { id: string }).id.trim().length > 0 &&
    typeof (item as { name?: unknown }).name === "string" &&
    (item as { name: string }).name.trim().length > 0 &&
    typeof (item as { year?: unknown }).year === "number" &&
    Number.isSafeInteger((item as { year: number }).year)
  );
}

function dedupeOptions(items: WidgetModuleParamOption[]): WidgetModuleParamOption[] {
  const seen = new Set<string>();
  const result: WidgetModuleParamOption[] = [];
  for (const item of items) {
    const title = item.title.trim();
    const value = item.value.trim();
    if (!title || !value || seen.has(value)) continue;
    seen.add(value);
    result.push({ title, value });
  }
  return result;
}

function readMemoryCache<K, T>(cache: Map<K, CacheEntry<T>>, key: K): T | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return entry.value;
}

function writeMemoryCache<K, T>(cache: Map<K, CacheEntry<T>>, key: K, value: T, ttlMs = CACHE_TTL_MS) {
  cache.set(key, { expiresAt: Date.now() + ttlMs, value });
}

async function readStorageCache(key: string): Promise<WidgetModuleParamOption[] | undefined> {
  try {
    const raw = await Widget.storage?.get(key);
    if (!raw) return undefined;
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as { expiresAt?: unknown }).expiresAt !== "number" ||
      (parsed as { expiresAt: number }).expiresAt <= Date.now() ||
      !Array.isArray((parsed as { options?: unknown }).options)
    ) {
      return undefined;
    }
    return (parsed as { options: unknown[] }).options.filter(isValidOption);
  } catch {
    return undefined;
  }
}

async function writeStorageCache(key: string, options: WidgetModuleParamOption[]) {
  try {
    await Widget.storage?.set(key, JSON.stringify({ expiresAt: Date.now() + CACHE_TTL_MS, options }));
  } catch {
    /* 忽略宿主存储异常 */
  }
}

async function readYearlyStorageCache(key: string): Promise<YearlyRankingItem[] | undefined> {
  try {
    const raw = await Widget.storage?.get(key);
    if (!raw) return undefined;
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as { expiresAt?: unknown }).expiresAt !== "number" ||
      (parsed as { expiresAt: number }).expiresAt <= Date.now() ||
      !Array.isArray((parsed as { items?: unknown }).items)
    ) {
      return undefined;
    }
    const items = (parsed as { items: unknown[] }).items.filter(isValidYearlyRankingItem);
    return items.length > 0 ? items : undefined;
  } catch {
    return undefined;
  }
}

async function writeYearlyStorageCache(key: string, items: YearlyRankingItem[]) {
  try {
    await Widget.storage?.set(key, JSON.stringify({ expiresAt: Date.now() + CACHE_TTL_MS, items }));
  } catch {
    /* 忽略宿主存储异常 */
  }
}

function prewarmSubCollectionTabs(tabs: ReadonlyArray<YearlyRankingTabInput | null | undefined>) {
  for (const tab of tabs) {
    const items = tab?.items ?? [];
    const options = dedupeOptions(
      items
        .filter(
          (item): item is { id: string; name: string } => typeof item.id === "string" && typeof item.name === "string",
        )
        .map((item) => ({ title: item.name, value: item.id })),
    );
    if (options.length > 1) {
      for (const option of options) {
        writeMemoryCache(subCollectionCache, option.value, options);
      }
      continue;
    }
    const primaryId = items[0]?.id?.trim();
    if (primaryId) {
      writeMemoryCache(subCollectionCache, primaryId, []);
    }
  }
}

function getCachedLatestYearlyRankingId(collectionId: string): string | undefined {
  if (!isYearlyRankingId(collectionId)) return undefined;
  return readMemoryCache(yearlyRankingCache, collectionId)?.[0]?.id;
}

async function loadYearlyRankings(
  rankingId: YearlyRankingId,
): Promise<{ items: YearlyRankingItem[]; fromFallback: boolean; seedId?: string }> {
  const memHit = readMemoryCache(yearlyRankingCache, rankingId);
  if (memHit) return { items: memHit, fromFallback: false };

  const storageKey = `${YEARLY_RANKING_STORAGE_PREFIX}${rankingId}`;
  const storageHit = await readYearlyStorageCache(storageKey);
  if (storageHit) {
    const merged = mergeYearlyRankings(rankingId, storageHit);
    writeMemoryCache(yearlyRankingCache, rankingId, merged);
    return { items: merged, fromFallback: false };
  }

  const fallback = [...YEARLY_RANKINGS[rankingId]];
  const seedId = fallback[0]?.id;
  if (!seedId) return { items: fallback, fromFallback: true };

  try {
    const info = await fetchSubjectCollectionInfo(seedId);
    const tabs = info.category_tabs ?? [];
    prewarmSubCollectionTabs(tabs);

    const parsed = parseYearlyRankingsFromTabs(rankingId, tabs);
    if (parsed.length === 0) {
      return { items: fallback, fromFallback: true, seedId };
    }

    const merged = mergeYearlyRankings(rankingId, parsed);
    writeMemoryCache(yearlyRankingCache, rankingId, merged);
    await writeYearlyStorageCache(storageKey, merged);

    const latestId = merged[0]?.id;
    const latestSubOptions = latestId ? readMemoryCache(subCollectionCache, latestId) : undefined;
    if (latestId && latestSubOptions) {
      await writeStorageCache(`${SUB_COLLECTION_STORAGE_PREFIX}${latestId}`, latestSubOptions);
    }

    return { items: merged, fromFallback: false, seedId };
  } catch {
    return { items: fallback, fromFallback: true, seedId };
  }
}

export function clearDynamicOptionsCache() {
  subCollectionCache.clear();
  selectedCollectionCache.clear();
  yearlyRankingCache.clear();
  myDoulistCache.clear();
}

export function clearMyDoulistsCache() {
  myDoulistCache.clear();
}

export function getCachedYearlyRankings(rankingId: YearlyRankingId): YearlyRankingItem[] | undefined {
  return readMemoryCache(yearlyRankingCache, rankingId);
}

export async function fetchYearlyRankings(rankingId: YearlyRankingId): Promise<YearlyRankingItem[]> {
  return (await loadYearlyRankings(rankingId)).items;
}

export async function fetchYearlyRankingOptions(rankingId: YearlyRankingId): Promise<WidgetModuleParamOption[]> {
  const items = await fetchYearlyRankings(rankingId);
  return [{ title: "最新年度", value: rankingId }, ...items.map((item) => ({ title: item.name, value: item.id }))];
}

export async function resolveYearlyRankingId(collectionId: string): Promise<string> {
  if (!isYearlyRankingId(collectionId)) return collectionId;
  const items = await fetchYearlyRankings(collectionId);
  return items[0]?.id ?? getLatestYearlyRanking(collectionId)?.id ?? collectionId;
}

export function getCachedSubCollections(collectionId: string): WidgetModuleParamOption[] | undefined {
  const resolvedId =
    getCachedLatestYearlyRankingId(collectionId) ?? getLatestYearlyRanking(collectionId)?.id ?? collectionId;
  return readMemoryCache(subCollectionCache, resolvedId);
}

export function getCachedSelectedCollections(type: "movie" | "tv"): WidgetModuleParamOption[] | undefined {
  return readMemoryCache(selectedCollectionCache, type);
}

async function readCachedSubCollections(resolvedId: string): Promise<WidgetModuleParamOption[] | undefined> {
  const memHit = readMemoryCache(subCollectionCache, resolvedId);
  if (memHit) return memHit;
  const storageHit = await readStorageCache(`${SUB_COLLECTION_STORAGE_PREFIX}${resolvedId}`);
  if (storageHit) {
    writeMemoryCache(subCollectionCache, resolvedId, storageHit);
    return storageHit;
  }
  return undefined;
}

export async function resolveSubCollectionId(collectionId: string, subCollectionId?: string): Promise<string> {
  const trimmed = String(subCollectionId ?? "").trim();
  if (!trimmed) return collectionId;

  if (isYearlyRankingId(collectionId)) {
    const validOptions = await fetchSubCollectionOptions(collectionId);
    if (validOptions.length > 0) {
      return validOptions.some((option) => option.value === trimmed) ? trimmed : collectionId;
    }
    if (YEARLY_RANKINGS[collectionId].slice(1).some((item) => item.id === trimmed)) {
      return collectionId;
    }
    return trimmed;
  }

  if (STATIC_YEARLY_PRIMARY_IDS.has(collectionId)) {
    const validOptions = await fetchSubCollectionOptions(collectionId);
    if (validOptions.length > 0) {
      return validOptions.some((option) => option.value === trimmed) ? trimmed : collectionId;
    }
    if (trimmed !== collectionId && STATIC_YEARLY_PRIMARY_IDS.has(trimmed)) {
      return collectionId;
    }
    return trimmed;
  }

  const cached = await readCachedSubCollections(collectionId);
  if (cached && !cached.some((option) => option.value === trimmed)) {
    return collectionId;
  }
  return trimmed;
}

export async function fetchSubCollectionOptions(collectionId: string): Promise<WidgetModuleParamOption[]> {
  const raw = String(collectionId ?? "").trim();
  if (!raw) return [];

  let resolvedId = raw;
  let skippedSeedRetry = false;
  if (isYearlyRankingId(raw)) {
    const yearly = await loadYearlyRankings(raw);
    resolvedId = yearly.items[0]?.id ?? getLatestYearlyRanking(raw)?.id ?? raw;
    skippedSeedRetry = yearly.fromFallback && resolvedId === yearly.seedId;
  }
  if (!catalogQuerySchema.shape.collectionId.safeParse(resolvedId).success) return [];

  const memHit = readMemoryCache(subCollectionCache, resolvedId);
  if (memHit) return memHit;

  const storageKey = `${SUB_COLLECTION_STORAGE_PREFIX}${resolvedId}`;
  const storageHit = await readStorageCache(storageKey);
  if (storageHit) {
    writeMemoryCache(subCollectionCache, resolvedId, storageHit);
    return storageHit;
  }

  if (skippedSeedRetry) return [];

  try {
    const info = await fetchSubjectCollectionInfo(resolvedId);
    const tabs = info.category_tabs ?? [];
    const activeTab =
      tabs.find((tab) => tab?.items?.some((item) => item.current)) ??
      tabs.find((tab) => tab?.items?.some((item) => item.id === resolvedId));

    prewarmSubCollectionTabs(tabs);

    const activeOptions = dedupeOptions((activeTab?.items ?? []).map((item) => ({ title: item.name, value: item.id })));
    const result = activeOptions.length > 1 ? activeOptions : [];
    writeMemoryCache(subCollectionCache, resolvedId, result);
    await writeStorageCache(storageKey, result);
    return result;
  } catch {
    return [];
  }
}

export async function fetchSelectedCollectionOptions(type: "movie" | "tv"): Promise<WidgetModuleParamOption[]> {
  const memHit = readMemoryCache(selectedCollectionCache, type);
  if (memHit) return memHit;

  const storageKey = `${SELECTED_COLLECTION_STORAGE_PREFIX}${type}`;
  const storageHit = await readStorageCache(storageKey);
  if (storageHit && storageHit.length > 0) {
    writeMemoryCache(selectedCollectionCache, type, storageHit);
    return storageHit;
  }

  try {
    const moduleName = type === "tv" ? "tv_selected_chart_collections" : "movie_selected_chart_collections";
    const resp = await fetchDoubanModules(type);
    const mod = resp.modules.find((item) => item?.module_name === moduleName);
    const options = dedupeOptions(
      (mod?.data.selected_collections ?? [])
        .filter((item) => item.is_merged_cover)
        .map((item) => ({ title: item.title, value: item.id })),
    );
    if (options.length > 0) {
      writeMemoryCache(selectedCollectionCache, type, options);
      await writeStorageCache(storageKey, options);
    }
    return options;
  } catch {
    return [];
  }
}

export async function resolveSelectedCollectionId(type: "movie" | "tv", collectionId?: string): Promise<string | null> {
  const trimmed = String(collectionId ?? "").trim();
  const cached = readMemoryCache(selectedCollectionCache, type);
  if (trimmed) {
    if (cached && !cached.some((option) => option.value === trimmed)) {
      return cached[0]?.value ?? null;
    }
    return trimmed;
  }
  const options = cached ?? (await fetchSelectedCollectionOptions(type));
  return options[0]?.value ?? null;
}

export function parseMyDoulistOptionValue(value: string): MyDoulistTarget | null {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("collection:")) {
    const id = trimmed.slice("collection:".length).trim();
    return id ? { kind: "collection", id } : null;
  }
  if (trimmed.startsWith("doulist:")) {
    const id = trimmed.slice("doulist:".length).trim();
    return id ? { kind: "doulist", id } : null;
  }
  return { kind: "doulist", id: trimmed };
}

export async function fetchMyDoulistOptions(kind: DoubanDoulistKind): Promise<WidgetModuleParamOption[]> {
  const session = await getLoginSession();
  if (!session) return [];

  const cacheKey = `${session.userId}:${kind}`;
  const memHit = readMemoryCache(myDoulistCache, cacheKey);
  if (memHit) return memHit;

  try {
    const all: Array<{ id: string; kind: "doulist" | "collection"; title: string; category?: string }> = [];
    for (let page = 0; page < MAX_DOULIST_PAGES; page += 1) {
      const skip = page * DOULIST_PAGE_SIZE;
      const resp = await fetchUserDoulists(kind, skip, DOULIST_PAGE_SIZE);
      all.push(...resp.doulists);
      if (resp.doulists.length < DOULIST_PAGE_SIZE || all.length >= resp.total) {
        break;
      }
    }

    const videoPreferred = all.filter((item) => item.category !== "book" && item.category !== "music");
    const chosen = videoPreferred.length > 0 ? videoPreferred : all;
    const options = dedupeOptions(chosen.map((item) => ({ title: item.title, value: `${item.kind}:${item.id}` })));
    writeMemoryCache(myDoulistCache, cacheKey, options, MY_DOULIST_CACHE_TTL_MS);
    return options;
  } catch {
    return [];
  }
}

export async function resolveMyDoulistTarget(
  kind: DoubanDoulistKind,
  doulistId?: string,
): Promise<MyDoulistTarget | null> {
  const session = await getLoginSession();
  if (!session) return null;

  const trimmed = String(doulistId ?? "").trim();
  const cacheKey = `${session.userId}:${kind}`;
  const options = readMemoryCache(myDoulistCache, cacheKey) ?? (await fetchMyDoulistOptions(kind));

  if (trimmed) {
    if (options.length === 0 || options.some((option) => option.value === trimmed)) {
      return parseMyDoulistOptionValue(trimmed);
    }
    return options[0] ? parseMyDoulistOptionValue(options[0].value) : null;
  }

  return options[0] ? parseMyDoulistOptionValue(options[0].value) : null;
}

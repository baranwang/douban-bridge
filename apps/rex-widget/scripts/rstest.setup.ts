import { WidgetAdaptor } from "@rexnow/libs/widget-adaptor";
import { rs } from "@rstest/core";

process.env.REX_LOCALE = "zh-CN";

// Use an isolated in-memory storage per test worker to avoid cross-file races on the shared temp dir.
const memoryStorage = new Map<string, unknown>();
const isolatedWidget: typeof WidgetAdaptor = {
  ...WidgetAdaptor,
  storage: {
    get: <T = unknown>(key: string): T | null => (memoryStorage.has(key) ? (memoryStorage.get(key) as T) : null),
    set: (key: string, value: unknown): void => {
      if (value !== undefined) memoryStorage.set(key, value);
    },
    remove: (key: string): void => {
      memoryStorage.delete(key);
    },
    keys: (): string[] => Array.from(memoryStorage.keys()),
    clear: (): void => {
      memoryStorage.clear();
    },
  },
};

rs.stubGlobal("Widget", isolatedWidget);

const widgetGlobals = [
  "WidgetMetadata",
  "loadDefaultCatalog",
  "loadGenreCatalog",
  "loadYearlyCatalog",
  "loadSelectedCatalog",
  "loadMovieRecommendCatalog",
  "loadTvRecommendCatalog",
  "loadSearch",
  "loadMovieYearlyRankings",
  "loadTvYearlyRankings",
  "loadSubCollections",
  "loadSelectedCollections",
  "loadTvRecommendSubGenres",
  "loadMyCollections",
  "loadMyDoulists",
  "loadMyDoulistCatalog",
  "refreshMyDoulists",
  "loginDouban",
  "refreshDoubanLogin",
  "logoutDouban",
  "collectDoubanItem",
];

for (const name of widgetGlobals) {
  if (!(name in globalThis)) {
    Object.defineProperty(globalThis, name, {
      value: undefined,
      writable: true,
      configurable: true,
    });
  }
}

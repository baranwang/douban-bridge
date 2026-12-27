import {
  type DoubanSubjectCollectionItem,
  doubanModulesSchema,
  doubanRecommendSchema,
  doubanSearchSchema,
  doubanSubjectCollectionInfoSchema,
  doubanSubjectCollectionSchema,
} from "@douban-bridge/contracts/douban";
import type { z } from "zod/v4";
import { rexFetch } from "./http";

const DOUBAN_BASE = "https://frodo.douban.com/api/v2";
const FRODO_KEY = "0ac44ae016490db2204ce0a042db2916";
const DOUBAN_HEADERS = {
  Referer: "https://servicewechat.com/wx2f9b06c1de1ccfca/99/page-frame.html",
  "User-Agent":
    "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.76(0x18004c3a) NetType/WIFI Language/zh_CN",
};

async function frodo<T extends z.ZodType>(path: string, params: Record<string, string | number>, schema: T) {
  const response = await rexFetch
    .get(`${DOUBAN_BASE}${path}`, {
      params: { ...params, apiKey: FRODO_KEY },
      headers: DOUBAN_HEADERS,
      successStatus: [200],
      schema,
    })
    .catch(() => {
      throw new Error("Douban request failed");
    });
  if (response.data == null) throw new Error("Douban request failed");
  return response.data;
}

export async function fetchSubjectCollectionItems(collectionId: string, skip = 0) {
  return frodo(`/subject_collection/${collectionId}/items`, { start: skip, count: 20 }, doubanSubjectCollectionSchema);
}

export async function fetchSearchItems(query: string, skip = 0): Promise<DoubanSubjectCollectionItem[]> {
  const q = query.trim();
  if (!q) throw new Error("搜索关键词不能为空");
  const { items } = await frodo("/search/weixin", { q, start: skip, count: 20 }, doubanSearchSchema);
  return items;
}

export async function fetchRecommendItems(
  type: "movie" | "tv",
  tags: string,
  sort: string,
  skip = 0,
): Promise<DoubanSubjectCollectionItem[]> {
  const { items } = await frodo(`/${type}/recommend`, { tags, start: skip, count: 20, sort }, doubanRecommendSchema);
  return items;
}

export async function fetchSubjectCollectionInfo(collectionId: string) {
  return frodo(
    `/subject_collection/${encodeURIComponent(collectionId)}`,
    { for_mobile: 1 },
    doubanSubjectCollectionInfoSchema,
  );
}

export async function fetchDoubanModules(type: "movie" | "tv") {
  return frodo(`/${type}/modules`, {}, doubanModulesSchema);
}

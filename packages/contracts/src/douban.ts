import { compact } from "es-toolkit";
import { z } from "zod/v4";

export const doubanSubjectCollectionCategorySchema = z
  .object({
    category: z.string(),
    items: z
      .array(
        z.object({
          current: z.boolean(),
          id: z.string(),
          name: z.string(),
        }),
      )
      .nullish(),
  })
  .nullish()
  .catch(() => null);

export type DoubanSubjectCollectionCategory = z.output<typeof doubanSubjectCollectionCategorySchema>;

export const doubanSubjectCollectionInfoSchema = z.object({
  category_tabs: z
    .array(doubanSubjectCollectionCategorySchema)
    .nullish()
    .catch(() => []),
});

function normalizeInterestStatus(raw?: string | null): "mark" | "doing" | "done" | undefined {
  switch (raw) {
    case "mark":
    case "wish":
      return "mark";
    case "doing":
    case "do":
      return "doing";
    case "done":
    case "collect":
      return "done";
    default:
      return undefined;
  }
}

const doubanSubjectCollectionItemSchema = z
  .object({
    id: z.coerce.number(),
    type: z.enum(["movie", "tv"]),
    title: z.string(),
    original_title: z.string().nullish(),
    year: z.string().nullish(),
    card_subtitle: z.string().nullish(),
    cover_url: z.string().nullish(),
    cover: z
      .object({
        url: z.string(),
      })
      .nullish(),
    pic: z
      .object({
        large: z.string().nullish(),
        normal: z.string().nullish(),
      })
      .nullish(),
    photos: z.array(z.string()).nullish(),
    description: z.string().nullish(),
    comment: z.unknown().nullish(),
    rating: z
      .object({
        value: z.coerce.number().nullish(),
      })
      .nullish(),
    interest: z
      .object({
        status: z.string().nullish(),
      })
      .nullish(),
    url: z.string().nullish(),
    release_date: z.string().nullish(),
  })
  .transform((v) => ({
    ...v,
    cover: v.cover?.url ?? v.cover_url ?? v.pic?.large ?? v.pic?.normal,
    year: v.year ?? v.card_subtitle?.split("/")?.[0].trim(),
    description: v.description || (typeof v.comment === "string" ? v.comment : undefined),
    interestStatus: normalizeInterestStatus(v.interest?.status),
  }));

export type DoubanSubjectCollectionItem = z.output<typeof doubanSubjectCollectionItemSchema>;

export const doubanSubjectCollectionSchema = z.object({
  subject_collection_items: z
    .array(
      z.unknown().transform((v) => {
        const result = doubanSubjectCollectionItemSchema.safeParse(v);
        if (result.success) {
          return result.data;
        }
        console.warn(z.prettifyError(result.error));
        return null;
      }),
    )
    .transform((v) => v.filter((v) => v !== null)),
  total: z.number(),
});

export const doubanSubjectDetailSchema = z.object({
  id: z.coerce.number(),
  type: z.enum(["movie", "tv"]),
  title: z.string(),
  original_title: z.string().nullish(),
  aka: z.array(z.string()).nullish(),
  intro: z.string().nullish(),
  cover_url: z.string().nullish(),
  year: z.string().nullish(),
  pic: z
    .object({
      large: z.string().nullish(),
      normal: z.string().nullish(),
    })
    .nullish(),
  directors: z
    .array(
      z.object({
        name: z.string(),
      }),
    )
    .nullish(),
  actors: z
    .array(
      z.object({
        name: z.string(),
      }),
    )
    .nullish(),
  genres: z.array(z.string()).nullish(),
  countries: z.array(z.string()).nullish(),
  honor_infos: z
    .array(
      z.object({
        title: z.string(),
      }),
    )
    .nullish(),
  languages: z.array(z.string()).nullish(),
  episodes_count: z.coerce.number().nullish(),
  pubdate: z.array(z.string()).nullish(),
  rating: z
    .object({
      value: z.coerce.number().nullish(),
    })
    .nullish(),
  url: z.string().nullish(),
  linewatches: z
    .array(
      z
        .object({
          source_uri: z.string().nullish(),
          source: z.object({
            name: z.string(),
          }),
        })
        .nullish()
        .catch(() => null),
    )
    .nullish()
    .transform((v) => (v ? compact(v) : [])),
});

export const doubanModulesSchema = z.object({
  modules: z.array(
    z
      .object({
        module_name: z.union([
          z.literal("tv_selected_chart_collections"),
          z.literal("movie_selected_chart_collections"),
        ]),
        data: z.object({
          selected_collections: z.array(
            z.object({
              id: z.string(),
              title: z.string(),
              is_merged_cover: z.boolean(),
              is_official: z.boolean(),
            }),
          ),
        }),
      })
      .nullish()
      .catch(() => null),
  ),
});

const doubanSearchRawItemSchema = z.unknown().transform((raw) => {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as { layout?: unknown; target_type?: unknown; target?: unknown };
  if (item.layout !== "subject" || (item.target_type !== "movie" && item.target_type !== "tv")) return null;
  const result = doubanSubjectCollectionItemSchema.safeParse({
    ...(item.target && typeof item.target === "object" ? item.target : {}),
    type: item.target_type,
  });
  return result.success ? result.data : null;
});

export const doubanSearchSchema = z
  .object({
    items: z.array(doubanSearchRawItemSchema).optional(),
    total: z.number().optional(),
    subjects: z
      .object({
        items: z.array(doubanSearchRawItemSchema).optional(),
        total: z.number().optional(),
      })
      .nullish(),
  })
  .transform((v) => {
    const rawItems = v.subjects?.items ?? v.items ?? [];
    return {
      items: rawItems.filter((item): item is DoubanSubjectCollectionItem => item !== null),
      total: v.subjects?.total ?? v.total,
    };
  });

export const doubanRecommendSchema = z.object({
  items: z
    .array(
      z.unknown().transform((raw) => {
        const result = doubanSubjectCollectionItemSchema.safeParse(raw);
        if (result.success) return result.data;
        console.warn(z.prettifyError(result.error));
        return null;
      }),
    )
    .transform((v) => v.filter((v) => v !== null)),
  total: z.number().optional(),
});

export const doubanAuthTokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().optional().default(""),
  expires_in: z.coerce.number().optional(),
  douban_user_id: z.coerce.string().min(1),
  douban_user_name: z.string().optional().default(""),
});

export type DoubanAuthToken = z.output<typeof doubanAuthTokenSchema>;

export const doubanUserItemListSchema = z.object({
  itemlist: z
    .array(
      z.object({
        type: z.string(),
        status: z.string(),
        total: z.coerce.number().optional().default(0),
        subjects: z
          .array(
            z.unknown().transform((raw) => {
              const result = doubanSubjectCollectionItemSchema.safeParse(raw);
              return result.success ? result.data : null;
            }),
          )
          .transform((items) => items.filter((item) => item !== null)),
      }),
    )
    .optional()
    .default([]),
});

export type DoubanUserItemList = z.output<typeof doubanUserItemListSchema>;

export const doubanUserInterestItemSchema = z
  .object({
    id: z.coerce.string().optional(),
    status: z.string().optional(),
    comment: z.string().nullish(),
    create_time: z.string().nullish(),
    tags: z.array(z.string()).nullish(),
    rating: z
      .object({
        value: z.coerce.number().nullish(),
      })
      .nullish(),
    subject: z.unknown(),
  })
  .transform((entry) => {
    const parsed = doubanSubjectCollectionItemSchema.safeParse(entry.subject);
    if (!parsed.success) return null;
    return {
      status: entry.status,
      comment: entry.comment ?? undefined,
      create_time: entry.create_time ?? undefined,
      userRating: entry.rating?.value ?? undefined,
      subject: parsed.data,
    };
  });

export const doubanUserInterestsSchema = z.object({
  start: z.coerce.number().optional().default(0),
  count: z.coerce.number().optional().default(0),
  total: z.coerce.number().optional().default(0),
  interests: z
    .array(
      z.unknown().transform((raw) => {
        const result = doubanUserInterestItemSchema.safeParse(raw);
        return result.success ? result.data : null;
      }),
    )
    .transform((items) => items.filter((item) => item !== null)),
});

export type DoubanUserInterests = z.output<typeof doubanUserInterestsSchema>;

export const doubanInterestActionSchema = z
  .object({
    status: z.string().nullish(),
    comment: z.string().nullish(),
    create_time: z.string().nullish(),
  })
  .passthrough();

const doubanDoulistOwnerSchema = z
  .object({
    id: z.coerce.string().optional(),
    name: z.string().optional(),
    uid: z.string().optional(),
  })
  .nullish();

export const doubanDoulistSchema = z
  .object({
    id: z.coerce.string().min(1),
    type: z.string().nullish(),
    title: z.string().nullish(),
    name: z.string().nullish(),
    desc: z.string().nullish(),
    description: z.string().nullish(),
    url: z.string().nullish(),
    uri: z.string().nullish(),
    sharing_url: z.string().nullish(),
    category: z.string().nullish(),
    cover_url: z.string().nullish(),
    merged_cover_url: z.string().nullish(),
    items_count: z.coerce.number().nullish(),
    total: z.coerce.number().nullish(),
    followers_count: z.coerce.number().nullish(),
    is_follow: z.boolean().nullish(),
    owner: doubanDoulistOwnerSchema,
    create_time: z.string().nullish(),
    update_time: z.string().nullish(),
    tags: z.array(z.string()).nullish(),
    item_abstracts: z.array(z.string()).nullish(),
  })
  .transform((v) => {
    const title = (v.title || v.name || "").trim();
    const uri = v.uri ?? v.sharing_url ?? v.url ?? "";
    const isSubjectCollection = v.type === "chart" || v.type === "playlist" || uri.includes("/subject_collection/");
    return {
      id: v.id,
      kind: (isSubjectCollection ? "collection" : "doulist") as "doulist" | "collection",
      type: v.type ?? (isSubjectCollection ? "chart" : "doulist"),
      title,
      desc: v.desc ?? v.description ?? undefined,
      category: v.category ?? undefined,
      cover: v.merged_cover_url ?? v.cover_url ?? undefined,
      items_count: v.items_count ?? v.total ?? undefined,
      followers_count: v.followers_count ?? undefined,
      is_follow: v.is_follow ?? undefined,
      owner: v.owner ?? undefined,
      url: v.url ?? v.sharing_url ?? undefined,
      uri: v.uri ?? undefined,
    };
  });

export type DoubanDoulist = z.output<typeof doubanDoulistSchema>;

export const doubanDoulistListSchema = z.object({
  start: z.coerce.number().optional().default(0),
  count: z.coerce.number().optional().default(0),
  total: z.coerce.number().optional().default(0),
  doulists: z
    .array(
      z.unknown().transform((raw) => {
        const result = doubanDoulistSchema.safeParse(raw);
        if (!result.success || !result.data.title) return null;
        return result.data;
      }),
    )
    .transform((items) => items.filter((item) => item !== null)),
});

export type DoubanDoulistList = z.output<typeof doubanDoulistListSchema>;

export const doubanDoulistPostsSchema = z.object({
  start: z.coerce.number().optional().default(0),
  count: z.coerce.number().optional().default(0),
  total: z.coerce.number().optional().default(0),
  items: z
    .array(
      z.unknown().transform((raw) => {
        if (!raw || typeof raw !== "object") return null;
        const record = raw as { content?: { subject?: unknown }; subject?: unknown };
        const candidate = record.content?.subject ?? record.subject;
        if (!candidate || typeof candidate !== "object") return null;
        const result = doubanSubjectCollectionItemSchema.safeParse(candidate);
        return result.success ? result.data : null;
      }),
    )
    .transform((items) => items.filter((item) => item !== null)),
});

export type DoubanDoulistPosts = z.output<typeof doubanDoulistPostsSchema>;

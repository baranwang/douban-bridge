import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
  DEFAULT_COLLECTION_IDS,
  getLatestYearlyRanking,
  MOVIE_YEARLY_RANKING_ID,
  mergeYearlyRankingsFromTabs,
  parseYearlyRankingsFromTabs,
  TV_YEARLY_RANKING_ID,
  YEARLY_RANKINGS,
} from "../src/collections";
import {
  doubanAuthTokenSchema,
  doubanDoulistListSchema,
  doubanDoulistPostsSchema,
  doubanRecommendSchema,
  doubanSearchSchema,
  doubanSubjectCollectionSchema,
  doubanSubjectDetailSchema,
  doubanUserInterestsSchema,
  doubanUserItemListSchema,
} from "../src/douban";
import {
  buildFrodoSignedParams,
  classifyFrodoError,
  encodeFormBody,
  FRODO_KEY,
  FRODO_SECRET,
  rfc3986Encode,
  signFrodoRequest,
} from "../src/frodo";
import {
  imageProviderSchema,
  imageProvidersSchema,
  isTmdbReadAccessToken,
  resolveTmdbAccessToken,
  TMDB_IMAGE_LANGUAGE,
} from "../src/image-providers";
import {
  bridgeItemSchema,
  catalogQuerySchema,
  catalogResponseSchema,
  doubanIdSchema,
  itemsRequestSchema,
  metaResponseSchema,
} from "../src/index";

test("image provider contract accepts supported providers and rejects unknown providers", () => {
  assert.deepEqual(TMDB_IMAGE_LANGUAGE, ["zh", "en", "ja", "ko", "null"]);
  assert.equal(imageProviderSchema.safeParse({ provider: "douban", extra: {} }).success, true);
  assert.equal(imageProviderSchema.safeParse({ provider: "fanart", extra: { apiKey: "fanart-key" } }).success, true);
  assert.equal(
    imageProviderSchema.safeParse({
      provider: "tmdb",
      extra: { apiKey: "tmdb-token", imageLanguages: ["zh", "en", "null"] },
    }).success,
    true,
  );
  assert.equal(imageProviderSchema.safeParse({ provider: "unknown", extra: {} }).success, false);
  assert.equal(imageProvidersSchema.safeParse([]).success, true);
});

test("TMDB user tokens must look like a v4 JWT, otherwise the system token is used", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.e30.sig";
  assert.equal(isTmdbReadAccessToken(jwt), true);
  assert.equal(isTmdbReadAccessToken(` ${jwt} `), true);
  assert.equal(isTmdbReadAccessToken("0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d"), false);
  assert.equal(isTmdbReadAccessToken("tmdb-token"), false);
  assert.equal(isTmdbReadAccessToken(""), false);
  assert.equal(isTmdbReadAccessToken(), false);
  assert.equal(resolveTmdbAccessToken("0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d", "system-jwt"), "system-jwt");
  assert.equal(resolveTmdbAccessToken(jwt, "system-jwt"), jwt);
  assert.equal(resolveTmdbAccessToken("", "system-jwt"), "system-jwt");
});

test("pagination and empty pages have different meanings from failures", () => {
  assert.equal(catalogQuerySchema.parse({ collectionId: "movie_top250", skip: "20" }).skip, 20);
  for (const skip of ["-1", "1.5", "NaN", "Infinity"])
    assert.equal(catalogQuerySchema.safeParse({ collectionId: "movie_top250", skip }).success, false);
  assert.equal(catalogQuerySchema.safeParse({ collectionId: "https://example.com" }).success, false);
  assert.deepEqual(catalogResponseSchema.parse({ items: [] }), { items: [] });
  assert.equal(catalogResponseSchema.safeParse({}).success, false);
});

test("non-critical ids and images degrade without failing the page", () => {
  const parsed = bridgeItemSchema.parse({
    doubanId: 1291546,
    mediaType: "movie",
    title: "霸王别姬",
    tmdbId: "bad",
    imdbId: "not-imdb",
    images: { poster: "/poster.jpg", background: null, logo: "https://cdn.example.com/logo.png" },
  });
  assert.equal(parsed.tmdbId, null);
  assert.equal(parsed.imdbId, null);
  assert.deepEqual(parsed.images, {
    poster: "/poster.jpg",
    background: null,
    logo: "https://cdn.example.com/logo.png",
  });
  assert.equal(bridgeItemSchema.safeParse({ mediaType: "movie", title: "x", images: {} }).success, false);
  assert.equal(doubanIdSchema.safeParse("0123").success, false);
  assert.equal(doubanIdSchema.parse("1291546"), 1291546);
  assert.equal(metaResponseSchema.safeParse({ item: parsed }).success, false);
});

test("default collections and yearly ranking ids stay stable", () => {
  assert.equal(DEFAULT_COLLECTION_IDS.length, 13);
  assert.equal(getLatestYearlyRanking(MOVIE_YEARLY_RANKING_ID)?.id, "ECIFGECAA");
  assert.equal(getLatestYearlyRanking(TV_YEARLY_RANKING_ID)?.id, "ECMZGGH7A");
  assert.ok(DEFAULT_COLLECTION_IDS.includes("movie_top250"));
  assert.ok(DEFAULT_COLLECTION_IDS.includes("tv_hot"));
});

test("yearly rankings parse live category_tabs and merge with static fallback", () => {
  const parsed = parseYearlyRankingsFromTabs(MOVIE_YEARLY_RANKING_ID, [
    {
      category: "2027",
      items: [
        { current: false, id: "EC_2027_MOVIE", name: "华语" },
        { current: false, id: "EC_2027_FOREIGN", name: "外语" },
      ],
    },
    {
      category: "2026电影",
      items: [{ current: true, id: "EC_2026_UPDATED", name: "华语" }],
    },
    {
      category: "202701",
      items: [{ current: false, id: "INVALID_YEAR", name: "华语" }],
    },
    {
      category: "喜剧",
      items: [{ current: false, id: "movie_comedy", name: "高分经典" }],
    },
    {
      category: "2028",
      items: [{ current: false, id: "../bad", name: "非法" }],
    },
  ]);

  assert.deepEqual(parsed, [
    { id: "EC_2027_MOVIE", year: 2027, name: "豆瓣 2027 评分最高电影" },
    { id: "EC_2026_UPDATED", year: 2026, name: "豆瓣 2026 评分最高电影" },
  ]);

  const merged = mergeYearlyRankingsFromTabs(MOVIE_YEARLY_RANKING_ID, [
    {
      category: "2027",
      items: [{ current: false, id: "EC_2027_MOVIE", name: "华语" }],
    },
  ]);
  assert.equal(merged[0]?.year, 2027);
  assert.equal(merged[0]?.id, "EC_2027_MOVIE");
  assert.equal(merged[1]?.year, 2026);
  assert.equal(merged[1]?.id, "ECIFGECAA");
  assert.equal(merged.length, YEARLY_RANKINGS[MOVIE_YEARLY_RANKING_ID].length + 1);

  assert.deepEqual(mergeYearlyRankingsFromTabs(TV_YEARLY_RANKING_ID, []), YEARLY_RANKINGS[TV_YEARLY_RANKING_ID]);
});

test("moved Douban schema still parses a public collection envelope", () => {
  const parsed = doubanSubjectCollectionSchema.parse({
    subject_collection_items: [{ id: 1291546, type: "movie", title: "肖申克的救赎", year: "1994" }],
    total: 1,
  });
  assert.equal(parsed.subject_collection_items[0]?.id, 1291546);
  assert.equal(parsed.subject_collection_items[0]?.cover, undefined);
});

test("batch items request keeps 1-20 positive ids and rejects junk", () => {
  assert.deepEqual(itemsRequestSchema.parse({ ids: ["1291546", 278] }).ids, [1291546, 278]);
  assert.equal(itemsRequestSchema.safeParse({ ids: [] }).success, false);
  assert.equal(itemsRequestSchema.safeParse({ ids: Array.from({ length: 21 }, (_, i) => i + 1) }).success, false);
  assert.equal(itemsRequestSchema.safeParse({ ids: [0] }).success, false);
  assert.equal(itemsRequestSchema.safeParse({ ids: [1291546], extra: true }).success, false);
});

test("weixin search keeps movie/tv subjects and drops the rest", () => {
  const parsed = doubanSearchSchema.parse({
    items: [
      { layout: "doulist_cards", target_type: "doulist_cards" },
      {
        layout: "subject",
        target_type: "movie",
        target: {
          id: "38581618",
          title: "牛来",
          year: "2026",
          cover_url: "https://img.example/a.jpg",
          rating: { value: 6 },
        },
      },
      {
        layout: "subject",
        target_type: "book",
        target: { id: "34794569", title: "犀牛来了" },
      },
      {
        layout: "subject",
        target_type: "tv",
        target: { id: "2162905", title: "终极一班", year: "2005", card_subtitle: "中国大陆 / 剧情" },
      },
    ],
    total: 4,
  });
  assert.deepEqual(
    parsed.items.map((item) => [item.id, item.type, item.title]),
    [
      [38581618, "movie", "牛来"],
      [2162905, "tv", "终极一班"],
    ],
  );
  assert.equal(parsed.items[0]?.cover, "https://img.example/a.jpg");

  const subjectsEnvelope = doubanSearchSchema.parse({
    banned: false,
    subjects: {
      total: 2,
      items: [
        { layout: "chart", target_type: "chart", target: { id: "ECT45KVZI", title: "榜单" } },
        {
          layout: "subject",
          target_type: "tv",
          target: { id: "35588177", title: "漫长的季节", year: "2023", interest: { status: "done" } },
        },
      ],
    },
  });
  assert.equal(subjectsEnvelope.total, 2);
  assert.equal(subjectsEnvelope.items.length, 1);
  assert.equal(subjectsEnvelope.items[0]?.id, 35588177);
  assert.equal(subjectsEnvelope.items[0]?.interestStatus, "done");
});

test("recommend envelope keeps movie/tv subjects and object comments", () => {
  const parsed = doubanRecommendSchema.parse({
    items: [
      {
        id: "26752088",
        type: "movie",
        title: "我不是药神",
        year: "2018",
        pic: { large: "https://img.example/a.jpg" },
        comment: { comment: "真实事件改编" },
      },
      { id: "x", type: "book", title: "一本书" },
    ],
    total: 2,
  });
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0]?.id, 26752088);
  assert.equal(parsed.items[0]?.cover, "https://img.example/a.jpg");
  assert.equal(parsed.items[0]?.description, undefined);
});

test("douban subject detail keeps episodes_count", () => {
  const parsed = doubanSubjectDetailSchema.parse({
    id: "1292052",
    type: "movie",
    title: "肖申克的救赎",
    episodes_count: "1",
  });
  assert.equal(parsed.episodes_count, 1);
});

test("Frodo pure-JS HMAC-SHA1 signing matches Node crypto for anonymous and authenticated requests", () => {
  const ts = 1798646739;
  const anon = signFrodoRequest({ method: "get", path: "/api/v2/user/149027265/", ts });
  const expectedAnon = createHmac("sha1", FRODO_SECRET)
    .update(`GET&${rfc3986Encode("/api/v2/user/149027265")}&${ts}`)
    .digest("base64");
  assert.equal(anon.sig, expectedAnon);

  const authed = signFrodoRequest({
    method: "POST",
    path: "/service/auth2/token",
    ts,
    accessToken: "tok_abc123",
  });
  const expectedAuthed = createHmac("sha1", FRODO_SECRET)
    .update(`POST&${rfc3986Encode("/service/auth2/token")}&tok_abc123&${ts}`)
    .digest("base64");
  assert.equal(authed.sig, expectedAuthed);

  const signedParams = buildFrodoSignedParams({
    method: "GET",
    path: "/api/v2/movie/modules",
    ts,
    udid: "0123456789abcdef0123456789abcdef",
    params: { start: 0, count: 20 },
  });
  assert.equal(signedParams.apikey, FRODO_KEY);
  assert.equal(signedParams.alt, "json");
  assert.equal(signedParams._ts, String(ts));
  assert.equal(signedParams.udid, "0123456789abcdef0123456789abcdef");
  assert.equal(signedParams.douban_udid, "0123456789abcdef0123456789abcdef");
  assert.equal(encodeFormBody({ a: "1 2", b: "x&y" }), "a=1%202&b=x%26y");
  assert.equal(classifyFrodoError(103), "refresh");
  assert.equal(classifyFrodoError(106), "refresh");
  assert.equal(classifyFrodoError(119), "relogin");
  assert.equal(classifyFrodoError(123), "relogin");
  assert.equal(classifyFrodoError(120), "password_mismatch");
  assert.equal(classifyFrodoError(1007), "captcha");
});

test("new Frodo auth, collection, and doulist schemas parse live-shaped envelopes", () => {
  const token = doubanAuthTokenSchema.parse({
    access_token: "at_1",
    refresh_token: "rt_1",
    expires_in: 1798646739,
    douban_user_id: 149027265,
    douban_user_name: "Baran",
  });
  assert.equal(token.douban_user_id, "149027265");

  const itemlist = doubanUserItemListSchema.parse({
    itemlist: [
      {
        type: "movie",
        status: "wish",
        total: 1,
        subjects: [{ id: "1292052", type: "movie", title: "肖申克的救赎", year: "1994" }],
      },
    ],
  });
  assert.equal(itemlist.itemlist[0]?.subjects[0]?.id, 1292052);

  const interests = doubanUserInterestsSchema.parse({
    start: 0,
    count: 1,
    total: 10,
    interests: [
      {
        id: 1,
        status: "mark",
        subject: { id: "36640248", type: "tv", title: "美顺与长生", year: "2026" },
      },
      {
        id: 2,
        status: "done",
        subject: { id: "999", type: "book", title: "三体" },
      },
    ],
  });
  assert.equal(interests.interests.length, 1);
  assert.equal(interests.interests[0]?.subject.type, "tv");

  const doulists = doubanDoulistListSchema.parse({
    start: 0,
    count: 2,
    total: 2,
    doulists: [
      { id: "240962", type: "doulist", title: "高分电影", items_count: 648 },
      {
        id: "ECJUO3L7I",
        type: "chart",
        title: "美国悬疑片榜",
        uri: "douban://douban.com/subject_collection/ECJUO3L7I",
        items_count: 20,
      },
    ],
  });
  assert.equal(doulists.doulists[0]?.kind, "doulist");
  assert.equal(doulists.doulists[1]?.kind, "collection");

  const posts = doubanDoulistPostsSchema.parse({
    start: 0,
    count: 2,
    total: 2,
    items: [
      { id: "p1", content: { subject: { id: "1292052", type: "movie", title: "肖申克的救赎" } } },
      { id: "p2", content: { subject: { id: "1001", type: "book", title: "某本书" } } },
    ],
  });
  assert.equal(posts.items.length, 1);
  assert.equal(posts.items[0]?.id, 1292052);
});

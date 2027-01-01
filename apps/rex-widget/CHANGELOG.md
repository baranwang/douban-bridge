# @rexnow/douban

## 0.9.1

### Patch Changes

- 925bd9c: - Switch Douban search to `/search/subjects` (`type=movie&need_types=0`).
  - Hide item collect actions when logged out and only show "取消收藏" on collected items using Frodo `interest.status` and local interest status cache.
  - Sync Douban login sessions across devices via hidden `globalParams.doubanSession` + `callbackAction` login callback while keeping local `Widget.storage` auto-refresh, plus add a `refreshDoubanLogin` global action and cross-device logout sync.

## 0.9.0

### Minor Changes

- 1de13c7: Migrate Douban API calls to signed Frodo v2 requests, add Douban account login via `douban-bridge.baran.wang/rex/login`, and add item collection actions (想看 / 在看 / 看过 / 取消收藏), My Collections (我的收藏), and My Doulists (我的豆列，区分我创建的与我关注的).

## 0.8.1

### Patch Changes

- 068a690: 修复年度榜单（含「最新年度」）在冷启动或跨 JSContext 时未校验残留旧年份 `subCollectionId` 导致仍拉取旧年份榜单的问题。

## 0.8.0

### Minor Changes

- ab3ea44: 新增 2026 豆瓣年度评分最高电影与剧集榜单枚举，并将年度榜单列表与「最新年度」解析改为通过豆瓣 `category_tabs` 动态获取（保留静态枚举作为降级兜底）。

## 0.7.0

### Minor Changes

- b1d929e: 升级 Rex Widget 脚手架至 `@rexnow/libs@^3.2.1` / `@rexnow/rslib-plugin@^3.2.1` / `requiredVersion: 0.0.6` 并迁移测试到 Rstest；接入 `dynamicOptions` 实时拉取类型榜/年度榜分类子榜（移除静态 `sub-collections.ts`）、合并剧集推荐子类型并新增「豆瓣精选榜单」模块。

## 0.6.1

### Patch Changes

- 32e5ef3: Rex Widget 电影/剧集推荐地区选项改成大陆/香港/台湾，自定义标签参数内联进筛选列表。

## 0.6.0

### Minor Changes

- e7ed176: Rex Widget 电影/剧集推荐增加自定义标签输入，拼进现有 Douban tags。

## 0.5.0

### Minor Changes

- fe0272c: Rex Widget 增加豆瓣电影/剧集推荐，筛选 tag 逗号拼接，有密钥时走云端 ID 匹配。

## 0.4.0

### Minor Changes

- 33e031c: Rex Widget 增加豆瓣搜索，本地请求改走 frodo，有密钥时用云端批量 ID 匹配。
- 550558a: Rex Widget 补上 Stremio 同序的剧集热门榜：美剧、韩剧、国产剧、日剧、纪录片。

## 0.3.1

### Patch Changes

- 5d20f41: 「最新年度」直接映射到最新年份的子榜，不再重复一份 category tabs。
- 201e329: catalog 直接返回 Rex VideoItem：去掉 description，类型走 genres，basic 有 TMDB 匹配时使用 tmdb id。

## 0.3.0

### Minor Changes

- 9fa92d6: 年度电影/剧集榜补上豆瓣分类子榜，并把 TMDB original 图片前缀剥掉交给 Rex 内部图片策略。

## 0.2.1

### Patch Changes

- 21b822f: 使用 `@rexnow/libs-fetch` 请求云端和豆瓣接口，兼容没有全局 `URL` 的 JavaScriptCore，并更新密钥入口提示。

## 0.2.0

### Minor Changes

- 5efec12: Add localized Widget metadata and the Douban Bridge icon.

## 0.1.0

### Minor Changes

- 89494c0: Align Rex catalog loading with generated parameter types, nested subcollections, native media IDs, and request-scoped credentials.

## 0.0.1

### Patch Changes

- 93565b3: Publish the Rex Widget to npm with the same Changesets workflow as baranwang/rex-widget.

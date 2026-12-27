---
"@rexnow/douban": patch
---

修复年度榜单（含「最新年度」）在冷启动或跨 JSContext 时未校验残留旧年份 `subCollectionId` 导致仍拉取旧年份榜单的问题。

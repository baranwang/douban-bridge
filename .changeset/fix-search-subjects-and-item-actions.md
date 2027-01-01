---
"@rexnow/douban": patch
---

- Switch Douban search to `/search/subjects` (`type=movie&need_types=0`).
- Hide item collect actions when logged out and only show "取消收藏" on collected items using Frodo `interest.status` and local interest status cache.
- Sync Douban login sessions across devices via hidden `globalParams.doubanSession` + `callbackAction` login callback while keeping local `Widget.storage` auto-refresh, plus add a `refreshDoubanLogin` global action and cross-device logout sync.

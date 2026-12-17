---
'electron-cookie-manager': patch
---

修复三个健壮性问题：`onError` 回调抛异常不再误取消正常请求或产生未处理拒绝；`initialize()` 在存储临时故障失败后可重试；`clear()` 现在会调用存储适配器的 `clear()` 真正删除持久化数据，而非只写入空 CookieJar。

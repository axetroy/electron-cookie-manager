---
'electron-cookie-manager': patch
---

修复 Electron 集成的两处行为：请求/响应头中的多值字段（如 `Accept-Encoding: ['gzip','deflate','br']`）现在原样保留，不再被截断为首个值；`dispose()` 改为透传模式，只停用本库的 Cookie 处理逻辑，不再清除同一 Session 上其他模块注册的 webRequest 监听器。

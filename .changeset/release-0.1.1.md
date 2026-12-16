---
'electron-cookie-manager': patch
---

修复 npm Trusted Publishing provenance 验证问题：补充 `package.json` 缺失的 `repository.url` 字段，使 sigstate provenance 能正确校验仓库信息。

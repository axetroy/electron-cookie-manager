---
'electron-cookie-manager': patch
---

提高 `EncryptedFileStorage` 默认 `maxBytes` 至 2 MiB。此前与 `CookieManager` 的 1 MiB 明文上限相同，而 safeStorage 密文通常比明文膨胀约 1.3 倍，导致接近上限的 Cookie 数据在持久化时被密文上限误拒并静默丢失。新的默认值预留了膨胀空间。

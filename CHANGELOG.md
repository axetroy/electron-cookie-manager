# electron-cookie-manager

## 0.1.2

### Patch Changes

- [`05197cc`](https://github.com/axetroy/electron-cookie-manager/commit/05197cc6aa34716185c29045efb5ff8455d0b3db) Thanks [@axetroy](https://github.com/axetroy)! - 修复三个健壮性问题：`onError` 回调抛异常不再误取消正常请求或产生未处理拒绝；`initialize()` 在存储临时故障失败后可重试；`clear()` 现在会调用存储适配器的 `clear()` 真正删除持久化数据，而非只写入空 CookieJar。

- [`05197cc`](https://github.com/axetroy/electron-cookie-manager/commit/05197cc6aa34716185c29045efb5ff8455d0b3db) Thanks [@axetroy](https://github.com/axetroy)! - 修复 Electron 集成的两处行为：请求/响应头中的多值字段（如 `Accept-Encoding: ['gzip','deflate','br']`）现在原样保留，不再被截断为首个值；`dispose()` 改为透传模式，只停用本库的 Cookie 处理逻辑，不再清除同一 Session 上其他模块注册的 webRequest 监听器。

- [`05197cc`](https://github.com/axetroy/electron-cookie-manager/commit/05197cc6aa34716185c29045efb5ff8455d0b3db) Thanks [@axetroy](https://github.com/axetroy)! - 修复 SSO 登录态在应用重启后丢失的问题：当 `allowedDomains` 配置为子域（如 `sso.example.com`）而服务端下发父域 Cookie（`Domain=.example.com`）时，该 Cookie 现在会被正确持久化并在重启后恢复。`setCookie` 的类型也收窄为 `string | Cookie`，如实反映其接受的入参。

- [`178f15b`](https://github.com/axetroy/electron-cookie-manager/commit/178f15be2c2a5698235bf924ba58874201e1af03) Thanks [@axetroy](https://github.com/axetroy)! - 提高 `EncryptedFileStorage` 默认 `maxBytes` 至 2 MiB。此前与 `CookieManager` 的 1 MiB 明文上限相同，而 safeStorage 密文通常比明文膨胀约 1.3 倍，导致接近上限的 Cookie 数据在持久化时被密文上限误拒并静默丢失。新的默认值预留了膨胀空间。

- [`1dd4e4c`](https://github.com/axetroy/electron-cookie-manager/commit/1dd4e4ca471e9a7a55eac0da9068fb1a5c6c5d42) Thanks [@axetroy](https://github.com/axetroy)! - 修复 npm 发布失败：重新发布 0.1.1 因 npm 上已存在同一版本，故 bump 到 0.1.2。

## 0.1.1

### Patch Changes

- [`93f7f5c`](https://github.com/axetroy/electron-cookie-manager/commit/93f7f5ccd7a654ef0813fec61074b3e22f4cea40) Thanks [@axetroy](https://github.com/axetroy)! - 修复 npm Trusted Publishing provenance 验证问题：补充 `package.json` 缺失的 `repository.url` 字段，使 sigstate provenance 能正确校验仓库信息。

## 0.1.0

### Minor Changes

- [`2d81a5b`](https://github.com/axetroy/electron-cookie-manager/commit/2d81a5bdf2fcce96f298f5cdc041874f3e10c04b) Thanks [@axetroy](https://github.com/axetroy)! - 初始稳定版：0.1.0

  - 将 npm 包名改为 `electron-cookie-manager`
  - 代码迁移到 TypeScript，预编译到 `dist/` 并提供完整类型声明
  - 测试框架改为 vitest，全部 13 个用例通过
  - 增加 GitHub Actions CI（Node 22）与 changeset 自动发布流程

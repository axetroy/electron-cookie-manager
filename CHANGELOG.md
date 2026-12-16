# electron-cookie-manager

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

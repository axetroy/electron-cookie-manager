# AGENTS.md

本文档面向在本仓库工作的 AI Agent / 开发者，说明项目结构、开发规范、CI/CD 与发布流程。

## 项目概述

- **仓库**：`axetroy/electron-cookie-manager`
- **npm 包名**：`electron-cookie-manager`
- **描述**：通用 Cookie 管理与 Electron `webRequest` 处理器，用于 Electron 主进程接管 Cookie（SSO iframe、跨域登录、302 重定向等场景）。
- **语言**：TypeScript（源码在 `src/`，预编译到 `dist/`）
- **包管理器**：Yarn 1 (`yarn.lock` 已提交)
- **Node 版本**：`>=22`（CI 使用 Node 22）
- **License**：UNLICENSED

## 仓库结构

```
.
├── AGENTS.md
├── package.json            # 包元数据、scripts、devDependencies
├── tsconfig.json           # TypeScript 编译配置（输出到 dist/）
├── vitest.config.ts        # Vitest 测试配置
├── .gitignore
├── README.md               # 用户向文档（安装/使用示例，英文，GitHub 默认展示）
├── README.zh.md            # 用户向文档（安装/使用示例，中文，与 README.md 互相链接切换）
├── cookie-design.md        # SSO Cookie 接管方案设计文档（历史参考）
├── src/
│   ├── index.ts            # 薄入口，导出 core 与 electron（含重新导出的 Cookie）
│   ├── core.ts             # CookieManager / MemoryCookieStorage / 纯 Cookie 逻辑（不依赖 Electron）
│   └── electron.ts         # EncryptedFileStorage / createElectronCookieHandlers / createElectronCookieInterceptor
├── test/
│   ├── core.test.ts        # CookieManager 核心用例（vitest）
│   └── cookie-manager.test.ts # Electron handlers / interceptor / 加密存储用例（vitest）
├── dist/                   # 编译产物（.gitignore，不入仓；CI / publish 时现场生成）
├── CHANGELOG.md            # 由 changeset version 自动生成，勿手改
├── .changeset/
│   ├── config.json         # changeset 配置（repo: axetroy/electron-cookie-manager，public）
│   ├── README.md           # changeset 流程说明
│   └── release-0.1.2.md    # 当前待发布的 changeset（patch）
└── .github/workflows/
    ├── ci.yml              # PR / push 到 main：tsc --noEmit + vitest --coverage（Node 22，覆盖率门禁）
    └── release.yml         # push 到 main：check-changeset → version（创建版本 PR）→ publish（npm OIDC 可信发布 + GitHub Release）
```

## 常用命令

| 命令 | 作用 |
|------|------|
| `yarn install` | 安装依赖（使用已提交的 `yarn.lock`，推荐 `--frozen-lockfile`） |
| `yarn build` | `tsc` 编译 `src/` → `dist/`（生成 `.js` + `.d.ts` + `.d.ts.map`） |
| `yarn typecheck` | `tsc --noEmit`（仅类型检查） |
| `yarn test` | `vitest run`（仅运行测试） |
| `yarn test:coverage` | `vitest run --coverage`（测试 + 覆盖率门禁） |
| `yarn run ci` | `yarn typecheck && yarn test:coverage`（提交前完整校验） |
| `yarn prepare` | `yarn build`（npm publish 前自动执行） |

### 测试结果参考

当前仓库共有 **68 个测试用例**（2 个文件），全部通过。覆盖率门禁：statements ≥97%、branches ≥85%、functions ≥94%、lines 100%。

## 发布流程（changeset + GitHub Actions，走 PR 合并）

本项目使用 [changesets](https://github.com/changesets/changesets) 管理版本，自动化发布通过 GitHub Actions 完成，无需人工手动执行 `npm publish`。

### 1. 发布一个新版本

在要发布功能的 PR 中，添加一个 `.changeset/<name>.md` 文件，例如：

```md
---
'electron-cookie-manager': patch
---

修复 Cookie 域名匹配边界问题。
```

支持的版本类型：`patch`、`minor`、`major`。

### ⚠️ 核心改动必须写 changeset（强制）

**每次修改 `src/` 下的核心代码（功能新增、BUG 修复、行为变更等），都必须在同一个 PR/提交中新增一个 `.changeset/<name>.md` 变动说明**。changeset 是变更日志（CHANGELOG.md）的唯一来源，漏写会导致发布时 changelog 缺失该改动。

规则：
- `fix:` / `patch` 级改动 → 用 `patch`
- `feat:` 新功能 → 用 `minor`
- 破坏性变更 → 用 `major`
- 仅文档、测试、CI 配置、依赖版本等非用户可见改动可不写 changeset

示例：

```md
---
'electron-cookie-manager': patch
---

修复 SSO 父域 Cookie 无法持久化导致重启后登录态丢失的问题。
```

描述应面向包的使用者，说清"改动带来的影响"，而非内部实现细节。一次提交可包含多个 changeset 文件，每个对应一项独立的用户可见变更。

### 2. PR 合并到 `main` 后的自动化（走合并 PR 再发布）

`release.yml` 包含三个 job：

1. `check-changeset`：检测 `main` 上是否有待处理的 changeset（`.changeset/*.md`，排除 `README.md`）。
2. `version`（有 changeset 时）：运行 `changesets/action@v1.9.0` (`commitMode: github-api`)，根据 changeset 生成版本提交，以 **PR 形式** 提交到 `main`（不直接 push）。需人工合并该版本 PR。
3. `publish`（无 changeset 时，即版本 PR 已合并）：运行 `npx changeset publish`，**使用 npm Trusted Publishing（OIDC）**。workflow 具备 `id-token: write` 权限，`npm` 通过 OIDC 身份凭据自行鉴权，**无需 `NODE_AUTH_TOKEN` / `NPM_TOKEN`**。发布完成后，基于新打的 git tag 自动创建 **GitHub Release**（带 release notes）。

### 3. 必需的配置：npm Trusted Publishing

发布前需要在 **npm 包页面（electron-cookie-manager）** 配置 **Trusted Publishing**，关联：
- GitHub 仓库：`axetroy/electron-cookie-manager`
- 工作流：`.github/workflows/release.yml` 的 `publish` job

配置完成后，无需在 GitHub Secrets 中添加 `NPM_TOKEN`；CI 测试不受影响。

### 4. 当前待发布状态

仓库中已有一个 `.changeset/release-0.1.2.md`，声明 `'electron-cookie-manager': patch`，会将版本从 `0.1.1` bump 到 `0.1.2`。版本 PR 合并到 `main` 后即可自动发布 `electron-cookie-manager@0.1.2` 到 npm，并创建 GitHub Release。

## TypeScript / 代码规范

- 源码全部使用 TypeScript，位于 `src/`
- `tsconfig.json`：`target: ES2022`、`module: ESNext`、`moduleResolution: bundler`、`declaration: true`、`strict: true`
- 不要直接编辑 `dist/`（构建产物，由 `yarn build` 生成，`.gitignore` 已忽略）
- `tough-cookie` 的类型来自 devDependency `@types/tough-cookie`，不要在项目内手写模块声明；`Cookie` 已从 `src/core.ts` 重新导出供消费者使用
- 测试使用 `vitest`，测试文件位于 `test/*.test.ts`，通过 `vitest.config.ts` 的 `include: ['test/**/*.test.ts']` 自动发现
- 提交前务必运行 `yarn run ci`（`yarn typecheck` + `yarn test:coverage`）确保类型检查、测试和覆盖率门禁均通过

## Package 导出入口

`package.json` 的 `exports`：

- `.` → `dist/index.js`（`dist/index.d.ts`）
- `./core` → `dist/core.js`（`dist/core.d.ts`）
- `./electron` → `dist/electron.js`（`dist/electron.d.ts`）

## 提交信息规范

遵循 [Conventional Commits](https://www.conventionalcommits.org/)，例如：

- `feat: ...` 新功能
- `fix: ...` 修复
- `chore: ...` 构建/配置/发布相关

release workflow 的 changeset commit 使用 `chore: release versions`。

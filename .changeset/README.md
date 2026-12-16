# Changesets

本项目使用 [changesets](https://github.com/changesets/changesets) 进行版本管理与自动发布，走**合并 PR 再发布**的路线。

## 流程

1. 向 `main` 合并功能 PR 时，在 PR 中添加一个 `.changeset/<name>.md` 文件，说明变更及版本类型（`patch` / `minor` / `major`）。
2. 功能 PR 合并到 `main` 后，GitHub Actions 的 `version` job 根据 changeset 生成版本提交，以 **PR 形式** 提交（不直接 push `main`），需人工合并该版本 PR。
3. 版本 PR 合并到 `main` 后，GitHub Actions 的 `publish` job 运行 `changeset publish`，使用 **npm Trusted Publishing（OIDC）** 自动发布到 npm 并打 git tag，**无需 `NPM_TOKEN`**。发布完成后，基于新打的 git tag 自动创建 **GitHub Release**（带 release notes）。

## 示例

```md
---
'electron-cookie-manager': patch
---

修复 Cookie 域名匹配边界问题。
```

## 必需的配置

发布前需在 npm 包页面（`electron-cookie-manager`）配置 **Trusted Publishing**，关联 GitHub 仓库 `axetroy/electron-cookie-manager` 与 `.github/workflows/release.yml` 的 `publish` job。

## 当前待发布状态

仓库中已有一个 `.changeset/release-0.1.1.md`，声明 `'electron-cookie-manager': patch`，会将版本从 `0.1.0` bump 到 `0.1.1`。合并到 `main` 后即可自动发布 `electron-cookie-manager@0.1.1` 到 npm，并创建 GitHub Release。

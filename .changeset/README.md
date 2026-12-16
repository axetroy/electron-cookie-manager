# Changesets

本项目使用 [changesets](https://github.com/changesets/changesets) 进行版本管理与自动发布。

## 流程

1. 向 `main` 合并功能 PR 时，在 PR 中添加一个 `.changeset/<name>.md` 文件，说明变更及版本类型（`patch` / `minor` / `major`）。
2. PR 合并后，GitHub Actions 运行 `changeset version`，生成版本提交并推回 `main`（形成“版本 PR”内容）。
3. 版本提交合并到 `main` 后，GitHub Actions 运行 `changeset publish`，自动发布到 npm 并打 git tag。

## 示例

```md
---
'electron-cookie-manager': patch
---

修复 Cookie 域名匹配边界问题。
```

需要配置仓库 Secret `NPM_TOKEN`（npm 发布 Token）后，GitHub Actions 才能自动 publish。

# electron-cookie-manager

[English](README.md) | 中文

通用的 Electron 主进程 Cookie 管理库，用于接替 Chromium 内置 Cookie 管理，解决跨域 iframe、HTTP 页面和跨域重定向场景下 Cookie 写入与发送不可靠的问题。

底层基于 `tough-cookie` 的 CookieJar，通过 Electron `webRequest` 捕获、移除并重新注入 Cookie。适用于 SSO、企业内网 iframe、嵌入式网页等场景。

项目使用 TypeScript 编写，发布产物预编译到 `dist/`，并提供完整的类型声明。

## 安装

```sh
npm install electron-cookie-manager
```

## 快速开始

```js
import { app, safeStorage, session } from 'electron'
import path from 'node:path'
import {
    CookieManager,
    EncryptedFileStorage,
    createElectronCookieInterceptor
} from 'electron-cookie-manager'

app.whenReady().then(async () => {
    const cookies = new CookieManager({
        // 省略 allowedDomains 即管理所有 HTTP/HTTPS 域名
        storage: new EncryptedFileStorage({
            filePath: path.join(app.getPath('userData'), 'managed-cookies.enc'),
            safeStorage
        })
    })
    await cookies.initialize()

    // 必须在 iframe 首次请求之前安装
    const interceptor = createElectronCookieInterceptor(session.defaultSession, cookies)

    // 应用退出时，停止本库的接管：
    interceptor.dispose()
})
```

> Electron 的 `session` 和 `webRequest` API 只有在 `app` 触发 `ready` 事件后才可用。请在 `app.whenReady()` 之后再访问 `session.defaultSession` 或安装拦截器。

## 模块

| 模块 | 职责 |
|------|------|
| `src/core.ts` / `CookieManager` | 纯 Cookie 解析、匹配、生命周期与持久化，不依赖 Electron，可用于 Node.js、浏览器或测试环境。`Cookie`、`MemoryCookieStorage` 及辅助函数由此导出。 |
| `src/electron.ts` | Electron `Session.webRequest` 接管与 `safeStorage` 加密存储。 |
| `src/index.ts` | 薄入口，重新导出以上两个模块。 |

支持子路径导入：`electron-cookie-manager/core` 和 `electron-cookie-manager/electron`。

## CookieManager

### 配置

```js
const cookies = new CookieManager({
    allowedDomains: ['example.com'],       // 域名白名单；省略或 [] 表示不限制
    allowedProtocols: ['http:', 'https:'], // 默认同时允许 http: 和 https:
    storage: new MemoryCookieStorage(),    // 持久化适配器；省略则仅保存在内存
    maxCookies: 300,                       // 内存与存储中的 Cookie 数量上限
    maxStorageBytes: 1024 * 1024           // 持久化 JSON 字节上限（1 MiB）
})
await cookies.initialize()                 // 必须先调用并等待完成
```

默认值与规则：

- 省略 `allowedDomains` 或传入空数组时，管理所有 HTTP/HTTPS 域名。
- 默认同时允许 `http:` 和 `https:`。
- 默认最多 300 个 Cookie，持久化 JSON 默认限制为 1 MiB。
- 未提供存储适配器时，Cookie 仅保存在内存中。
- 没有 `Expires` 或 `Max-Age` 的 Cookie 为会话 Cookie，不会持久化。
- Secure Cookie 不会通过 HTTP 请求发送。
- `initialize()` 必须先调用并等待；若遇到临时存储故障，可再次调用重试。

### 操作

```js
// 接受 Set-Cookie 字符串，或 tough-cookie 的 Cookie 实例
await cookies.setCookie('http://sso.example.com/login', 'SESSION=abc; Path=/; HttpOnly')

const header = await cookies.getCookieHeader('http://sso.example.com/profile')
const matched = await cookies.getCookies('http://sso.example.com/profile')

await cookies.removeCookie('http://sso.example.com/profile', 'SESSION', {
    domain: 'sso.example.com',
    path: '/'
})

await cookies.clear() // 清空内存 Cookie 并调用存储适配器清空持久化数据
```

### 白名单模式

传入 `allowedDomains` 可只接管列出的域名及其子域。对于子域白名单（如 `sso.example.com`），父域 Cookie（如 `Domain=.example.com`）也会被保留，从而让 SSO 登录态在应用重启后依然有效。

```js
const cookies = new CookieManager({ allowedDomains: ['example.com', 'auth.example.net'] })
```

无论是否设置白名单，Domain、Path、Expires、Max-Age 和 Secure 规则始终生效。

## Electron 集成

### Handlers 与 Interceptor

- `createElectronCookieHandlers(manager, options)` 返回 `onBeforeSendHeaders` 和 `onHeadersReceived` 回调，由你自行注册（例如与已有监听器组合）。
- `createElectronCookieInterceptor(session, manager, options)` 将这两个回调安装到 Session，并返回带 `dispose()` 的句柄。

两者都接受可选配置：

```js
{
    isTrustedRequest: (details) => details.webContents?.getURL().startsWith('app://localhost/'),
    onError: (error) => console.warn(error.stage, error.count)
}
```

省略 `isTrustedRequest` 时接受受管范围内的所有请求。`onError` 仅用于上报，其中抛出的异常会被吞掉，绝不影响请求处理。

### 接管行为

- `onBeforeSendHeaders` 移除原有 Cookie 请求头，再按目标 URL 注入 CookieJar 的匹配结果；多值请求头原样保留。
- `onHeadersReceived` 捕获所有 `Set-Cookie`，逐条保存到 CookieJar，并从响应中移除 `Set-Cookie`，防止 Chromium 重复管理。
- 支持主请求、iframe、XHR、Fetch、图片、重定向等资源请求。
- 支持多个同名但不同 Path 的 Cookie；Max-Age 优先于 Expires；过期 Cookie 不会发送。
- Secure Cookie 不会通过 HTTP 发送。
- HttpOnly Cookie 不会暴露给 Renderer；所有接口仅用于主进程。

### dispose 语义

`dispose()` 是幂等的。它会将本库的监听器切换为透传模式，停止处理 Cookie，但**不会移除其他模块注册的 webRequest 监听器**。由于 Electron 的 webRequest API 无法移除单个监听器（只能通过 `onXxx(null)` 移除某事件的全部监听器），采用透传可以避免影响其他集成；代价是本库的监听器槽位仍然保留。

## 持久化

`EncryptedFileStorage` 使用 Electron `safeStorage` 加密数据，并通过临时文件 + rename 原子写入（权限 `0600`）。当 `safeStorage` 不可用时会明确失败，绝不降级为明文。读取时文件不存在视为 `null`。可注入自定义 `fileSystem` 以便测试。`maxBytes` 默认为 2 MiB，为 1 MiB 明文上限（`CookieManager.maxStorageBytes`）预留约 1.3 倍的密文膨胀空间。

```js
new EncryptedFileStorage({
    filePath: path.join(app.getPath('userData'), 'managed-cookies.enc'),
    safeStorage,
    maxBytes: 2 * 1024 * 1024 // 密文字节上限；默认 2 MiB（为明文预留约 1.3 倍加密膨胀空间）
})
```

`CookieStorage` 适配器需实现 `load()`、`save()` 和可选的 `clear()`；`MemoryCookieStorage` 供测试与进程内使用。

## 安全说明

- HTTP 会话仍可能被中间人窃听或篡改，本库无法使 HTTP 等同于 HTTPS。
- 不要关闭 `webSecurity` 来绕过第三方 Cookie 限制。
- 不要把 Cookie 值写入日志或传给 Renderer。
- 建议使用 `EncryptedFileStorage`，不要降级为明文存储。
- 只在你可控的 Session 中接入拦截器，并在不再需要时调用 `dispose()`。

## 开发

```sh
yarn install
yarn typecheck      # TypeScript 类型检查
yarn test           # vitest 测试
yarn test:coverage  # 测试 + 覆盖率门禁
yarn run ci         # 类型检查 + 覆盖率（提交前）
```

贡献与发布规范见 [AGENTS.md](AGENTS.md)。核心代码改动必须在 `.changeset/` 下附带一个 changeset 文件。

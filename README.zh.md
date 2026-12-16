# electron-cookie-manager

[English](README.md) | 中文

通用的 Electron 主进程 Cookie 管理库，用于接替 Chromium 内置 Cookie 管理，解决跨域 iframe、HTTP 页面和跨域重定向无法可靠写入或发送 Cookie 的问题。

底层使用 `tough-cookie` CookieJar，并通过 Electron `webRequest` 捕获、移除和重新注入 Cookie。适用于 SSO、企业内网 iframe、桌面端嵌入网页等场景。

本项目使用 TypeScript 编写，发布产物预编译到 `dist/`，同时提供完整的 TypeScript 类型声明。

## 模块分离

- `src/core.ts` / `CookieManager`：纯 Cookie 解析、匹配、生命周期和持久化接口，不依赖 Electron，可在 Node.js、浏览器或测试环境使用。
- `src/electron.ts`：Electron `Session.webRequest` 接管和 `safeStorage` 加密存储。
- `src/index.ts`：薄入口，同时导出 core 和 Electron 功能。

## 默认行为

- 未传 `allowedDomains` 或传入空数组时，管理所有 HTTP/HTTPS 域名。
- 默认允许 `http:` 和 `https:`；未传 `allowedProtocols` 时不只允许其中一种。
- 默认最多管理 300 个 Cookie，持久化 JSON 默认限制为 1 MiB。
- 未传持久化适配器时，Cookie 只保存在内存中。
- 没有 Expires 或 Max-Age 的 Cookie 为 Session Cookie，不会持久化。
- Secure Cookie 不会通过 HTTP 请求发送。
- 创建 `CookieManager` 后必须调用并等待 `initialize()`。
- `createElectronCookieHandlers` 和 `createElectronCookieInterceptor` 中省略 `isTrustedRequest` 时，默认接受受管域名范围内的请求。
- 省略 `onError` 时不向外报告处理异常；文件持久化失败不会回滚已更新的内存 Cookie。
- `createElectronCookieInterceptor` 会接管目标 Session 的请求和响应监听器；`dispose()` 用于独占 Session 场景。

纯 core 用法：

```js
import { CookieManager, MemoryCookieStorage } from 'electron-cookie-manager/core'

const cookies = new CookieManager({
    storage: new MemoryCookieStorage()
})
await cookies.initialize()
```

## 安装

```sh
yarn install
yarn test
```

外部项目可以使用 npm 安装：

```sh
npm install electron-cookie-manager
```

## 通用管理

```js
import { app, safeStorage, session } from 'electron'
import path from 'node:path'
import {
    CookieManager,
    EncryptedFileStorage,
    createElectronCookieInterceptor
} from 'electron-cookie-manager'

const cookies = new CookieManager({
    //省略 allowedDomains 即管理所有 HTTP/HTTPS 域名
    allowedProtocols: ['http:', 'https:'],
    storage: new EncryptedFileStorage({
        filePath: path.join(app.getPath('userData'), 'managed-cookies.enc'),
        safeStorage
    })
})

await cookies.initialize()

const interceptor = createElectronCookieInterceptor(session.defaultSession, cookies)

// 应用退出或不再接管时：
interceptor.dispose()
```

## Electron 使用时机

Electron 的 `session` 和 `webRequest` API 只有在 `app` 模块触发 `ready` 事件后才可用。在 `app.whenReady()` 完成之前，不要访问 `session.defaultSession` 或调用 `createElectronCookieInterceptor`。

### 正确的初始化顺序

1. 等待 `app.whenReady()`。
2. 创建 `CookieManager` 并调用 `await cookies.initialize()`。
3. 安装 `createElectronCookieInterceptor(session.defaultSession, cookies)`，**必须在 iframe 首次请求之前完成**。
4. 应用退出或不再需要接管时，调用 `interceptor.dispose()`。

```js
import { app } from 'electron'

await app.whenReady()

// 此处才可以安全地使用 Electron session 和安装拦截器
const interceptor = createElectronCookieInterceptor(session.defaultSession, cookies)
```

## 白名单模式

只接管指定域名及其合法子域时传入 `allowedDomains`：

```js
const cookies = new CookieManager({
    allowedDomains: ['example.com', 'auth.example.net']
})
```

省略 `allowedDomains` 时不限制域名，但仍遵循 Cookie 的 Domain、Path、Expires、Max-Age 和 Secure 规则。

## Cookie 操作

```js
await cookies.setCookie('http://sso.example.com/login', 'SESSION=abc; Path=/; HttpOnly')

const header = await cookies.getCookieHeader('http://sso.example.com/profile')
const matched = await cookies.getCookies('http://sso.example.com/profile')

await cookies.removeCookie('http://sso.example.com/profile', 'SESSION', {
    domain: 'sso.example.com',
    path: '/'
})

await cookies.clear()
```

## Electron 接管行为

- 在 `onBeforeSendHeaders` 中移除原有 Cookie 请求头，再按目标 URL 注入 CookieJar 匹配结果。
- 在 `onHeadersReceived` 中捕获所有 `Set-Cookie`，逐条交给 CookieJar，并移除响应中的 `Set-Cookie`，防止 Chromium 重复管理。
- 支持主请求、iframe、XHR、Fetch、图片、重定向和其他资源请求。
- 支持多个同名、不同 Path 的 Cookie；Max-Age 优先于 Expires；过期 Cookie 不会发送。
- Secure Cookie 不会通过 HTTP 发送。
- HttpOnly Cookie 不暴露给 Renderer；包提供的接口只在 Electron 主进程使用。
- Session Cookie 不持久化；具有过期时间或 Max-Age 的 Cookie 可由存储适配器持久化。

## 来源校验

`createElectronCookieHandlers` 和 `createElectronCookieInterceptor` 都支持可选的 `isTrustedRequest`：

```js
const interceptor = createElectronCookieInterceptor(session.defaultSession, cookies, {
    isTrustedRequest: (details) => details.webContents?.getURL().startsWith('app://localhost/')
})
```

省略来源校验时表示接管目标范围内的所有受管请求。接入项目应根据自身窗口和业务边界决定是否启用该选项。

## 安全说明

- HTTP 会话仍可能被网络中间人窃听或篡改，本库不能使 HTTP 等同于 HTTPS。
- 不要关闭 `webSecurity` 来绕过第三方 Cookie 限制。
- 不要把 Cookie value 写入日志或传给 Renderer。
- 建议使用 `EncryptedFileStorage` 持久化；`safeStorage` 不可用时会失败，不会降级为明文。
- `createElectronCookieInterceptor` 会覆盖目标 Session 的 Cookie 监听器，接入前应移除重复监听器或使用底层 handlers 组合现有监听器。

# electron-cookie-manager

English | [中文](README.zh.md)

Universal Cookie manager and Electron `webRequest` handler for the Electron main process, replacing Chromium's built-in Cookie management to solve unreliable Cookie writing/sending across cross-domain iframes, HTTP pages, and cross-domain redirects.

Built on top of `tough-cookie` CookieJar, it captures, removes, and re-injects Cookies via Electron `webRequest`. Suitable for SSO, enterprise intranet iframes, desktop embedded web pages, and other scenarios.

This project is written in TypeScript, with publish artifacts pre-compiled to `dist/`, and provides complete TypeScript type declarations.

## Module Separation

- `src/core.ts` / `CookieManager`: Pure Cookie parsing, matching, lifecycle, and persistence interfaces. No Electron dependency; usable in Node.js, browser, or test environments.
- `src/electron.ts`: Electron `Session.webRequest` takeover and `safeStorage` encrypted storage.
- `src/index.ts`: Thin entry point exporting both core and Electron features.

## Default Behavior

- When `allowedDomains` is not passed or an empty array is passed, all HTTP/HTTPS domains are managed.
- `http:` and `https:` are allowed by default; if `allowedProtocols` is not passed, not only one of them is allowed.
- At most 300 Cookies are managed by default, and persisted JSON is limited to 1 MiB by default.
- When no persistence adapter is passed, Cookies are kept only in memory.
- Cookies without Expires or Max-Age are Session Cookies and are not persisted.
- Secure Cookies are not sent over HTTP requests.
- After creating `CookieManager`, you must call and await `initialize()`.
- When `isTrustedRequest` is omitted in `createElectronCookieHandlers` and `createElectronCookieInterceptor`, requests within the managed domain scope are accepted by default.
- When `onError` is omitted, processing exceptions are not reported externally; file persistence failure will not roll back updated in-memory Cookies.
- `createElectronCookieInterceptor` takes over the request and response listeners of the target Session; `dispose()` is for exclusive Session scenarios.

Pure core usage:

```js
import { CookieManager, MemoryCookieStorage } from 'electron-cookie-manager/core'

const cookies = new CookieManager({
    storage: new MemoryCookieStorage()
})
await cookies.initialize()
```

## Installation

```sh
yarn install
yarn test
```

External projects can install via npm:

```sh
npm install electron-cookie-manager
```

## General Management

```js
import { app, safeStorage, session } from 'electron'
import path from 'node:path'
import {
    CookieManager,
    EncryptedFileStorage,
    createElectronCookieInterceptor
} from 'electron-cookie-manager'

const cookies = new CookieManager({
    // Omit allowedDomains to manage all HTTP/HTTPS domains
    allowedProtocols: ['http:', 'https:'],
    storage: new EncryptedFileStorage({
        filePath: path.join(app.getPath('userData'), 'managed-cookies.enc'),
        safeStorage
    })
})

await cookies.initialize()

const interceptor = createElectronCookieInterceptor(session.defaultSession, cookies)

// When the app exits or interception is no longer needed:
interceptor.dispose()
```

## Electron Usage Timing

Electron's `session` and `webRequest` APIs are only available after the `app` module emits the `ready` event. Do not access `session.defaultSession` or call `createElectronCookieInterceptor` before `app.whenReady()` resolves.

### Correct initialization order

1. Wait for `app.whenReady()`.
2. Create `CookieManager` and call `await cookies.initialize()`.
3. Install `createElectronCookieInterceptor(session.defaultSession, cookies)` **before** the iframe's first request.
4. When the app exits or interception is no longer needed, call `interceptor.dispose()`.

```js
import { app } from 'electron'

await app.whenReady()

// Safe to use Electron session and install the interceptor here
const interceptor = createElectronCookieInterceptor(session.defaultSession, cookies)
```

## Allowlist Mode

Pass `allowedDomains` to take over only specified domains and their valid subdomains:

```js
const cookies = new CookieManager({
    allowedDomains: ['example.com', 'auth.example.net']
})
```

When `allowedDomains` is omitted, domains are not restricted, but Cookie Domain, Path, Expires, Max-Age, and Secure rules are still followed.

## Cookie Operations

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

## Electron Interception Behavior

- In `onBeforeSendHeaders`, removes the original Cookie request header, then injects the CookieJar match result for the target URL.
- In `onHeadersReceived`, captures all `Set-Cookie` headers, hands them to the CookieJar one by one, and removes `Set-Cookie` from the response to prevent Chromium from managing them again.
- Supports main requests, iframes, XHR, Fetch, images, redirects, and other resource requests.
- Supports multiple Cookies with the same name but different Paths; Max-Age takes precedence over Expires; expired Cookies are not sent.
- Secure Cookies are not sent over HTTP.
- HttpOnly Cookies are not exposed to the Renderer; the interfaces provided by this package are for use in the Electron main process only.
- Session Cookies are not persisted; Cookies with an expiration time or Max-Age can be persisted by the storage adapter.

## Origin Verification

Both `createElectronCookieHandlers` and `createElectronCookieInterceptor` support the optional `isTrustedRequest`:

```js
const interceptor = createElectronCookieInterceptor(session.defaultSession, cookies, {
    isTrustedRequest: (details) => details.webContents?.getURL().startsWith('app://localhost/')
})
```

Omitting origin verification means taking over all managed requests within the target scope. Integrating projects should decide whether to enable this option based on their own window and business boundaries.

## Security Notes

- HTTP sessions may still be intercepted or tampered with by network middlemen; this library cannot make HTTP equivalent to HTTPS.
- Do not disable `webSecurity` to bypass third-party Cookie restrictions.
- Do not write Cookie values to logs or pass them to the Renderer.
- It is recommended to use `EncryptedFileStorage` for persistence; if `safeStorage` is unavailable, it will fail and will not fall back to plaintext.
- `createElectronCookieInterceptor` overwrites the Cookie listeners of the target Session; before integration, remove duplicate listeners or use the underlying handlers to combine with existing listeners.

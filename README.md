# electron-cookie-manager

English | [中文](README.zh.md)

A universal Cookie manager and Electron `webRequest` handler for the Electron main process. It replaces Chromium's built-in Cookie management to solve unreliable Cookie writing and sending across cross-domain iframes, HTTP pages, and cross-domain redirects.

Built on `tough-cookie`'s CookieJar, it captures, removes, and re-injects Cookies via Electron `webRequest`. Designed for SSO, enterprise intranet iframes, embedded web pages, and similar scenarios.

Written in TypeScript and pre-compiled to `dist/` with complete type declarations.

## Installation

```sh
npm install electron-cookie-manager
```

## Quick Start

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
        // Omit allowedDomains to manage all HTTP/HTTPS domains
        storage: new EncryptedFileStorage({
            filePath: path.join(app.getPath('userData'), 'managed-cookies.enc'),
            safeStorage
        })
    })
    await cookies.initialize()

    // Install before the iframe issues its first request
    const interceptor = createElectronCookieInterceptor(session.defaultSession, cookies)

    // On app exit, stop this library's handling:
    interceptor.dispose()
})
```

> Electron's `session` and `webRequest` APIs are available only after the `app` `ready` event. Always wait for `app.whenReady()` before accessing `session.defaultSession` or installing the interceptor.

## Modules

| Module | Responsibility |
|--------|----------------|
| `src/core.ts` / `CookieManager` | Pure Cookie parsing, matching, lifecycle, and persistence. No Electron dependency; usable in Node.js, browser, or test environments. `Cookie`, `MemoryCookieStorage`, and helpers are exported here. |
| `src/electron.ts` | Electron `Session.webRequest` interception and `safeStorage` encrypted storage. |
| `src/index.ts` | Thin entry point re-exporting both modules. |

Subpath imports are supported: `electron-cookie-manager/core` and `electron-cookie-manager/electron`.

## CookieManager

### Configuration

```js
const cookies = new CookieManager({
    allowedDomains: ['example.com'],       // domain allowlist; omit or [] for no restriction
    allowedProtocols: ['http:', 'https:'], // default: both http: and https:
    storage: new MemoryCookieStorage(),    // persistence adapter; omit for in-memory only
    maxCookies: 300,                       // max Cookies kept in memory and storage
    maxStorageBytes: 1024 * 1024           // max persisted JSON size (1 MiB)
})
await cookies.initialize()                 // must be awaited before any other method
```

Defaults and rules:

- `allowedDomains` omitted or empty → all HTTP/HTTPS domains are managed.
- `http:` and `https:` are both allowed by default.
- At most 300 Cookies; persisted JSON limited to 1 MiB.
- Without a storage adapter, Cookies live only in memory.
- Cookies without `Expires` or `Max-Age` are Session Cookies and are never persisted.
- Secure Cookies are never sent over HTTP.
- `initialize()` must be called and awaited first; a transient storage failure can be retried by calling it again.

### Operations

```js
// Accepts a Set-Cookie string or a tough-cookie Cookie instance
await cookies.setCookie('http://sso.example.com/login', 'SESSION=abc; Path=/; HttpOnly')

const header = await cookies.getCookieHeader('http://sso.example.com/profile')
const matched = await cookies.getCookies('http://sso.example.com/profile')

await cookies.removeCookie('http://sso.example.com/profile', 'SESSION', {
    domain: 'sso.example.com',
    path: '/'
})

await cookies.clear() // clears in-memory Cookies and the persistence adapter
```

### Allowlist Mode

Pass `allowedDomains` to manage only the listed domains and their subdomains. Parent-domain Cookies (for example `Domain=.example.com`) are preserved for a subdomain allowlist such as `sso.example.com`, so SSO login state survives an app restart.

```js
const cookies = new CookieManager({ allowedDomains: ['example.com', 'auth.example.net'] })
```

Domain, Path, Expires, Max-Age, and Secure rules are always enforced, even without an allowlist.

## Electron Integration

### Handlers vs. Interceptor

- `createElectronCookieHandlers(manager, options)` returns `onBeforeSendHeaders` and `onHeadersReceived` callbacks you can register yourself (for example to combine with existing listeners).
- `createElectronCookieInterceptor(session, manager, options)` installs both callbacks on a Session and returns a handle with `dispose()`.

Both accept optional options:

```js
{
    isTrustedRequest: (details) => details.webContents?.getURL().startsWith('app://localhost/'),
    onError: (error) => console.warn(error.stage, error.count)
}
```

Omitting `isTrustedRequest` accepts all requests within the managed scope. `onError` is for reporting only — exceptions thrown inside it are swallowed and never affect request handling.

### Interception Behavior

- `onBeforeSendHeaders` removes the original Cookie header, then injects the CookieJar matches for the target URL. Multi-value headers are preserved as-is.
- `onHeadersReceived` captures every `Set-Cookie`, saves each into the CookieJar, and removes `Set-Cookie` from the response so Chromium does not manage them again.
- Supports main requests, iframes, XHR, Fetch, images, redirects, and other resources.
- Multiple same-name Cookies with different Paths are supported; Max-Age takes precedence over Expires; expired Cookies are not sent.
- Secure Cookies are not sent over HTTP.
- HttpOnly Cookies are never exposed to the Renderer; all interfaces are for the main process only.

### Dispose Semantics

`dispose()` is idempotent. It switches this library's listeners to a pass-through mode that stops handling Cookies, without removing webRequest listeners registered by other modules. Electron's webRequest API cannot remove a single listener (only all listeners of an event via `onXxx(null)`), so pass-through avoids disturbing other integrations; the trade-off is that this library's listener slots remain registered.

## Persistence

`EncryptedFileStorage` encrypts data with Electron `safeStorage` and writes it atomically (temporary file + rename, mode `0600`). If `safeStorage` is unavailable it fails explicitly — it never falls back to plaintext. Reads tolerate a missing file (return `null`). You can inject a custom `fileSystem` for testing. `maxBytes` defaults to 2 MiB — roughly 1.3× headroom over the 1 MiB plaintext limit (`CookieManager.maxStorageBytes`) for ciphertext expansion.

```js
new EncryptedFileStorage({
    filePath: path.join(app.getPath('userData'), 'managed-cookies.enc'),
    safeStorage,
    maxBytes: 2 * 1024 * 1024 // ciphertext limit; defaults to 2 MiB (1.3x headroom over plaintext)
})
```

`CookieStorage` adapters implement `load()`, `save()`, and an optional `clear()`; `MemoryCookieStorage` is provided for tests and in-process use.

## Security Notes

- HTTP sessions can still be intercepted or tampered with; this library cannot make HTTP equivalent to HTTPS.
- Do not disable `webSecurity` to bypass third-party Cookie restrictions.
- Never write Cookie values to logs or send them to the Renderer.
- Prefer `EncryptedFileStorage`; do not fall back to plaintext storage.
- Only integrate the interceptor into Sessions you control, and call `dispose()` when done.

## Development

```sh
yarn install
yarn typecheck      # TypeScript type check
yarn test           # vitest
yarn test:coverage  # tests + coverage gate
yarn run ci         # typecheck + coverage (pre-commit)
```

See [AGENTS.md](AGENTS.md) for contribution and release rules. Core code changes must include a changeset file under `.changeset/`.

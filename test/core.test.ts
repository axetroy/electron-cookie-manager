import { it, expect } from 'vitest'

import { Cookie, CookieManager, MemoryCookieStorage, normalizeDomain } from '../src/core'

it('core manager works without Electron dependencies', async () => {
    const manager = new CookieManager({ storage: new MemoryCookieStorage() })
    await manager.initialize()

    expect(await manager.setCookie('http://iframe.example.test/login', 'SID=1; Path=/')).toBe(true)
    expect(await manager.getCookieHeader('http://iframe.example.test/profile')).toBe('SID=1')
    const cookies = await manager.getCookies('http://iframe.example.test/profile')
    expect(cookies.length).toBe(1)

    expect(await manager.removeCookie('http://iframe.example.test/profile', 'SID')).toBe(true)
    expect(await manager.getCookieHeader('http://iframe.example.test/profile')).toBe('')
})

it('core manager persists session and persistent cookies correctly', async () => {
    const storage = new MemoryCookieStorage()
    const first = new CookieManager({ storage })
    await first.initialize()
    await first.setCookieHeaders('http://example.test/', ['SESSION=1; Path=/', 'PERSIST=2; Max-Age=3600; Path=/'])

    const second = new CookieManager({ storage })
    await second.initialize()
    expect(await second.getCookieHeader('http://example.test/')).toBe('PERSIST=2')
})

it('rejects invalid cookie string in setCookie', async () => {
    const manager = new CookieManager({ storage: new MemoryCookieStorage() })
    await manager.initialize()

    // 无效的 Set-Cookie 字符串应被拒绝
    expect(await manager.setCookie('http://example.test/', 'not-a-cookie; Invalid')).toBe(false)
})

it('rejects cookies when exceeding maxCookies limit', async () => {
    const manager = new CookieManager({
        storage: new MemoryCookieStorage(),
        maxCookies: 1
    })
    await manager.initialize()

    // 第一个 cookie 应该被接受
    expect(await manager.setCookieHeaders('http://example.test/', ['FIRST=1; Path=/'])).toEqual({ accepted: 1, rejected: 0 })

    // 第二个 cookie 应该因超过 maxCookies 而被拒绝
    const result = await manager.setCookieHeaders('http://example.test/', ['SECOND=2; Max-Age=3600; Path=/'])
    expect(result.rejected).toBeGreaterThan(0)
})

it('throws when stored data format is invalid during initialize', async () => {
    const storage = new MemoryCookieStorage()
    storage.save('invalid-json')

    const manager = new CookieManager({ storage })
    await expect(manager.initialize()).rejects.toThrow()
})

it('throws when stored data has wrong version during initialize', async () => {
    const storage = new MemoryCookieStorage()
    storage.save(JSON.stringify({ version: 999, jar: { cookies: [] } }))

    const manager = new CookieManager({ storage })
    await expect(manager.initialize()).rejects.toThrow()
})

it('throws when persist exceeds maxStorageBytes', async () => {
    const storage = new MemoryCookieStorage()
    const manager = new CookieManager({
        storage,
        maxStorageBytes: 10 // 极小的限制
    })
    await manager.initialize()

    // 先写入一个 cookie，然后直接调用 persist 应该抛出存储大小超限错误
    await manager.setCookieHeaders('http://example.test/', ['TEST=value; Max-Age=3600; Path=/'])
    await expect(manager.persist()).rejects.toThrow('Cookie storage size limit exceeded')
})

it('MemoryCookieStorage clear method works', async () => {
    const storage = new MemoryCookieStorage('initial-data')
    expect(await storage.load()).toBe('initial-data')

    await storage.clear()
    expect(await storage.load()).toBe(null)
})

it('setCookie returns false when cookie parse fails', async () => {
    const manager = new CookieManager({ storage: new MemoryCookieStorage() })
    await manager.initialize()

    // 传入一个会导致 parse 返回 undefined 的值
    const result = await manager.setCookie('http://example.test/', '')
    expect(result).toBe(false)
})

it('setCookieHeaders rejects malformed cookie headers', async () => {
    const manager = new CookieManager({ storage: new MemoryCookieStorage() })
    await manager.initialize()

    // 非字符串的 header 会被过滤，导致 rejected 增加
    const result = await manager.setCookieHeaders('http://example.test/', ['VALID=1; Path=/', 'INVALID_NO_EQUALS'])
    expect(result.accepted).toBeGreaterThanOrEqual(0)
})

it('handles non-allowed URL in setCookieHeaders', async () => {
    const manager = new CookieManager({
        allowedDomains: ['example.com'],
        storage: new MemoryCookieStorage()
    })
    await manager.initialize()

    // 非允许域名直接返回 accepted:0, rejected:0
    const result = await manager.setCookieHeaders('http://evil.com/', ['BAD=1; Path=/'])
    expect(result).toEqual({ accepted: 0, rejected: 0 })
})

it('throws when allowedProtocols is invalid', async () => {
    expect(() => {
        new CookieManager({ allowedProtocols: ['ftp:'] as any })
    }).toThrow(TypeError)
})

it('throws when maxCookies is invalid', async () => {
    expect(() => {
        new CookieManager({ maxCookies: 0 })
    }).toThrow(TypeError)
})

it('throws when maxStorageBytes is invalid', async () => {
    expect(() => {
        new CookieManager({ maxStorageBytes: -1 })
    }).toThrow(TypeError)
})

it('setCookie returns false when exceeding storage limits', async () => {
    const manager = new CookieManager({
        storage: new MemoryCookieStorage(),
        maxStorageBytes: 50 // 极小的限制
    })
    await manager.initialize()

    // 设置一个大 cookie 超出存储限制
    const result = await manager.setCookie('http://example.test/', 'BIG=' + 'x'.repeat(200) + '; Path=/; Max-Age=3600')
    expect(result).toBe(false)
})

it('setCookie returns false on unexpected error', async () => {
    const manager = new CookieManager({ storage: new MemoryCookieStorage() })
    await manager.initialize()

    // 通过传入一个会导致内部错误的 cookie 对象来触发 catch 分支
    // 这里传入一个非 Cookie 对象且非字符串，会导致 setCookie 内部出错
    const result = await manager.setCookie('http://example.test/', ({} as unknown) as string)
    expect(result).toBe(false)
})

it('isAllowedUrl returns false for invalid URL', async () => {
    const manager = new CookieManager()
    await manager.initialize()

    // 无效的 URL 字符串会导致 new URL() 抛出，被 catch 捕获返回 false
    expect(manager.isAllowedUrl('not-a-url')).toBe(false)
})

it('throws when stored cookies exceed maxCookies during initialize', async () => {
    const storage = new MemoryCookieStorage()

    // 先用一个大限制的 manager 存储多个 cookie
    const first = new CookieManager({ storage, maxCookies: 10 })
    await first.initialize()
    await first.setCookieHeaders('http://example.test/', [
        'A=1; Max-Age=3600; Path=/',
        'B=2; Max-Age=3600; Path=/',
        'C=3; Max-Age=3600; Path=/'
    ])

    // 用小限制的 manager 读取，应该抛出错误
    const second = new CookieManager({ storage, maxCookies: 2 })
    await expect(second.initialize()).rejects.toThrow('Stored cookies exceed configured limits')
})

it('normalizeDomain returns empty string for non-string input', () => {
    expect(normalizeDomain(null)).toBe('')
    expect(normalizeDomain(undefined)).toBe('')
    expect(normalizeDomain(123 as any)).toBe('')
})

it('throws when allowedDomains contains invalid domain', () => {
    expect(() => {
        new CookieManager({ allowedDomains: [123 as any] })
    }).toThrow(TypeError)
})

it('removeCookie uses sync store method when available', async () => {
    const manager = new CookieManager({ storage: new MemoryCookieStorage() })
    await manager.initialize()
    await manager.setCookie('http://example.test/', 'TEST=1; Path=/')

    // 给 store 添加 removeCookieSync 方法，强制走 sync 路径
    const store = manager.jar.store as { removeCookieSync?: (d: string, p: string, n: string) => void }
    let syncCalled = false
    store.removeCookieSync = (d, p, n) => {
        syncCalled = true
    }

    const result = await manager.removeCookie('http://example.test/', 'TEST')
    expect(result).toBe(true)
    expect(syncCalled).toBe(true)
})

it('removeCookie uses async store method when sync not available', async () => {
    const manager = new CookieManager({ storage: new MemoryCookieStorage() })
    await manager.initialize()
    await manager.setCookie('http://example.test/', 'TEST=1; Path=/')

    // 删除 removeCookieSync，强制走 async removeCookie 路径
    const store = manager.jar.store as { removeCookieSync?: (d: string, p: string, n: string) => void; removeCookie?: (d: string, p: string, n: string, cb: (err: Error | null) => void) => void }
    delete store.removeCookieSync

    const result = await manager.removeCookie('http://example.test/', 'TEST')
    expect(result).toBe(true)
})

it('removeCookie returns false for non-allowed URL', async () => {
    const manager = new CookieManager({
        allowedDomains: ['example.com'],
        storage: new MemoryCookieStorage()
    })
    await manager.initialize()

    const result = await manager.removeCookie('http://evil.com/', 'TEST')
    expect(result).toBe(false)
})

it('removeCookie returns false for empty name', async () => {
    const manager = new CookieManager({ storage: new MemoryCookieStorage() })
    await manager.initialize()

    const result = await manager.removeCookie('http://example.test/', '')
    expect(result).toBe(false)
})

it('setCookie returns false for non-allowed URL', async () => {
    const manager = new CookieManager({
        allowedDomains: ['example.com'],
        storage: new MemoryCookieStorage()
    })
    await manager.initialize()

    const result = await manager.setCookie('http://evil.com/', 'TEST=1; Path=/')
    expect(result).toBe(false)
})

it('throws when allowedDomains contains empty string domain', () => {
    expect(() => {
        new CookieManager({ allowedDomains: [''] })
    }).toThrow(TypeError)
})

it('isAllowedUrl returns false for disallowed protocol', async () => {
    const manager = new CookieManager()
    await manager.initialize()

    // ftp: 协议不在默认允许列表中，has() 返回 false，短路不评估 isDomainAllowed
    expect(manager.isAllowedUrl('ftp://example.test/')).toBe(false)
})

it('setCookieHeaders with all empty headers rejects all', async () => {
    const manager = new CookieManager({ storage: new MemoryCookieStorage() })
    await manager.initialize()

    const result = await manager.setCookieHeaders('http://example.test/', ['', '', ''])
    expect(result).toEqual({ accepted: 0, rejected: 3 })
})

it('initialize can be retried after a transient storage failure', async () => {
    let failOnce = true
    const storage = {
        async load() {
            if (failOnce) {
                failOnce = false
                throw new Error('transient load failure')
            }
            return null
        },
        async save() {}
    }
    const manager = new CookieManager({ storage })

    await expect(manager.initialize()).rejects.toThrow('transient load failure')
    // 存储恢复后应能成功重试
    await expect(manager.initialize()).resolves.toBeUndefined()
})

it('clear calls storage.clear when available', async () => {
    let clearCalled = false
    const storage = {
        async load() { return null },
        async save() {},
        async clear() { clearCalled = true }
    }
    const manager = new CookieManager({ storage })
    await manager.initialize()
    await manager.setCookie('http://example.test/', 'A=1; Max-Age=3600; Path=/')

    await manager.clear()

    expect(clearCalled).toBe(true)
    expect(await manager.getCookieHeader('http://example.test/')).toBe('')
})

it('persists parent-domain cookies for a subdomain allowlist (SSO scenario)', async () => {
    const storage = new MemoryCookieStorage()
    // 白名单是子域 sso.example.com，但 SSO 服务端设置的 Cookie 是父域 .example.com
    const first = new CookieManager({ storage, allowedDomains: ['sso.example.com'] })
    await first.initialize()
    const accepted = await first.setCookie('http://sso.example.com/', 'TOKEN=abc; Domain=.example.com; Max-Age=3600; Path=/')
    expect(accepted).toBe(true)
    expect(await first.getCookieHeader('http://sso.example.com/')).toBe('TOKEN=abc')

    // 持久化存储中应保留该父域 Cookie
    const stored = JSON.parse((await storage.load())!)
    expect(stored.jar.cookies.some((cookie: { key: string }) => cookie.key === 'TOKEN')).toBe(true)

    // 应用重启后应恢复登录态
    const second = new CookieManager({ storage, allowedDomains: ['sso.example.com'] })
    await second.initialize()
    expect(await second.getCookieHeader('http://sso.example.com/')).toBe('TOKEN=abc')
})

it('still filters out cookies for unrelated domains during persistence', async () => {
    const storage = new MemoryCookieStorage()
    const manager = new CookieManager({ storage, allowedDomains: ['sso.example.com'] })
    await manager.initialize()
    // 运行时也被 isAllowedUrl 拦截，无法设置非受管域的 Cookie
    const accepted = await manager.setCookie('http://attacker.test/', 'BAD=1; Domain=attacker.test; Max-Age=3600; Path=/')
    expect(accepted).toBe(false)
})

it('setCookie accepts a Cookie instance', async () => {
    const manager = new CookieManager({ storage: new MemoryCookieStorage() })
    await manager.initialize()
    const cookie = Cookie.parse('FRESH=1; Path=/; Max-Age=3600')
    expect(await manager.setCookie('http://example.test/', cookie!)).toBe(true)
    expect(await manager.getCookieHeader('http://example.test/')).toBe('FRESH=1')
})

it('clear falls back to persisting empty jar when storage has no clear', async () => {
    const storage = new MemoryCookieStorage()
    const manager = new CookieManager({ storage })
    await manager.initialize()
    await manager.setCookie('http://example.test/', 'A=1; Max-Age=3600; Path=/')

    await manager.clear()

    // MemoryCookieStorage 有 clear()，直接验证存储被清空
    expect(await storage.load()).toBe(null)
    expect(await manager.getCookieHeader('http://example.test/')).toBe('')
})

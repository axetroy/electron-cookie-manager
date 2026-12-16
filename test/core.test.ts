import { it, expect } from 'vitest'

import { CookieManager, MemoryCookieStorage } from '../src/core'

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

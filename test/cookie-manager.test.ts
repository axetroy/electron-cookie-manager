import { it, expect } from 'vitest'

import {
    CookieManager,
    createElectronCookieHandlers,
    createElectronCookieInterceptor,
    EncryptedFileStorage,
    isDomainAllowed
} from '../src/index'

const BASE_URL = 'http://sso.example.com/'

function memoryStorage() {
    let value = null
    return {
        async load() {
            return value
        },
        async save(nextValue: string) {
            value = nextValue
        },
        read() {
            return value
        }
    }
}

async function createManager(options = {}) {
    const manager = new CookieManager({ allowedDomains: ['example.com'], ...options })
    await manager.initialize()
    return manager
}

it('matches configured domains on DNS label boundaries', () => {
    expect(isDomainAllowed('sso.example.com', ['example.com'])).toBe(true)
    expect(isDomainAllowed('example.com', ['example.com'])).toBe(true)
    expect(isDomainAllowed('notexample.com', ['example.com'])).toBe(false)
    expect(isDomainAllowed('example.com.attacker.test', ['example.com'])).toBe(false)
})

it('can manage every HTTP and HTTPS domain when allowedDomains is omitted', async () => {
    const manager = new CookieManager()
    await manager.initialize()

    await manager.setCookieHeaders('http://cross-domain.example.net/login', ['GENERAL=1; Domain=.example.net; Path=/'])
    expect(await manager.getCookieHeader('http://sub.example.net/path')).toBe('GENERAL=1')
})

it('supports generic get, set, remove, and clear operations', async () => {
    const manager = await createManager()
    await manager.setCookie('http://sso.example.com/login', 'GENERAL=1; Domain=.example.com; Path=/')

    const cookies = await manager.getCookies('http://auth.example.com/path')
    expect(cookies.some((cookie) => cookie.key === 'GENERAL')).toBe(true)

    await manager.removeCookie('http://auth.example.com/path', 'GENERAL', { domain: '.example.com', path: '/' })
    expect(await manager.getCookieHeader('http://auth.example.com/path')).toBe('')

    await manager.setCookie('http://sso.example.com/login', 'TEMP=1; Path=/')
    await manager.clear()
    expect(await manager.getCookieHeader('http://sso.example.com/login')).toBe('')
})

it('parses multiple Set-Cookie values, preserves Expires commas, and enforces cookie scope', async () => {
    const manager = await createManager()
    const result = await manager.setCookieHeaders(BASE_URL, [
        'ROOT=1; Domain=.example.com; Path=/',
        'SCOPED=2; Domain=.example.com; Path=/private',
        'DATED=3; Domain=.example.com; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Path=/',
        'SECURE=4; Secure; Path=/'
    ])

    expect(result).toEqual({ accepted: 4, rejected: 0 })
    expect(await manager.getCookieHeader('http://auth.example.com/private/page')).toBe('SCOPED=2; ROOT=1; DATED=3')
    expect(await manager.getCookieHeader('https://sso.example.com/')).toBe('ROOT=1; DATED=3; SECURE=4')
    expect(await manager.getCookieHeader('http://other.test/')).toBe('')
})

it('keeps host-only and domain cookies separate and applies updates and Max-Age deletion', async () => {
    const manager = await createManager()
    await manager.setCookieHeaders(BASE_URL, [
        'HOST_ONLY=1; Path=/',
        'DOMAIN=1; Domain=example.com; Path=/',
        'SAME=short; Domain=example.com; Path=/',
        'SAME=long; Domain=example.com; Path=/deep'
    ])

    expect(await manager.getCookieHeader('http://auth.example.com/deep/')).toBe('SAME=long; DOMAIN=1; SAME=short')
    await manager.setCookieHeaders(BASE_URL, ['SAME=replaced; Domain=example.com; Path=/'])
    expect(await manager.getCookieHeader(BASE_URL)).toBe('HOST_ONLY=1; DOMAIN=1; SAME=replaced')

    await manager.setCookieHeaders(BASE_URL, ['DOMAIN=; Domain=example.com; Path=/; Max-Age=0'])
    expect(await manager.getCookieHeader(BASE_URL)).toBe('HOST_ONLY=1; SAME=replaced')
})

it('rejects disallowed cookie domains, protocols, and cookie counts', async () => {
    const manager = await createManager({ maxCookies: 1 })
    const result = await manager.setCookieHeaders(BASE_URL, ['OUTSIDE=1; Domain=attacker.test; Path=/', 'ONE=1; Path=/', 'TWO=2; Path=/'])

    expect(result).toEqual({ accepted: 1, rejected: 2 })
    expect(await manager.getCookieHeader('https://sso.example.com/')).toBe('ONE=1')
    expect(await manager.getCookieHeader('file://sso.example.com/')).toBe('')
})

it('persists only persistent cookies and reloads them', async () => {
    const storage = memoryStorage()
    const first = await createManager({ storage })
    await first.setCookieHeaders(BASE_URL, ['SESSION=memory; Path=/', 'PERSIST=durable; Max-Age=3600; Path=/'])

    expect(await first.getCookieHeader(BASE_URL)).toBe('SESSION=memory; PERSIST=durable')
    const stored = JSON.parse(storage.read())
    expect(stored.jar.cookies.some((cookie: { key: string }) => cookie.key === 'SESSION')).toBe(false)
    expect(stored.jar.cookies.some((cookie: { key: string }) => cookie.key === 'PERSIST')).toBe(true)
    const second = await createManager({ storage })
    expect(await second.getCookieHeader(BASE_URL)).toBe('PERSIST=durable')
})

it('keeps memory state and recovers the write queue after persistence failure', async () => {
    let shouldFail = true
    let storedValue = null
    const storage = {
        async load() {
            return null
        },
        async save(value: string) {
            if (shouldFail) {
                shouldFail = false
                throw new Error('disk write failed')
            }
            storedValue = value
        }
    }
    const manager = await createManager({ storage })

    const firstResult = await manager.setCookieHeaders(BASE_URL, ['FIRST=1; Max-Age=3600; Path=/'])
    expect(firstResult).toEqual({ accepted: 1, rejected: 0 })
    expect(await manager.getCookieHeader(BASE_URL)).toBe('FIRST=1')
    await manager.setCookieHeaders(BASE_URL, ['SECOND=2; Max-Age=3600; Path=/'])
    expect(
        JSON.parse(storedValue)
            .jar.cookies.map((cookie: { key: string }) => cookie.key)
            .sort()
    ).toEqual(['FIRST', 'SECOND'])
})

it('encrypted storage writes ciphertext atomically and fails when safeStorage is unavailable', async () => {
    const { mkdtemp } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')

    const directory = await mkdtemp(join(tmpdir(), 'sso-cookie-'))

    const filePath = join(directory, 'cookies.enc')
    const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value).map((byte) => byte ^ 0x5a),
        decryptString: (value: Buffer) =>
            Buffer.from(value)
                .map((byte) => byte ^ 0x5a)
                .toString()
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage })

    await storage.save('secret-cookie-value')
    const diskContent = await import('node:fs/promises').then((fs) => fs.readFile(filePath, 'utf8'))
    expect(diskContent.includes('secret-cookie-value')).toBe(false)
    expect(await storage.load()).toBe('secret-cookie-value')

    const unavailable = new EncryptedFileStorage({
        filePath,
        safeStorage: { ...safeStorage, isEncryptionAvailable: () => false }
    })
    await expect(unavailable.save('must-not-be-written')).rejects.toThrow(/encryption is unavailable/)
})

it('Electron handlers replace only trusted allow-listed cookies on requests and responses', async () => {
    const manager = await createManager()
    const calls: string[] = []
    const handlers = createElectronCookieHandlers(manager, {
        isTrustedRequest: (details) => details.trusted === true,
        onError: (error) => calls.push(error.stage)
    })

    await new Promise<void>((resolve) => {
        handlers.onHeadersReceived(
            {
                url: BASE_URL,
                statusCode: 302,
                trusted: true,
                responseHeaders: {
                    'sEt-CoOkIe': ['TOKEN=abc; Domain=.example.com; Path=/'],
                    'SET-COOKIE': ['OTHER=2; Domain=.example.com; Path=/'],
                    'Content-Type': ['text/html']
                }
            },
            (response) => {
                expect(response.responseHeaders).toEqual({ 'Content-Type': ['text/html'] })
                resolve()
            }
        )
    })

    await new Promise<void>((resolve) => {
        handlers.onHeadersReceived(
            {
                url: 'http://auth.example.com/authorize',
                statusCode: 302,
                trusted: true,
                responseHeaders: { 'Set-Cookie': ['TOKEN=updated; Domain=example.com; Path=/'] }
            },
            (response) => {
                expect(response.responseHeaders).toEqual({})
                resolve()
            }
        )
    })

    await new Promise<void>((resolve) => {
        handlers.onBeforeSendHeaders(
            {
                url: 'http://auth.example.com/authorize',
                trusted: true,
                requestHeaders: { cookie: 'chromium=old', Accept: '*/*' }
            },
            (response) => {
                expect(response.requestHeaders).toEqual({ Accept: '*/*', Cookie: 'TOKEN=updated; OTHER=2' })
                resolve()
            }
        )
    })

    await new Promise<void>((resolve) => {
        handlers.onBeforeSendHeaders(
            {
                url: 'http://outside.test/',
                trusted: true,
                requestHeaders: { Cookie: 'untouched' }
            },
            (response) => {
                expect(response.requestHeaders).toEqual({ Cookie: 'untouched' })
                resolve()
            }
        )
    })

    await new Promise<void>((resolve) => {
        handlers.onBeforeSendHeaders(
            {
                url: BASE_URL,
                trusted: false,
                requestHeaders: { Cookie: 'must-not-be-sent' }
            },
            (response) => {
                expect(response.cancel).toBe(true)
                resolve()
            }
        )
    })

    expect(calls).toEqual([])
})

it('Electron interceptor installs one-shot listeners and disposes cleanly', async () => {
    const manager = await createManager()
    const listeners: Record<string, unknown> = {}
    const targetSession = {
        webRequest: {
            onBeforeSendHeaders(filter: unknown, listener: unknown) {
                if (filter === null) {
                    listeners.before = null
                    return
                }
                listeners.beforeFilter = filter
                listeners.before = listener
            },
            onHeadersReceived(filter: unknown, listener: unknown) {
                if (filter === null) {
                    listeners.headers = null
                    return
                }
                listeners.headersFilter = filter
                listeners.headers = listener
            }
        }
    }

    const interceptor = createElectronCookieInterceptor(targetSession as any, manager)
    expect(listeners.beforeFilter).toEqual({ urls: ['http://*/*', 'https://*/*'] })
    expect(listeners.headersFilter).toEqual({ urls: ['http://*/*', 'https://*/*'] })
    expect(typeof listeners.before).toBe('function')
    expect(typeof listeners.headers).toBe('function')

    await new Promise<void>((resolve) => {
        ;(listeners.headers as Function)(
            {
                url: BASE_URL,
                statusCode: 200,
                responseHeaders: { 'Set-Cookie': ['INTERCEPTOR=1; Path=/'] }
            },
            (response: { cancel: boolean; responseHeaders: Record<string, string[]> }) => {
                expect(response.cancel).toBe(false)
                expect(response.responseHeaders).toEqual({})
                resolve()
            }
        )
    })

    await new Promise<void>((resolve) => {
        ;(listeners.before as Function)(
            {
                url: BASE_URL,
                requestHeaders: { Cookie: 'chromium=old' }
            },
            (response: { cancel: boolean; requestHeaders?: Record<string, string> }) => {
                expect(response.cancel).toBe(false)
                expect(response.requestHeaders?.Cookie).toBe('INTERCEPTOR=1')
                resolve()
            }
        )
    })

    interceptor.dispose()
    expect(listeners.before).toBe(null)
    expect(listeners.headers).toBe(null)
})

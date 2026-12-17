import { it, expect } from 'vitest'

import {
    CookieManager,
    createElectronCookieHandlers,
    createElectronCookieInterceptor,
    EncryptedFileStorage,
    isDomainAllowed
} from '../src/index'

import { mkdtemp } from 'node:fs/promises'
import { readFile, unlink } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
    const diskContent = await readFile(filePath, 'utf8')
    expect(diskContent.includes('secret-cookie-value')).toBe(false)
    expect(await storage.load()).toBe('secret-cookie-value')

    const unavailable = new EncryptedFileStorage({
        filePath,
        safeStorage: { ...safeStorage, isEncryptionAvailable: () => false }
    })
    await expect(unavailable.save('must-not-be-written')).rejects.toThrow(/encryption is unavailable/)
})

it('preserves multi-value request and response headers unchanged', async () => {
    const manager = await createManager()
    const handlers = createElectronCookieHandlers(manager)

    // 多值请求头应原样保留，不被截断为首个值
    await new Promise<void>((resolve) => {
        handlers.onBeforeSendHeaders(
            {
                url: 'http://sso.example.com/',
                requestHeaders: {
                    'Accept-Encoding': ['gzip', 'deflate', 'br'],
                    'X-Custom': ['v1', 'v2'],
                    Accept: '*/*'
                }
            },
            (response) => {
                expect(response.cancel).toBe(false)
                expect(response.requestHeaders).toEqual({
                    'Accept-Encoding': ['gzip', 'deflate', 'br'],
                    'X-Custom': ['v1', 'v2'],
                    Accept: '*/*'
                })
                resolve()
            }
        )
    })

    // 多值响应头应原样保留（含字符串形式的单个值）
    await new Promise<void>((resolve) => {
        handlers.onHeadersReceived(
            {
                url: 'http://sso.example.com/',
                statusCode: 200,
                responseHeaders: {
                    'Cache-Control': ['no-cache', 'no-store'],
                    'Content-Type': 'text/html'
                }
            },
            (response) => {
                expect(response.cancel).toBe(false)
                expect(response.responseHeaders).toEqual({
                    'Cache-Control': ['no-cache', 'no-store'],
                    'Content-Type': 'text/html'
                })
                resolve()
            }
        )
    })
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

it('Electron interceptor installs listeners, processes cookies, then pass-through after dispose', async () => {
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

    // dispose 前：正常处理 Cookie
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
            (response: { cancel: boolean; requestHeaders?: Record<string, string | string[]> }) => {
                expect(response.cancel).toBe(false)
                expect(response.requestHeaders?.Cookie).toBe('INTERCEPTOR=1')
                resolve()
            }
        )
    })

    // dispose 后：监听器仍然存在（不调用 onXxx(null)），不会误删其他模块的监听器
    interceptor.dispose()
    expect(typeof listeners.before).toBe('function')
    expect(typeof listeners.headers).toBe('function')

    // dispose 后监听器转为透传：Set-Cookie 不再被处理/移除，Cookie 头不再被注入
    await new Promise<void>((resolve) => {
        ;(listeners.headers as Function)(
            {
                url: BASE_URL,
                statusCode: 200,
                responseHeaders: { 'Set-Cookie': ['AFTER_DISPOSE=1; Path=/'] }
            },
            (response: { cancel: boolean; responseHeaders: Record<string, string[]> }) => {
                expect(response.cancel).toBe(false)
                expect(response.responseHeaders).toEqual({ 'Set-Cookie': ['AFTER_DISPOSE=1; Path=/'] })
                resolve()
            }
        )
    })

    await new Promise<void>((resolve) => {
        ;(listeners.before as Function)(
            {
                url: BASE_URL,
                requestHeaders: { Cookie: 'original=1' }
            },
            (response: { cancel: boolean; requestHeaders?: Record<string, string | string[]> }) => {
                expect(response.cancel).toBe(false)
                expect(response.requestHeaders).toEqual({ Cookie: 'original=1' })
                resolve()
            }
        )
    })

    // 幂等：再次 dispose 无副作用
    interceptor.dispose()
})

it('dispose does not remove other modules listeners on the same session', async () => {
    const manager = await createManager()
    const otherBefore = () => {}
    const otherHeaders = () => {}
    let removedAll = false
    let ownBefore: unknown
    let ownHeaders: unknown
    const targetSession = {
        webRequest: {
            onBeforeSendHeaders(filter: unknown, listener: unknown) {
                if (filter === null) { removedAll = true; return }
                ownBefore = listener
            },
            onHeadersReceived(filter: unknown, listener: unknown) {
                if (filter === null) { removedAll = true; return }
                ownHeaders = listener
            }
        }
    }
    // 其他模块先注册监听器
    targetSession.webRequest.onBeforeSendHeaders({ urls: ['*://*/*'] }, otherBefore)
    targetSession.webRequest.onHeadersReceived({ urls: ['*://*/*'] }, otherHeaders)

    const interceptor = createElectronCookieInterceptor(targetSession as any, manager)
    interceptor.dispose()

    // 关键：dispose 不应调用 onXxx(null) 清空整类监听器
    expect(removedAll).toBe(false)
    expect(typeof ownBefore).toBe('function')
    expect(typeof ownHeaders).toBe('function')
})

it('onHeadersReceived returns original headers for non-allowed URL', async () => {
    const manager = await createManager()
    const handlers = createElectronCookieHandlers(manager)

    await new Promise<void>((resolve) => {
        handlers.onHeadersReceived(
            {
                url: 'http://evil.com/',
                statusCode: 200,
                responseHeaders: { 'Set-Cookie': ['BAD=1; Path=/'], 'Content-Type': ['text/html'] }
            },
            (response) => {
                expect(response.responseHeaders).toEqual({
                    'Set-Cookie': ['BAD=1; Path=/'],
                    'Content-Type': ['text/html']
                })
                resolve()
            }
        )
    })
})

it('onHeadersReceived cancels request when not trusted', async () => {
    const manager = await createManager()
    const handlers = createElectronCookieHandlers(manager, {
        isTrustedRequest: () => false
    })

    await new Promise<void>((resolve) => {
        handlers.onHeadersReceived(
            {
                url: BASE_URL,
                statusCode: 200,
                responseHeaders: { 'Set-Cookie': ['TOKEN=abc; Path=/'] }
            },
            (response) => {
                expect(response.cancel).toBe(true)
                resolve()
            }
        )
    })
})

it('onHeadersReceived returns original headers when no set-cookie', async () => {
    const manager = await createManager()
    const handlers = createElectronCookieHandlers(manager)

    await new Promise<void>((resolve) => {
        handlers.onHeadersReceived(
            {
                url: BASE_URL,
                statusCode: 200,
                responseHeaders: { 'Content-Type': ['text/html'] }
            },
            (response) => {
                expect(response.responseHeaders).toEqual({ 'Content-Type': ['text/html'] })
                resolve()
            }
        )
    })
})

it('onBeforeSendHeaders returns original headers for non-allowed URL', async () => {
    const manager = await createManager()
    const handlers = createElectronCookieHandlers(manager)

    await new Promise<void>((resolve) => {
        handlers.onBeforeSendHeaders(
            {
                url: 'http://evil.com/',
                requestHeaders: { Cookie: 'existing=1' }
            },
            (response) => {
                expect(response.cancel).toBe(false)
                expect(response.requestHeaders?.Cookie).toBe('existing=1')
                resolve()
            }
        )
    })
})

it('EncryptedFileStorage load returns null when file does not exist', async () => {


    const filePath = join(tmpdir(), 'nonexistent-cookies.enc')
    const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString()
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage })

    expect(await storage.load()).toBe(null)
})

it('EncryptedFileStorage throws when data exceeds maxBytes before encryption', async () => {


    const directory = await mkdtemp(join(tmpdir(), 'sso-cookie-'))

    const filePath = join(directory, 'cookies.enc')
    const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString()
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage, maxBytes: 10 })

    await expect(storage.save('this-is-a-very-long-value-that-exceeds-limit')).rejects.toThrow(
        'Cookie storage size limit exceeded'
    )
})

it('EncryptedFileStorage clear removes the file', async () => {



    const directory = await mkdtemp(join(tmpdir(), 'sso-cookie-'))
    const filePath = join(directory, 'cookies.enc')

    const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString()
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage })

    await storage.save('test-value')
    expect(existsSync(filePath)).toBe(true)

    await storage.clear()
    expect(existsSync(filePath)).toBe(false)

    await unlink(filePath).catch(() => {})
})

it('EncryptedFileStorage load throws when safeStorage is unavailable', async () => {


    const filePath = join(tmpdir(), 'cookies.enc')
    const safeStorage = {
        isEncryptionAvailable: () => false,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString()
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage })

    await expect(storage.load()).rejects.toThrow(/encryption is unavailable/)
})

it('EncryptedFileStorage save throws when safeStorage is unavailable', async () => {


    const filePath = join(tmpdir(), 'cookies.enc')
    const safeStorage = {
        isEncryptionAvailable: () => false,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString()
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage })

    await expect(storage.save('test-value')).rejects.toThrow(/encryption is unavailable/)
})

it('EncryptedFileStorage clear throws on non-ENOENT error', async () => {


    const filePath = join(tmpdir(), 'cookies.enc')
    const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString()
    }

    // 模拟一个始终抛出非 ENOENT 错误的文件系统
    const fileSystem = {
        unlink: async () => {
            const err: NodeJS.ErrnoException = new Error('permission denied')
            err.code = 'EACCES'
            throw err
        }
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage, fileSystem: fileSystem as any })

    await expect(storage.clear()).rejects.toThrow('permission denied')
})

it('Electron handlers onError callback throwing is handled', async () => {
    const manager = await createManager()
    const calls: string[] = []
    const handlers = createElectronCookieHandlers(manager, {
        isTrustedRequest: () => {
            throw new Error('trust check failed')
        },
        onError: () => {
            throw new Error('onError callback failed')
        }
    })

    // 当 isTrustedRequest 抛出，report 被调用，onError 也抛出，但 finally 仍会调用 callback
    await new Promise<void>((resolve) => {
        handlers.onBeforeSendHeaders(
            {
                url: BASE_URL,
                requestHeaders: { Cookie: 'existing=1' }
            },
            (response) => {
                expect(response.cancel).toBe(true)
                resolve()
            }
        )
    })
})

it('Electron handlers runHandler catches operation errors', async () => {
    const manager = await createManager()
    const calls: string[] = []
    const handlers = createElectronCookieHandlers(manager, {
        isTrustedRequest: () => {
            throw new Error('trust check failed')
        },
        onError: (error) => calls.push(error.stage)
    })

    await new Promise<void>((resolve) => {
        handlers.onBeforeSendHeaders(
            {
                url: BASE_URL,
                requestHeaders: { Cookie: 'existing=1' }
            },
            (response) => {
                expect(response.cancel).toBe(true)
                resolve()
            }
        )
    })

    expect(calls).toContain('request-processing-failed')
})

it('EncryptedFileStorage constructor throws on invalid safeStorage', async () => {


    const filePath = join(tmpdir(), 'cookies.enc')
    expect(() => {
        new EncryptedFileStorage({
            filePath,
            safeStorage: null as any
        })
    }).toThrow(TypeError)
})

it('EncryptedFileStorage load throws on non-ENOENT file error', async () => {


    const filePath = join(tmpdir(), 'cookies.enc')
    const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString()
    }

    const fileSystem = {
        readFile: async () => {
            const err: NodeJS.ErrnoException = new Error('permission denied')
            err.code = 'EACCES'
            throw err
        }
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage, fileSystem: fileSystem as any })

    await expect(storage.load()).rejects.toThrow('permission denied')
})

it('EncryptedFileStorage save throws when encrypted data exceeds maxBytes', async () => {


    const directory = await mkdtemp(join(tmpdir(), 'sso-cookie-'))
    const filePath = join(directory, 'cookies.enc')

    const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from('x'.repeat(1000)),
        decryptString: (value: Buffer) => value.toString()
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage, maxBytes: 10 })

    await expect(storage.save('short')).rejects.toThrow('Encrypted cookie storage size limit exceeded')
})

it('EncryptedFileStorage save handles write failure cleanup', async () => {


    const directory = await mkdtemp(join(tmpdir(), 'sso-cookie-'))
    const filePath = join(directory, 'cookies.enc')

    const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString()
    }

    let writeFails = true
    const fileSystem = {
        mkdir: async () => {},
        writeFile: async () => {
            if (writeFails) {
                writeFails = false
                throw new Error('disk full')
            }
        },
        rename: async () => {},
        unlink: async () => {}
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage, fileSystem: fileSystem as any })

    await expect(storage.save('test-value')).rejects.toThrow('disk full')
})

it('EncryptedFileStorage save throws AggregateError when cleanup also fails', async () => {


    const directory = await mkdtemp(join(tmpdir(), 'sso-cookie-'))
    const filePath = join(directory, 'cookies.enc')

    const safeStorage = {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString()
    }

    const fileSystem = {
        mkdir: async () => {},
        writeFile: async () => {
            throw new Error('disk full')
        },
        rename: async () => {},
        unlink: async () => {
            const err: NodeJS.ErrnoException = new Error('cleanup failed')
            err.code = 'EACCES'
            throw err
        }
    }
    const storage = new EncryptedFileStorage({ filePath, safeStorage, fileSystem: fileSystem as any })

    await expect(storage.save('test-value')).rejects.toThrow(AggregateError)
})

it('createElectronCookieHandlers throws on null manager', () => {
    expect(() => {
        createElectronCookieHandlers(null as any)
    }).toThrow(TypeError)
})

it('createElectronCookieHandlers throws on manager without isAllowedUrl', () => {
    expect(() => {
        createElectronCookieHandlers({} as any)
    }).toThrow(TypeError)
})

it('createElectronCookieHandlers with undefined option callbacks', () => {
    const manager = new CookieManager()
    const handlers = createElectronCookieHandlers(manager, {
        isTrustedRequest: undefined as any,
        onError: undefined as any
    })
    expect(handlers).toBeDefined()
    expect(typeof handlers.onBeforeSendHeaders).toBe('function')
    expect(typeof handlers.onHeadersReceived).toBe('function')
})

it('onHeadersReceived reports when cookies are rejected', async () => {
    const manager = await createManager({ maxCookies: 1 })
    const calls: string[] = []
    const handlers = createElectronCookieHandlers(manager, {
        onError: (error) => calls.push(error.stage)
    })

    // 第一个 cookie 被接受，第二个因超出 maxCookies 被拒绝
    await new Promise<void>((resolve) => {
        handlers.onHeadersReceived(
            {
                url: BASE_URL,
                statusCode: 200,
                responseHeaders: {
                    'Set-Cookie': ['FIRST=1; Path=/', 'SECOND=2; Max-Age=3600; Path=/']
                }
            },
            (response) => {
                expect(response.cancel).toBe(false)
                resolve()
            }
        )
    })

    expect(calls).toContain('cookie-rejected')
})

it('onHeadersReceived still allows request when onError throws on cookie rejection', async () => {
    const manager = await createManager({ maxCookies: 1 })
    const handlers = createElectronCookieHandlers(manager, {
        onError: () => {
            throw new Error('onError should not break the request')
        }
    })

    // onError 在 cookie-rejected 阶段抛出异常时，请求仍应正常放行（cancel: false），
    // 且不应产生 unhandled rejection。
    await new Promise<void>((resolve) => {
        handlers.onHeadersReceived(
            {
                url: BASE_URL,
                statusCode: 200,
                responseHeaders: {
                    'Set-Cookie': ['FIRST=1; Path=/', 'SECOND=2; Max-Age=3600; Path=/']
                }
            },
            (response) => {
                expect(response.cancel).toBe(false)
                resolve()
            }
        )
    })
})

it('onBeforeSendHeaders does not set Cookie header when empty', async () => {
    const manager = await createManager()
    const handlers = createElectronCookieHandlers(manager)

    // URL 不在允许域名中，getCookieHeader 返回空字符串
    await new Promise<void>((resolve) => {
        handlers.onBeforeSendHeaders(
            {
                url: 'http://evil.com/',
                requestHeaders: { Accept: '*/*' }
            },
            (response) => {
                expect(response.cancel).toBe(false)
                expect(response.requestHeaders).toEqual({ Accept: '*/*' })
                resolve()
            }
        )
    })
})

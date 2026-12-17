import { Cookie, CookieJar } from 'tough-cookie'

/** 重新导出 tough-cookie 的 Cookie，便于构造实例传给 setCookie。 */
export { Cookie }

const STORAGE_VERSION = 1
const DEFAULT_MAX_COOKIES = 300
const DEFAULT_MAX_STORAGE_BYTES = 1024 * 1024

/** CookieJar 持久化序列化数据的类型（来自 @types/tough-cookie）。 */
type SerializedJar = CookieJar.Serialized

/**
 * 可选持久化适配器。
 */
export interface CookieStorage {
    /** 读取序列化存储数据；没有数据时返回 null。 */
    load(): Promise<string | null>
    /** 保存序列化存储数据。 */
    save(value: string): Promise<void>
    /** 可选清空接口。 */
    clear?(): Promise<void>
}

/** 通用 Cookie 管理器配置。 */
export interface CookieManagerOptions {
    /** 可选域名白名单；省略或空数组表示管理所有域名，默认不限制域名。 */
    allowedDomains?: string[]
    /** 允许的请求协议，默认 ['http:', 'https:']。 */
    allowedProtocols?: Array<'http:' | 'https:'>
    /** 可选持久化适配器；省略时 Cookie 只保存在内存中。 */
    storage?: CookieStorage
    /** 内存和持久化中的 Cookie 数量上限，默认 300。 */
    maxCookies?: number
    /** 单次持久化 JSON 最大字节数，默认 1048576（1 MiB）。 */
    maxStorageBytes?: number
}

export interface CookieSetResult {
    /** 成功接受的 Set-Cookie 数量。 */
    accepted: number
    /** 格式无效、作用域不允许或超出限制的数量。 */
    rejected: number
}

/** 序列化 Cookie 对象（来自 Cookie.toJSON()）。 */
export interface SerializedCookie {
    key: string
    value: string
    domain?: string
    path?: string
    hostOnly?: boolean
    secure?: boolean
    httpOnly?: boolean
    sameSite?: 'Strict' | 'Lax' | 'None'
    expires?: string | null
    maxAge?: number | 'Infinity'
    [key: string]: unknown
}

export interface CookieRemoveOptions {
    /** Cookie Domain；省略时使用目标 URL 主机名。 */
    domain?: string
    /** Cookie Path；省略时使用根路径。 */
    path?: string
}

/** 支持同步移除 Cookie 的 Store 接口（tough-cookie 运行时实际具备，但类型定义未公开）。 */
interface StoreWithRemoveCookieSync {
    removeCookieSync?: (domain: string, path: string, name: string) => void
    removeCookie?: (domain: string, path: string, name: string, cb: (err: Error | null) => void) => void
}

/** 规范化域名用于 Cookie Domain 匹配。 */
function normalizeDomain(domain: unknown): string {
    if (typeof domain !== 'string') {
        return ''
    }

    return domain.trim().replace(/^\.+/, '').replace(/\.$/, '').toLowerCase()
}

/** 按完整 DNS 标签边界判断域名是否受管。 */
function isDomainAllowed(hostname: string, allowedDomains: string[]): boolean {
    const host = normalizeDomain(hostname)
    if (allowedDomains.length === 0) {
        return true
    }
    return allowedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))
}

/**
 * 判断 Cookie 的 domain 是否与域名白名单处于同一域树（互为同域/父域/子域）。
 * - cookie 域是白名单域或其子域：如 host-only Cookie（sso.example.com）与白名单 example.com。
 * - 白名单域是 cookie 域的子域：如父域 Cookie（example.com）与白名单 sso.example.com。
 * 两种情况都表示这个 Cookie 会被受管域名使用，应保留。
 */
function isCookieDomainManaged(cookieDomain: string, allowedDomains: string[]): boolean {
    if (allowedDomains.length === 0) {
        return true
    }
    return allowedDomains.some(
        (allowed) =>
            cookieDomain === allowed ||
            cookieDomain.endsWith(`.${allowed}`) ||
            allowed.endsWith(`.${cookieDomain}`)
    )
}

/** 判断 Cookie 是否为会话 Cookie。 */
function isSessionCookie(cookie: Cookie.Serialized): boolean {
    const hasExpiry = cookie['expires'] !== 'Infinity' && cookie['expires'] !== Number.POSITIVE_INFINITY && cookie['expires'] != null
    const hasMaxAge = cookie['maxAge'] !== 'Infinity' && cookie['maxAge'] !== Number.POSITIVE_INFINITY && cookie['maxAge'] != null
    return !hasExpiry && !hasMaxAge
}

/** 从 CookieJar 序列化数据中筛选可持久化的 Cookie。 */
function persistentJarData(serializedJar: SerializedJar, allowedDomains: string[]): SerializedJar {
    return {
        ...serializedJar,
        cookies: serializedJar.cookies.filter((cookie) => {
            const domain = normalizeDomain(cookie['domain'])
            return !isSessionCookie(cookie) && domain && isCookieDomainManaged(domain, allowedDomains)
        })
    }
}

/** 计算序列化 Cookie 数据的 UTF-8 JSON 字节长度。 */
function byteLength(value: unknown): number {
    return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

/**
 * 通用 Cookie 管理器，不依赖 Electron。
 * 使用 tough-cookie 解析、匹配、更新和持久化 Cookie。
 */
export class CookieManager {
    allowedDomains: string[]
    allowedProtocols: Set<string>
    storage: CookieStorage | undefined
    maxCookies: number
    maxStorageBytes: number
    jar: CookieJar
    initialized: boolean
    initialization: Promise<void> | null
    queue: Promise<unknown>

    /**
     * 创建通用 Cookie 管理器。
     * @param options 管理器配置。
     * @remarks Session Cookie 默认不持久化；没有持久化适配器时 Cookie 仅保存在内存。
     * @remarks 创建后必须调用 initialize() 并等待完成，其他查询和写入方法才可使用。
     */
    constructor({
        allowedDomains,
        allowedProtocols = ['http:', 'https:'],
        storage,
        maxCookies = DEFAULT_MAX_COOKIES,
        maxStorageBytes = DEFAULT_MAX_STORAGE_BYTES
    }: CookieManagerOptions = {}) {
        if (allowedDomains !== undefined && (!Array.isArray(allowedDomains) || allowedDomains.some((domain) => !normalizeDomain(domain)))) {
            throw new TypeError('allowedDomains must be an array of domain names')
        }
        if (!Array.isArray(allowedProtocols) || allowedProtocols.some((protocol) => !['http:', 'https:'].includes(protocol))) {
            throw new TypeError('allowedProtocols may only contain http: or https:')
        }
        if (!Number.isInteger(maxCookies) || maxCookies < 1 || !Number.isInteger(maxStorageBytes) || maxStorageBytes < 1) {
            throw new TypeError('Cookie limits must be positive integers')
        }

        this.allowedDomains = allowedDomains === undefined ? [] : [...new Set(allowedDomains.map((domain) => normalizeDomain(domain)))]
        this.allowedProtocols = new Set(allowedProtocols)
        this.storage = storage
        this.maxCookies = maxCookies
        this.maxStorageBytes = maxStorageBytes
        this.jar = new CookieJar()
        this.initialized = false
        this.initialization = null
        this.queue = Promise.resolve()
    }

    /** 初始化并恢复持久化 Cookie。 @returns {Promise<void>} 初始化完成。 */
    initialize(): Promise<void> {
        if (!this.initialization) {
            this.initialization = this.runExclusive(async () => {
                if (this.storage) {
                    const stored = await this.storage.load()
                    if (stored !== null) {
                        const data = JSON.parse(stored) as { version: unknown; jar: unknown }
                        if (data.version !== STORAGE_VERSION || !data.jar || !Array.isArray((data.jar as SerializedJar).cookies)) {
                            throw new Error('Invalid cookie storage format')
                        }
                        const jarData = persistentJarData(data.jar as SerializedJar, this.allowedDomains)
                        if (
                            jarData.cookies.length > this.maxCookies ||
                            byteLength({ version: STORAGE_VERSION, jar: jarData }) > this.maxStorageBytes
                        ) {
                            throw new Error('Stored cookies exceed configured limits')
                        }
                        this.jar = CookieJar.deserializeSync(jarData)
                    }
                }
                this.initialized = true
            }).catch((error: unknown) => {
                // 初始化失败时清空缓存，允许调用方在存储故障恢复后重试；
                // 不在此处吞掉错误，仍将失败暴露给本次调用方。
                this.initialization = null
                throw error
            })
        }
        return this.initialization
    }

    /** 判断 URL 是否在协议和域名白名单范围内。 */
    isAllowedUrl(value: string): boolean {
        try {
            const targetURL = new URL(value)
            return this.allowedProtocols.has(targetURL.protocol) && isDomainAllowed(targetURL.hostname, this.allowedDomains)
        } catch {
            return false
        }
    }

    /** 获取目标 URL 匹配的 Cookie 请求头。 @returns {Promise<string>} Cookie 请求头；无匹配项时为空字符串。 */
    async getCookieHeader(value: string): Promise<string> {
        return this.runExclusive(async () => {
            this.assertInitialized()
            return this.isAllowedUrl(value) ? this.jar.getCookieStringSync(value) : ''
        })
    }

    /** 获取目标 URL 匹配的 Cookie 对象列表。 @returns {Promise<SerializedCookie[]>} 匹配的序列化 Cookie 数组。 */
    async getCookies(value: string): Promise<SerializedCookie[]> {
        return this.runExclusive(async () => {
            this.assertInitialized()
            return this.isAllowedUrl(value)
                ? this.jar.getCookiesSync(value).map((cookie) => cookie.toJSON() as unknown as SerializedCookie)
                : []
        })
    }

    /** 设置一个 Cookie（完整 Set-Cookie 字符串或 tough-cookie 的 Cookie 实例）。 @returns {Promise<boolean>} 是否接受并保存。 */
    async setCookie(value: string, cookie: string | Cookie): Promise<boolean> {
        return this.runExclusive(async () => {
            this.assertInitialized()
            if (!this.isAllowedUrl(value)) return false
            const candidate = CookieJar.deserializeSync(this.jar.serializeSync())
            try {
                const parsed = typeof cookie === 'string' ? Cookie.parse(cookie) : cookie
                if (!parsed) return false
                await candidate.setCookie(parsed, value)
                const serialized = candidate.serializeSync()
                const persistedJar = persistentJarData(serialized, this.allowedDomains)
                if (serialized.cookies.length > this.maxCookies || byteLength({ version: STORAGE_VERSION, jar: persistedJar }) > this.maxStorageBytes) {
                    return false
                }
                this.jar = candidate
                await this.persist().catch(() => {})
                return true
            } catch {
                return false
            }
        })
    }

    /** 批量处理响应中的 Set-Cookie 头。 */
    async setCookieHeaders(value: string, setCookieHeaders: string | string[]): Promise<CookieSetResult> {
        return this.runExclusive(async () => {
            this.assertInitialized()
            if (!this.isAllowedUrl(value)) return { accepted: 0, rejected: 0 }
            const values = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders]
            const headers = values.filter((header) => typeof header === 'string' && header.length > 0)
            let candidate = CookieJar.deserializeSync(this.jar.serializeSync())
            let accepted = 0
            let rejected = values.length - headers.length
            for (const header of headers) {
                const next = CookieJar.deserializeSync(candidate.serializeSync())
                try {
                    await next.setCookie(header, value)
                } catch {
                    rejected += 1
                    continue
                }
                const serialized = next.serializeSync()
                const persistedJar = persistentJarData(serialized, this.allowedDomains)
                if (serialized.cookies.length > this.maxCookies || byteLength({ version: STORAGE_VERSION, jar: persistedJar }) > this.maxStorageBytes) {
                    rejected += 1
                    continue
                }
                candidate = next
                accepted += 1
            }
            if (accepted > 0) {
                this.jar = candidate
                await this.persist().catch(() => {})
            }
            return { accepted, rejected }
        })
    }

    /** 删除指定名称的 Cookie。 @returns {Promise<boolean>} 删除操作是否完成。 */
    async removeCookie(value: string, name: string, options: CookieRemoveOptions = {}): Promise<boolean> {
        return this.runExclusive(async () => {
            this.assertInitialized()
            if (!this.isAllowedUrl(value) || typeof name !== 'string' || !name) return false
            const domain = normalizeDomain(options.domain || new URL(value).hostname)
            const path = typeof options.path === 'string' && options.path.startsWith('/') ? options.path : '/'
            const store = (this.jar as unknown as { store: StoreWithRemoveCookieSync }).store
            if (store?.removeCookieSync) {
                store.removeCookieSync!(domain, path, name)
            } else if (store?.removeCookie) {
                await new Promise<void>((resolve, reject) => {
                    store.removeCookie!(domain, path, name, (error: Error | null) => (error ? reject(error) : resolve()))
                })
            }
            await this.persist().catch(() => {})
            return true
        })
    }

    /** 清空内存与持久化中的所有受管 Cookie。 @returns {Promise<void>} 清空完成。 */
    async clear(): Promise<void> {
        return this.runExclusive(async () => {
            this.assertInitialized()
            this.jar = new CookieJar()
            // 优先调用存储适配器提供的 clear() 真正删除持久化数据；
            // 未实现 clear() 的适配器回退到写入空 jar。
            if (typeof this.storage?.clear === 'function') {
                await this.storage.clear().catch(() => {})
            } else {
                await this.persist().catch(() => {})
            }
        })
    }

    /**
     * 将异步操作串行化，保证 CookieJar 读写不发生竞态。
     * @protected
     */
    runExclusive<T>(operation: () => Promise<T>): Promise<T> {
        const result = this.queue.then(operation)
        this.queue = result.catch(() => {})
        return result
    }

    /** 确认管理器已经完成初始化。 @throws {Error} 尚未调用 initialize 时抛出。 @protected */
    assertInitialized(): void {
        if (!this.initialized) throw new Error('CookieManager.initialize() must be called first')
    }

    /** 将持久 Cookie 写入配置的存储适配器。 @protected */
    async persist(): Promise<void> {
        if (!this.storage) return
        const jar = persistentJarData(this.jar.serializeSync(), this.allowedDomains)
        const data = JSON.stringify({ version: STORAGE_VERSION, jar })
        if (Buffer.byteLength(data, 'utf8') > this.maxStorageBytes) {
            throw new Error('Cookie storage size limit exceeded')
        }
        await this.storage.save(data)
    }
}

/** 基于内存的 Cookie 存储适配器，主要用于测试或进程内临时 Cookie。 */
export class MemoryCookieStorage implements CookieStorage {
    value: string | null

    /** @param initialValue 初始序列化数据。 */
    constructor(initialValue: string | null = null) {
        this.value = initialValue
    }

    /** @returns {Promise<string|null>} 当前存储值；未保存时为 null。 */
    async load(): Promise<string | null> {
        return this.value
    }

    /** 保存序列化数据到内存。 @returns {Promise<void>} */
    async save(value: string): Promise<void> {
        this.value = value
    }

    /** 清空内存中的序列化数据。 @returns {Promise<void>} */
    async clear(): Promise<void> {
        this.value = null
    }
}

/** 按完整 DNS 标签边界判断域名是否匹配。 */
export { isDomainAllowed }

/** 规范化域名，移除首尾点并转为小写。 */
export { normalizeDomain }

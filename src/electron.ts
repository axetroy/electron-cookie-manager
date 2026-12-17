import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { CookieManager } from './core.js'

// 加密后密文通常比明文大约 1.3 倍；默认值需为明文上限（CookieManager 的 maxStorageBytes，
// 默认 1 MiB）留足膨胀余量，避免临界数据在持久化时被密文上限误拒。
const DEFAULT_MAX_STORAGE_BYTES = 2 * 1024 * 1024

/** Electron safeStorage 兼容实现。 */
export interface SafeStorage {
    /** 当前平台是否支持字符串加密。 */
    isEncryptionAvailable(): boolean
    /** 加密字符串并返回密文。 */
    encryptString(value: string): Buffer
    /** 解密密文并返回原始字符串。 */
    decryptString(value: Buffer): string
}

/** 加密文件存储配置。 */
export interface EncryptedFileStorageOptions {
    /** 加密文件完整路径。 */
    filePath: string
    /** Electron safeStorage 或兼容实现。 */
    safeStorage: SafeStorage
    /** 加密前后允许的最大字节数。 */
    maxBytes?: number
    /** 可选文件系统实现，主要用于测试。 */
    fileSystem?: typeof import('node:fs/promises')
}

/** Electron 请求监听详情中的必要字段。 */
export interface ElectronRequestDetails {
    url: string
    requestHeaders: Record<string, string | string[]>
    [key: string]: unknown
}

export interface ElectronResponseDetails {
    url: string
    statusCode: number
    responseHeaders?: Record<string, string | string[]>
    [key: string]: unknown
}

export type ElectronRequestCallback = (response: { cancel: boolean; requestHeaders?: Record<string, string | string[]> }) => void
export type ElectronResponseCallback = (response: { cancel: boolean; responseHeaders?: Record<string, string | string[]> }) => void

export interface ElectronCookieHandlerOptions {
    /** 可选来源校验；省略时默认接受目标协议和域名范围内的所有请求。 */
    isTrustedRequest?(details: ElectronRequestDetails | ElectronResponseDetails): boolean
    /** 可选错误回调；省略时静默忽略处理异常。 */
    onError?(error: { stage: 'request-processing-failed' | 'response-processing-failed' | 'cookie-rejected'; count?: number }): void
}

/** Electron webRequest 结构类型（不依赖 electron 包）。 */
interface ElectronWebRequest {
    onBeforeSendHeaders(
        filter?: unknown,
        listener?: (details: ElectronRequestDetails, callback: ElectronRequestCallback) => void
    ): void
    onHeadersReceived(
        filter?: unknown,
        listener?: (details: ElectronResponseDetails, callback: ElectronResponseCallback) => void
    ): void
}

interface ElectronSession {
    webRequest: ElectronWebRequest
}

/** 使用 Electron safeStorage 加密并原子写入 Cookie 持久化文件。 */
export class EncryptedFileStorage {
    filePath: string
    safeStorage: SafeStorage
    maxBytes: number
    fileSystem: typeof import('node:fs/promises')

    /**
     * 创建加密文件存储适配器。
     * @throws {TypeError} 缺少文件路径或安全存储实现时抛出。
     * @throws {TypeError} maxBytes 非正整数时抛出。
     */
    constructor({ filePath, safeStorage, maxBytes = DEFAULT_MAX_STORAGE_BYTES, fileSystem = fs }: EncryptedFileStorageOptions) {
        if (typeof filePath !== 'string' || !filePath) throw new TypeError('filePath is required')
        if (
            !safeStorage ||
            typeof safeStorage.isEncryptionAvailable !== 'function' ||
            typeof safeStorage.encryptString !== 'function' ||
            typeof safeStorage.decryptString !== 'function'
        ) {
            throw new TypeError('A safeStorage-compatible implementation is required')
        }
        if (!Number.isInteger(maxBytes) || maxBytes < 1) throw new TypeError('maxBytes must be a positive integer')
        this.filePath = filePath
        this.safeStorage = safeStorage
        this.maxBytes = maxBytes
        this.fileSystem = fileSystem
    }

    /** 确认当前平台安全存储可用。 @throws {Error} 加密不可用时抛出。 */
    assertEncryptionAvailable(): void {
        if (!this.safeStorage.isEncryptionAvailable()) throw new Error('Electron safeStorage encryption is unavailable')
    }

    /** 读取并解密存储文件。 @returns {Promise<string|null>} 解密后的序列化数据；文件不存在时为 null。 */
    async load(): Promise<string | null> {
        this.assertEncryptionAvailable()
        let encrypted: Buffer
        try {
            encrypted = await this.fileSystem.readFile(this.filePath)
        } catch (error) {
            const err = error as NodeJS.ErrnoException
            if (err.code === 'ENOENT') return null
            throw error
        }
        if (encrypted.byteLength > this.maxBytes) throw new Error('Encrypted cookie storage size limit exceeded')
        return this.safeStorage.decryptString(encrypted)
    }

    /** 加密并原子写入序列化数据。 @returns {Promise<void>} 写入完成。 */
    async save(value: string): Promise<void> {
        this.assertEncryptionAvailable()
        if (Buffer.byteLength(value, 'utf8') > this.maxBytes) throw new Error('Cookie storage size limit exceeded')
        const encrypted = this.safeStorage.encryptString(value)
        if (!Buffer.isBuffer(encrypted) || encrypted.byteLength > this.maxBytes) {
            throw new Error('Encrypted cookie storage size limit exceeded')
        }
        const directory = path.dirname(this.filePath)
        const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`
        await this.fileSystem.mkdir(directory, { recursive: true })
        try {
            await this.fileSystem.writeFile(temporaryPath, encrypted, { mode: 0o600 })
            await this.fileSystem.rename(temporaryPath, this.filePath)
        } catch (error) {
            try {
                await this.fileSystem.unlink(temporaryPath)
            } catch (cleanupError) {
                const cleanupErr = cleanupError as NodeJS.ErrnoException
                if (cleanupErr.code !== 'ENOENT') {
                    throw new AggregateError([error, cleanupError], 'Failed to write encrypted cookie storage')
                }
            }
            throw error
        }
    }

    /** 删除加密存储文件；文件不存在时视为成功。 @returns {Promise<void>} */
    async clear(): Promise<void> {
        this.assertEncryptionAvailable()
        try {
            await this.fileSystem.unlink(this.filePath)
        } catch (error) {
            const err = error as NodeJS.ErrnoException
            if (err.code !== 'ENOENT') throw error
        }
    }
}

/** 获取指定名称的所有响应或请求头值。 */
function getHeaderValues(headers: Record<string, string | string[]> | undefined, name: string): string[] {
    return Object.entries(headers || {})
        .filter(([key]) => key.toLowerCase() === name.toLowerCase())
        .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
}

/** 删除指定名称的所有头字段。 */
function removeHeader(headers: Record<string, unknown>, name: string): void {
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === name.toLowerCase()) delete headers[key]
    }
}

/**
 * 创建可组合进 Electron Session 的请求和响应头回调。
 * @param manager 已初始化的 CookieManager。
 * @param options 可选来源校验和错误回调。
 * @returns Electron webRequest 回调。
 * @remarks 必须在 Electron `app` 模块触发 `ready` 事件之后（即 `await app.whenReady()` 完成后）才能使用。
 * @remarks manager 必须已调用并等待 `initialize()` 完成。
 */
export function createElectronCookieHandlers(
    manager: CookieManager,
    { isTrustedRequest, onError }: ElectronCookieHandlerOptions = {}
): {
    onBeforeSendHeaders(details: ElectronRequestDetails, callback: ElectronRequestCallback): void
    onHeadersReceived(details: ElectronResponseDetails, callback: ElectronResponseCallback): void
} {
    if (!manager || typeof manager.isAllowedUrl !== 'function') throw new TypeError('A CookieManager-compatible instance is required')
    const trustRequest = typeof isTrustedRequest === 'function' ? isTrustedRequest : () => true
    // onError 仅用于错误上报，其自身抛出的异常必须被吞掉，绝不能影响请求放行或产生 unhandled rejection。
    const reportError = (error: Parameters<NonNullable<ElectronCookieHandlerOptions['onError']>>[0]): void => {
        if (typeof onError !== 'function') return
        try {
            onError(error)
        } catch {
            // 忽略 onError 回调本身抛出的异常
        }
    }

    /**
     * 报告处理异常并取消当前请求或响应。
     */
    function report(stage: 'request-processing-failed' | 'response-processing-failed', callback: (response: { cancel: boolean }) => void): void {
        reportError({ stage })
        callback({ cancel: true })
    }

    /**
     * 防止异步回调重复调用 Electron 的监听器回调。
     */
    function runHandler<T extends { cancel: boolean }>(
        operation: (complete: (response: T) => void) => Promise<void>,
        stage: 'request-processing-failed' | 'response-processing-failed',
        callback: (response: T) => void
    ): void {
        let isCompleted = false
        const complete = (response: { cancel: boolean }) => {
            if (isCompleted) return
            isCompleted = true
            callback(response as T)
        }
        Promise.resolve()
            .then(() => operation(complete as (response: T) => void))
            .catch(() => report(stage, complete))
    }

    return {
        onBeforeSendHeaders(details: ElectronRequestDetails, callback: ElectronRequestCallback): void {
            const requestHeaders = { ...details.requestHeaders }
            runHandler(
                async (complete) => {
                    if (!manager.isAllowedUrl(details.url)) {
                        complete({ cancel: false, requestHeaders })
                        return
                    }
                    if (!trustRequest(details)) {
                        complete({ cancel: true })
                        return
                    }
                    removeHeader(requestHeaders, 'cookie')
                    const cookieHeader = await manager.getCookieHeader(details.url)
                    if (cookieHeader) requestHeaders['Cookie'] = cookieHeader
                    complete({ cancel: false, requestHeaders })
                },
                'request-processing-failed',
                callback
            )
        },

        onHeadersReceived(details: ElectronResponseDetails, callback: ElectronResponseCallback): void {
            const responseHeaders = { ...details.responseHeaders }
            runHandler(
                async (complete) => {
                    if (!manager.isAllowedUrl(details.url)) {
                        complete({ cancel: false, responseHeaders: details.responseHeaders })
                        return
                    }
                    if (!trustRequest(details)) {
                        complete({ cancel: true })
                        return
                    }
                    const setCookieValues = getHeaderValues(responseHeaders, 'set-cookie')
                    if (setCookieValues.length === 0) {
                        complete({ cancel: false, responseHeaders })
                        return
                    }
                    const result = await manager.setCookieHeaders(details.url, setCookieValues)
                    if (result.rejected > 0) reportError({ stage: 'cookie-rejected', count: result.rejected })
                    removeHeader(responseHeaders, 'set-cookie')
                    complete({ cancel: false, responseHeaders })
                },
                'response-processing-failed',
                callback
            )
        }
    }
}

/** 已安装的 Electron Cookie 接管实例。 */
export interface ElectronCookieInterceptor {
    /**
     * 停止接管。本库安装的监听器会转为透传（直接放行请求/响应，不再处理 Cookie），
     * 不会影响同一 Session 上其他模块注册的 webRequest 监听器。
     * 幂等：多次调用只有第一次生效。
     */
    dispose(): void
    /** 底层可组合监听器回调（不含 dispose 透传逻辑）。 */
    handlers: {
        onBeforeSendHeaders(details: ElectronRequestDetails, callback: ElectronRequestCallback): void
        onHeadersReceived(details: ElectronResponseDetails, callback: ElectronResponseCallback): void
    }
}

/**
 * 为一个 Electron Session 安装完整的 Cookie 接管监听器。
 * @param targetSession Electron Session 实例。
 * @param manager 已初始化的 CookieManager。
 * @param options 可选来源校验和错误回调。
 * @returns 接管实例及底层回调。
 * @remarks 必须在 Electron `app` 模块触发 `ready` 事件之后（即 `await app.whenReady()` 完成后）才能获取有效的 Session 并调用本函数。
 * @remarks 建议在 iframe 首次请求之前安装拦截器，以免漏掉早期请求的 Cookie。
 * @remarks dispose() 采用透传而非移除监听器：Electron 的 webRequest API 只能用 onXxx(null) 移除整类事件的所有监听器，
 *          会误删其他模块的监听器。透传能精确停用本库逻辑且不影响其他监听器，代价是监听器槽位仍被占用。
 */
export function createElectronCookieInterceptor(
    targetSession: ElectronSession,
    manager: CookieManager,
    options: ElectronCookieHandlerOptions = {}
): ElectronCookieInterceptor {
    if (!targetSession?.webRequest) throw new TypeError('An Electron Session with webRequest is required')
    const handlers = createElectronCookieHandlers(manager, options)
    // eslint-disable-next-line sonarjs/no-clear-text-protocols
    const filter = { urls: ['http://*/*', 'https://*/*'] }
    let isDisposed = false

    // 包装监听器：dispose 后直接透传，不再处理 Cookie。
    const beforeSendListener = (details: ElectronRequestDetails, callback: ElectronRequestCallback): void => {
        if (isDisposed) {
            callback({ cancel: false, requestHeaders: { ...details.requestHeaders } })
            return
        }
        handlers.onBeforeSendHeaders(details, callback)
    }
    const headersReceivedListener = (details: ElectronResponseDetails, callback: ElectronResponseCallback): void => {
        if (isDisposed) {
            callback({ cancel: false, responseHeaders: details.responseHeaders })
            return
        }
        handlers.onHeadersReceived(details, callback)
    }

    targetSession.webRequest.onBeforeSendHeaders(filter, beforeSendListener)
    targetSession.webRequest.onHeadersReceived(filter, headersReceivedListener)

    return {
        dispose(): void {
            if (isDisposed) return
            isDisposed = true
        },
        handlers
    }
}

declare module 'tough-cookie' {
    export class Cookie {
        key: string
        value: string
        domain: string
        path: string
        hostOnly: boolean
        secure: boolean
        httpOnly: boolean
        sameSite?: 'Strict' | 'Lax' | 'None'
        expires: string | null
        maxAge: number | 'Infinity' | null
        static parse(str: string): Cookie | null
        static fromJSON(obj: unknown): Cookie
        toJSON(): CookieJSON
    }

    export interface CookieJSON {
        key: string
        value: string
        domain?: string
        path?: string
        hostOnly?: boolean
        secure?: boolean
        httpOnly?: boolean
        sameSite?: string
        expires?: string | null
        maxAge?: number | 'Infinity' | null
        [key: string]: unknown
    }

    export class CookieJar {
        store: {
            [domain: string]: {
                [path: string]: {
                    [key: string]: unknown
                }
            }
        } & {
            removeCookieSync?: (domain: string, path: string, name: string) => void
            removeCookie?: (
                domain: string,
                path: string,
                name: string,
                callback: (error: unknown) => void
            ) => void
        }
        static deserializeSync(obj: unknown): CookieJar
        serializeSync(): unknown
        getCookieString(url: string): string
        getCookiesSync(url: string): Cookie[]
        setCookie(cookieOrString: Cookie | string, url: string): Promise<void>
    }
}

---
'electron-cookie-manager': patch
---

修复 SSO 登录态在应用重启后丢失的问题：当 `allowedDomains` 配置为子域（如 `sso.example.com`）而服务端下发父域 Cookie（`Domain=.example.com`）时，该 Cookie 现在会被正确持久化并在重启后恢复。`setCookie` 的类型也收窄为 `string | Cookie`，如实反映其接受的入参。

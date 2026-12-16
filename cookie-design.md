# Electron SSO Cookie 接管方案书

**项目名称：** Electron 第三方 HTTP iframe SSO Cookie 接管  
**方案版本：** V1.0  
**实施对象：** Electron 客户端  
**实施方式：** Electron 主进程统一拦截、管理和注入 SSO Cookie

---

## 一、项目背景

当前 Electron 客户端使用自定义 `app://` 协议加载本地页面。

主页面中嵌入了一个 HTTP iframe，用于第三方 SSO 单点登录。

当前架构：

```text
Electron
  |
  +-- app://localhost/index.html
          |
          +-- iframe
                  |
                  +-- http://sso.example.com
```

由于主页面与 SSO iframe 存在跨站关系，Chromium 的第三方 Cookie 策略会限制 Cookie 的存储和发送。

主要问题包括：

1. Chromium 对未指定 SameSite 的 Cookie 默认采用 Lax 行为。
2. 跨站 iframe 中的 Cookie 可能无法正常存储和发送。
3. 跨站 Cookie 通常要求 `SameSite=None; Secure`。
4. 当前 SSO 只支持 HTTP，无法正常采用 HTTPS Secure Cookie 方案。
5. SSO 登录过程中存在多个子域名和 HTTP 302 重定向。
6. 无法修改 SSO 服务端。
7. 必须保留现有 iframe 登录架构。

因此，需要在 Electron 主进程中实现一套独立的 Cookie 管理机制。

## 二、项目约束

本项目已确认以下条件，实施时不得擅自改变：

| 项目 | 当前情况 |
|---|---|
| Electron 主页面 | app:// 自定义协议 |
| SSO 协议 | 仅 HTTP |
| 登录方式 | 必须保留 iframe |
| SSO 服务端 | 无法修改 |
| Cookie 配置 | 未知，需要运行时分析 |
| Electron 版本 | 21～29 |
| SSO 域名 | 涉及多个子域名 |
| 登录流程 | 存在多次 HTTP 302 重定向 |

假设 SSO 域名包括：

```text
sso.example.com
auth.example.com
account.example.com
```

以上域名仅作为示例，必须通过配置文件替换为实际域名。

## 三、总体解决方案

采用 Electron 主进程接管 SSO Cookie 的方式。

核心思路：

1. 拦截 SSO HTTP 响应。
2. 获取响应中的 Set-Cookie。
3. 使用独立 CookieJar 管理 Cookie。
4. 阻止 Chromium 自动处理被接管的 Set-Cookie。
5. 后续请求发出之前，匹配 Cookie。
6. 手动向请求头注入 Cookie。
7. 覆盖完整的 302 重定向链路。
8. 对 Cookie 进行安全存储和生命周期管理。

整体架构：

```text
                   Renderer
                      |
                      |
              app://localhost
                      |
                      |
                 HTTP iframe
                      |
                      |
              Electron Main
                      |
           +----------+----------+
           |                     |
           v                     v
    ResponseInterceptor   RequestInterceptor
           |                     |
           |                     |
      获取 Set-Cookie        匹配 Cookie
           |                     |
           v                     |
       CookieManager <-----------+
           |
           |
       CookieJar
           |
           |
    持久化 Cookie 存储
           |
           |
      SSO HTTP 服务
```

核心要求：

- Cookie 管理完全位于 Electron 主进程。
- Renderer 不允许直接读取 Cookie。
- 不修改现有 iframe 登录方式。
- 不修改 SSO 服务端。
- 只接管明确配置的 SSO 域名。
- 不影响其他 HTTP/HTTPS 网站的正常 Cookie 行为。

## 四、技术选型

| 模块 | 技术 |
|---|---|
| 请求拦截 | Electron webRequest.onBeforeSendHeaders |
| 响应拦截 | Electron webRequest.onHeadersReceived |
| Cookie 解析 | tough-cookie |
| Cookie 管理 | tough-cookie CookieJar |
| Cookie 持久化 | Electron safeStorage |
| Session 管理 | Electron session.fromPartition |
| 配置管理 | JSON 配置 |
| 日志 | Electron 主进程日志 |

依赖：

```bash
npm install tough-cookie@^4.1.4
```

需要确认依赖版本与当前 Node.js / Electron 运行环境兼容。

## 五、代码目录规划

建议在现有 Electron 项目中新增：

```text
electron/
├── main.js
│
├── sso/
│   ├── index.js
│   ├── cookie-manager.js
│   ├── cookie-interceptor.js
│   ├── cookie-storage.js
│   ├── cookie-config.js
│   └── logger.js
│
└── config/
    └── sso.config.json
```

各模块职责：

### 5.1 cookie-manager.js

负责 Cookie 生命周期管理：

- Cookie 解析。
- Cookie 保存。
- Cookie 更新。
- Cookie 删除。
- Cookie 查询。
- Domain 匹配。
- Path 匹配。
- Expires 处理。
- Max-Age 处理。
- Secure 属性处理。
- HttpOnly 属性保留。
- CookieJar 管理。
- Cookie 过期清理。

使用 tough-cookie，不允许自行使用简单字符串切分实现完整 Cookie 解析。

### 5.2 cookie-interceptor.js

负责 Electron 请求和响应拦截：

- 拦截 SSO 响应。
- 获取所有 Set-Cookie。
- 将 Cookie 交给 CookieManager。
- 移除被接管的 Set-Cookie 响应头。
- 拦截后续请求。
- 删除原有自动注入的 Cookie 请求头。
- 从 CookieManager 查询匹配的 Cookie。
- 注入 Cookie 请求头。
- 覆盖 302 响应。
- 支持 iframe、XHR、Fetch、图片、CSS 等请求。

### 5.3 cookie-storage.js

负责持久化：

- 使用 safeStorage 加密 Cookie 数据。
- 保存到 Electron userData 目录。
- 支持应用重启后恢复持久 Cookie。
- 不持久化 Session Cookie。
- 支持原子写入。
- 支持写入队列。
- 支持存储异常恢复。
- 不允许明文保存登录凭证。

### 5.4 cookie-config.js

负责 SSO 配置：

```javascript
module.exports = {
  enabled: true,

  partition: 'persist:sso',

  allowedDomains: [
    'example.com'
  ],

  allowedProtocols: [
    'http:',
    'https:'
  ],

  persistence: true,

  debug: false
}
```

实际域名由项目实施人员配置。

注意：`allowedDomains` 应使用精确的域名后缀匹配，禁止使用简单的字符串 includes 判断。

## 六、Cookie 接管详细流程

### 6.1 第一次登录

浏览器访问：

```http
GET http://sso.example.com/login
```

SSO 返回：

```http
HTTP/1.1 302 Found

Location: http://auth.example.com/authorize

Set-Cookie: SSO_TOKEN=abc123; Domain=.example.com; Path=/; HttpOnly
```

Electron 处理：

1. onHeadersReceived 捕获响应。
2. 获取 Set-Cookie。
3. 使用 tough-cookie 解析。
4. 保存到 CookieJar。
5. 移除该响应的 Set-Cookie，避免 Chromium 自动管理。
6. 完成响应回调。
7. Chromium 继续处理 302。

### 6.2 302 跳转

Chromium 请求：

```http
GET http://auth.example.com/authorize
```

Electron 拦截请求：

1. 识别目标域名。
2. 查询 CookieJar。
3. 根据 Domain、Path、过期时间等规则匹配。
4. 生成 Cookie 请求头。
5. 注入请求。

预期请求：

```http
GET /authorize HTTP/1.1

Host: auth.example.com

Cookie: SSO_TOKEN=abc123
```

### 6.3 后续子域名请求

例如：

```text
http://account.example.com/profile
```

CookieJar 根据 Cookie Domain 规则决定是否允许发送。

必须注意：

- Domain Cookie 可以匹配其合法子域名。
- Host-only Cookie 只能匹配原始主机。
- Path 不匹配时不能发送。
- 已过期 Cookie 不能发送。
- Secure Cookie 不允许通过 HTTP 发送。

### 6.4 302 中再次更新 Cookie

例如：

```http
HTTP/1.1 302 Found

Set-Cookie: SSO_TOKEN=new_value; Domain=.example.com; Path=/; HttpOnly
```

CookieManager 必须更新原有 Cookie。

后续请求必须携带最新值。

## 七、核心实现要求

### 7.1 响应拦截

使用：

```javascript
session.webRequest.onHeadersReceived()
```

要求：

1. 处理所有符合白名单的 SSO 响应。
2. 不得只处理 HTTP 200。
3. 必须支持 HTTP 302。
4. 必须支持多个 Set-Cookie。
5. 不允许使用逗号简单拆分 Set-Cookie。
6. 必须在响应回调之前完成 CookieJar 更新。
7. 对被接管的 Cookie 移除响应 Set-Cookie。
8. 其他域名的响应头不允许修改。

### 7.2 请求拦截

使用：

```javascript
session.webRequest.onBeforeSendHeaders()
```

要求：

1. 根据请求 URL 获取 Cookie。
2. 清理被接管域名原有的 Cookie 请求头。
3. 从 CookieJar 重新计算 Cookie。
4. 注入匹配的 Cookie。
5. 不允许将 Cookie 发送给不符合 Domain 规则的主机。
6. 不允许通过 HTTP 发送 Secure Cookie。
7. 必须支持多个同名但不同 Path 的 Cookie。
8. 不能影响非 SSO 域名。

### 7.3 Cookie 解析

必须正确处理：

```http
Set-Cookie: A=1; Path=/; HttpOnly
```

```http
Set-Cookie: A=2; Domain=.example.com; Path=/
```

```http
Set-Cookie: A=3; Max-Age=3600; Path=/
```

```http
Set-Cookie: A=4; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Path=/
```

```http
Set-Cookie: A=5; Secure; HttpOnly; SameSite=None; Path=/
```

特别要求：

- 不要自己实现不完整的 Cookie 解析器。
- 不要丢失 Expires 中的逗号。
- 同一个响应可能包含多个 Set-Cookie。
- Cookie 更新必须遵循 Cookie 名称、Domain、Path 的组合规则。
- Max-Age 优先级应高于 Expires。
- 删除 Cookie 必须生效。

### 7.4 Cookie 存储

使用：

```javascript
const { safeStorage } = require('electron')
```

要求：

- Cookie 数据必须加密存储。
- 不得将 Cookie 明文写入 JSON 文件。
- 不得输出 Cookie value 到日志。
- 不得通过 IPC 将 HttpOnly Cookie 暴露给 Renderer。
- 应用重启后恢复持久 Cookie。
- Session Cookie 不跨应用重启恢复。
- 写入失败不能导致后续写入队列永久失效。
- 必须支持清空 Cookie。
- 必须限制 Cookie 数量和总存储大小。

如果 safeStorage 不可用，应明确报告错误并停止持久化，不得自动退化为明文保存。

## 八、302 重定向处理要求

这是本项目的重点。

必须覆盖以下链路：

```text
sso.example.com
    |
    | 302 + Set-Cookie
    v
auth.example.com
    |
    | 302 + Set-Cookie
    v
account.example.com
    |
    | 302 + Set-Cookie
    v
sso.example.com/home
```

要求：

- 每一次响应都检查 Set-Cookie。
- 不得只处理最终响应。
- 不得假设 302 只发生一次。
- 每次请求都根据最终请求 URL 重新匹配 Cookie。
- 不能将前一个域名的 Cookie 无条件带到下一个域名。
- 必须正确处理重定向中的 Cookie 覆盖和删除。

## 九、安全要求

本项目使用 HTTP，存在固有的网络安全风险。

必须遵循：

1. Cookie 管理器仅允许指定的 SSO 域名。
2. 不能使用 `*://*/*` 接管所有网站。
3. 必须校验 Cookie Domain。
4. 必须校验请求目标域名。
5. 必须防止恶意页面借用该 Session 请求 SSO 并携带登录态。
6. 必须限制允许发起 SSO 请求的可信 WebContents、页面和 iframe。
7. 必须禁止 Renderer 直接访问 CookieManager。
8. 必须禁止日志记录 Cookie value。
9. 必须限制持久化 Cookie 的访问权限。
10. 必须遵守 Secure 属性，禁止向 HTTP 发送 Secure Cookie。
11. 不得通过关闭 webSecurity 来解决问题。
12. 不得全局关闭 Chromium 的安全保护。

特别说明：

自定义 CookieJar 可能不会按照 Chromium 的第三方上下文策略执行 SameSite 判断，这是本方案的设计目的之一。

但这不意味着可以忽略 Domain、Path、Secure 等 Cookie 安全规则。

HTTP 会话仍可能被网络中间人窃听或篡改。不能将该方案描述为安全等价于 HTTPS。

## 十、Electron Session 管理

统一使用：

```javascript
session.fromPartition('persist:sso')
```

要求：

- CookieInterceptor 和 BrowserWindow 使用相同 Session。
- 所有相关窗口复用该 Session。
- 不得重复安装相同的 webRequest 监听器。
- 由一个统一模块管理监听器。
- 安装拦截器必须发生在 iframe 首次请求之前。
- 不得影响 app:// 主页面正常加载。
- 不得随意修改其他 Session 的 Cookie 行为。

Electron 版本必须实际验证，不能只根据文档假设 21～29 行为完全一致。

## 十一、特殊情况处理

必须处理以下情况：

| 情况 | 预期行为 |
|---|---|
| 302 + Set-Cookie | 保存后继续重定向 |
| 多个 Set-Cookie | 分别处理 |
| 同名不同 Path | 分别保存 |
| Cookie 更新 | 覆盖对应 Cookie |
| Max-Age=0 | 删除 |
| Expires 过期 | 不再发送 |
| Domain=.example.com | 合法子域名可匹配 |
| Host-only Cookie | 仅匹配原始 Host |
| Secure + HTTP | 禁止发送 |
| Secure + HTTPS | 允许按规则发送 |
| HttpOnly | 仅主进程管理 |
| Session Cookie | 仅当前运行会话有效 |
| 应用重启 | 恢复持久 Cookie |
| Cookie 解析失败 | 记录不含敏感值的错误 |
| 磁盘写入失败 | 不影响内存中的 Cookie 管理 |

## 十二、测试和验收标准

实施完成后，必须通过以下测试。

### 基础功能测试

- [ ] SSO 返回 Set-Cookie 后，CookieJar 成功保存。
- [ ] Chromium 不再自动存储被接管的 Cookie。
- [ ] 后续请求能够自动注入 Cookie。
- [ ] iframe 登录正常。
- [ ] 不需要修改现有前端 iframe 代码。

### 多域名测试

- [ ] sso.example.com 返回 Cookie。
- [ ] auth.example.com 正确获取合法 Domain Cookie。
- [ ] account.example.com 正确获取合法 Domain Cookie。
- [ ] Host-only Cookie 不会错误发送到其他子域名。
- [ ] 非白名单域名不能获取 Cookie。

### 重定向测试

- [ ] 第一层 302 可以保存 Cookie。
- [ ] 第二层 302 可以保存 Cookie。
- [ ] 重定向过程中 Cookie 可以更新。
- [ ] 最终登录页面携带正确 Cookie。
- [ ] 多次重定向不会丢失 Cookie。

### 生命周期测试

- [ ] Max-Age 正确处理。
- [ ] Expires 正确处理。
- [ ] Max-Age=0 正确删除。
- [ ] 同名不同 Path 的 Cookie 可以共存。
- [ ] Secure Cookie 不通过 HTTP 发送。
- [ ] Session Cookie 不跨重启恢复。
- [ ] 持久 Cookie 可以加密保存和恢复。

### 安全测试

- [ ] Cookie value 不出现在日志中。
- [ ] Cookie 不暴露给 Renderer。
- [ ] 非白名单网站不能获取 SSO Cookie。
- [ ] 不可信页面不能借用 SSO 登录态。
- [ ] 不关闭 webSecurity。
- [ ] 不允许 Secure Cookie 通过 HTTP 发送。

## 十三、实施任务拆分

请按照以下顺序执行：

**阶段一：项目分析**

1. 阅读当前 Electron 项目结构。
2. 确认 Electron 具体版本及 Chromium 版本。
3. 找到 app:// 协议注册位置。
4. 找到 BrowserWindow 创建位置。
5. 确认当前 Session 和 partition 配置。
6. 确认 SSO 实际域名。
7. 确认项目中是否已有 webRequest 监听器。
8. 检查实际 Set-Cookie 和 302 响应。

**阶段二：实现 CookieManager**

1. 安装 tough-cookie。
2. 实现 CookieJar。
3. 实现 Cookie 保存和查询。
4. 实现 Cookie 更新和删除。
5. 实现 Domain、Path 匹配。
6. 实现过期管理。
7. 实现 safeStorage 加密持久化。

**阶段三：实现 CookieInterceptor**

1. 实现 SSO 域名白名单。
2. 实现响应拦截。
3. 实现 Set-Cookie 解析。
4. 实现 302 处理。
5. 实现请求拦截。
6. 实现 Cookie 注入。
7. 实现非 SSO 域名隔离。
8. 实现来源页面及 WebContents 安全校验。

**阶段四：集成 Electron**

1. 在 app ready 后创建 SSO Session。
2. 加载 CookieManager。
3. 安装 CookieInterceptor。
4. 创建使用相同 Session 的 BrowserWindow。
5. 加载 app:// 页面。
6. 验证 iframe 登录。

**阶段五：测试和交付**

1. 执行全部验收测试。
2. 验证多子域名。
3. 验证多次 302。
4. 验证 Cookie 生命周期。
5. 验证安全隔离。
6. 提供修改文件清单。
7. 提供运行和调试说明。
8. 提供测试结果。

## 十四、交付要求

Coding Agent 最终必须交付：

1. 完整可运行的 CookieManager。
2. 完整可运行的 CookieInterceptor。
3. Cookie 持久化实现。
4. SSO 域名配置。
5. Electron 主进程集成代码。
6. 单元测试。
7. 集成测试。
8. 实际登录验证结果。
9. 变更文件清单。
10. 已知限制和安全风险说明。

不接受仅提供伪代码或演示代码。

不允许在未验证的情况下声称全部功能已经完成。

## 十五、额外实施原则

请优先在现有项目上进行最小侵入式改造。

不要：

- 重构整个 Electron 项目。
- 修改现有 app:// 页面架构。
- 移除现有 iframe。
- 修改 SSO 服务端。
- 全局关闭 Chromium 安全机制。
- 全局接管所有域名的 Cookie。
- 将 Cookie 暴露给前端。
- 为了登录成功而忽略 Secure 属性。

如果实际 SSO 返回 Secure Cookie，而请求只能通过 HTTP 发送，应明确报告该情况，不能通过移除 Secure 属性或降级传输来规避安全要求。

**最终目标：保留现有 Electron app:// + HTTP iframe 架构，通过 Electron 主进程独立管理 SSO Cookie，实现多子域名、多次 302 重定向下的登录态连续性，并确保 Cookie 不泄露到非授权域名。**
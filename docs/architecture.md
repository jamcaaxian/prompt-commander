# 架构

完整的设计和每条决定的来龙去脉在 Claude 文档「Prompt Commander 架构设计 v3」里；这里只记代码里要守的部分。

## 四个服务

```
浏览器 ──► web（Caddy，唯一入口）
             ├─ /            前台单页应用（apps/web）
             ├─ /admin/      管理后台单页应用（apps/admin）
             ├─ /api/*   ──► api（apps/api）  ──► PostgreSQL、Redis
             └─ /play    ──► match（apps/match，WebSocket）──► Redis
                                   │
                                   └──► agent（apps/agent）：大模型、语音识别、用量记账（第 4 步起）
```

| 服务      | 管什么                                                     | 不管什么                                            |
| --------- | ---------------------------------------------------------- | --------------------------------------------------- |
| **web**   | 静态页面；把 `/api`、`/play` 转给后端                      | 任何业务逻辑                                        |
| **api**   | 账号、会话、站点设置、后台、签发进入票据；以后加订阅和支付 | 对局里发生的事                                      |
| **match** | 对局：房间、模拟、同步；凭票据认人                         | 读写账号库（[ADR-0004](adr/0004-match-tickets.md)） |
| **agent** | 把指令变成队员的行动：调大模型、语音识别、按订阅记用量     | 直接连玩家                                          |

为什么分成四个，见 [ADR-0001](adr/0001-typescript-monorepo-four-services.md)。

## 共享包

| 包             | 内容                                                                                                              |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| `@pc/protocol` | 前后端共用的 zod schema：请求、返回、错误码、对局消息；浏览器调接口的唯一入口 `getJson` / `sendJson` / `sendOnly` |
| `@pc/db`       | Drizzle 表结构和迁移（`packages/db/drizzle`）                                                                     |
| `@pc/ui`       | shadcn/ui（base-luma）组件、主题 token、错误文案                                                                  |
| `@pc/tsconfig` | TypeScript 配置                                                                                                   |

以后按路线图加：`sim`（对局模拟，match 和前端回放共用）、`nav`（寻路）、`maps`、`brain`（队员的决策）、`billing`。

## 守住的规矩

- **接口契约只有一份。** 服务端按 `@pc/protocol` 的 schema 输出，前端按同一个 schema 校验返回；对不上时在边界上报错，不带着错数据往下走。
- **服务端只返回错误码**，文案在前端。
- **登录态在 httpOnly Cookie `pc_session` 里**，库里只存令牌的 SHA-256；前端碰不到令牌（[ADR-0003](adr/0003-accounts-and-sessions.md)）。
- **写请求必须同源**：Hono 的 csrf 中间件只放行同源的表单和无正文请求；JSON 请求跨域时浏览器要先预检，我们不开放跨域。
- **密钥加密存库**：后台录入的模型、支付、语音密钥用 `SECRETS_KEY`（AES-256-GCM，`v1:` 前缀）加密。
- **Redis 里只放会过期的东西**（票据、限流计数），丢了不影响数据；要留下来的一律进 PostgreSQL。
- **服务都是无状态进程**，配置只从环境变量读（`apps/api/src/env.ts`），镜像里不带任何机密。

## 部署

一个 Dockerfile 出两个镜像：`server`（api、match、agent 共用，编排里换启动命令）和 `web`（Caddy + 两个单页应用）。
单机部署自带 PostgreSQL、Redis 和每日备份；服务器部署的数据库在外面。见 [DEPLOYMENT.md](DEPLOYMENT.md) 和 [ADR-0002](adr/0002-docker-deployment.md)。

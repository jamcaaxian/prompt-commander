# TypeScript 工作区，拆成四个服务

**状态：** 已采纳，2026-12-08（v3 重写）。

## 背景

v2 是一个 Node 进程加 SQLite，局域网里够用，但离「能商用的产品」差得远：大模型调用、对局模拟、账号和后台挤在一个进程里，一处卡住全部卡住，也没法分开扩容。v3 的核心是指挥 AI 打 5v5 战术对局，对局要实时、稳定；大模型调用慢且贵，要单独限流和记账。

## 决定

- 全栈 TypeScript：pnpm 工作区 + Turborepo，PostgreSQL（Drizzle）+ Redis，Docker 部署。前端 React + shadcn/ui（base-luma），3D 用 Three.js。
- 工具链和规范沿用 POPUP：TypeScript 7、oxlint（类型感知）、Prettier、Vitest + Testcontainers、tsdown 打包服务端，依赖版本集中在 catalog。
- 拆成四个服务：**web**（入口和静态页面）、**api**（账号、后台、以后的订阅和支付）、**match**（对局）、**agent**（大模型、语音、用量）。共享的契约放在 `@pc/protocol`。
- 服务端框架用 Hono（api、agent）和 ws（match）。

## 后果

- 对局服务卡住或重启不影响登录和后台；大模型慢不拖累对局的帧率；以后可以按负载分别加实例。
- 多了服务之间的约定：api 和 match 之间只通过 Redis 里的进入票据（[ADR-0004](0004-match-tickets.md)），match 和 agent 之间的协议在第 4 步定。
- 三个 Node 服务共用一个镜像，编排里换启动命令（[ADR-0002](0002-docker-deployment.md)），部署的复杂度不随服务数量翻倍。

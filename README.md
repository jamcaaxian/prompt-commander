# Prompt Commander

一款「动嘴指挥 AI 队员打团」的 3D 俯视角战术对战网页游戏。你不亲自开枪：下达战术、画出路线、标出敌人，你的 AI 队员自己找掩体、架枪、下包。

> v3 正在开发中（`develop` 分支）。现在能玩的是一局 5v5 爆破：大厅开一局，你指挥一名队员，其余由机器人补位，
> 好友凭房间号加入。指挥栏和 AI 指挥按 [路线图](docs/ROADMAP.md) 接进来。上一个版本（2D 马卡龙小圆球）在 `main` 分支。

## 本机开发

需要 [pnpm](https://pnpm.io/)（版本见 `package.json` 的 `packageManager`；Node 由 pnpm 按 `devEngines` 自动下载）和 Docker。

```bash
pnpm install
pnpm dev:infra                       # 本机的 PostgreSQL（5434）和 Redis（6381）
cp apps/api/.env.example apps/api/.env   # 填 SECRETS_KEY：openssl rand -base64 32
cp apps/match/.env.example apps/match/.env
pnpm db:migrate
pnpm dev                             # 打开 http://localhost:5173（后台在 /admin/）
```

第一次启动 api 时，终端里会打印一条 `/setup?token=…`，在前台地址后面加上它打开，创建第一个管理员。

提交前跑 `pnpm check`：格式、lint、类型、测试（测试用 Testcontainers 自己起数据库）和构建。

## 部署

- **一台电脑（局域网 / 自己的服务器）**：装好 Docker，`deploy/standalone/` 里一条命令起整套服务，数据库每天自动备份。Windows 有安装脚本。
- **服务器**：Dokploy 从 GitHub 检出后构建发布，`develop` → 测试环境，`main` → 正式环境。

详见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 文档

- [架构](docs/architecture.md)：服务怎么分、数据怎么走、为什么这样分
- [术语](CONTEXT.md)、[决策记录](docs/adr/)、[路线图](docs/ROADMAP.md)
- [给 AI 编程助手的说明](AGENTS.md)

## 许可

[MIT](LICENSE)

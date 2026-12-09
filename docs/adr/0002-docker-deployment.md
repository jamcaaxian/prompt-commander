# 用 Docker 部署：一个服务端镜像、一个入口镜像、两种编排

**状态：** 已采纳，2026-12-08。Windows 用 Docker Desktop 的部分被 [ADR-0010](0010-windows-lan-host-wsl-docker.md) 取代（2026-12-09）；GitHub Actions 推 GHCR 镜像的部分被 [ADR-0012](0012-no-github-actions.md) 取代（2026-12-09）。

## 背景

同一套代码要跑在两种地方：服务器（Dokploy 发布到 poppin-volcengine-gz-app-1，前面有共享入口 poppin-edge）和一台局域网里的 Windows 电脑（没有别的基础设施，也没有运维）。

## 决定

- `deploy/Dockerfile` 出两个镜像：
    - `server`：api、match、agent 各带自己的生产依赖，编排里用不同的启动命令。迁移入口也在里面。
    - `web`：Caddy，发前台和后台的静态页面，并把 `/api` 转给 api、`/play`（WebSocket）转给 match。它是整套服务**唯一的入口**，服务器上的共享入口只需要转给它一个容器。
- 基础镜像用 AWS 公共仓库里的 Docker 官方镜像副本并固定 digest（服务器连不上 docker.io）；构建时依赖从 npmmirror 下载，GitHub Actions 上改回官方源。
- 两种编排：
    - **服务器**（`deploy/development`、`deploy/production`）：数据库在外面（`DATABASE_URL` 在主机的机密文件里），Redis 在编排里不落盘，有内存和 CPU 上限。
    - **单机**（`deploy/standalone`）：自带 PostgreSQL（数据卷）、Redis 和每日 `pg_dump` 备份；密码和主密钥在同目录的 `.env`，由安装脚本随机生成。
- 迁移是编排里的一次性服务 `migrate`，api 等它成功退出才启动。
- 打版本标签时 GitHub Actions 把两个镜像推到 GHCR（linux/amd64），单机部署可以直接拉。

## 后果

- 入口只认 `TRUSTED_PROXIES` 里的地址转来的 `X-Forwarded-*`：服务器上信任容器网络，单机上只信本机，局域网里的人伪造不了来源 IP。
- Docker Desktop 转发端口时拿不到真实客户端地址，单机部署的按 IP 限流因此放大（`IP_LIMIT_SCALE`），按邮箱的限流不变。
- Windows 上依赖 Docker Desktop，它要有人登录才会启动；需要开机无人值守时再考虑 WSL 里的 Docker Engine。

# 部署

镜像都从 `deploy/Dockerfile` 构建：`--target server`（api、match、agent）和 `--target web`（入口）。版本号是提交的 12 位短哈希，`/version.json` 和各服务的健康检查都报出来。

## 单机部署（局域网、小范围内测）

一台装了 Docker 的机器跑整套服务：入口、三个 Node 服务、PostgreSQL、Redis，以及每天一次的数据库备份。编排在 `deploy/standalone/docker-compose.yml`。

```bash
cd deploy/standalone
cp .env.example .env          # 填 POSTGRES_PASSWORD 和 SECRETS_KEY（openssl rand -base64 32）
docker compose up -d --build
docker compose logs api       # 第一次启动：找 /setup?token=…，在站点地址后面加上它打开，创建管理员
```

- 浏览器打开 `http://<这台机器的地址>:8787`（端口改 `.env` 的 `PORT`）。
- **`.env` 要备份好**：`SECRETS_KEY` 丢了，后台录入过的密钥都要重新录。
- 备份在 `deploy/standalone/backups/`，保留最近 14 份。恢复（会覆盖现有数据）：
  先 `docker compose stop api match`，再
  `gunzip -c backups/<文件>.sql.gz | docker compose exec -T postgres psql -U prompt_commander prompt_commander`，
  然后 `docker compose start api match`。
- Docker Desktop 转发端口时看不到真实的客户端地址，局域网里所有人都是同一个 IP，所以单机部署把按 IP 的限流放大了 50 倍（`IP_LIMIT_SCALE`）；按邮箱的登录限流不变。
- 不想在本机构建时，在 `.env` 里填 `SERVER_IMAGE` / `WEB_IMAGE`，用打版本标签时推到 GHCR 的镜像（只有 linux/amd64）。

### Windows

先装好 [Docker Desktop](https://www.docker.com/products/docker-desktop/) 并启动它，然后在管理员 PowerShell 里：

```powershell
git clone https://github.com/jamcaaxian/prompt-commander.git C:\prompt-commander
powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\install.ps1 -Branch develop
```

脚本会检查 Docker、生成 `.env`、构建并启动、在防火墙里对局域网放行端口，最后打印管理员设置链接。

v2（Node 版）也用 8787 端口。用默认端口安装会停掉并移除 v2；想让两个版本并存，就换个目录和端口装 v3，v2 照常跑：

```powershell
git clone https://github.com/jamcaaxian/prompt-commander.git C:\prompt-commander-v3
powershell -ExecutionPolicy Bypass -File C:\prompt-commander-v3\deploy\windows\install.ps1 -Dir C:\prompt-commander-v3 -Branch develop -Port 8790
```

之后（并存时都加上 `-Dir C:\prompt-commander-v3`）：

- 更新：`deploy\windows\update.ps1`（拉最新代码、只重建变了的容器，数据不动）
- 重启：`deploy\windows\restart.ps1`；看状态：`deploy\windows\status.ps1`

Docker Desktop 需要有人登录 Windows 才会启动；在它的设置里勾上「登录时启动」。

## 服务器部署（Dokploy）

Dokploy（控制面在 poppin-volcengine-my-ops-1）从 GitHub 检出后，在 poppin-volcengine-gz-app-1 上构建并发布：

| 分支      | 环境 | 编排                                    | 机密                                               |
| --------- | ---- | --------------------------------------- | -------------------------------------------------- |
| `develop` | 测试 | `deploy/development/docker-compose.yml` | `/etc/poppin/env/prompt-commander-development.env` |
| `main`    | 正式 | `deploy/production/docker-compose.yml`  | `/etc/poppin/env/prompt-commander-production.env`  |

- 机密文件里放 `DATABASE_URL` 和 `SECRETS_KEY`；Dokploy 写进 `.env` 的只有非机密的 `APP_NAME`、`SERVER_IMAGE`、`WEB_IMAGE`。
- 数据库不在编排里，用外部的 PostgreSQL（有自己的备份）；Redis 在编排里，不落盘。
- 请求经共享入口 poppin-edge（poppin-infra）进来，只转给 `web` 一个容器（网络 `prompt-commander-<环境>-edge`），HTTPS 在入口那里。
- 迁移（`migrate`）跑完 api 才启动。没有自动回滚：出问题就 revert 提交再发布。

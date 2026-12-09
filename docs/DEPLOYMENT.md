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
- Docker 转发端口时（docker-proxy、Docker Desktop）看不到真实的客户端地址，局域网里所有人都是同一个 IP，所以单机部署把按 IP 的限流放大了 50 倍（`IP_LIMIT_SCALE`）；按邮箱的登录限流不变。
- 不想在本机构建时，在 `.env` 里填 `SERVER_IMAGE` / `WEB_IMAGE`，用打版本标签时推到 GHCR 的镜像（只有 linux/amd64）。

### Windows 局域网主机（正式服和测试服）

局域网的正式服和测试服跑在同一台 Windows 电脑上（[ADR-0010](adr/0010-windows-lan-host-wsl-docker.md)）：
WSL2 里一个 Ubuntu 发行版 `prompt-commander`，里面是 Docker 引擎（不用 Docker Desktop），开机自己起来，不需要有人登录。

| 环境             | 分支      | 端口 | 检出（WSL 里）               | 编排项目                |
| ---------------- | --------- | ---- | ---------------------------- | ----------------------- |
| `prod`（正式服） | `main`    | 8787 | `/srv/prompt-commander/prod` | `prompt-commander-prod` |
| `test`（测试服） | `develop` | 8790 | `/srv/prompt-commander/test` | `prompt-commander-test` |

两套环境的数据卷、镜像名、`.env` 和备份都分开。

**第一次准备主机**（管理员 PowerShell）：

1. 装 WSL：`wsl --install --no-distribution`；GitHub 慢就从 [WSL 的发布页](https://github.com/microsoft/WSL/releases)下 MSI 装。
   开启「虚拟机平台」后要重启一次。
2. 下载 Ubuntu 24.04 的 WSL 镜像 `ubuntu-24.04.x-wsl-amd64.wsl`（releases.ubuntu.com/noble，或镜像站的
   `ubuntu-releases/noble/`），用同目录的 `SHA256SUMS` 核对。
3. 在任意一份仓库检出里运行：

    ```powershell
    powershell -ExecutionPolicy Bypass -File deploy\windows\setup-host.ps1 -Image C:\wsl-setup\ubuntu-24.04.5-wsl-amd64.wsl
    ```

    它会导入发行版、装 Docker 引擎（系统包和 Docker 走清华镜像）、把 WSL 换成镜像网络（局域网直接访问 WSL 里发布的端口）、
    在 Windows 防火墙和 Hyper-V 防火墙里放行 8787 和 8790、注册开机任务 `PromptCommanderWSL`。可以重复运行。

4. 让 OpenSSH 服务开机自动启动（`Set-Service sshd -StartupType Automatic`），远程维护靠它。

**装一套环境**（第一次还没有检出，用 Windows 上那份检出里的脚本）：

```powershell
wsl -d prompt-commander -- bash /mnt/c/<检出目录>/deploy/wsl/env.sh install test
```

脚本检出分支、生成 `.env`（数据库密码和主密钥，只生成一次）、构建并启动，最后打印运行的版本；还没有管理员时打印一次性的设置链接。

**之后**（`test` 换成 `prod` 就是正式服）：

```powershell
wsl -d prompt-commander -- bash /srv/prompt-commander/test/deploy/wsl/env.sh update test    # 拉最新提交，只重建变了的容器
wsl -d prompt-commander -- bash /srv/prompt-commander/test/deploy/wsl/env.sh status test
wsl -d prompt-commander -- bash /srv/prompt-commander/test/deploy/wsl/env.sh restart test
wsl -d prompt-commander -- bash /srv/prompt-commander/test/deploy/wsl/env.sh logs test api
```

- **`.env` 要备份好**：在各自检出的 `deploy/standalone/.env`；`SECRETS_KEY` 丢了，后台录入过的密钥都要重新录。
- v2（Node 版，开机任务 `PromptCommander`）也占 8787。正式服换成 v3 之前，先停掉并删除这个任务。

## 支付和发信

- 支付宝、Paddle、SMTP 都在后台录入（「付款方式」「站点设置」里的发信设置），api 要能连出去：
  `openapi.alipay.com`（沙箱 `openapi-sandbox.dl.alipaydev.com`）、`api.paddle.com`（沙箱 `sandbox-api.paddle.com`）和 SMTP 服务器。
- 后台显示的两个通知地址（支付宝异步通知、Paddle Webhook）按打开后台的地址推出来，要在公网能访问才收得到。
  局域网部署收不到也没关系：api 每 15 秒向支付宝查待付款的单、每 30 秒从 Paddle 拉事件，付款弹窗开着时还会更快地查。
- 到期提醒邮件里的链接用管理员保存发信设置时所在的网站地址；换了域名，重新保存一次发信设置。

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

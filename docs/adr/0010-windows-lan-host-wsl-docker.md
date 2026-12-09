# Windows 局域网主机：WSL2 里的 Docker 引擎，正式服和测试服并存

**状态：** 已采纳，2026-12-09。取代 [ADR-0002](0002-docker-deployment.md) 里 Windows 用 Docker Desktop 的部分，其余不变。

## 背景

所有者决定（2026-12-09）：不在开发用的 Mac 上部署试玩；局域网的「正式服」和「测试服」都跑在那台 Windows 电脑上，
那台电脑随便用。

ADR-0002 原定 Windows 上装 Docker Desktop。它有三个问题：

- 要有人登录 Windows 才会启动。那台电脑没有自动登录，重启后服务就停了。
- 第一次启动要人工接受它的许可协议，不能远程装好。
- 它是给桌面用的，常年开着的服务器用不上它的界面。

另外，那台电脑连不上 Docker Hub、Ubuntu 官方源，GitHub 也很慢；AWS 公共镜像仓库、npm 和清华镜像站能用。

## 决定

- **WSL2 加 Docker 引擎。** 从 Ubuntu 24.04 的 WSL 镜像导入一个专用的发行版 `prompt-commander`。里面开 systemd，
  装 Docker 引擎（docker-ce 和 compose 插件）。系统包和 Docker 都走清华镜像，容器日志设上限。
- **开机自启，不用登录。** 开机任务 `PromptCommanderWSL` 以本机用户的 S4U 身份运行，不存密码。
  它挂一个 `sleep infinity` 进程让发行版一直活着，systemd 随之拉起 Docker，容器按 `restart: unless-stopped` 回来。
- **镜像网络。** `.wslconfig` 设 `networkingMode=mirrored`：WSL 里发布的端口直接出现在 Windows 的局域网地址上，
  不用端口转发。Windows 防火墙和 Hyper-V 防火墙只放行 8787 和 8790。
- **两套环境。** 共用一个 Docker，用的是同一份 `deploy/standalone` 编排：

    | 环境           | 分支    | 端口 | 检出                       | 编排项目              |
    | -------------- | ------- | ---- | -------------------------- | --------------------- |
    | prod（正式服） | main    | 8787 | /srv/prompt-commander/prod | prompt-commander-prod |
    | test（测试服） | develop | 8790 | /srv/prompt-commander/test | prompt-commander-test |

    两套环境的数据卷、`.env`（数据库密码和主密钥各自随机生成）、备份目录和镜像名（`prompt-commander-server:<环境>`）都分开，
    测试服的构建不会顶掉正式服在用的镜像。

- **脚本。**
    - `deploy/windows/setup-host.ps1`：准备主机，只跑一次，可以重复跑。
    - `deploy/wsl/setup.sh`：在发行版里装 Docker。
    - `deploy/wsl/env.sh install|update|status|restart|logs <环境>`：管理一套环境。
    - Docker Desktop 用的四个 PowerShell 脚本删掉。
- `*.sh` 在 `.gitattributes` 里固定为 LF：Git for Windows 默认会把换行改成 CRLF，bash 读不了。

## 后果

- 重启 Windows 后，正式服和测试服自己回来，不需要有人登录，也不需要谁去点 Docker Desktop。
- 远程维护靠 OpenSSH 服务，它也要设成开机自动启动。
- v2 是 Windows 上的 Node 进程，也占 8787。v3 发版到 main 之前，正式服仍是 v2；换成 v3 时先停掉并删除 v2 的开机任务。
- docker-proxy 转发端口时，容器看到的来源地址不是真实客户端，按 IP 的限流照旧放大（`IP_LIMIT_SCALE`）。
- 每次 `update` 都在那台电脑上从源码构建镜像。GHCR 镜像（GitHub Actions 能用以后）可以在 `.env` 里填 `SERVER_IMAGE` / `WEB_IMAGE` 直接拉。

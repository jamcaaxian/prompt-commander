# 不用 GitHub Actions：检查在本地跑，镜像在部署的机器上构建

**状态：** 已采纳，2026-12-09。取代 [ADR-0002](0002-docker-deployment.md) 里「打版本标签时 GitHub Actions 把镜像推到 GHCR」那一条。

## 决定

- 所有者决定仓库不用 GitHub Actions：仓库设置里关掉 Actions，删掉 `.github/workflows`（原来的 `check` 和 `images`）。
- 提交前在本地跑 `pnpm check`（格式、oxlint、类型、测试、构建），这是唯一的门槛。
- 镜像在部署的机器上从源码构建：Windows 局域网主机用 `env.sh update`，服务器由 Dokploy 构建。没有 GHCR 镜像；
  `SERVER_IMAGE` / `WEB_IMAGE` 只在想用别处构建好的镜像时填。

## 为什么

- 所有者不想用 Actions；账号的 Actions 额度当时也用不了，工作流一直没跑起来。
- 本地已经有完整的检查，部署的两处都自己构建，Actions 没有不可替代的作用。

## 后果

- 推送以后没有远端的检查结果，`pnpm check` 没过就不要提交。
- 以后要恢复远端检查或镜像，写新的 ADR。

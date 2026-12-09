# 一个文件构建两个镜像，共用同一次依赖安装和构建：
#   --target server  三个 Node 服务（api、match、agent）都在里面，编排里用不同的启动命令
#   --target web     Caddy：发前台和后台的静态页面，并把 /api、/play 转给后端，是整套服务唯一的入口
#
# 基础镜像取自 AWS 公共仓库里的 Docker 官方镜像副本：服务器连不上 docker.io。
# Node 的版本要和 package.json 的 devEngines.runtime 一致，否则 pnpm 会在构建时另外下载一份 Node。
# 固定 digest：换机器、换时间重建时底包不变；升级时用 docker buildx imagetools inspect 取新 digest 再改这里。
ARG NODE_IMAGE=public.ecr.aws/docker/library/node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c
ARG CADDY_IMAGE=public.ecr.aws/docker/library/caddy:2.11.4-alpine@sha256:6aeddd44c3078b0f9a35206472a11420648a79c184603ef95957d0a20044cb2b

FROM ${NODE_IMAGE} AS build
# 依赖从国内的 npm 镜像下载：服务器直连 registry.npmjs.org 很慢。装的仍是锁文件里的版本，由校验和把关。
# 海外构建（GitHub Actions）传 --build-arg NPM_REGISTRY=https://registry.npmjs.org
ARG NPM_REGISTRY=https://registry.npmmirror.com
# devEngines.runtime 的 Node 按锁文件里 nodejs.org 的地址下载，国内几 KB/s：构建时换成镜像地址，下回来的文件仍由
# 锁文件里的 sha256 校验。海外构建传 --build-arg NODE_MIRROR=https://nodejs.org/download/release/（等于不换）
ARG NODE_MIRROR=https://npmmirror.com/mirrors/node/
ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_NPM_REGISTRY=${NPM_REGISTRY} \
    PNPM_CONFIG_REGISTRY=${NPM_REGISTRY} \
    PNPM_CONFIG_STORE_DIR=/pnpm/store \
    PNPM_CONFIG_NETWORK_CONCURRENCY=8 \
    PNPM_CONFIG_FETCH_TIMEOUT=300000 \
    PNPM_CONFIG_FETCH_RETRIES=5
WORKDIR /repo
RUN corepack enable
# 先只拷清单：依赖没变时，下面安装的这一层直接用缓存
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/match/package.json apps/match/
COPY apps/agent/package.json apps/agent/
COPY apps/web/package.json apps/web/
COPY apps/admin/package.json apps/admin/
COPY packages/brain/package.json packages/brain/
COPY packages/db/package.json packages/db/
COPY packages/maps/package.json packages/maps/
COPY packages/nav/package.json packages/nav/
COPY packages/protocol/package.json packages/protocol/
COPY packages/sim/package.json packages/sim/
COPY packages/tsconfig/package.json packages/tsconfig/
COPY packages/ui/package.json packages/ui/
RUN sed -i "s#https://nodejs.org/download/release/#${NODE_MIRROR}#" pnpm-lock.yaml
RUN --mount=type=cache,id=prompt-commander-pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .
# 拷整个仓库时锁文件又变回原样；同样换一次，后面的 pnpm 命令看到的和安装时一致
RUN sed -i "s#https://nodejs.org/download/release/#${NODE_MIRROR}#" pnpm-lock.yaml
RUN pnpm --filter api --filter match --filter agent --filter web --filter admin build
# 每个服务一个只带生产依赖的运行目录；工作区包（@pc/*）已经打进产物
RUN --mount=type=cache,id=prompt-commander-pnpm-store,target=/pnpm/store \
    for app in api match agent; do pnpm --filter "$app" deploy --prod "/out/$app" || exit 1; done \
    && cp -r packages/db/drizzle /out/api/drizzle \
    # pnpm deploy 写出的 package.json 只有 root 可读，运行时的 node 用户读不到
    && chmod -R a+rX /out
# 版本是提交的 12 位短哈希，各服务的健康检查和页面的 /version.json 都报出来。Dokploy 从 Git 检出后直接构建、
# 不传构建参数，所以从 .dockerignore 放行的 .git 引用里读（deploy/revision.sh）
RUN commit=$(sh deploy/revision.sh) \
    && printf 'APP_VERSION=%.12s\n' "$commit" > /out/version.env \
    && printf '{"version":"%.12s","commit":"%s"}\n' "$commit" "$commit" > /out/version.json

FROM ${NODE_IMAGE} AS server
ENV NODE_ENV=production \
    MIGRATIONS_DIR=/app/api/drizzle
WORKDIR /app
COPY --from=build /out/version.env ./
COPY --from=build /out/api/package.json api/
COPY --from=build /out/api/node_modules api/node_modules
COPY --from=build /out/api/dist api/dist
COPY --from=build /out/api/drizzle api/drizzle
COPY --from=build /out/match/package.json match/
COPY --from=build /out/match/node_modules match/node_modules
COPY --from=build /out/match/dist match/dist
COPY --from=build /out/agent/package.json agent/
COPY --from=build /out/agent/node_modules agent/node_modules
COPY --from=build /out/agent/dist agent/dist
USER node
# 默认跑 api；match、agent、迁移的启动命令写在编排里
CMD ["node", "--env-file=/app/version.env", "/app/api/dist/main.js"]

FROM ${CADDY_IMAGE} AS web
COPY deploy/web.Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv/web
COPY --from=build /repo/apps/admin/dist /srv/admin
# 健康检查读它，也用来确认线上是哪个提交
COPY --from=build /out/version.json /srv/web/version.json
EXPOSE 3000

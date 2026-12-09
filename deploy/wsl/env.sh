#!/usr/bin/env bash
# 在 Windows 局域网主机的 WSL 里管理一套环境（ADR-0010）。两套环境各有自己的检出、数据卷、镜像和端口：
#   prod  正式服：跟 main，端口 8787，检出在 /srv/prompt-commander/prod
#   test  测试服：跟 develop，端口 8790，检出在 /srv/prompt-commander/test
# 在 Windows 上：
#   wsl -d prompt-commander -- bash /srv/prompt-commander/test/deploy/wsl/env.sh update test
# 第一次装某套环境时还没有检出，用任意一份检出里的这个脚本（例如 /mnt/c/... 下的）跑 install。
# 动作：
#   install  检出分支、生成 .env（只生成一次）、构建并启动，最后打印状态
#   update   拉最新提交、只重建和重启变了的容器（数据库和数据不动）
#   status   容器健康、运行的版本；还没有管理员时打印一次性的设置链接
#   restart  重启全部容器
#   logs     最近的日志，可以跟服务名（api、match、agent、web……）
set -euo pipefail

repo=${PC_REPO:-https://github.com/jamcaaxian/prompt-commander.git}
action=${1:-}
env=${2:-}
case $env in
    prod) branch=main port=8787 ;;
    test) branch=develop port=8790 ;;
    *)
        echo "usage: env.sh install|update|status|restart|logs prod|test [service...]" >&2
        exit 2
        ;;
esac
dir=/srv/prompt-commander/$env
project=prompt-commander-$env

fail() {
    echo "FAILED: $*" >&2
    exit 1
}
compose() { docker compose -p "$project" -f "$dir/deploy/standalone/docker-compose.yml" "$@"; }
# 那台电脑连 GitHub 时好时坏：失败了隔几秒再试，最多 4 次
retry() {
    local n
    for n in 1 2 3 4; do
        "$@" && return 0
        [ $n -lt 4 ] && sleep $((n * 5))
    done
    return 1
}

checkout() {
    if [ -d "$dir/.git" ]; then
        retry git -C "$dir" fetch -q origin "$branch" || fail "git fetch"
        git -C "$dir" checkout -q "$branch" || fail "git checkout $branch"
        git -C "$dir" merge -q --ff-only "origin/$branch" || fail "git merge --ff-only origin/$branch"
    else
        mkdir -p "$(dirname "$dir")"
        retry git clone -q --branch "$branch" "$repo" "$dir" || fail "git clone"
    fi
    echo "Checked out $branch at $(git -C "$dir" rev-parse --short=12 HEAD)"
}

write_env() {
    local file=$dir/deploy/standalone/.env
    if [ -f "$file" ]; then
        echo "Keeping $file"
        return
    fi
    (
        umask 077
        {
            echo "PORT=$port"
            echo "POSTGRES_PASSWORD=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')"
            echo "SECRETS_KEY=$(head -c 32 /dev/urandom | base64)"
            # 两套环境在同一个 Docker 里构建，镜像名要分开，不然测试服的构建会顶掉正式服在用的镜像
            echo "SERVER_IMAGE=prompt-commander-server:$env"
            echo "WEB_IMAGE=prompt-commander-web:$env"
        } > "$file"
    )
    echo "Wrote $file (back it up: SECRETS_KEY encrypts the keys entered in the admin console)"
}

up() {
    compose up -d --build --remove-orphans || fail "docker compose up; see: env.sh logs $env"
    # 每次构建都留下旧的镜像层，不清会越堆越多
    docker image prune -f > /dev/null
}

status() {
    local deadline=$((SECONDS + 120)) health version
    while [ $SECONDS -lt $deadline ]; do
        health=$(docker inspect --format '{{.State.Health.Status}}' "$project-web-1" 2> /dev/null || true)
        [ "$health" = healthy ] && break
        sleep 3
    done
    compose ps --format 'table {{.Service}}\t{{.Status}}'
    version=$(curl -fsS --max-time 5 "http://127.0.0.1:$port/version.json") ||
        fail "nothing answers on port $port; see: env.sh logs $env"
    echo "Running $version on port $port"

    if curl -fsS --max-time 5 "http://127.0.0.1:$port/api/setup" | grep -q '"needed":true'; then
        local path ip
        # api 每次启动都打印一条新链接，最后一条才有效
        path=$(compose logs api 2> /dev/null | grep -oE '/setup\?token=[A-Za-z0-9_-]+' | tail -n 1 || true)
        ip=$(ip -4 route get 1.1.1.1 2> /dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')
        if [ -n "$path" ]; then
            printf '\nNo admin yet. Open this within 24 hours to create the first admin:\n  http://%s:%s%s\n' \
                "${ip:-127.0.0.1}" "$port" "$path"
        fi
    fi
}

case $action in
    install)
        checkout
        write_env
        up
        status
        ;;
    update)
        [ -d "$dir/.git" ] || fail "$env is not installed; run: env.sh install $env"
        checkout
        up
        status
        ;;
    status) status ;;
    restart)
        compose restart || fail "docker compose restart"
        status
        ;;
    logs) compose logs --tail 200 "${@:3}" ;;
    *)
        echo "usage: env.sh install|update|status|restart|logs prod|test [service...]" >&2
        exit 2
        ;;
esac

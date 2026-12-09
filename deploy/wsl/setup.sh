#!/usr/bin/env bash
# 第一次准备 Windows 局域网主机时，在 WSL 发行版里装 Docker 引擎（ADR-0010）。可以重复跑。
# 由 deploy/windows/setup-host.ps1 调用。系统包和 Docker 都走清华镜像：那台电脑连不上 Docker 官方源，
# Ubuntu 官方源也拒绝它。
set -euo pipefail

mirror=${APT_MIRROR:-https://mirrors.tuna.tsinghua.edu.cn}
export DEBIAN_FRONTEND=noninteractive
# shellcheck source=/dev/null
. /etc/os-release

if [ -f /etc/apt/sources.list.d/ubuntu.sources ]; then
    sed -i -E "s#https?://(archive|security)\.ubuntu\.com/ubuntu/?#$mirror/ubuntu/#g" /etc/apt/sources.list.d/ubuntu.sources
fi
apt-get update -qq
apt-get install -y -qq ca-certificates curl git > /dev/null

install -m 0755 -d /etc/apt/keyrings
curl -fsSL "$mirror/docker-ce/linux/ubuntu/gpg" -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] $mirror/docker-ce/linux/ubuntu $VERSION_CODENAME stable" \
    > /etc/apt/sources.list.d/docker.list
apt-get update -qq
apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin > /dev/null

# 容器日志不封顶，常年开着的主机迟早被写满
mkdir -p /etc/docker
cat > /etc/docker/daemon.json << 'JSON'
{ "log-driver": "json-file", "log-opts": { "max-size": "20m", "max-file": "3" } }
JSON

# systemd 拉起 dockerd；进来默认是 root；不带 Windows 的 PATH（又慢又会混进 Windows 上的命令）
cat > /etc/wsl.conf << 'CONF'
[boot]
systemd=true

[user]
default=root

[interop]
appendWindowsPath=false
CONF
systemctl enable docker.service containerd.service > /dev/null 2>&1 || true

echo "Installed $(docker --version); restart the distro (wsl --terminate) so systemd starts it"

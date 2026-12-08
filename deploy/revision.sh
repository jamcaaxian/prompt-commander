#!/bin/sh
# 打印构建上下文里检出的提交（40 位），读不到时打印 unknown。在仓库根目录执行。
# 镜像里没有 git：从 .dockerignore 放行的 .git 引用直接读，不需要对象库。
head=$(cat .git/HEAD 2> /dev/null) || {
    echo unknown
    exit 0
}
case $head in
    "ref: "*)
        ref=${head#ref: }
        commit=$(cat ".git/$ref" 2> /dev/null || sed -n "s| $ref\$||p" .git/packed-refs 2> /dev/null)
        echo "${commit:-unknown}"
        ;;
    *) echo "$head" ;;
esac

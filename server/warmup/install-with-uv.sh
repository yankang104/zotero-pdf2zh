#!/bin/bash
set -e

# 非 Windows 平台从 YK 源码构建 BabelDOC，需要 Rust/Cargo、C/C++ 编译器及 CMake。
resolver="$(cd "$(dirname "$0")/.." && pwd)/utils/engine_sources.py"
index=(--index-url https://pypi.tuna.tsinghua.edu.cn/simple)
warmup=false
upgrade=false
for option in "$@"; do
    case "$option" in
        --no-mirror) index=() ;;
        --warmup) warmup=true ;;
        --upgrade) upgrade=true ;;
        *) echo "未知参数 $option" >&2; exit 1 ;;
    esac
done

command -v uv >/dev/null || { echo "请先安装 uv 并加入 PATH。" >&2; exit 1; }
requirements=$(mktemp)
trap 'rm -f "$requirements"' EXIT

create_env() {
    local env_name=$1 engine=$2 attempt
    local python=("$env_name/bin/python")
    local install=(uv pip install --python "$env_name/bin/python")
    echo "正在创建 $env_name 并安装依赖…"
    uv venv "$env_name" --python=3.12
    "${python[@]}" "$resolver" --manager uv --engine "$engine" > "$requirements"
    for attempt in 1 2 3; do
        if "${install[@]}" "${index[@]}" -r "$requirements"; then
            break
        fi
        if [ "$attempt" = 3 ]; then
            echo "$env_name 安装失败。" >&2
            exit 1
        fi
        echo "安装失败，3 秒后重试…"
        sleep 3
    done

    if [ "$engine" = pdf2zh_next ]; then
        if [ "$upgrade" = true ]; then
            "${python[@]}" "$resolver" --manager uv --engines-only > "$requirements"
            "${install[@]}" "${index[@]}" --upgrade -r "$requirements"
        fi
        if [ "$warmup" = true ]; then
            "$env_name/bin/babeldoc" --warmup
        fi
    fi
}

create_env zotero-pdf2zh-venv pdf2zh
create_env zotero-pdf2zh-next-venv pdf2zh_next
echo "uv 环境创建并安装完成！"

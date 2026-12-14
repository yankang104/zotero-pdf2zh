#!/bin/sh
# Run from the extracted Server folder, also when launched by Finder or a desktop.
start_server() {
    cd -P -- "$(dirname -- "$0")" || return 1
    if [ ! -f server.py ] || [ ! -f requirements.txt ]; then
        printf '%s\n' '请先完整解压 server.zip，启动文件应与 server.py、requirements.txt 位于同一个文件夹。' >&2
        return 1
    fi

    # GUI sessions may omit the paths used by uv or Homebrew.
    PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"
    export PATH
    if ! command -v uv >/dev/null 2>&1; then
        printf '%s\n' '未找到 uv。请先手动安装 Python 3.12 和 uv，并重新打开终端后再启动。' >&2
        printf '%s\n' '安装说明：https://docs.astral.sh/uv/getting-started/installation/' >&2
        return 1
    fi

    printf '%s\n' '正在准备 Python 3.12 和 Server 依赖。翻译时请保持此终端打开。'
    # Prepare separately: a Server error must never trigger another launch.
    UV_HTTP_TIMEOUT=${UV_HTTP_TIMEOUT:-30}
    UV_HTTP_RETRIES=${UV_HTTP_RETRIES:-1}
    export UV_HTTP_TIMEOUT UV_HTTP_RETRIES
    prepare() {
        uv run --no-python-downloads --no-project --python 3.12 --with-requirements requirements.txt python -c 'pass'
    }
    if ! prepare; then
        ready=false
        for source in https://pypi.tuna.tsinghua.edu.cn/simple https://mirrors.ustc.edu.cn/pypi/simple https://pypi.org/simple; do
            printf '%s\n' "环境准备失败，自动尝试依赖源：$source"
            UV_DEFAULT_INDEX=$source
            export UV_DEFAULT_INDEX
            if prepare; then ready=true; break; fi
        done
        if [ "$ready" != true ]; then
            printf '%s\n' '自动换源后仍无法准备环境。请查看上方错误：Python 下载、代理或目录权限问题不能通过更换 PyPI 源解决。' >&2
            return 1
        fi
    fi
    uv run --offline --no-python-downloads --no-project --python 3.12 --with-requirements requirements.txt server.py --reuse-running --update-mode=notify "$@"
}

start_server "$@"
result=$?
if [ -t 0 ]; then
    printf '%s' '按回车关闭此窗口……'
    read -r answer
fi
exit "$result"

# syntax=docker/dockerfile:1
FROM rust:1-slim-bookworm AS rust
FROM python:3.12-slim-bookworm AS source
WORKDIR /app
ENV ZOTERO_PDF2ZH_CONTAINER=1

# 两种部署均从同一份 Server 配置解析 YK 引擎版本和下载地址。
ARG SERVER_URL=""
ARG GITHUB_PROXY_PREFIX=""
COPY server/ /app/server/
RUN set -eu; \
    if [ -n "$SERVER_URL" ]; then \
        python -c "import sys, urllib.request; urllib.request.urlretrieve(sys.argv[1], '/tmp/server.zip')" "${GITHUB_PROXY_PREFIX}${SERVER_URL}"; \
        rm -rf /app/server; \
        python -m zipfile -e /tmp/server.zip /app; \
        rm -f /tmp/server.zip; \
    fi; \
    test -f /app/server/server.py

# Linux 从 YK 标签源码编译 BabelDOC。编译器只用于构建阶段。
FROM source AS build
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup
ENV CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup PATH="/usr/local/cargo/bin:$PATH"
RUN apt-get update && \
    apt-get install -y --no-install-recommends build-essential cmake pkg-config && \
    python /app/server/utils/engine_sources.py > /tmp/engines.txt && \
    python -m pip install --no-cache-dir --prefix=/opt/yk \
        -r /app/server/requirements.txt -r /tmp/engines.txt

FROM source AS engine
RUN apt-get update && \
    apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libxext6 libsm6 libxrender1 libgomp1 libfreetype6 && \
    rm -rf /var/lib/apt/lists/*
COPY --from=build /opt/yk/ /usr/local/
RUN python -m pip check && babeldoc --warmup

FROM engine AS server
# 为配置文件和翻译结果声明挂载点
VOLUME ["/app/config", "/app/server/translated"]

# 暴露新版 server.py 的默认端口
EXPOSE 8890

# 定义容器启动命令，并明确禁用 server.py 内部的 venv 管理。
# Docker 环境默认不做交互式更新检查，避免容器启动时等待用户输入。
CMD ["sh", "-c", "update_option=--check_update=False; if grep -q -- --update-mode /app/server/server.py; then update_option=--update-mode=notify; fi; exec python /app/server/server.py --enable_venv=False \"$update_option\" --host=0.0.0.0 --port=\"${PORT:-8890}\""]

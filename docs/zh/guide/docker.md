# Docker 本地构建

YK v4.2.5 只发布 Docker 构建材料，不提供预构建镜像。若要直接在本机运行 Server，请改用[安装指南](./installation.md)。

1. 确认 `docker version` 和 `docker compose version` 可以正常运行。
2. 从[同一份 YK 正式发布](https://github.com/yankang104/zotero-pdf2zh/releases/latest)下载 [docker.zip](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/docker.zip) 和 [Zotero 插件](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/zotero-pdf-2-zh.xpi)。把构建包完整解压到新目录，按包内说明构建并启动。
3. 保持根目录中的 `.dockerignore`、`server/`、`docker/` 和 `docker2/` 在原位。双服务方案需挂载 Docker socket，请先阅读 `docker/README.md`；单容器方案见 `docker2/README.md`。只选一种，进入对应目录运行 `docker compose up -d --build`。
4. 在 Zotero 中安装 XPI，填写映射到宿主机的实际服务地址（随包 Compose 默认使用 `http://127.0.0.1:8890`，桌面启动脚本默认使用 `8891`），点击“检查连接”，用一页无敏感信息的 PDF 试译。

构建时需要联网获取基础镜像、Rust 编译依赖和 Python 包。首次翻译可能继续下载模型和字体；在线翻译会将待译内容发送给所选服务商。

升级前等待任务完成，备份配置和需要保留的输出文件。按新版构建包内说明重新构建；在运行中的容器里执行 `python update_packages.py` 不能替代镜像重建。

感谢 [@Rosetears520](https://github.com/Rosetears520) 和 [@taozhe6](https://github.com/taozhe6) 提供原 Docker 部署方案。

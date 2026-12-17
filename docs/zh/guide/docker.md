# Docker 本地构建

Docker 用户从与 XPI 对应的 YK 源码标签构建镜像。Windows 本机使用请看[安装指南](./installation.md)。

1. 确认 `docker version` 和 `docker compose version` 可以正常运行。
2. 下载 [v4.2.13 源码](https://github.com/yankang104/zotero-pdf2zh/archive/refs/tags/v4.2.13.zip) 和 [配套 XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.13/zotero-pdf-2-zh.xpi)。完整解压源码，进入包含 `server/` 的项目根目录。
3. 保持根目录中的 `.dockerignore`、`server/`、`docker/` 和 `docker2/` 在原位。双服务方案需挂载 Docker socket，请先阅读 `docker/README.md`；单容器方案见 `docker2/README.md`。只选一种，进入对应目录运行 `docker compose up -d --build`。
4. 在 Zotero 中安装 XPI，填写映射到宿主机的实际服务地址（随包 Compose 默认使用 `http://127.0.0.1:8890`，桌面启动脚本默认使用 `8891`），点击“检查连接”，用一页无敏感信息的 PDF 试译。

构建时需要联网获取基础镜像、Rust 编译依赖和 Python 包。首次翻译可能继续下载模型和字体；在线翻译会将待译内容发送给所选服务商。

升级前等待任务完成，备份配置和需要保留的输出文件。按新版源码内的说明重新构建。在运行中的容器里执行 `python update_packages.py` 不能替代镜像重建。

感谢 [@Rosetears520](https://github.com/Rosetears520) 和 [@taozhe6](https://github.com/taozhe6) 提供原 Docker 部署方案。

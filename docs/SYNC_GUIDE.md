# YK 发布文档维护

文档源文件由 [yankang104/zotero-pdf2zh](https://github.com/yankang104/zotero-pdf2zh) 维护。提交到本仓库即可，不要将 YK 文档同步到上游作者的 Pages 仓库。

发布时请同步核对：

1. `README.md`、`i18n/README.*.md`、`docs/zh/` 和 `docs/en/` 中的版本、启动文件及平台要求。YK v4.2.5 的 Windows x64 CPython 3.12 wheel 随包提供；其他平台需要 Rust 编译 BabelDOC。第三方依赖、模型、字体和在线翻译服务仍需联网。
2. [最新正式发布](https://github.com/yankang104/zotero-pdf2zh/releases/latest)中的 [zotero-pdf-2-zh.xpi](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/zotero-pdf-2-zh.xpi)、[server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/server.zip) 和 [docker.zip](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/docker.zip)。Docker 附件仅含本地构建材料。
3. `docs/.vitepress/config.mts` 中的仓库和编辑链接。保留原作者、贡献者、赞助记录和 AGPLv3 许可说明。

插件自动更新清单的发布和验证步骤见[开发与发布说明](./fork-development.md)。

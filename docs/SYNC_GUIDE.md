# YK 发布文档维护

文档源文件由 [yankang104/zotero-pdf2zh](https://github.com/yankang104/zotero-pdf2zh) 维护。提交到本仓库即可，不要将 YK 文档同步到上游作者的 Pages 仓库。

发布时请同步核对：

1. 核对 `README.md`、`i18n/README.*.md`、中英文指南及包内 `INSTALL.txt` 的版本和启动步骤。Windows x64 首次启动按清单联网下载 Python、引擎、依赖、字体和模型。其他平台还需 Rust、Cargo 和本地编译工具。
2. 核对[最新正式发布](https://github.com/yankang104/zotero-pdf2zh/releases/latest)只有 `zotero-pdf-2-zh.xpi` 和 `server.zip` 两个上传附件。Docker 指南应指向同一标签的源码。
3. 核对 `docs/.vitepress/config.mts` 中的仓库和编辑链接。中英文「关于」页保留原作者、贡献者、上游赞助记录链接和 AGPLv3 许可说明。README 和指南共用 `docs/public/yk/` 下的展示图。

插件自动更新清单的发布和验证步骤见[开发与发布说明](./fork-development.md)。

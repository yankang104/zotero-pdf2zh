# 使用 Homebrew 准备本地环境

在 macOS 或 Linux 上，Homebrew 用于安装工具。插件和 Server 均从 [YK GitHub Releases](https://github.com/yankang104/zotero-pdf2zh/releases/latest) 下载。

已有 Homebrew 的用户可先安装 uv 和 Rust。BabelDOC 需要 Rust、Cargo 和系统编译工具；macOS 可使用 Xcode Command Line Tools，Linux 请准备对应发行版的编译工具。

```shell
brew install uv rust
uv --version
cargo --version
```

将 [server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/server.zip) 解压到新的可写目录，在含 `server.py` 的目录运行：

```shell
uv run --python 3.12 --with-requirements requirements.txt server.py
```

保留终端窗口，在 Zotero 中安装[配套 XPI](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/zotero-pdf-2-zh.xpi)，按[安装指南](./installation.md)核对连接。首次运行需联网获取第三方依赖、模型和字体，使用在线翻译还需连接服务商 API。

感谢 [@NightWatcher314](https://github.com/NightWatcher314) 提供原 Homebrew 部署方案。

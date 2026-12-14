# Zotero PDF2zh (YK) 4.2.5

Zotero で原文 PDF を右クリックすると、対訳版または翻訳版が同じ文献の添付ファイルに追加されます。

[简体中文](../README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)

## Windows x64 へのインストール

[Zotero XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.5/zotero-pdf-2-zh.xpi) · [Server ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.5/server.zip) · [v4.2.5](https://github.com/yankang104/zotero-pdf2zh/releases/tag/v4.2.5)

1. [Zotero](https://www.zotero.org/download/) と [uv](https://docs.astral.sh/uv/getting-started/installation/) をインストールし、新しい PowerShell で `uv python install 3.12` を実行します。
2. ZIP を書き込み可能な新しいフォルダーに展開し、`server/Start-Server-Windows.cmd` を起動します。翻訳中はウィンドウを閉じないでください。初回はネット接続が必要です。
3. Zotero のプラグイン管理画面で歯車から「ファイルからインストール」を選び、XPI を開きます。YK 4.2.4 からは自動更新を復旧するため、一度手動でインストールしてください。
4. PDF2zh の設定に `http://127.0.0.1:8891` を入力して接続を確認し、1 ページの PDF を右クリックして対訳を試します。オンラインサービスには本文が送信され、料金が発生する場合があります。

![YK の画面ファイルにサンプルデータを使った設定プレビューです。](../docs/public/yk/settings.png)

*YK の画面ファイルにサンプルデータを使った設定プレビューです。*

[Windows / macOS / Linux](../docs/en/guide/installation.md) · [API & Server](../docs/en/guide/configuration.md) · [GitHub Issues](https://github.com/yankang104/zotero-pdf2zh/issues)

[YK · yankang104](https://github.com/yankang104/zotero-pdf2zh) · [Upstream · guaguastandup](https://github.com/guaguastandup/zotero-pdf2zh) · [AGPLv3](../LICENSE)

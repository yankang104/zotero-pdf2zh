# Zotero PDF2zh (YK) 4.2.19

Zotero で原文 PDF を右クリックすると、対訳版または翻訳版が同じ文献の添付ファイルに追加されます。

[简体中文](../README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)

## Windows x64 へのインストール

[Zotero XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.19/zotero-pdf-2-zh.xpi) · [Server ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.19/server.zip) · [v4.2.19](https://github.com/yankang104/zotero-pdf2zh/releases/tag/v4.2.19)

1. [Zotero](https://www.zotero.org/download/) の「ツール → プラグイン」で歯車をクリックし、「ファイルからインストール」で `zotero-pdf-2-zh.xpi` を選びます。XPI は展開しません。
2. `server.zip` を書き込み可能な新しいフォルダーにすべて展開します。**`server/Start-Server-Windows.cmd`** をダブルクリックし、「翻译环境已就绪」（準備完了）と表示されるまで待ちます。翻訳中はウィンドウを開いたままにします。
3. 原文の PDF 添付ファイルを右クリックし、YK メニューで対訳 PDF の作成を選びます。訳文は同じ文献に追加されます。

初回はインターネットに接続してください。Python、依存パッケージ、エンジン、フォント、レイアウトモデルは自動でダウンロードされ、次回から再利用されます。オンライン翻訳では本文がサービス提供者に送信され、料金が発生する場合があります。YK 4.2.4～4.2.6 からの更新時は、今回の XPI を一度手動でインストールし、旧サーバーのフォルダーを保管してください。

![YK の画面ファイルにサンプルデータを使った設定プレビューです。](../docs/public/yk/settings.png)

*YK の画面ファイルにサンプルデータを使った設定プレビューです。*

[Windows / macOS / Linux](../docs/en/guide/installation.md) · [API & Server](../docs/en/guide/configuration.md) · [GitHub Issues](https://github.com/yankang104/zotero-pdf2zh/issues)

[YK · yankang104](https://github.com/yankang104/zotero-pdf2zh) · [Upstream · guaguastandup](https://github.com/guaguastandup/zotero-pdf2zh) · [AGPLv3](../LICENSE)

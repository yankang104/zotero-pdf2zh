# Zotero PDF2zh (YK) 4.2.5

Dans Zotero, faites un clic droit sur le PDF original pour ajouter une version bilingue ou traduite à la même référence.

[简体中文](../README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)

## Installation sur Windows x64

[Zotero XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.5/zotero-pdf-2-zh.xpi) · [Server ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.5/server.zip) · [v4.2.5](https://github.com/yankang104/zotero-pdf2zh/releases/tag/v4.2.5)

1. Installez [Zotero](https://www.zotero.org/download/) et [uv](https://docs.astral.sh/uv/getting-started/installation/). Dans une nouvelle fenêtre PowerShell, lancez `uv python install 3.12`.
2. Décompressez le ZIP dans un nouveau dossier accessible en écriture. Lancez `server/Start-Server-Windows.cmd` et laissez la fenêtre ouverte. Le premier démarrage exige une connexion Internet.
3. Dans le gestionnaire d’extensions de Zotero, ouvrez le menu de la roue dentée et installez le fichier XPI. Depuis YK 4.2.4, une installation manuelle est nécessaire pour rétablir les mises à jour.
4. Dans les réglages PDF2zh, saisissez `http://127.0.0.1:8891`, vérifiez la connexion puis testez la traduction bilingue sur un PDF d’une page. Les services en ligne reçoivent le texte et peuvent facturer les requêtes.

![Aperçu des réglages généré avec les fichiers de l’interface YK et des données fictives.](../docs/public/yk/settings.png)

*Aperçu des réglages généré avec les fichiers de l’interface YK et des données fictives.*

[Windows / macOS / Linux](../docs/en/guide/installation.md) · [API & Server](../docs/en/guide/configuration.md) · [GitHub Issues](https://github.com/yankang104/zotero-pdf2zh/issues)

[YK · yankang104](https://github.com/yankang104/zotero-pdf2zh) · [Upstream · guaguastandup](https://github.com/guaguastandup/zotero-pdf2zh) · [AGPLv3](../LICENSE)

# Zotero PDF2zh (YK) 4.2.20

Dans Zotero, faites un clic droit sur le PDF original pour ajouter une version bilingue ou traduite à la même référence.

[简体中文](../README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)

## Installation sur Windows x64

[Zotero XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.20/zotero-pdf-2-zh.xpi) · [Server ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.20/server.zip) · [v4.2.20](https://github.com/yankang104/zotero-pdf2zh/releases/tag/v4.2.20)

1. Dans [Zotero](https://www.zotero.org/download/), ouvrez **Outils → Extensions**. Cliquez sur la roue dentée et installez `zotero-pdf-2-zh.xpi` depuis le fichier, sans le décompresser.
2. Extrayez tout le contenu de `server.zip` dans un nouveau dossier accessible en écriture. Double-cliquez sur **`server/Start-Server-Windows.cmd`** et attendez le message **翻译环境已就绪** (prêt). Gardez la fenêtre ouverte pendant la traduction.
3. Faites un clic droit sur le PDF original et choisissez la traduction bilingue dans le menu YK. Le nouveau PDF apparaît sous la même référence.

Au premier lancement, une connexion Internet permet de télécharger automatiquement Python, les dépendances, les moteurs, les polices et les modèles de mise en page. Ils seront ensuite réutilisés. Les services en ligne reçoivent le texte et peuvent facturer les requêtes. Depuis YK 4.2.4, 4.2.5 ou 4.2.6, installez ce XPI manuellement une fois et conservez l’ancien dossier du serveur.

![Aperçu des réglages généré avec les fichiers de l’interface YK et des données fictives.](../docs/public/yk/settings.png)

*Aperçu des réglages généré avec les fichiers de l’interface YK et des données fictives.*

[Windows / macOS / Linux](../docs/en/guide/installation.md) · [API & Server](../docs/en/guide/configuration.md) · [GitHub Issues](https://github.com/yankang104/zotero-pdf2zh/issues)

[YK · yankang104](https://github.com/yankang104/zotero-pdf2zh) · [Upstream · guaguastandup](https://github.com/guaguastandup/zotero-pdf2zh) · [AGPLv3](../LICENSE)

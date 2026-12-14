# Zotero PDF2zh (YK) 4.2.5

Fai clic destro sul PDF originale in Zotero per aggiungere una copia bilingue o tradotta alla stessa voce bibliografica.

[简体中文](../README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)

## Installazione su Windows x64

[Zotero XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.5/zotero-pdf-2-zh.xpi) · [Server ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.5/server.zip) · [v4.2.5](https://github.com/yankang104/zotero-pdf2zh/releases/tag/v4.2.5)

1. Installa [Zotero](https://www.zotero.org/download/) e [uv](https://docs.astral.sh/uv/getting-started/installation/). Esegui `uv python install 3.12` in una nuova finestra di PowerShell.
2. Estrai tutto lo ZIP in una nuova cartella con permessi di scrittura. Avvia `server/Start-Server-Windows.cmd` e lascia aperta la finestra. Il primo avvio richiede una connessione a Internet.
3. Dal menu a ingranaggio del gestore dei componenti aggiuntivi di Zotero, installa il file XPI. Se usi YK 4.2.4, installalo manualmente una volta per ripristinare gli aggiornamenti automatici.
4. Nelle impostazioni PDF2zh inserisci `http://127.0.0.1:8891`, verifica la connessione e prova la traduzione bilingue su un PDF di una pagina. I servizi online ricevono il testo e possono addebitare costi.

![Anteprima generata dai file dell’interfaccia YK con dati di esempio.](../docs/public/yk/settings.png)

*Anteprima generata dai file dell’interfaccia YK con dati di esempio.*

[Windows / macOS / Linux](../docs/en/guide/installation.md) · [API & Server](../docs/en/guide/configuration.md) · [GitHub Issues](https://github.com/yankang104/zotero-pdf2zh/issues)

[YK · yankang104](https://github.com/yankang104/zotero-pdf2zh) · [Upstream · guaguastandup](https://github.com/guaguastandup/zotero-pdf2zh) · [AGPLv3](../LICENSE)

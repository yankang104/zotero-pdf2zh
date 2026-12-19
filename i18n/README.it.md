# Zotero PDF2zh (YK) 4.2.17

Fai clic destro sul PDF originale in Zotero per aggiungere una copia bilingue o tradotta alla stessa voce bibliografica.

[简体中文](../README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)

## Installazione su Windows x64

[Zotero XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.17/zotero-pdf-2-zh.xpi) · [Server ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.17/server.zip) · [v4.2.17](https://github.com/yankang104/zotero-pdf2zh/releases/tag/v4.2.17)

1. In [Zotero](https://www.zotero.org/download/) apri **Strumenti → Plugin**. Dal menu a ingranaggio scegli l’installazione da file e seleziona `zotero-pdf-2-zh.xpi` senza decomprimerlo.
2. Estrai tutto il contenuto di `server.zip` in una nuova cartella con permessi di scrittura. Fai doppio clic su **`server/Start-Server-Windows.cmd`** e attendi il messaggio **翻译环境已就绪** (pronto). Lascia aperta la finestra durante la traduzione.
3. Fai clic con il tasto destro sul PDF originale e scegli la traduzione bilingue nel menu YK. Il nuovo PDF viene allegato alla stessa voce.

Al primo avvio, connettiti a Internet per scaricare automaticamente Python, dipendenze, motori, font e modelli di impaginazione. Gli avvii successivi riutilizzano i file scaricati. I servizi online ricevono il testo e possono addebitare costi. Se usi YK 4.2.4, 4.2.5 o 4.2.6, installa manualmente questo XPI una volta e conserva la vecchia cartella del server.

![Anteprima generata dai file dell’interfaccia YK con dati di esempio.](../docs/public/yk/settings.png)

*Anteprima generata dai file dell’interfaccia YK con dati di esempio.*

[Windows / macOS / Linux](../docs/en/guide/installation.md) · [API & Server](../docs/en/guide/configuration.md) · [GitHub Issues](https://github.com/yankang104/zotero-pdf2zh/issues)

[YK · yankang104](https://github.com/yankang104/zotero-pdf2zh) · [Upstream · guaguastandup](https://github.com/guaguastandup/zotero-pdf2zh) · [AGPLv3](../LICENSE)

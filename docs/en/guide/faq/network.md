# Network and download issues

## Cannot connect to the Server

Keep the launch window open and visit the address it prints. The default is `http://127.0.0.1:8891`. When another version is running there, the new Server can select another port. Append `/health` in a browser to check `edition`, `version` and `nextPreparation`. Enter the actual address without `/health` in Zotero and click **Check Connection**. For Docker use the mapped host port.

## A download failed

Start with the first failed file or URL. The launcher needs access to Python packages, GitHub release assets and separate font and model hosts. Check network access, proxy settings, available space and write permissions. Restart the launcher from the same folder after restoring connectivity. If the ZIP itself is incomplete, download [server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/server.zip) again and extract it into a fresh folder.

## Translation is waiting

Next jobs wait for shared setup while `nextPreparation` is `preparing`. Once it is `ready`, check the task monitor and the first provider error. For HTTP 429, follow the provider’s retry guidance and reduce request frequency. Check the active profile, model permissions and quota for other API errors.

[Installation](../installation.md) · [Runtime setup](./virtual-env.md) · [Translation services](./translation-service.md)

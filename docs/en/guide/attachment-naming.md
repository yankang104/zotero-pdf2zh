# Make translated attachments easy to find

In **Settings → PDF2zh → Layout & output**, enable **Rename translated attachment titles** and choose a **Title format**. These settings apply to the titles of new attachments in Zotero. Zotero manages filenames on disk.

## Choose a preset

| What you want | Title format |
| --- | --- |
| A compact label | **Short title - service - type** is the default. If a paper has no short title, you see the service and type. |
| A recognizable title even when Short Title is empty | **Prefer short title - service - type** uses the opening words of the full title when necessary. |
| A few words and a publication year | **Title prefix - year - service - type**. Set the number of **Prefix words**. |
| The entire title | **Full title - service - type**. |

## Build your own title

Choose **Custom template** and enter `{year}-{titlePrefix}[$5]-{service}-{type}` in **Title template**. A bilingual copy of *The color of the ocean* published in 2026 and translated with YK Demo would appear as `2026-The color of the ocean-YK Demo-dual`.

| Field | Value |
| --- | --- |
| `{title}` | Full item title |
| `{titlePrefix}[$5]` | First five words of the full title. Replace `5` with any positive integer. |
| `{shortTitle}` | Short title, empty if absent |
| `{author}` or `{firstCreator}` | Zotero’s creator summary, which can include multiple people or an organization |
| `{year}` | Four-digit year from the item date |
| `{service}` | Translation service name |
| `{type}` | `mono` for monolingual or `dual` for bilingual |

Words are separated by whitespace. A truncated title ends in an ellipsis. Titles without spaces stay whole. Only `{titlePrefix}` accepts a word count. Omitting it uses the saved count, initially 20. Field names are case-sensitive. Missing values leave the separators in place.

If you still see a filename, check Zotero’s option to show attachment filenames in the item list. PDF2zh uses single braces. Zotero has separate [file renaming rules](https://www.zotero.org/support/file_renaming).

[Back to daily use](./translation-options.md)

# Reading, translating a batch and finding results

Expand the paper in Zotero and right-click the original PDF. If you right-click the parent item instead, Zotero picks its preferred attachment. Selecting the PDF yourself helps when a paper also has supplementary files or earlier translations.

## Choose a reading layout

- **Translate to Bilingual PDF** places the original and translation side by side. Next puts the original on the left by default.
- **Translate to Monolingual PDF** creates a translated copy for reading on a smaller screen. Figures, formulas and passages the engine skips can still appear in their original form.

Each action adds one new attachment. To keep both layouts, run the other action from the original. Under **Settings → PDF2zh → Layout & output → Translation Results**, choose which PDFs to open automatically. You can also [customize attachment titles](./attachment-naming.md).

## Translate multiple papers

Select the original PDFs together and choose one action for the batch. With ordinary settings the plugin submits them one at a time. With a [local account pool](./configuration.md#multiple-account-pools-for-a-single-pdf), set **Web Monitor → Tasks → Parallel Jobs** before submitting. For example, choose `2` to work through four papers two at a time. Leave it at `1` for a single long document.

## Follow or stop a job

Open **Settings → PDF2zh → Connection → Web Monitor**, or visit the address printed by the launcher. The example below shows one active paper and one queued paper. **Upload** changes the alert sound. Start PDF translations from Zotero.

![Example queue in the 4.2.13 monitor with Cancel buttons on individual tasks](../../public/yk/monitor-en.png)

- **Queued or running** — Open the job log for details. To stop a paper, click **Cancel** and wait for confirmation. Requests already sent may incur charges.
- **Partially translated** — Check the reported pages against the original. Review missing passages, numbers and formulas before relying on the result.
- **Done but missing in Zotero** — Wait for import to finish, then look in **History**. Preview or download the finished PDF and attach it to the paper if necessary. Local results also live under `server/translated/`.
- **Connection lost** — Check Tasks and History before resubmitting. A running job may have continued during the outage. Restarting the same Server marks unfinished jobs as interrupted.

## Adjust the layout

In **Layout & output → Fonts and sizes by document section**, choose **Body text** and try `110` to enlarge body text while leaving headings alone. The range is 75% to 150%. Set a section back to `100` to restore the original size ratio. To swap sides, select **Put the translation on the left in bilingual PDFs**.

![Next layout settings, including section, size and font controls](../../public/yk/layout-en.png)

If the last two pages of a 12-page paper contain only references, enter `2` in **Requests → Skip final pages**. To omit those pages from the result as well, select **Keep Only Actually Translated Pages** under **Layout & output**. Reset the skipped page count to `0` before translating a complete paper.

## Translate again

Run the action again on the original to apply layout changes. Next can reuse page layouts for the same PDF in the same library. Translation caching is separate, and new model requests may still cost money. Enable **Skip translation cache** only when you want fresh translation requests.

[Models and glossaries](./configuration.md) · [Missing attachments and scans](./faq/plugin-features.md)

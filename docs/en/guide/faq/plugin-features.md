# Finding your PDF and fixing layout problems

## No menu or missing source file

Confirm the YK plugin is enabled under **Tools → Plugins**. Open the original PDF in Zotero and let it download. For a linked attachment, restore its path first. Then right-click that PDF in the item list.

## The job finished but the attachment is missing

Wait for Zotero to finish importing. In **Settings → PDF2zh → Connection → Web Monitor → History**, look for a preview or download. Check `server/translated/` if necessary. Open the result and drag it onto the original item. For a group library, check whether you can add files.

After a disconnect, first check whether the task is still running. When the same Server restarts, it marks unfinished jobs as interrupted. Check for an existing file before resubmitting to avoid duplicate charges.

## Scans, tables and formulas

If no text can be selected, use a trusted OCR tool to create a searchable PDF before translating. The OCR workaround in Next helps with existing text layers. For untranslated table cells, try **Translate table text**. For radicals or short fractions, try **Math compatibility**. Compare the resulting numbers, units and formulas with the source.

## Known issues

| Symptom | What to do |
| --- | --- |
| Bing or Google ignores a setting | Next may ignore a single-worker limit or the option to keep only translated pages with these providers. Adjust Max QPS for rate control and try a short document first. |
| A managed environment becomes unavailable during concurrent jobs | If the engines use different environment managers, let the other job finish, then retry the failed job on its own. |
| The API profile preview shows a blank value | Open the profile to check the stored value. The preview can display `false` or `0` as blank. |

[Reading and layout options](../translation-options.md) · [Troubleshooting](./index.md)

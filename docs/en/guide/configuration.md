# Choose a model, add a glossary or share work across accounts

Open **Settings → PDF2zh → Translation** in Zotero. For a first try, keep **SiliconFlow Free**, leave **Local API pool IDs** empty and [translate a short PDF](./installation.md). You can try this service without your own key. Check that the provider may receive the document. Availability and quotas vary.

## Use your own API

Get the model ID, API endpoint and key from your provider. A chat website address will not work as an API endpoint.

1. Expand **Advanced → LLM API configuration** and click **Add**. Double-click an existing profile to edit it.
2. Choose a service. For an unlisted provider, select **Custom API (enter a service name)**, give it a recognizable name and choose the protocol your provider supports.
3. Enter the model ID, Base URL and API key. **Fetch Model List** can help you find the ID. Leave extra parameters empty for the first test.
4. Click **Test model**. This sends a short request that may cost money. Select **Activate after saving**, then **Save**. Only one profile per service can be active.
5. Return to **Translation → Translation Service** and make sure your service is selected. Clear any pool IDs to use this profile. Translate a short paper and check the model shown in Web Monitor.

![A 4.2.13 profile for the example service YK Demo, with a local model and no key](../../public/yk/model-en.png)

Use your own provider details in place of the example. **Connection → Server address** points to the YK Server started by the launcher, usually `http://127.0.0.1:8891`. The model editor’s **Base URL** points to the model provider.

### Change the protocol of an existing profile

Double-click **OpenAI**, **OpenAI-Liked** or a custom profile. Under **API protocol**, select **OpenAI Chat Completions** or **OpenAI Responses**. Existing Chat profiles keep their current behavior. Check the model, Base URL and reasoning effort, then click **Test model** and **Save**. The service list shows the protocol alongside the original name. Custom profiles also support **Anthropic Messages**.

For an older local Server that only supports Chat, Zotero can forward Responses requests for a single provider. Keep Zotero and its local HTTP service running during translation. The Server receives a temporary token that expires with the job. Remote servers, multi-provider failover and RPM limits require support from the Server.

| Protocol | What to enter in Base URL |
| --- | --- |
| OpenAI Chat Completions | Use the API root, including any required version path such as `https://api.example.com/v1`. Remove a trailing `/chat/completions`. |
| OpenAI Responses | Next accepts the API root or the full `/responses` endpoint. |
| Anthropic Messages | Next accepts the API root or the full `/messages` endpoint. |

For the built-in DeepSeek service, select a model available to your account. Thinking is off for new profiles. Enabling it can increase time and cost. If a model appears in the list but calls fail, check [permissions and quota](./faq/translation-service.md).

## Switch providers when a request fails

Leave **Local API pool IDs** empty. Activate a profile for each provider, choose the primary **Translation Service** and enable **Automatically switch providers on failure** in Advanced. Check the proposed order before confirming. The selected provider goes first. Use **Pin** to move a backup up the list.

The Server receives the candidate credentials. If a request fails, another provider may receive the failed batch and the remaining text. Each new paper starts with the primary provider. Use only trusted services authorized to process the paper. Each can incur charges.

## Custom glossary

In **Advanced → Glossaries**, click **Download template**. Keep the column headers and enter one term per line. This example translates two English terms into Simplified Chinese.

```csv
source,target
domain adaptation,领域自适应
attention mechanism,注意力机制
```

Save the file as UTF-8 CSV, up to 1 MiB. An optional `tgt_lng` column can restrict a term to a language such as `zh-CN`. Click **Choose Glossary CSV…** to import the terms. They are sent with the job and take priority over the Server’s glossary setting.

![Glossary import, template download and automatic extraction options in 4.2.13](../../public/yk/glossary-en.png)

- **After editing the file**, import it again. Zotero stores the imported copy in preferences. Moving the original file is fine. Click **Remove** to stop using it.
- **To use only your own terms**, select **Disable auto extract glossary**. **Save automatically extracted glossary** separately controls whether extracted terms are saved. Check important terms in the translated PDF.
- For table cells or formulas, try the experimental **Translate table text** or **Math compatibility** options above the glossary. [Check scans, numbers and formulas](./faq/plugin-features.md) against the original.

## Multiple account pools for a single PDF

If two authorized accounts can call the same model, they can each translate batches of one paper. Follow the [local pool setup](https://github.com/yankang104/zotero-pdf2zh/blob/main/server/doc/account-pools.md#english-quick-start) to grant library access and set quotas. Every selected account may receive text and incur charges. Pool IDs override ordinary services and automatic switching. Clear them to return to your usual provider.

| Goal | Setting |
| --- | --- |
| Limit requests per second | **Requests → Max QPS** defaults to `10`. Use the provider’s rate limit. |
| Limit concurrent requests within a paper | **Requests → Max workers** defaults to `0`, which lets Next decide based on QPS. For two accounts that can each handle one request and share a limit of two, try `2`. |
| Share one paper | Allow body splitting on the Server and in the plugin. Keep **Web Monitor → Tasks → Parallel Jobs** at `1`. |
| Process four papers two at a time | Set **Parallel Jobs** to `2` before submitting the four PDFs with pools enabled. This setting accepts `1` to `8`. Ordinary plugin submissions run one at a time. |

A request waits up to 60 seconds for an available account. A shorter read timeout reduces the wait. If the queue times out, try later or translate fewer papers at once. A whole paper can take longer.

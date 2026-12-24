# Models, keys and usage limits

**Check Connection** in the Connection section checks your link to the YK Server. If this fails, verify the [address and port](./network.md). If it succeeds, open **Advanced → LLM API configuration**, double-click your profile and use **Test model** to send a short, potentially billable request.

## Can I try a translation without a key?

Choose **PDF2zh 2.x** and **SiliconFlow Free**, then leave **Local API pool IDs** empty. Try a short document you can share. The service can be unavailable or rate-limited. You can [connect your own provider](../configuration.md) at any time.

## Which setting should I check?

| Symptom | What to do |
| --- | --- |
| It still uses the previous model | Activate the profile, select the matching Translation Service and clear any pool IDs. Changes apply to new submissions. |
| Provider returns HTTP 400 | Check the provider’s message. If it names an unsupported parameter, model or protocol, check your [API settings](../configuration.md). For a generic rejection, see the retry rules below. |
| A provider returns 401 or 403 | Verify the key, model permissions and account. A model list can include entries you cannot call. |
| Model or endpoint not found | Check the model ID, API protocol and Base URL. The Chat Completions profile expects the API root. |
| Provider returns 429 | Wait for the specified cooldown. Lower Max QPS and Max workers. Check per-minute token and shared account limits. |
| Service unavailable (HTTP 503) | Check the service status and the availability of upstream accounts. For `queue_timeout`, see the account queue entry below. |
| Gateway timeout (HTTP 504) | Check the gateway and proxy connection. Once connectivity returns, retry with the same PDF, model and settings and keep **Skip translation cache** off. |
| Loading a local pool fails | Use the exact address printed by the launcher. Run both parts of 4.2.20 under the same system user, confirm the Server loaded the pool configuration and load the pools again. |
| Account queue timeout (`queue_timeout`) | Each request waits up to 60 seconds for an account, less if the read timeout is shorter. It stops without an automatic retry. Translate fewer papers at once or try later. A whole paper can take longer. |

After a fatal body translation error, PDF2zh 2.x stops sending queued requests and processes replies already in flight. With caching enabled, validated batches and individual translations can be reused. Changes to the model, glossary or prompt can prevent a cache match.

## When does PDF2zh 2.x retry an HTTP 400 error?

For body text, if an OpenAI-compatible service returns only `The request could not be processed. Please check the request parameters.`, the engine resends the same batch once. It skips this extra resend if the service specifies a retry policy or wait time.

If the service still rejects the batch or reports that the input is too long, the engine sends the independent items separately. An item is usually a paragraph. In a long paragraph, it can be a group of complete sentences. The engine keeps a joined sentence intact even if it spans pages. Extra requests may incur charges.

Rejected items keep their source text while later batches continue. The task fails if nothing was translated. For key, quota or model errors, check the table above.

## Does the model receive equations?

PDF2zh 2.x includes recognized inline values in markers. When text refers to a displayed equation, the model may also receive the expression and variable definitions. Check that you can share this information with the selected provider. Display equations stay in place in the PDF. Scans, unusual glyphs and pages outside the selected range may limit the information available to the model.

If the model copies a complex expression incorrectly, the engine retries the affected item once with a shorter marker and supplies the expression separately for reference. Retries may incur charges. Check variables, conditions and conclusions against the original.

## Why does a translated paragraph still contain source text?

When PDF2zh 2.x detects a sentence that spans pages or columns, it sends the sentence as one item in the same batch as the surrounding text. The engine chooses the break locally to keep formulas and links on the correct page or in the correct column. If a reply omits a formula, damages a style or leaves no safe place for a break, the engine keeps valid translations and retries only the affected items once.

If a retry fails, the affected text stays in the original language. The task counts a paragraph with any unresolved text as one paragraph to review. Check the listed pages against the original PDF.

## How can I limit costs?

To limit costs, check History for existing results before retrying, keep the translation cache enabled and test on a short PDF first. To skip automatic term requests, enable **Disable auto extract glossary**. Saving the extracted file is a separate option. Model tests, retries and backup providers may all incur charges. Check actual usage with your provider.

[Back to troubleshooting](./index.md) · [Report an issue](./asking-questions.md)

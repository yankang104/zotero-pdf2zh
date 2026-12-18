# Models, keys and usage limits

**Check Connection** in the Connection section checks your link to the YK Server. If this fails, verify the [address and port](./network.md). If it succeeds, open **Advanced → LLM API configuration**, double-click your profile and use **Test model** to send a short, potentially billable request.

## Can I try a translation without a key?

Choose **PDF2zh 2.x** and **SiliconFlow Free**, then leave **Local API pool IDs** empty. Try a short document you can share. The service can be unavailable or rate-limited. You can [connect your own provider](../configuration.md) at any time.

## Which setting should I check?

| Symptom | What to do |
| --- | --- |
| It still uses the previous model | Activate the profile, select the matching Translation Service and clear any pool IDs. Changes apply to new submissions. |
| A provider returns 401 or 403 | Verify the key, model permissions and account. A model list can include entries you cannot call. |
| Model or endpoint not found | Check the model ID, API protocol and Base URL. The Chat Completions profile expects the API root. |
| Provider returns 429 | Wait for the specified cooldown. Lower Max QPS and Max workers. Check per-minute token and shared account limits. |
| Service unavailable (HTTP 503) | Check the service status and the availability of upstream accounts. For `queue_timeout`, see the account queue entry below. |
| Gateway timeout (HTTP 504) | Check the gateway and proxy connection. Once connectivity returns, retry with the same PDF, model and settings and keep **Skip translation cache** off. |
| Loading a local pool fails | Use the exact address printed by the launcher. Run both parts of 4.2.14 under the same system user, confirm the Server loaded the pool configuration and load the pools again. |
| Account queue timeout (`queue_timeout`) | Each request waits up to 60 seconds for an account, less if the read timeout is shorter. It stops without an automatic retry. Translate fewer papers at once or try later. A whole paper can take longer. |

After a fatal body translation error, PDF2zh 2.x stops sending queued requests and processes replies already in flight. With caching enabled, validated batches and individual translations can be reused. Changes to the model, glossary or prompt can prevent a cache match.

To limit costs, check History for existing results before retrying, keep the translation cache enabled and test on a short PDF first. To skip automatic term requests, enable **Disable auto extract glossary**. Saving the extracted file is a separate option. Model tests, retries and backup providers may all incur charges. Check actual usage with your provider.

[Back to troubleshooting](./index.md) · [Report an issue](./asking-questions.md)

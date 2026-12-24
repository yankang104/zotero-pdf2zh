startup-begin = Addon is loading
startup-finish = Addon is ready

prefs-title = PDF2zh

prefs-menu-translate-mono = Translate to Monolingual PDF
prefs-menu-translate-dual = Translate to Bilingual PDF
prefs-menu-reader-translate = Translate
prefs-menu-reader-dual = Bilingual PDF
prefs-menu-reader-mono = Translated PDF
prefs-menu-reader-settings = Settings

operation-progress-title = PDF2zh
operation-server-port-synced = Updated the local port from { $address }.
operation-progress-details = Details
operation-progress-close = Close
operation-progress-cancel = Cancel translation
operation-progress-cancelling = Cancelling…
operation-progress-cancel-error = Could not confirm cancellation. Tracking will continue. { $detail }
operation-progress-collapse = Collapse
operation-progress-expand = Expand
operation-progress-queued = Waiting to translate
operation-progress-not-submitted = Connection lost. File not submitted.
operation-progress-skipped = Cancelled
operation-panel-submitting = Submitting…
operation-panel-accepted = Submitted, waiting for translation…
operation-panel-importing = Importing translation…
operation-panel-done = Imported
operation-panel-partial = Partial translation imported. Translated { $translated } of { $total } paragraphs. Check { $unresolved } on source page(s) { $pages }.
operation-progress-processing = Preparing request...
operation-progress-submitting = Submitting “{ $fileName }”...
operation-progress-accepted = Submitted. { $action } “{ $fileName }” now
operation-progress-running = { $action } “{ $fileName }”{ $suffix }
operation-progress-importing = Server finished. Importing the translation of “{ $fileName }”...
operation-progress-file-done = Imported “{ $fileName }”
operation-progress-file-cancelled = Cancelled “{ $fileName }”
operation-progress-file-failed = “{ $fileName }” failed: { $message }
operation-progress-waiting = Waiting to process “{ $fileName }”
operation-progress-reconnecting = Rechecking the Server connection; the task may still be running
operation-progress-summary = Processing { $done }/{ $total } file(s)
operation-action-translate = Translating
operation-batch-progress = { $current }/{ $total }: { $text }
operation-error-translate = Select the original PDF or its parent item.
operation-error-translation-already-running = This PDF is already being translated in this format. Check the active task.

operation-error-no-selection = Select an item or PDF attachment first.
operation-error-wenyi-translate-only = Wenyi only supports PDF translation.
operation-error-wenyi-key-required = Wenyi needs a DeepSeek API key. Add and activate a DeepSeek entry in Translation Service Configuration.
operation-error-unknown = The operation failed without an error message. Check the Server log.
operation-error-single-file = Could not process { $fileName }

    { $message }
operation-batch-started = Started { $count } file(s). Please wait.
operation-batch-completed =
    { $kind ->
        [disconnected] Connection lost. { $succeeded } succeeded, { $partial } partially translated, { $failed } failed, { $cancelled } cancelled, { $notSubmitted } not submitted
        [partial] Succeeded: { $succeeded }, partially translated: { $partial }, failed: { $failed }, cancelled: { $cancelled }
        [cancelled] Finished. Succeeded: { $succeeded }, failed: { $failed }, cancelled: { $cancelled }
        [failed] Failed. { $failed } file(s) failed
        [mixed] Finished. Succeeded: { $succeeded }, failed: { $failed }
       *[success] All done. Succeeded: { $succeeded }
    }
operation-error-no-files = The Server returned no files to import. Check the task record and output folder first.
operation-error-output-mismatch = The Server did not return a single file of the selected type. Check the task record and output folder.
operation-error-completed-no-files = The Server marked the task complete but returned no files. Check the output folder before translating again.
operation-table-native-fallback = This Server does not support the selected enhanced table mode. Standard table translation is used for this task.

operation-error-no-attachment = The selected item has no usable PDF attachment. Add a PDF or select a PDF attachment directly.
operation-error-not-pdf = This attachment format is unsupported. Select the PDF you want to process.
operation-error-source-missing = The source PDF is unavailable on this computer. Open it in Zotero to download it, or relink the local file.
operation-error-source-read = The source PDF could not be read. It was not submitted. Check that Zotero can open it.

    Technical details: { $detail }
operation-error-no-task-id = The Server accepted the request without a task ID. Check the Server task list before submitting again.
operation-error-wait-timeout = Timed out waiting for the result. The task may still be running. Check the Server task list first.
operation-error-task-missing = The Server no longer has this task. Check the output folder before translating the PDF again.
operation-error-task-pending = The task is still running. Check its progress on the Server.
operation-error-flash-server = This Server cannot control thinking for deepseek-flash. No translation was submitted. Use a Server that supports this feature and try again.
operation-error-rpm-server = This Server does not report support for per-provider RPM limits. No translation was submitted. Update the Server and Next engine, or clear RPM in the affected LLM API configurations.
operation-error-result-empty = The Server returned an empty file for { $fileName }. Check the file in the Server output folder first.
operation-error-result-invalid = The Server returned an invalid PDF for { $fileName }. Open the file in the Server output folder to check it.

    Technical details: { $detail }
operation-error-import-no-item = Zotero did not create an attachment.
operation-error-import-file = Zotero could not import { $fileName }. Check that you can edit the library, or add the file manually from the Server output folder.

    Technical details: { $detail }
operation-error-detail-truncated = Select Copy Error for the full error message.

server-error-missing-address-title = Set the PDF2zh Server address
server-error-missing-address-help = In Zotero Settings → PDF2zh, enter the address under “Python Server IP”, for example http://localhost:8890.
server-error-invalid-address-title = Invalid PDF2zh Server address
server-error-invalid-address-help = Enter a Server address starting with http:// or https://, for example http://localhost:8890.
server-error-unreachable-title = Cannot connect to PDF2zh Server
server-error-unreachable-help = For a local Server, check that it is running. For a remote Server, verify the address and network. Then use “Test Connection” in PDF2zh settings.
server-error-timeout-title = PDF2zh Server did not respond in time
server-error-timeout-help = Check that the Server is still running. For a remote Server, also check the network connection.
server-error-unexpected-response-title = No valid response from PDF2zh Server
server-error-unexpected-response-help = Check that “Python Server IP” points to PDF2zh Server. If the address is correct, check that the plugin and Server versions match.
server-error-access-denied-title = The Server denied access
server-error-access-denied-help = Check the permissions on the Server or proxy. For a shared Server, contact its administrator.
server-error-file-too-large-title = The PDF exceeded the upload limit
server-error-file-too-large-help = Use a smaller PDF, or ask the administrator to raise the upload limit on the Server or proxy.
server-error-file-missing-title = The result file is missing from the Server
server-error-file-missing-help = Check whether the file was moved or removed from the Server output folder. If you find it, add it to Zotero manually.
server-error-http-title = Server request failed (HTTP { $status })
server-error-http-help = Check the Server log. For a shared Server, send this message to its administrator.
server-error-phase-check = The file has not been submitted.
server-error-phase-submit = Submission could not be confirmed. Check the Server task list before trying again.
server-error-phase-poll = The task was submitted and may still be running. Check the task list after reconnecting.
server-error-phase-download = The task returned a result. Check the Server output folder before trying to import it again.
server-error-phase-rejected = The Server or proxy rejected the upload.
server-error-details = Technical details: { $detail }

glossary-no-file = No glossary selected
glossary-picker = Choose a custom glossary CSV
glossary-error-format = Select a nonempty glossary CSV.
glossary-error-read = Could not read the glossary. Select a UTF-8 CSV again in the plugin settings.
glossary-error-size = The glossary must be no larger than 1 MiB.
glossary-error-server = This Server cannot use a custom glossary. Connect to one that supports uploads, or clear the selected glossary.
operation-error-wenyi-server = This Server does not support Wenyi. Connect to one that supports Wenyi, or choose a different engine in the plugin settings.
glossary-template-saved = Template saved: {$path} — fill in your terms and upload it in the plugin settings.
glossary-template-failed = Failed to save template: {$error}

custom-service-server-required = This Server cannot use the custom model configuration. Update the Server or choose a built-in provider.
custom-service-protocol-engine-required = This API protocol requires the PDF2zh_next engine.
custom-service-protocol-server-required = Update the Server to use the selected API protocol.
failover-consent = If translation fails, document text may be sent to other active providers. The Server will receive the credentials for all eligible providers. Each provider may charge for requests. Enable automatic switching?
failover-count = Eligible providers ({ $count })
failover-primary = Primary
failover-current = Using { $current } · Round { $round } · Switches { $switches }
failover-summary = Last provider { $current } · Rounds { $round } · Switches { $switches }
failover-waiting = Waiting before the next round
failover-usage = { $service } · Requests { $requests } · Failures { $failures } · Tokens { $tokens }
failover-quota = Quota exceeded
failover-timeout = Request timed out
failover-network = Connection failed
failover-invalid_response = Invalid response
failover-unknown = Request failed
failover-http-401 = HTTP 401 · Authentication failed
failover-http-403 = HTTP 403 · Access denied
failover-http-429 = HTTP 429 · Rate limit reached
failover-http-502 = HTTP 502 · Bad gateway
failover-http-503 = HTTP 503 · Service unavailable
operation-error-failover-exhausted = All providers failed. Check credentials, quotas and connectivity before trying again.
failover-disabled = Inactive
failover-incomplete = Missing model, API key or required endpoint
failover-incompatible = Unsupported by Next automatic switching
failover-no-backup = No backup available. Only the primary provider will be used.
operation-error-failover-primary = Select and activate a compatible primary provider in LLM API configuration or turn off automatic switching. Check the model, API key and endpoint.
operation-error-failover-server = This Server does not support automatic switching for all selected providers and protocols. Update the Server and Next engine, disable unsupported backups or turn off automatic switching.
server-error-pool-local-title = Account pools require a loopback address
server-error-pool-local-help = Use the address shown at startup, such as http://127.0.0.1:8891. Pool mode never switches ports automatically.
server-error-pool-version-title = Account pools require a matching YK Server
server-error-pool-version-help = Use YK 4.2.13 or later and update the plugin and engines together. Pool mode never switches ports automatically.
server-error-pool-authorization-title = Local pool authorization is unavailable
server-error-pool-authorization-help = Run Zotero and the matching Server under the same OS user, enable account pools and check the displayed port. Pool mode never switches ports automatically.
operation-error-pool-library = A selected pool does not allow this library. Check the library ID and pool configuration.
operation-error-pool-server = API pool unavailable. Check the local server pool configuration, paired Next engine and library access. No PDF was submitted.
operation-error-pool-ids = Use comma-separated pool IDs without empty entries or duplicates. Each ID must contain 1–64 letters, digits, underscores or hyphens.
operation-error-pool-split = Multiple pools selected. Enable body splitting below or keep only one pool.
operation-error-pool-model = Select pools that use the same model.
operation-error-pool-missing = A selected pool is missing from this server. Check the IDs in the text field.
operation-error-pool-permission = A selected pool does not allow body splitting. Deselect it or check the server configuration.
operation-error-pool-upgrade = This server supports one pool per PDF. Start the updated development server or select only one pool.
operation-error-pool-catalog = Could not load pools. Check the local server address and pool configuration. Your selection was kept.
operation-pool-selected = Selected pools · { $count }
operation-pool-detail = { $model } · { $count } accounts
operation-pool-fixed = One account per PDF only

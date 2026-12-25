pref-title = Zotero PDF2zh (YK)
pref-help = { $name } Build { $version } { $time }

pref-config          = Zotero PDF2zh Configuration
pref-config-basic    = PDF2zh Translation Config
pref-journal-title = Translation settings
pref-journal-direction = Translation
pref-journal-direction-note = Languages and service
pref-journal-connection = Connection
pref-journal-connection-note = Python server
pref-journal-requests = Requests
pref-journal-requests-note = Concurrency and pages
pref-journal-layout = Layout & output
pref-journal-layout-note = Fonts, attachment titles and opening PDFs
pref-journal-naming = Attachment titles and bilingual order
pref-journal-advanced = Advanced
pref-journal-advanced-note = Glossaries, tables, math, OCR, cache and APIs
pref-journal-api = LLM API configuration
pref-llm-failover = Automatically switch providers on failure
pref-llm-failover-note = Next starts with the selected translation service, then tries other active providers in list order. Use Pin to move a backup up. Each provider may receive document text and charge for requests.
pref-journal-api-note = Double-click to edit or click the status to toggle it. Only one configuration per service can be active.
pref-journal-help = Notes
pref-journal-run = Start the server before translating and keep the terminal open. Update the plugin and server together.
pref-journal-docs = Documentation
pref-journal-free = This plugin is free and open source. The YK edition is maintained by yankang104 and based on Zotero PDF2zh by guaguastandup.
pref-serverip        = Server address
pref-service         = Translation Service
pref-qps             = Max QPS
pref-qps-unit        = req / sec
pref-poolSize        = Max workers
pref-pool-unit       = 0 = QPS
pref-page-unit       = pages
pref-rename          = Rename translated attachment titles
pref-rename-style    = Title format
pref-rename-style-short =
    .label = Short title - service - type
pref-rename-style-short-or-prefix =
    .label = Prefer short title - service - type
pref-rename-style-prefix =
    .label = Title prefix - year - service - type
pref-rename-style-full =
    .label = Full title - service - type
pref-rename-style-custom =
    .label = Custom template
pref-rename-example-shortTitle = Example: LLM Survey-service-type
pref-rename-example-shortTitleOrPrefix = Uses the short title when available; otherwise keeps the word count above. Example: { $prefix }-service-type
pref-rename-example-titlePrefix = Example: { $prefix }-2024-service-type
pref-rename-example-fullTitle = Example: Attention Is All You Need-service-type
pref-rename-example-custom = Example template: { $example }
pref-rename-prefix-length = Prefix words
pref-rename-template = Title template
pref-showProgress    = Show translation progress in the Zotero popup
pref-skipLastPages   = Skip final pages

pref-sourceLang      = Source Language
pref-targetLang      = Target Language

pref-clear =
    .label = Clear

# pdf2x
pref-ocr             = OCR workaround (experimental, will auto enable Skip scanned detection in backend)
pref-autoOcr         = Auto enable OCR workaround (enable automatic OCR workaround for heavily scanned documents)
pref-transFirst      = Put the translation on the left in bilingual PDFs
pref-next-output = Layout
pref-next-content = Tables, formulas and references
pref-next-glossary = Glossaries
pref-next-scans = Scanned pages and OCR
pref-next-advanced = Compatibility and cache
pref-noWatermark = Watermark-free output (earlier Next versions)
pref-fontFamily      = Choose Font
pref-typography = Fonts and sizes by document section
pref-typography-role = Document section
pref-role-title = Paper title
pref-role-heading = Section headings
pref-role-body = Body text
pref-role-caption = Figure and table captions
pref-role-footnote = Footnotes
pref-typography-scale = Size relative to the source (75% to 150%)
pref-typography-family = Section font
pref-typography-latin = Ordinary Latin letters and digits
pref-family-global = Use global font
pref-family-role = Use section font
pref-family-auto = Match source style
pref-family-serif = Serif
pref-family-sans = Sans serif
pref-family-script = Script
pref-pdf2x-config-title = pdf2zh 2.x Configuration
pref-saveGlossary    = Save automatically extracted glossary
pref-disableGlossary = Disable auto extract glossary

pref-glossary-file-choose = Choose Glossary CSV…
pref-glossary-file-template = Download template
pref-glossary-file-clear = Remove
pref-glossary-file-help = Not sure about the format? Click "Download template", fill in your terms, then upload it via "Choose Glossary CSV". The terms are stored in the settings — moving or deleting the file afterwards does not affect translation.
pref-skipClean       = Skip clean(maybe improve compatibility)
pref-disableRichTextTranslate = Disable rich text translation(maybe improve compatibility)
pref-enhanceCompatibility = Enhance compatibility (enables skip clean / disable rich text and may force translation first)
pref-translateTableText = Translate table text(experimental)
pref-prettierTables = Prettier tables
pref-onlyIncludeTranslatedPage = Keep Only Actually Translated Pages (effective with page selection/skipping)

pref-output = Translation Results
pref-output-hint = Choose monolingual or bilingual from the context menu of an item or its original PDF. Each original gets one attachment of the selected type.
pref-mono-open = Automatically open the monolingual PDF
pref-dual-open = Automatically open the bilingual PDF

pref-llmapi-services  = Translation Service Configuration
pref-llmapi-add       = Add
pref-llmapi-remove    = Remove
pref-llmapi-edit      = Edit
pref-llmapi-activate  = Activate
pref-llmapi-deactivate = Deactivate
pref-llmapi-totop     = Pin
pref-check-connection = Check Connection
pref-open-web-dashboard = Web Monitor
pref-ignoreCache      = Skip translation cache (re-requests the service, may cost extra; off by default)

pref-mathCompatibility = Math compatibility (experimental, improves some radicals, variables and fraction rules)


pref-rename-template-fields = { $title } full title · { $prefix } title prefix · { $short } short title · { $author } author · { $year } year · { $service } service · { $type } output type. { $count } takes 5 words.

pref-service-config-hint = Add and activate an API key under Advanced → LLM API configuration. Ignore this reminder if configured on the server.
pref-account-pool = Local API pool IDs
pref-account-pool-load = Load pools
pref-account-split = Allow accounts in the selected pools to translate body batches of one PDF
pref-account-pool-note = Select pools or enter comma-separated IDs. Multiple pools require body splitting, the same model and library access in every pool. Shared accounts count once. Each account may receive text and incur charges. Splitting works with Parallel Jobs set to 1. Leave blank to use the providers below. Pools override failover.

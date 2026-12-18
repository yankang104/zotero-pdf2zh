# Known Server errors and Chinese hints

The Server classifies the engine's diagnostic output before formatting a task
failure. For recognized gateway failures, the task returns a fixed message and
hint. The original engine diagnostics remain in the local log. Plugin fallback
rules mirror the same codes.

- PDF_UNREADABLE_TEXT: no extractable PDF text / unreadable CID data.
- BITSTRING_INCOMPATIBLE: the actual BitStream import failure from issue #366.
  Use the read-only manage_packages.py doctor command; the expected bitstring
  range is >=4.3.0,<5.
- API_RATE_LIMIT: HTTP 429 or rate_limit_exceeded. Check quota and concurrency.
- API_AUTH_FAILED: explicit invalid_api_key / 401 Unauthorized.
- `API_GATEWAY_TIMEOUT` identifies a terminal HTTP 504. Check the gateway's
  upstream connection and any proxy it uses.
- `API_SERVICE_UNAVAILABLE` identifies HTTP 503. The more specific
  `API_QUEUE_TIMEOUT` takes priority when the response contains `queue_timeout`.

Unknown errors remain unknown. Add new rules only with reproducible log
signatures, paired Python / TypeScript tests, and preservation of the raw error.

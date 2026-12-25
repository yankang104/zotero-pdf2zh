import type { LLMApiData } from "./llmApiManager";

type ApiEndpoint = Pick<LLMApiData, "apiUrl" | "apiType" | "service">;

/** Resolve the request URL without changing the user's saved gateway. */
export function resolveApiBaseUrl(
    { apiUrl, apiType, service }: ApiEndpoint,
    purpose: "probe" | "translation",
): string {
    // Keep the saved URL intact. A previous protocol's suffix is not part of
    // the gateway prefix. Never rewrite path-like text inside a query string.
    const preset =
        !apiType && (service === "openai" || service === "openailiked");
    if (
        apiUrl &&
        (preset ||
            apiType === "openai-responses" ||
            apiType === "openai-compatible")
    ) {
        const trimmed = apiUrl.trim();
        const path = trimmed.split(/[?#]/, 1)[0];
        const suffix =
            apiType === "openai-responses"
                ? /\/(?:chat\/completions|messages|models)\/*$/i
                : preset
                  ? /\/(?:chat\/completions|responses|models)\/*$/i
                  : /\/responses\/*$/i;
        const base = path.replace(suffix, "");
        if (base !== path && /^https?:\/\/[^/]+/i.test(base))
            apiUrl = base + trimmed.slice(path.length);
    }
    // The translation engine already defaults Responses and Messages to /v1.
    const needsVersion =
        purpose === "probe"
            ? !!apiType || service === "xinference"
            : apiType === "openai-compatible";
    if (!needsVersion || !apiUrl) return apiUrl;

    // Match only an HTTP(S) authority plus optional slashes, before query/hash.
    return apiUrl
        .trim()
        .replace(/^(https?:\/\/[^/?#]+)\/*(?=[?#]|$)/i, "$1/v1");
}

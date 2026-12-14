import type { LLMApiData } from "./llmApiManager";

type ApiEndpoint = Pick<LLMApiData, "apiUrl" | "apiType" | "service">;

/** Resolve the request URL without changing the user's saved gateway. */
export function resolveApiBaseUrl(
    { apiUrl, apiType, service }: ApiEndpoint,
    purpose: "probe" | "translation",
): string {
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

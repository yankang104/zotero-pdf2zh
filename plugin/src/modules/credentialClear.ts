type ClearRequest = (
    url: string,
    body: { service: string },
) => Promise<{ status: number; data: { status?: string } | null }>;

export async function clearSavedServerCredentials(
    serverUrl: string | undefined,
    services: Iterable<string>,
    post: ClearRequest,
    reportFailure: (failed: string[], total: number) => void,
) {
    const selected = new Set(
        Array.from(services, (s) => s.trim()).filter(Boolean),
    );
    const failed: string[] = [];
    // Each clear edits the same server configuration. Wait for one before starting the next.
    for (const service of selected) {
        if (serverUrl) {
            try {
                const { status, data } = await post(
                    `${serverUrl}/api/llm-api/clear`,
                    { service },
                );
                if (status >= 200 && status < 300 && data?.status === "success")
                    continue;
            } catch {
                // Transport errors can include credentials in the request or response.
            }
        }
        failed.push(service);
    }
    if (failed.length) reportFailure(failed, selected.size);
}

import assert from "node:assert/strict";
import test from "node:test";
import { discoverLocalServerHealth as discover } from "../src/modules/pdf2zhServerErrors.ts";
const get = (ports: number[]) => async (url: string) => {
    if (!ports.includes(Number(new URL(url).port))) throw new Error("offline");
    return {
        status: 200,
        data: {
            status: "ok",
            version: "4.1.9",
            message: "PDF2zh Server is running",
        },
    };
};
test("finds alternate port and preserves healthy configured instance", async () => {
    assert.equal(
        (await discover("http://localhost:8890", get([8892]))).serverUrl,
        "http://localhost:8892",
    );
    assert.equal(
        (await discover("http://localhost:8890", get([8890, 8892]))).autoSynced,
        false,
    );
});
test("multiple instances require explicit choice", async () => {
    await assert.rejects(
        discover("http://localhost:8890", get([8891, 8892])),
        /Multiple PDF2zh/,
    );
});
test("remote, TLS, paths and credentials are not rewritten", async () => {
    for (const url of [
        "https://localhost:8890",
        "http://localhost:8890/proxy",
        "http://user:pass@localhost:8890",
        "http://example.com:8890",
    ]) {
        let calls = 0;
        await assert.rejects(
            discover(url, async () => {
                calls++;
                throw new Error("offline");
            }),
        );
        assert.equal(calls, 1);
    }
});
test("unreadable discovery file falls back to pool", async () => {
    assert.equal(
        (
            await discover("http://localhost:8890", get([8893]), {
                readDiscoveryPort: async () => {
                    throw new Error("denied");
                },
            })
        ).serverUrl,
        "http://localhost:8893",
    );
});
test("a discovery-file port outside the pool must identify itself and retain Server capabilities", async () => {
    const response = await discover(
        "http://127.0.0.1:8890",
        async (url) => {
            const port = new URL(url).port;
            if (port === "8890") throw new Error("offline");
            return {
                status: 200,
                data: {
                    status: "ok",
                    version: "4.2.0",
                    recoverableJobs: true,
                    customServices: true,
                    message:
                        port === "9123"
                            ? "PDF2zh Server is running"
                            : "Other service",
                },
            };
        },
        { readDiscoveryPort: async () => 9123 },
    );
    assert.equal(response.serverUrl, "http://127.0.0.1:9123");
    assert.equal(response.recoverableJobs, true);
    assert.equal(response.capabilities.customServices, true);
});

const pairedGet =
    (pair: number[], edition = "YK") =>
    async (url: string) => {
        const port = Number(new URL(url).port);
        const response = await get([8891, ...pair])(url);
        return {
            ...response,
            data: {
                ...response.data,
                version: port === 8891 ? "4.2.4" : "4.2.7",
                edition,
            },
        };
    };
test("a default address occupied by an older service prefers one matching YK release", async () => {
    const result = await discover("http://127.0.0.1:8891", pairedGet([8890]), {
        preferredVersion: "4.2.7",
    });
    assert.equal(result.serverUrl, "http://127.0.0.1:8890");
    assert.equal(result.autoSynced, true);
});
test("a stale primary is retained when no unique YK match exists", async () => {
    for (const request of [
        pairedGet([8890], "other"),
        pairedGet([8890, 8892]),
        pairedGet([]),
    ]) {
        const result = await discover("http://localhost:8891", request, {
            preferredVersion: "4.2.7",
        });
        assert.equal(result.autoSynced, false);
    }
});
test("a working custom port, remote, TLS or reverse proxy is never redirected", async () => {
    for (const url of [
        "http://127.0.0.1:9123",
        "http://example.org:8891",
        "https://localhost:8891",
        "http://localhost:8891/proxy",
    ]) {
        const result = await discover(url, get([8891, 9123]), {
            preferredVersion: "4.2.7",
            probeGet: () => {
                throw new Error("Unexpected discovery");
            },
        });
        assert.equal(result.serverUrl, url);
        assert.equal(result.autoSynced, false);
    }
});
test("an offline default can resolve a paired service on a discovered port", async () => {
    const result = await discover(
        "http://localhost:8891",
        async () => {
            throw new Error("offline");
        },
        {
            preferredVersion: "4.2.7",
            readDiscoveryPort: async () => 9123,
            probeGet: pairedGet([9123]),
        },
    );
    assert.equal(result.serverUrl, "http://localhost:9123");
});

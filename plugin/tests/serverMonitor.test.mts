import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import vm from "node:vm";

const html = readFileSync(
    new URL("../../server/index.html", import.meta.url),
    "utf8",
);
const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];

function monitor() {
    const requests: string[] = [];
    const timers = new Set<() => void>();
    const elements = new Map();
    const counters = { notifications: 0 };
    let poll: () => void;
    function getElementById(id: string) {
        if (!elements.has(id))
            elements.set(id, {
                id,
                style: {},
                classList: { toggle: () => true },
                addEventListener() {},
                querySelectorAll: () => [],
            });
        return elements.get(id);
    }
    const page = vm.createContext({
        window: { addEventListener() {} },
        document: { getElementById },
        navigator: { language: "en" },
        localStorage: { getItem() {}, setItem() {} },
        Audio: class {
            async play() {
                counters.notifications++;
            }
        },
        setTimeout: (callback: () => void) => {
            const timer = () => callback();
            timers.add(timer);
            return timer;
        },
        clearTimeout: (callback: () => void) => timers.delete(callback),
        setInterval: (callback: () => void) => {
            poll = callback;
        },
        async fetch(url: string) {
            requests.push(url);
            const lines = [`log ${requests.length}`];
            return {
                ok: true,
                json: async () => ({ status: "success", history: [], lines }),
            };
        },
    });
    vm.runInContext(script + '\ncurrentTaskFilter = "all";', page);
    return {
        page,
        requests,
        counters,
        getElementById,
        poll: () => poll(),
        async flush() {
            const scheduled = [...timers];
            timers.clear();
            await Promise.all(scheduled.map((callback) => callback()));
        },
    };
}

test("completed tasks share one history request and retain individual notifications", async () => {
    const { page, requests, counters, flush } = monitor();
    const batch = Array.from({ length: 8 }, (_, taskId) => ({
        taskId: String(taskId),
        active: false,
        status: "success",
    }));
    page.updateTasks(batch);
    page.updateTasks([
        ...batch,
        { taskId: "cancel", active: false, status: "cancelled" },
    ]);
    await flush();
    assert.equal(counters.notifications, 8);
    assert.deepEqual(requests, ["/api/history"]);
    page.updateTasks([
        ...batch,
        { taskId: "next", active: false, status: "success" },
    ]);
    await flush();
    assert.equal(counters.notifications, 9);
    assert.equal(requests.length, 2);
    page.updateTasks([{ taskId: "last", active: false, status: "success" }]);
    await page.syncHistory();
    assert.equal(requests.length, 3);
    await flush();
    assert.equal(requests.length, 3);
});

test("open logs poll once per tick, finish once and expire with their task", async () => {
    const { page, requests, getElementById, poll } = monitor();
    const running = { taskId: "paper", active: true };
    page.updateTasks([running]);
    page.toggleTaskLog({}, "paper");
    await setImmediate();
    page.updateTasks([{ ...running, progress: 25 }]);
    page.updateTasks([{ ...running, progress: 50 }]);
    assert.deepEqual(requests, ["/api/task/paper/log"]);
    poll();
    poll();
    assert.equal(requests.length, 2);
    const finished = { ...running, active: false, status: "success" };
    page.updateTasks([finished]);
    await setImmediate();
    poll();
    await setImmediate();
    page.updateTasks([finished, { taskId: "other", active: true }]);
    poll();
    assert.equal(requests.length, 3);
    assert.equal(getElementById("log-drawer-paper").textContent, "log 3");
    page.updateTasks([]);
    page.updateTasks([running]);
    poll();
    assert.equal(requests.length, 3);
    assert.doesNotMatch(getElementById("tasksContainer").innerHTML, /log 3/);
});

test("a failed final refresh keeps previous lines and reports the failure", async () => {
    const { page, getElementById, poll } = monitor();
    const taskId = "last-log";
    page.updateTasks([{ taskId, active: true }]);
    page.toggleTaskLog({}, taskId);
    await setImmediate();
    let attempts = 0;
    page.fetch = async () => {
        attempts++;
        throw new Error("offline");
    };
    page.updateTasks([{ taskId, active: false, status: "success" }]);
    poll();
    await setImmediate();
    poll();
    assert.equal(attempts, 1);
    const drawer = getElementById("log-drawer-last-log");
    assert.match(drawer.textContent, /log 1/);
    assert.match(drawer.textContent, /Failed to load task logs/);
});

test("history logs do not start polling after live tasks expire", async () => {
    const { page, requests, getElementById, poll } = monitor();
    page.toggleTaskLog({}, "archived", true);
    await setImmediate();
    poll();
    assert.deepEqual(requests, ["/api/task/archived/log"]);
    assert.equal(
        getElementById("hist-log-drawer-archived").textContent,
        "log 1",
    );
});

test("the monitor localizes task status, diagnostics and server settings", async () => {
    const { page, getElementById } = monitor();
    const seen: string[] = [];
    const alerts: string[] = [];
    page.alert = (message: string) => alerts.push(message);
    page.confirm = () => true;
    page.fetch = async (url: string) => {
        seen.push(url);
        return {
            ok: true,
            json: async () => ({
                status: "success",
                overall: "ok",
                config: { enable_venv: false },
                system: { enableVenv: false },
            }),
        };
    };
    const job = { taskId: "a", active: true, message: "正在初始化…" };
    page.updateTasks([job]);
    assert.match(getElementById("tasksContainer").innerHTML, /Initializing/);
    assert.equal(
        page.normalizeTaskState({ state: "cancelled" }).state,
        "cancelled",
    );
    await page.runDoctorCheck();
    assert.match(
        getElementById("doctorContentGrid").innerHTML,
        /Managed virtual environments are disabled/,
    );
    await page.copyTaskReport({}, "a");
    assert.match(alerts.pop()!, /Task diagnostics unavailable/);
    assert.deepEqual(seen, ["/api/doctor?lang=en", "/api/task/a/log?lang=en"]);
    vm.runInContext('currentLang = "zh"', page);
    page.updateTasks([job]);
    assert.match(getElementById("tasksContainer").innerHTML, /正在初始化/);
    await page.runDoctorCheck();
    assert.match(getElementById("doctorContentGrid").innerHTML, /服务器版本/);
    assert.match(
        getElementById("doctorContentGrid").innerHTML,
        /已关闭托管虚拟环境/,
    );
    await page.loadServerConfig();
    assert.match(getElementById("serverConfigDisplay").innerHTML, />否</);
    assert.match(page.buildErrorSummary({ error: "offline" }), /文件/);
    page.fetch = async () => ({ ok: false, json: async () => ({}) });
    await page.cancelTask("a");
    assert.equal(alerts.pop(), "取消任务失败");
    await page.copyTaskReport({}, "a");
    assert.match(alerts.pop()!, /无法获取任务诊断信息/);
});

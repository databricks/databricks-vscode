import { describe, expect, it } from "vitest";
import { GenieSession, ProfileRefused } from "./session";
import type { GenieEvent } from "./protocol";
import { RpcFailure } from "./rpc";
import { fakeServer, NO_REPLY, type Answer, type Json } from "../../test-support/genieServer";

const THREAD = {
    thread: { id: "th-1" },
    model: "genie-code-cli-primary",
    sandbox: { type: "workspaceWrite", networkAccess: false },
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
};

/** Each turn/start answers with the next turn's ID: tu-1, tu-2, ... */
function numberedTurns(): () => Json {
    let turn = 0;
    return () => ({ turn: { id: `tu-${++turn}` } });
}

function session(answers: Record<string, Answer> = {}) {
    const server = fakeServer({
        "initialize": { userAgent: "genie" },
        "thread/start": THREAD,
        "thread/settings/update": {},
        "turn/start": { turn: { id: "tu-1" } },
        "turn/interrupt": {},
        ...answers,
    });
    const genie = new GenieSession({
        processes: server.processes,
        binary: "genie",
        cwd: "/work",
        env: { PATH: "/bin" },
        version: "0.0.1",
    });
    const events: GenieEvent[] = [];
    genie.onEvent((e) => events.push(e));
    return { genie, server, events };
}

describe("GenieSession", () => {
    it("starts app-server once, completes the handshake, and starts a thread with the mode", async () => {
        const { genie, server } = session();
        const first = await genie.startThread("approveForMe");
        await genie.workspaces().catch(() => undefined);
        expect(server.starts()).toBe(1);
        expect(server.written.slice(0, 2).map((m) => m.method)).toEqual([
            "initialize",
            "initialized",
        ]);
        const [start] = server.requestsFor("thread/start");
        expect(start?.params).toMatchObject({
            cwd: "/work",
            ephemeral: false,
            sandbox: "workspace-write",
            approvalsReviewer: "auto_review",
        });
        expect(first).toEqual({
            id: "th-1",
            mode: "approveForMe",
            model: "genie-code-cli-primary",
        });
        expect(genie.currentThreadId).toBe("th-1");
        genie.dispose();
    });

    it("starts a thread with Genie's own default when no mode is given", async () => {
        const { genie, server } = session();
        await genie.startThread();
        expect(server.requestsFor("thread/start")[0]?.params).toEqual({
            cwd: "/work",
            ephemeral: false,
        });
        genie.dispose();
    });

    it("streams a turn's events, and clears the turn when it completes", async () => {
        const { genie, server, events } = session();
        await genie.startThread("default");
        expect(await genie.startTurn("hello")).toBe("tu-1");
        expect(server.requestsFor("turn/start")[0]?.params).toEqual({
            threadId: "th-1",
            input: [{ type: "text", text: "hello" }],
        });
        server.push({
            method: "item/agentMessage/delta",
            params: { threadId: "th-1", itemId: "m", delta: "Hi" },
        });
        server.push({
            method: "item/started",
            params: { threadId: "th-1", turnId: "tu-1", item: { type: "agentMessage", id: "m" } },
        });
        server.push({
            method: "item/started",
            params: {
                threadId: "other",
                turnId: "x",
                item: { type: "agentMessage", id: "elsewhere" },
            },
        });
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
        });
        await new Promise((r) => setImmediate(r));
        expect(events.map((e) => e.kind)).toEqual(["agentDelta", "itemStarted", "turnCompleted"]);
        genie.dispose();
    });

    it("hands an approval to the view and sends its answer back under the request's id", async () => {
        const { genie, server } = session();
        await genie.startThread("default");
        const asked: unknown[] = [];
        genie.onApproval((a) => asked.push(a));
        server.push({
            id: 99,
            method: "item/fileChange/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "f1" },
        });
        expect(asked).toEqual([
            expect.objectContaining({ approvalId: 99, kind: "file", itemId: "f1" }),
        ]);
        expect(genie.pendingApprovals).toHaveLength(1);
        expect(genie.decide(99, "acceptForSession")).toBe(true);
        expect(genie.decide(99, "accept")).toBe(false);
        expect(server.written).toContainEqual({ id: 99, result: { decision: "acceptForSession" } });
        genie.dispose();
    });

    it("answers a request it doesn't know with method-not-found, so it never hangs", async () => {
        const { genie, server } = session();
        await genie.startThread("default");
        server.push({
            id: 5,
            method: "item/tool/requestUserInput",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "q" },
        });
        await new Promise((r) => setImmediate(r));
        expect(server.written).toContainEqual({
            id: 5,
            error: {
                code: -32601,
                message: "Not supported by this client: item/tool/requestUserInput",
            },
        });
        genie.dispose();
    });

    it("cancels the approvals still waiting when the turn is stopped", async () => {
        const { genie, server } = session();
        await genie.startThread("default");
        await genie.startTurn("edit");
        server.push({
            id: 8,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "c" },
        });
        await genie.interrupt();
        expect(server.written).toContainEqual({ id: 8, result: { decision: "cancel" } });
        expect(server.requestsFor("turn/interrupt")[0]?.params).toEqual({
            threadId: "th-1",
            turnId: "tu-1",
        });
        genie.dispose();
    });

    it("drops a turn's approvals when the turn completes, so a late answer is refused and never sent", async () => {
        const { genie, server } = session();
        await genie.startThread("default");
        await genie.startTurn("edit");
        server.push({
            id: 8,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "c" },
        });
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
        });
        expect(genie.pendingApprovals).toEqual([]);
        expect(genie.decide(8, "accept")).toBe(false);
        expect(server.written.filter((m) => m.id === 8)).toEqual([]);
        genie.dispose();
    });

    it("starts again after the process has exited", async () => {
        const { genie, server } = session();
        const exits: unknown[] = [];
        genie.onExit((e) => exits.push(e));
        await genie.startThread("default");
        server.crash();
        await new Promise((r) => setImmediate(r));
        expect(exits).toEqual([{ code: 1, stderr: "" }]);
        await genie.startThread("default");
        expect(server.starts()).toBe(2);
        genie.dispose();
    });

    it("rejects with Genie's own message when a sign-in is refused", async () => {
        const { genie } = session({
            "account/databricks/setup": { fail: [-32000, "unapproved_oauth_app"] },
        });
        const failure = await genie.useProfile("ug-oauth").catch((e: unknown) => e);
        expect(failure).toBeInstanceOf(RpcFailure);
        expect((failure as RpcFailure).message).toBe("unapproved_oauth_app");
        genie.dispose();
    });

    it("rejects with Genie's message when a sign-in is answered with the outcome rejected, and names the profile", async () => {
        const message =
            "Could not configure profile `rejected-x`:\nAI Gateway does not accept this credential (caller_not_accepted: unapproved_oauth_app).\nChoose a profile and retry.";
        const { genie } = session({
            "account/databricks/setup": { outcome: "rejected", message },
        });
        const failure = await genie.useProfile("rejected-x").catch((e: unknown) => e);
        expect(failure).toBeInstanceOf(ProfileRefused);
        expect(failure).toMatchObject({ profile: "rejected-x", message });
        genie.dispose();
    });

    it("resolves when a sign-in is answered with the outcome selected", async () => {
        const { genie } = session({
            "account/databricks/setup": { outcome: "selected", defaultWorkspaceProfile: null },
        });
        await expect(genie.useProfile("dev")).resolves.toBeUndefined();
        genie.dispose();
    });

    it("takes a sign-in with no outcome as selected only when the next read shows its profile", async () => {
        const shown = session({
            "account/databricks/setup": {},
            "databricks/workspace/read": {
                accessProfile: { profile: "dev", host: "https://h" },
                defaultWorkspace: null,
            },
        });
        await expect(shown.genie.useProfile("dev")).resolves.toBeUndefined();
        shown.genie.dispose();
        const missing = session({
            "account/databricks/setup": {},
            "databricks/workspace/read": { accessProfile: null, defaultWorkspace: null },
        });
        const failure = await missing.genie.useProfile("dev").catch((e: unknown) => e);
        expect(failure).toBeInstanceOf(ProfileRefused);
        expect(failure).toMatchObject({ profile: "dev" });
        missing.genie.dispose();
    });

    it("reads the access profile and the default workspace, whether Genie gives objects or names", async () => {
        const object = session({
            "databricks/workspace/read": {
                accessProfile: { profile: "dev", host: "https://h" },
                defaultWorkspace: { profile: "ws", host: "https://w" },
            },
        });
        expect(await object.genie.workspaces()).toEqual({
            access: { profile: "dev", host: "https://h" },
            default: { profile: "ws", host: "https://w" },
        });
        object.genie.dispose();
        const named = session({
            "databricks/workspace/read": { accessProfile: "dev", defaultWorkspace: "ws" },
        });
        expect(await named.genie.workspaces()).toEqual({
            access: { profile: "dev" },
            default: { profile: "ws" },
        });
        named.genie.dispose();
    });

    it("reads nothing for a profile Genie doesn't have, and keeps the other", async () => {
        const { genie } = session({
            "databricks/workspace/read": { accessProfile: null, defaultWorkspace: null },
        });
        expect(await genie.workspaces()).toEqual({ access: {}, default: {} });
        genie.dispose();
        const partly = session({
            "databricks/workspace/read": {
                accessProfile: { profile: "dev", host: "https://h" },
                defaultWorkspace: null,
            },
        });
        expect(await partly.genie.workspaces()).toEqual({
            access: { profile: "dev", host: "https://h" },
            default: {},
        });
        partly.genie.dispose();
    });

    it("sets Genie's default workspace, and rejects with Genie's message when it refuses", async () => {
        const { genie, server } = session({
            "databricks/workspace/select": { writeStatus: "ok", appliedToThread: false },
        });
        await genie.selectDefaultWorkspace("ws");
        expect(server.requestsFor("databricks/workspace/select")).toEqual([
            expect.objectContaining({ params: { profile: "ws" } }),
        ]);
        genie.dispose();
        const refused = session({
            "databricks/workspace/select": {
                fail: [-32600, "Invalid request: missing field `profile`"],
            },
        });
        const failure = await refused.genie.selectDefaultWorkspace("ws").catch((e: unknown) => e);
        expect(failure).toBeInstanceOf(RpcFailure);
        expect((failure as RpcFailure).message).toBe("Invalid request: missing field `profile`");
        refused.genie.dispose();
    });

    it("rejects a default-workspace change Genie doesn't write, with its notice", async () => {
        const { genie } = session({
            "databricks/workspace/select": {
                writeStatus: "failed",
                notice: "The config file is read-only.",
                appliedToThread: false,
            },
        });
        const failure = await genie.selectDefaultWorkspace("ws").catch((e: unknown) => e);
        expect(failure).toBeInstanceOf(ProfileRefused);
        expect(failure).toMatchObject({ profile: "ws", message: "The config file is read-only." });
        genie.dispose();
        const silent = session({
            "databricks/workspace/select": { writeStatus: "failed", appliedToThread: false },
        });
        const unnoticed = await silent.genie.selectDefaultWorkspace("ws").catch((e: unknown) => e);
        expect(unnoticed).toBeInstanceOf(ProfileRefused);
        expect(unnoticed).toMatchObject({ profile: "ws" });
        silent.genie.dispose();
    });

    it("gives up on a default-workspace change Genie doesn't confirm in time", async () => {
        const genie = new GenieSession({
            processes: fakeServer({
                "initialize": {},
                "databricks/workspace/select": NO_REPLY,
            }).processes,
            binary: "genie",
            cwd: "/work",
            env: {},
            version: "0.0.1",
            requestTimeoutMs: 30,
        });
        await expect(genie.selectDefaultWorkspace("ws")).rejects.toThrow(
            "databricks/workspace/select didn't answer within 0 seconds",
        );
        genie.dispose();
    });

    it("lists threads, and reads a resumed thread's turns with their items", async () => {
        const { genie } = session({
            "thread/list": {
                data: [
                    { id: "th-1", preview: "fix calc", updatedAt: 5, cwd: "/work" },
                    { preview: "no id" },
                ],
            },
            "thread/resume": {
                thread: { id: "th-1" },
                model: "m",
                sandbox: "read-only",
                approvalPolicy: "on-request",
                approvalsReviewer: "user",
            },
            "thread/turns/list": {
                data: [
                    {
                        id: "tu-1",
                        status: "completed",
                        items: [{ type: "userMessage", id: "u1", content: [] }, { bad: true }],
                    },
                ],
            },
        });
        expect(await genie.listThreads()).toEqual([
            { id: "th-1", preview: "fix calc", updatedAt: 5, cwd: "/work" },
        ]);
        const resumed = await genie.resumeThread("th-1");
        expect(resumed).toEqual({ id: "th-1", mode: "readOnly", model: "m" });
        const turns = await genie.readTurns("th-1");
        expect(turns).toEqual([
            {
                id: "tu-1",
                status: "completed",
                items: [expect.objectContaining({ type: "userMessage", id: "u1" })],
            },
        ]);
        genie.dispose();
    });

    it("lists the threads of every model provider, in this folder, not only the one Genie loaded when it started", async () => {
        // Genie's `thread/list` returns the threads of the provider the app-server started with, unless it is asked
        // for every provider: a process started before setup would list none of them. The folder is asked for too,
        // because Genie applies the limit after it: a limit across every folder could leave this one's threads out.
        const { genie, server } = session({ "thread/list": { data: [] } });
        await genie.listThreads();
        expect(server.requestsFor("thread/list")[0]?.params).toEqual({
            cwd: "/work",
            limit: 50,
            modelProviders: [],
        });
        genie.dispose();
    });

    it("changes the mode of the current thread only, and sends nothing without one", async () => {
        const { genie, server } = session();
        await genie.setMode("fullAccess");
        expect(server.requestsFor("thread/settings/update")).toEqual([]);
        await genie.startThread("default");
        await genie.setMode("fullAccess");
        expect(server.requestsFor("thread/settings/update")[0]?.params).toMatchObject({
            threadId: "th-1",
            approvalPolicy: "never",
            sandboxPolicy: { type: "dangerFullAccess" },
        });
        genie.dispose();
    });

    it("refuses to start a turn with no thread", async () => {
        const { genie } = session();
        await expect(genie.startTurn("x")).rejects.toThrow("No thread is started");
        genie.dispose();
    });

    it("stops the process that starts after dispose, instead of letting it run on", async () => {
        const { genie, server } = session();
        const started = genie.workspaces().catch((e: unknown) => e);
        genie.dispose();
        await started;
        await new Promise((r) => setImmediate(r));
        expect(server.kills()).toBe(1);
    });

    it("reads a conversation page by page, with its items in full", async () => {
        const { genie, server } = session({
            "thread/turns/list": (params: Json) =>
                params.cursor === undefined
                    ? { data: [{ id: "t1", status: "completed", items: [] }], nextCursor: "page-2" }
                    : { data: [{ id: "t2", status: "completed", items: [] }], nextCursor: null },
        });
        const turns = await genie.readTurns("th-1");
        expect(turns.map((t) => t.id)).toEqual(["t1", "t2"]);
        const calls = server.requestsFor("thread/turns/list");
        expect(calls.map((c) => c.params)).toEqual([
            expect.objectContaining({ threadId: "th-1", itemsView: "full" }),
            expect.objectContaining({ threadId: "th-1", itemsView: "full", cursor: "page-2" }),
        ]);
        genie.dispose();
    });

    it("keeps the last lines Genie printed, for the error that needs them", async () => {
        const { genie, server } = session();
        const exits: { stderr: string }[] = [];
        genie.onExit((e) => exits.push(e));
        await genie.startThread("default");
        for (let i = 0; i < 25; i++) {
            server.stderr(`line ${i}`);
        }
        server.crash();
        await new Promise((r) => setImmediate(r));
        const lines = exits[0]?.stderr.split("\n") ?? [];
        expect(lines).toHaveLength(20);
        expect(lines.at(-1)).toBe("line 24");
        expect(lines[0]).toBe("line 5");
        genie.dispose();
    });

    it("gives up on a mode change Genie doesn't confirm in time", async () => {
        const genie = new GenieSession({
            processes: fakeServer({
                "initialize": {},
                "thread/start": { thread: { id: "th-1" } },
                "thread/settings/update": NO_REPLY,
            }).processes,
            binary: "genie",
            cwd: "/work",
            env: {},
            version: "0.0.1",
            requestTimeoutMs: 30,
        });
        await genie.startThread("default");
        await expect(genie.setMode("fullAccess")).rejects.toThrow(
            "thread/settings/update didn't answer within 0 seconds",
        );
        genie.dispose();
    });

    it("drops the events of another thread, and any once the thread is left, and keeps the current thread's", async () => {
        const { genie, server, events } = session();
        await genie.startThread("default");
        server.push({
            method: "item/agentMessage/delta",
            params: { threadId: "th-2", itemId: "x", delta: "other" },
        });
        server.push({
            method: "turn/completed",
            params: { threadId: "th-2", turn: { id: "tu-9", status: "completed" } },
        });
        server.push({
            method: "item/agentMessage/delta",
            params: { threadId: "th-1", itemId: "m", delta: "mine" },
        });
        genie.leaveThread();
        server.push({
            method: "item/agentMessage/delta",
            params: { threadId: "th-1", itemId: "m", delta: "after leaving" },
        });
        await new Promise((r) => setImmediate(r));
        expect(events).toEqual([expect.objectContaining({ kind: "agentDelta", delta: "mine" })]);
        genie.dispose();
    });

    it("declines an approval for another thread, or once the thread is left", async () => {
        const { genie, server } = session();
        const asked: unknown[] = [];
        genie.onApproval((a) => asked.push(a));
        await genie.startThread("default");
        server.push({
            id: 21,
            method: "item/fileChange/requestApproval",
            params: { threadId: "th-2", turnId: "tu-1", itemId: "f" },
        });
        genie.leaveThread();
        server.push({
            id: 22,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "c" },
        });
        await new Promise((r) => setImmediate(r));
        expect(asked).toEqual([]);
        expect(server.written).toContainEqual({ id: 21, result: { decision: "decline" } });
        expect(server.written).toContainEqual({ id: 22, result: { decision: "decline" } });
        genie.dispose();
    });

    /**
     * Each notification the panel uses, as its params look without a `threadId` (the captures name one on every
     * thread message; the rule for one that names none is the same for each). The turn is `tu-1`.
     */
    const UNNAMED: [method: string, kind: string, params: Json][] = [
        [
            "item/started",
            "itemStarted",
            { turnId: "tu-1", item: { type: "agentMessage", id: "m" } },
        ],
        [
            "item/completed",
            "itemCompleted",
            { turnId: "tu-1", item: { type: "agentMessage", id: "m", text: "done" } },
        ],
        ["item/agentMessage/delta", "agentDelta", { turnId: "tu-1", itemId: "m", delta: "hi" }],
        [
            "item/commandExecution/outputDelta",
            "commandOutput",
            { turnId: "tu-1", itemId: "c", delta: "out\n" },
        ],
        [
            "item/autoApprovalReview/completed",
            "autoReview",
            { reviewId: "r", targetItemId: "c", review: { status: "approved" } },
        ],
        [
            "turn/diff/updated",
            "turnDiff",
            { turnId: "tu-1", diff: "diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b\n" },
        ],
        ["turn/completed", "turnCompleted", { turn: { id: "tu-1", status: "completed" } }],
        ["error", "error", { turnId: "tu-1", error: { message: "boom" }, willRetry: false }],
    ];

    it.each(UNNAMED)(
        "delivers %s that names no thread while a thread is current",
        async (method, kind, params) => {
            const { genie, server, events } = session({ "turn/start": numberedTurns() });
            await genie.startThread("default");
            await genie.startTurn("go");
            server.push({ method, params });
            expect(events.map((e) => e.kind)).toEqual([kind]);
            genie.dispose();
        },
    );

    it.each(UNNAMED)("drops %s that names another thread", async (method, _kind, params) => {
        const { genie, server, events } = session({ "turn/start": numberedTurns() });
        await genie.startThread("default");
        await genie.startTurn("go");
        server.push({ method, params: { ...params, threadId: "th-2" } });
        expect(events).toEqual([]);
        genie.dispose();
    });

    it.each(UNNAMED)(
        "drops %s that names no thread once no thread is current",
        async (method, _kind, params) => {
            const { genie, server, events } = session();
            await genie.startThread("default");
            genie.leaveThread();
            server.push({ method, params });
            expect(events).toEqual([]);
            genie.dispose();
        },
    );

    it.each(["item/fileChange/requestApproval", "item/commandExecution/requestApproval"])(
        "offers %s that names no thread while a thread is current, and answers it once",
        async (method) => {
            const { genie, server } = session();
            const asked: unknown[] = [];
            genie.onApproval((a) => asked.push(a));
            await genie.startThread("default");
            await genie.startTurn("edit");
            server.push({ id: 23, method, params: { turnId: "tu-1", itemId: "c" } });
            expect(asked).toEqual([expect.objectContaining({ approvalId: 23, itemId: "c" })]);
            expect(genie.decide(23, "accept")).toBe(true);
            expect(server.written.filter((m) => m.id === 23)).toEqual([
                { id: 23, result: { decision: "accept" } },
            ]);
            genie.dispose();
        },
    );

    it.each(["item/fileChange/requestApproval", "item/commandExecution/requestApproval"])(
        "declines %s that names no thread once no thread is current",
        async (method) => {
            const { genie, server } = session();
            const asked: unknown[] = [];
            genie.onApproval((a) => asked.push(a));
            await genie.startThread("default");
            genie.leaveThread();
            server.push({ id: 24, method, params: { turnId: "tu-1", itemId: "c" } });
            expect(asked).toEqual([]);
            expect(server.written).toContainEqual({ id: 24, result: { decision: "decline" } });
            genie.dispose();
        },
    );

    it("drops a turn's events once a newer turn is the current one, and stops that one", async () => {
        const { genie, server, events } = session({ "turn/start": numberedTurns() });
        await genie.startThread("default");
        await genie.startTurn("first");
        await genie.startTurn("second");
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "interrupted" } },
        });
        server.push({
            method: "turn/diff/updated",
            params: { threadId: "th-1", turnId: "tu-1", diff: "@@ -1 +1 @@\n-a\n+b\n" },
        });
        server.push({
            method: "item/started",
            params: {
                threadId: "th-1",
                turnId: "tu-1",
                item: { type: "agentMessage", id: "late" },
            },
        });
        await new Promise((r) => setImmediate(r));
        expect(events).toEqual([]);
        await genie.interrupt();
        expect(server.requestsFor("turn/interrupt")).toEqual([
            expect.objectContaining({ params: { threadId: "th-1", turnId: "tu-2" } }),
        ]);
        genie.dispose();
    });

    it("keeps a finished turn's late item out when the same thread is resumed", async () => {
        const { genie, server, events } = session({
            "turn/start": numberedTurns(),
            "thread/resume": { thread: { id: "th-1" } },
        });
        await genie.startThread("default");
        await genie.startTurn("first");
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
        });
        genie.leaveThread();
        await genie.resumeThread("th-1");
        server.push({
            method: "item/started",
            params: {
                threadId: "th-1",
                turnId: "tu-1",
                item: { type: "agentMessage", id: "late" },
            },
        });
        await new Promise((r) => setImmediate(r));
        expect(events.map((e) => e.kind)).toEqual(["turnCompleted"]);
        genie.dispose();
    });

    it("drops a late delta that names a finished turn, even for an item the panel hasn't seen", async () => {
        const { genie, server, events } = session({ "turn/start": numberedTurns() });
        await genie.startThread("default");
        await genie.startTurn("first");
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
        });
        server.push({
            method: "item/agentMessage/delta",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "unseen", delta: "late" },
        });
        await new Promise((r) => setImmediate(r));
        expect(events.map((e) => e.kind)).toEqual(["turnCompleted"]);
        genie.dispose();
    });

    it("drops a late delta or review for an item of a turn that is no longer current", async () => {
        const { genie, server, events } = session({ "turn/start": numberedTurns() });
        await genie.startThread("default");
        await genie.startTurn("first");
        server.push({
            method: "item/started",
            params: { threadId: "th-1", turnId: "tu-1", item: { type: "agentMessage", id: "old" } },
        });
        await genie.startTurn("second");
        server.push({
            method: "item/agentMessage/delta",
            params: { threadId: "th-1", itemId: "old", delta: "late" },
        });
        server.push({
            method: "item/autoApprovalReview/completed",
            params: { threadId: "th-1", reviewId: "r", targetItemId: "old", review: {} },
        });
        await new Promise((r) => setImmediate(r));
        expect(events.map((e) => e.kind)).toEqual(["itemStarted"]);
        genie.dispose();
    });

    it("takes the current turn from its first event when turn/start doesn't answer, so Stop reaches it", async () => {
        const server = fakeServer({
            "initialize": {},
            "thread/start": THREAD,
            "turn/start": NO_REPLY,
            "turn/interrupt": {},
        });
        const genie = new GenieSession({
            processes: server.processes,
            binary: "genie",
            cwd: "/work",
            env: {},
            version: "0.0.1",
            requestTimeoutMs: 30,
        });
        await genie.startThread("default");
        await expect(genie.startTurn("slow")).rejects.toThrow("turn/start didn't answer");
        server.push({
            method: "item/started",
            params: { threadId: "th-1", turnId: "tu-9", item: { type: "agentMessage", id: "m" } },
        });
        await genie.interrupt();
        expect(server.requestsFor("turn/interrupt")).toEqual([
            expect.objectContaining({ params: { threadId: "th-1", turnId: "tu-9" } }),
        ]);
        genie.dispose();
    });

    it("doesn't take a turn that has already completed when its answer comes, so Stop has nothing to reach", async () => {
        const server = fakeServer({
            "initialize": {},
            "thread/start": THREAD,
            "turn/interrupt": {},
            // Genie reports the turn finished before it answers turn/start.
            "turn/start": () => {
                server.push({
                    method: "turn/completed",
                    params: { threadId: "th-1", turn: { id: "tu-9", status: "completed" } },
                });
                return { turn: { id: "tu-9" } };
            },
        });
        const genie = new GenieSession({
            processes: server.processes,
            binary: "genie",
            cwd: "/work",
            env: {},
            version: "0.0.1",
        });
        const events: GenieEvent[] = [];
        genie.onEvent((e) => events.push(e));
        await genie.startThread("default");
        expect(await genie.startTurn("quick")).toBe("tu-9");
        expect(events.map((e) => e.kind)).toEqual(["turnCompleted"]);
        await genie.interrupt();
        expect(server.requestsFor("turn/interrupt")).toEqual([]);
        genie.dispose();
    });

    it("declines an approval for a turn that isn't the current one", async () => {
        const { genie, server } = session({ "turn/start": numberedTurns() });
        await genie.startThread("default");
        await genie.startTurn("first");
        await genie.startTurn("second");
        server.push({
            id: 41,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "c" },
        });
        await new Promise((r) => setImmediate(r));
        expect(server.written).toContainEqual({ id: 41, result: { decision: "decline" } });
        expect(genie.pendingApprovals).toEqual([]);
        genie.dispose();
    });

    it("gives up on a turn Genie doesn't start, and on a thread list it doesn't send", async () => {
        const genie = new GenieSession({
            processes: fakeServer({
                "initialize": {},
                "thread/start": { thread: { id: "th-1" } },
                "turn/start": NO_REPLY,
                "thread/list": NO_REPLY,
            }).processes,
            binary: "genie",
            cwd: "/work",
            env: {},
            version: "0.0.1",
            requestTimeoutMs: 30,
        });
        await genie.startThread("default");
        await expect(genie.startTurn("x")).rejects.toThrow(
            "turn/start didn't answer within 0 seconds",
        );
        await expect(genie.listThreads()).rejects.toThrow(
            "thread/list didn't answer within 0 seconds",
        );
        genie.dispose();
    });
});

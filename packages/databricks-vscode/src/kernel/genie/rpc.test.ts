import { describe, expect, it } from "vitest";
import { JsonRpcPeer, METHOD_NOT_FOUND, RpcFailure } from "./rpc";

function peer(handled: boolean = true) {
    const sent: Record<string, unknown>[] = [];
    const notes: [string, Record<string, unknown>][] = [];
    const requests: [unknown, string][] = [];
    const logged: string[] = [];
    const p = new JsonRpcPeer(
        (line) => sent.push(JSON.parse(line)),
        {
            notification: (method, params) => notes.push([method, params]),
            request: (id, method) => {
                requests.push([id, method]);
                return handled;
            },
        },
        (line) => logged.push(line),
    );
    return { p, sent, notes, requests, logged };
}

describe("JsonRpcPeer", () => {
    it("resolves a request with its reply, matched by id", async () => {
        const { p, sent } = peer();
        const reply = p.request<{ ok: boolean }>("thread/list", { limit: 1 });
        expect(sent).toEqual([{ id: 1, method: "thread/list", params: { limit: 1 } }]);
        p.receive(JSON.stringify({ id: 1, result: { ok: true } }));
        await expect(reply).resolves.toEqual({ ok: true });
    });

    it("rejects with an RpcFailure carrying the server's code and message", async () => {
        const { p } = peer();
        const reply = p.request("account/databricks/setup", { profile: "x" });
        p.receive(
            JSON.stringify({ id: 1, error: { code: -32000, message: "unapproved_oauth_app" } }),
        );
        const failure = await reply.catch((e: unknown) => e);
        expect(failure).toBeInstanceOf(RpcFailure);
        expect(failure).toMatchObject({ code: -32000, message: "unapproved_oauth_app" });
    });

    it("takes notifications, and ignores lines that are not messages", () => {
        const { p, notes, logged } = peer();
        p.receive(JSON.stringify({ method: "turn/completed", params: { threadId: "t" } }));
        p.receive("not json");
        p.receive("42");
        p.receive("");
        expect(notes).toEqual([["turn/completed", { threadId: "t" }]]);
        expect(logged).toHaveLength(1);
    });

    it("hands a server request to its handler, and answers it with method-not-found when unhandled", () => {
        const handled = peer(true);
        handled.p.receive(
            JSON.stringify({ id: 7, method: "item/fileChange/requestApproval", params: {} }),
        );
        expect(handled.requests).toEqual([[7, "item/fileChange/requestApproval"]]);
        expect(handled.sent).toEqual([]);

        const unhandled = peer(false);
        unhandled.p.receive(JSON.stringify({ id: "a", method: "mystery/method", params: {} }));
        expect(unhandled.sent).toEqual([
            {
                id: "a",
                error: {
                    code: METHOD_NOT_FOUND,
                    message: "Not supported by this client: mystery/method",
                },
            },
        ]);
    });

    it("writes responses to the server's requests", () => {
        const { p, sent } = peer();
        p.respond(3, { decision: "accept" });
        expect(sent).toEqual([{ id: 3, result: { decision: "accept" } }]);
    });

    it("fails every waiting request when closed, and any later one", async () => {
        const { p } = peer();
        const waiting = p.request("turn/start", {});
        p.close(new Error("gone"));
        await expect(waiting).rejects.toThrow("gone");
        await expect(p.request("thread/list", {})).rejects.toThrow("gone");
    });

    it("rejects a request whose line can't be sent", async () => {
        const p = new JsonRpcPeer(
            () => {
                throw new Error("EPIPE");
            },
            { notification: () => {}, request: () => false },
        );
        await expect(p.request("initialize", {})).rejects.toThrow("EPIPE");
    });

    it("gives up on a request the server doesn't answer, and ignores a late reply", async () => {
        const { p } = peer();
        const waiting = p.request("initialize", {}, 5);
        await expect(waiting).rejects.toThrow("initialize didn't answer within 0 seconds");
        p.receive(JSON.stringify({ id: 1, result: {} }));
    });
});

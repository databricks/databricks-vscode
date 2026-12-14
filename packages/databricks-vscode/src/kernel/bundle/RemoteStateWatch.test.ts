import { newPatCredentials } from "@databricks/sdk-auth/credentials";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { FakeHttpClient } from "../../test-support/fakeHttp";
import { FakeWorkspaceFiles } from "../../test-support/fakeWorkspaceFiles";
import { fakeLog } from "../../test-support/fakes";
import { ApiClients } from "../connection/ApiClients";
import type { Connection } from "../connection/ConnectionService";
import {
    REMOTE_STATE_INTERVAL_MS,
    RemoteStateWatch,
    remoteStateStamp,
    type RemoteStamp,
    type RemoteStateTarget,
} from "./RemoteStateWatch";

const connection = {} as unknown as Connection;

function target(name: string): RemoteStateTarget {
    return { key: `host\n${name}`, statePath: `/state/${name}`, connection };
}

/**
 * A watch over scripted stamps: each state folder's next answer is its queue's
 * head (the last one repeats), or an error. The clock is faked (`beforeEach`).
 */
function setup() {
    const answers = new Map<string, (RemoteStamp | Error)[]>();
    const listed: string[] = [];
    let current: RemoteStateTarget | undefined = target("a");
    let busy = false;
    const log = fakeLog();
    const refresh = vi.fn(async () => {});
    const watch = new RemoteStateWatch({
        target: () => current,
        busy: () => busy,
        refresh,
        log,
        stamp: async (t) => {
            listed.push(t.statePath);
            const queue = answers.get(t.statePath) ?? [];
            const answer = queue.length > 1 ? queue.shift()! : queue[0];
            if (answer instanceof Error) {
                throw answer;
            }
            return answer ?? "absent";
        },
    });
    return {
        watch,
        refresh,
        log,
        listed,
        /** Scripts the answers for `name`'s state folder. */
        answer: (name: string, ...stamps: (RemoteStamp | Error)[]) =>
            answers.set(`/state/${name}`, stamps),
        select: (t: RemoteStateTarget | undefined) => (current = t),
        setBusy: (value: boolean) => (busy = value),
    };
}

describe("RemoteStateWatch", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        vi.setSystemTime(1_700_000_000_000);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("refreshes when the stamp differs from the one recorded for the target", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 200);
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("does nothing while the stamp matches the recorded one", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 100);
        await s.watch.check();
        expect(s.refresh).not.toHaveBeenCalled();
    });

    it("refreshes once when no stamp is recorded, as after a failed listing", async () => {
        const s = setup();
        s.answer("a", 100);
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("retries a failed refresh on the next check", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 200);
        s.refresh.mockRejectedValueOnce(new Error("CLI failed"));
        await s.watch.check();
        vi.setSystemTime(Date.now() + REMOTE_STATE_INTERVAL_MS);
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(2);
    });

    it("treats a folder that appears or disappears as a change", async () => {
        const s = setup();
        s.watch.record(target("a"), "absent");
        s.answer("a", 300);
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
        s.watch.record(target("a"), 300);
        s.answer("a", "absent");
        vi.setSystemTime(Date.now() + REMOTE_STATE_INTERVAL_MS);
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(2);
    });

    it("runs a check asked for within the interval once, when the interval has passed", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 100, 200);
        await s.watch.check();
        // A deploy elsewhere, then the window regains focus 5 s later.
        vi.setSystemTime(Date.now() + 5_000);
        await s.watch.check();
        expect(s.listed).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(25_000);
        expect(s.listed).toHaveLength(2);
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("schedules one trailing check, however many checks are asked for meanwhile", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 100);
        await s.watch.check();
        await s.watch.check();
        await s.watch.check();
        expect(vi.getTimerCount()).toBe(1);
    });

    it("cancels the trailing check on dispose", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 100);
        await s.watch.check();
        await s.watch.check();
        s.watch.dispose();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("runs no check, and no call, without a target", async () => {
        const s = setup();
        s.answer("a", 100);
        s.select(undefined);
        await s.watch.check();
        expect(s.listed).toEqual([]);
        // Nothing was checked, so a check once there is a target isn't held back.
        s.select(target("a"));
        await s.watch.check();
        expect(s.listed).toHaveLength(1);
    });

    it("refuses a check while a deploy or destroy runs, and checks again once it ends", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 200);
        s.setBusy(true);
        await s.watch.check();
        expect(s.listed).toEqual([]);
        s.setBusy(false);
        await s.watch.busyEnded();
        expect(s.listed).toHaveLength(1);
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("keeps a change a listing saw when a deploy started during it, and checks it once that ends", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 200);
        const pending = s.watch.check();
        s.setBusy(true);
        await pending;
        expect(s.refresh).not.toHaveBeenCalled();
        s.setBusy(false);
        await s.watch.busyEnded();
        expect(s.listed).toHaveLength(2);
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("keeps a change seen for a target replaced while the call was in flight, and checks it once that target is back", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 200);
        const pending = s.watch.check();
        s.select(target("b"));
        await pending;
        expect(s.refresh).not.toHaveBeenCalled();
        s.select(target("a"));
        await s.watch.busyEnded();
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("keeps each target's stamp apart", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.watch.record(target("b"), 500);
        s.answer("a", 200);
        s.answer("b", 500);
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
        vi.setSystemTime(Date.now() + REMOTE_STATE_INTERVAL_MS);
        s.select(target("b"));
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("logs a failed listing at debug level, and schedules nothing", async () => {
        const s = setup();
        s.answer("a", new Error("Permission denied"));
        await expect(s.watch.check()).resolves.toBeUndefined();
        expect(s.listed).toHaveLength(1);
        expect(s.refresh).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
        expect(s.log.entries.filter((e) => e.level === "debug")).toHaveLength(1);
        expect(s.log.entries.filter((e) => e.level !== "debug")).toEqual([]);
    });

    it("lists once more after an in-flight listing, for a request refused meanwhile", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 100);
        const first = s.watch.check();
        const second = s.watch.check();
        await Promise.all([first, second]);
        await vi.advanceTimersByTimeAsync(0);
        expect(s.listed).toHaveLength(2);
        expect(s.refresh).not.toHaveBeenCalled();
    });
    it("checkNow ignores the interval of the last check", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 100, 200);
        await s.watch.check();
        vi.setSystemTime(Date.now() + 5_000);
        await s.watch.checkNow();
        expect(s.listed).toHaveLength(2);
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("checkNow runs no check while a deploy runs", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 200);
        s.setBusy(true);
        await s.watch.checkNow();
        expect(s.listed).toEqual([]);
    });

    it("looks again once a listing in flight returns, when a change was reported meanwhile", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 100, 200);
        const pending = s.watch.check();
        await s.watch.checkNow();
        await pending;
        await vi.advanceTimersByTimeAsync(0);
        expect(s.listed).toHaveLength(2);
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("looks again after a failed listing, once for a change reported meanwhile", async () => {
        const s = setup();
        s.answer("a", new Error("offline"));
        const pending = s.watch.check();
        await s.watch.checkNow();
        await s.watch.checkNow();
        await pending;
        await vi.advanceTimersByTimeAsync(0);
        expect(s.listed).toHaveLength(2);
        expect(s.refresh).not.toHaveBeenCalled();
    });
    it("runs a report kept while busy once the busy state ends, and refreshes a change", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 200);
        s.setBusy(true);
        await s.watch.checkNow();
        expect(s.listed).toEqual([]);
        s.setBusy(false);
        await s.watch.busyEnded();
        expect(s.listed).toHaveLength(1);
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("runs one check for several reports kept while busy", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 100);
        s.setBusy(true);
        await s.watch.checkNow();
        await s.watch.checkNow();
        await s.watch.checkNow();
        s.setBusy(false);
        await s.watch.busyEnded();
        expect(s.listed).toHaveLength(1);
    });

    it("keeps a report while still busy, and runs nothing when none was kept", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 100);
        await s.watch.busyEnded();
        expect(s.listed).toEqual([]);
        s.setBusy(true);
        await s.watch.checkNow();
        await s.watch.busyEnded();
        expect(s.listed).toEqual([]);
        s.setBusy(false);
        await s.watch.busyEnded();
        expect(s.listed).toHaveLength(1);
    });

    it("doesn't refresh a kept report whose stamp is unchanged", async () => {
        const s = setup();
        s.watch.record(target("a"), 100);
        s.answer("a", 100);
        s.setBusy(true);
        await s.watch.checkNow();
        s.setBusy(false);
        await s.watch.busyEnded();
        expect(s.listed).toHaveLength(1);
        expect(s.refresh).not.toHaveBeenCalled();
    });
});

describe("remoteStateStamp", () => {
    const HOST = "https://a.cloud.databricks.com";
    const STATE = "/Workspace/Users/me@example.com/.bundle/demo/dev/state";

    function setupWorkspace() {
        const http = new FakeHttpClient();
        const files = new FakeWorkspaceFiles(http);
        const api = new ApiClients({
            host: HOST,
            credentials: newPatCredentials("dapi-1"),
            httpClient: http,
        });
        const target: RemoteStateTarget = {
            key: `${HOST}\n${STATE}`,
            statePath: STATE,
            connection: { host: HOST, api } as unknown as Connection,
        };
        return { http, files, target };
    }

    it("is the newest modified_at of the folder's entries, in milliseconds", async () => {
        const { files, target } = setupWorkspace();
        files
            .file(`${STATE}/deployment.json`, "{}")
            .file(`${STATE}/resources.json`, "{}")
            .file(`${STATE}/metadata.json`, "{}");
        const newest = Math.max(
            ...["deployment.json", "resources.json", "metadata.json"].map(
                (name) => 1700000000000 + files.objects.get(`${STATE}/${name}`)!.id,
            ),
        );
        expect(await remoteStateStamp(target)).toBe(newest);
    });

    it("is absent when the folder doesn't exist", async () => {
        const { target } = setupWorkspace();
        expect(await remoteStateStamp(target)).toBe("absent");
    });

    it("throws any other failure, after one request with no retry", async () => {
        const { http, files, target } = setupWorkspace();
        files.file(`${STATE}/deployment.json`, "{}");
        http.on("GET", "/api/2.0/workspace/list", {
            status: 503,
            body: { error_code: "TEMPORARILY_UNAVAILABLE", message: "try again" },
        });
        await expect(remoteStateStamp(target)).rejects.toThrow();
        expect(http.to("/api/2.0/workspace/list")).toHaveLength(1);
    });
});

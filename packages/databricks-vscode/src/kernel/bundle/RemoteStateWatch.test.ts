import { newPatCredentials } from "@databricks/sdk-auth/credentials";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { CancelledError } from "../../platform/errors";
import { FakeHttpClient } from "../../test-support/fakeHttp";
import { FakeWorkspaceFiles } from "../../test-support/fakeWorkspaceFiles";
import { fakeLog } from "../../test-support/fakes";
import { ApiClients } from "../connection/ApiClients";
import type { Connection } from "../connection/ConnectionService";
import {
    REMOTE_STATE_INTERVAL_MS,
    RemoteStateWatch,
    remoteStateStamp,
    type RemoteListing,
    type RemoteStateTarget,
} from "./RemoteStateWatch";

const connection = {} as unknown as Connection;

function target(name: string): RemoteStateTarget {
    return { key: `host\n${name}`, statePath: `/state/${name}`, connection };
}

/**
 * A watch over scripted listings: each state folder's next answer is its queue's
 * head (the last one repeats), or an error. The clock is faked (`beforeEach`).
 */
function setup() {
    const answers = new Map<string, (RemoteListing | Error)[]>();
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
        answer: (name: string, ...stamps: (RemoteListing | Error)[]) =>
            answers.set(`/state/${name}`, stamps),
        select: (t: RemoteStateTarget | undefined) => (current = t),
        setBusy: (value: boolean) => (busy = value),
    };
}

type Setup = ReturnType<typeof setup>;

/** Moves the clock, for both the wall clock and the monotonic one (`performance.now`). */
const later = (ms = REMOTE_STATE_INTERVAL_MS) => vi.advanceTimersByTime(ms);

/**
 * Records `stamp` as seen for target `name`: nothing is recorded before a first
 * check, which refreshes once. The clock moves first, so the check isn't throttled
 * by an earlier one; the calls it made are cleared. The next check within the
 * interval is throttled until `later`.
 */
async function recorded(s: Setup, name: string, stamp: RemoteListing) {
    later();
    s.select(target(name));
    s.answer(name, stamp);
    await s.watch.check();
    s.refresh.mockClear();
    s.listed.length = 0;
}

describe("RemoteStateWatch", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
        vi.setSystemTime(1_700_000_000_000);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("refreshes when the stamp differs from the one recorded for the target", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("does nothing while the stamp matches the recorded one", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 100);
        later();
        await s.watch.check();
        expect(s.refresh).not.toHaveBeenCalled();
    });

    it("refreshes once when no stamp is recorded, as after a failed listing", async () => {
        const s = setup();
        s.answer("a", 100);
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("records the stamp listed before the refresh read the state, so a change during the read is seen next", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        // The first listing is 200; the remote state moves to 300 while the refresh reads it.
        s.answer("a", 200, 300);
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(2);
    });

    it("checks again at the interval while a deploy holds the folder, and refreshes once the lock has gone with no local event", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        // A deploy elsewhere holds the folder: no refresh, and one check trails each interval.
        s.answer("a", "locked", 300);
        later();
        await s.watch.check();
        expect(s.refresh).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(1);
        // The lock goes and the remote state moves: the trailing check reads it.
        await vi.advanceTimersByTimeAsync(REMOTE_STATE_INTERVAL_MS);
        expect(s.refresh).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("keeps checking at the interval for as long as the lock stands", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", "locked");
        later();
        await s.watch.check();
        await vi.advanceTimersByTimeAsync(REMOTE_STATE_INTERVAL_MS);
        await vi.advanceTimersByTimeAsync(REMOTE_STATE_INTERVAL_MS);
        expect(s.listed).toHaveLength(3);
        expect(s.refresh).not.toHaveBeenCalled();
    });

    it("doesn't run a refresh that failed again for the same stamp, on a focus or view check", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        s.refresh.mockRejectedValueOnce(new Error("CLI failed"));
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
        later();
        await s.watch.check();
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("runs a failed refresh again for a focus or view check once five minutes have passed", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        s.refresh.mockRejectedValueOnce(new Error("CLI failed"));
        later();
        await s.watch.check();
        later(2 * REMOTE_STATE_INTERVAL_MS);
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
        // Five minutes after the failure: the check tries it again.
        later(8 * REMOTE_STATE_INTERVAL_MS);
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(2);
    });

    it("runs a failed refresh again once the stamp changes", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        s.refresh.mockRejectedValueOnce(new Error("CLI failed"));
        later();
        await s.watch.check();
        s.answer("a", 300);
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(2);
    });

    it("runs a failed refresh again on the user's Refresh, which retry() marks", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        s.refresh.mockRejectedValueOnce(new Error("CLI failed"));
        later();
        await s.watch.check();
        s.watch.retry();
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(2);
    });

    it("runs a failed refresh again on a deploy's files, without the interval", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        s.refresh.mockRejectedValueOnce(new Error("CLI failed"));
        later();
        await s.watch.check();
        // What BundleService does when a deploy's files settle.
        s.watch.retry();
        await s.watch.checkNow();
        expect(s.refresh).toHaveBeenCalledTimes(2);
    });

    it("checkNow alone doesn't repeat a failed refresh: only retry() lifts the hold", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        s.refresh.mockRejectedValueOnce(new Error("CLI failed"));
        later();
        await s.watch.check();
        await s.watch.checkNow();
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("doesn't hold a refresh that a target change cancelled", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        s.refresh.mockRejectedValueOnce(new CancelledError());
        later();
        await s.watch.check();
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(2);
    });

    it("treats a folder that appears or disappears as a change", async () => {
        const s = setup();
        await recorded(s, "a", "absent");
        s.answer("a", 300);
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
        s.answer("a", "absent");
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(2);
    });

    it("runs a check asked for within the interval once, when the interval has passed", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        // A deploy elsewhere, then the window regains focus 5 s later.
        later(5_000);
        await s.watch.check();
        expect(s.listed).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(25_000);
        expect(s.listed).toHaveLength(1);
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("schedules one trailing check, however many checks are asked for meanwhile", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        await s.watch.check();
        await s.watch.check();
        await s.watch.check();
        expect(vi.getTimerCount()).toBe(1);
    });

    it("cancels the trailing check on dispose", async () => {
        const s = setup();
        await recorded(s, "a", 100);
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
        await recorded(s, "a", 100);
        s.answer("a", 200);
        s.setBusy(true);
        later();
        await s.watch.check();
        expect(s.listed).toEqual([]);
        s.setBusy(false);
        await s.watch.busyEnded();
        expect(s.listed).toHaveLength(1);
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("keeps a change a listing saw when a deploy started during it, and checks it once that ends", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        later();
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
        await recorded(s, "a", 100);
        s.answer("a", 200);
        later();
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
        await recorded(s, "a", 100);
        await recorded(s, "b", 500);
        s.select(target("a"));
        s.answer("a", 200);
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
        later();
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
        await recorded(s, "a", 100);
        s.answer("a", 100);
        later();
        const first = s.watch.check();
        const second = s.watch.check();
        await Promise.all([first, second]);
        // The refused request trails the interval, as any check does: nothing lists before it.
        expect(s.listed).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(REMOTE_STATE_INTERVAL_MS);
        expect(s.listed).toHaveLength(2);
        expect(s.refresh).not.toHaveBeenCalled();
    });

    it("checkNow ignores the interval of the last check", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        later(5_000);
        await s.watch.checkNow();
        expect(s.listed).toHaveLength(1);
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("checkNow runs no check while a deploy runs", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        s.setBusy(true);
        await s.watch.checkNow();
        expect(s.listed).toEqual([]);
    });

    it("looks again once a listing in flight returns, when a change was reported meanwhile", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 100, 200);
        later();
        const pending = s.watch.check();
        await s.watch.checkNow();
        await pending;
        await vi.advanceTimersByTimeAsync(REMOTE_STATE_INTERVAL_MS);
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
        await vi.advanceTimersByTimeAsync(REMOTE_STATE_INTERVAL_MS);
        expect(s.listed).toHaveLength(2);
        expect(s.refresh).not.toHaveBeenCalled();
    });

    it("runs a report kept while busy once the busy state ends, and refreshes a change", async () => {
        const s = setup();
        await recorded(s, "a", 100);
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
        await recorded(s, "a", 100);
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
        await recorded(s, "a", 100);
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
        await recorded(s, "a", 100);
        s.answer("a", 100);
        s.setBusy(true);
        await s.watch.checkNow();
        s.setBusy(false);
        await s.watch.busyEnded();
        expect(s.listed).toHaveLength(1);
        expect(s.refresh).not.toHaveBeenCalled();
    });

    it("isn't held up by a wall clock set back: the interval is measured monotonically", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        vi.setSystemTime(Date.now() - 2 * 60 * 60 * 1000);
        later();
        await s.watch.check();
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });

    it("schedules its trailing check by the monotonic interval, not by a set-back wall clock", async () => {
        const s = setup();
        await recorded(s, "a", 100);
        s.answer("a", 200);
        vi.setSystemTime(Date.now() - 2 * 60 * 60 * 1000);
        later(5_000);
        await s.watch.check();
        expect(vi.getTimerCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(25_000);
        expect(s.refresh).toHaveBeenCalledTimes(1);
    });
});

describe("remoteStateStamp", () => {
    const HOST = "https://a.cloud.databricks.com";
    const STATE = "/Workspace/Users/me@example.com/.bundle/demo/dev/state";

    // The fake workspace stamps a file `1700000000000 + id`: the clock is set just before those times.
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(1_700_000_000_000);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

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

    it("is locked while the folder holds the deploy lock, even when it holds nothing else", async () => {
        const { files, target } = setupWorkspace();
        files.file(`${STATE}/deploy.lock`, "{}");
        expect(await remoteStateStamp(target)).toBe("locked");
        files.file(`${STATE}/resources.json`, "{}");
        expect(await remoteStateStamp(target)).toBe("locked");
    });

    it("ignores a lock older than an hour, as one a deploy that died left", async () => {
        const { files, target } = setupWorkspace();
        files.file(`${STATE}/deploy.lock`, "{}");
        const lockedAt = 1700000000000 + files.objects.get(`${STATE}/deploy.lock`)!.id;
        vi.setSystemTime(lockedAt + 60 * 60 * 1000 + 1);
        expect(await remoteStateStamp(target)).toBe(lockedAt);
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

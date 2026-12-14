import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeFileEvents } from "../../test-support/fakeFiles";
import { fakeLog } from "../../test-support/fakes";
import { DEPLOY_SETTLE_MS, DeployFilesWatch } from "./DeployFilesWatch";

const ROOT = path.normalize("/home/me/project");
const file = (target: string, name: string) =>
    path.join(ROOT, ".databricks", "bundle", target, name);

function setup() {
    const files = new FakeFileEvents();
    const changed = vi.fn();
    const watch = new DeployFilesWatch({ files, changed, log: fakeLog() });
    return { files, changed, watch };
}

describe("DeployFilesWatch", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("reports a deploy once the target's files have been quiet for the settle time", async () => {
        const s = setup();
        s.watch.follow(ROOT, "dev");
        s.files.touch(file("dev", "deployment.json"));
        await vi.advanceTimersByTimeAsync(DEPLOY_SETTLE_MS - 1);
        expect(s.changed).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(s.changed).toHaveBeenCalledTimes(1);
    });

    it("gives one report for a deploy's two writes, about 1.5 s apart", async () => {
        const s = setup();
        s.watch.follow(ROOT, "dev");
        s.files.touch(file("dev", "deployment.json"));
        await vi.advanceTimersByTimeAsync(1_500);
        s.files.touch(file("dev", "resources.json"));
        await vi.advanceTimersByTimeAsync(DEPLOY_SETTLE_MS);
        expect(s.changed).toHaveBeenCalledTimes(1);
    });

    it("reports a destroy, which deletes resources.json", async () => {
        const s = setup();
        s.watch.follow(ROOT, "dev");
        s.files.touch(file("dev", "resources.json"));
        await vi.advanceTimersByTimeAsync(DEPLOY_SETTLE_MS);
        expect(s.changed).toHaveBeenCalledTimes(1);
    });

    it("ignores another target's files, and the target's other files", async () => {
        const s = setup();
        s.watch.follow(ROOT, "dev");
        s.files.touch(file("prod", "deployment.json"));
        s.files.touch(file("dev", "vscode.overrides.json"));
        await vi.advanceTimersByTimeAsync(DEPLOY_SETTLE_MS);
        expect(s.changed).not.toHaveBeenCalled();
    });

    it("moves the watch to another target, and drops a report pending for the old one", async () => {
        const s = setup();
        s.watch.follow(ROOT, "dev");
        s.files.touch(file("dev", "deployment.json"));
        s.watch.follow(ROOT, "prod");
        await vi.advanceTimersByTimeAsync(DEPLOY_SETTLE_MS);
        expect(s.changed).not.toHaveBeenCalled();
        expect(s.files.watchers.size).toBe(1);
        s.files.touch(file("dev", "resources.json"));
        await vi.advanceTimersByTimeAsync(DEPLOY_SETTLE_MS);
        expect(s.changed).not.toHaveBeenCalled();
        s.files.touch(file("prod", "resources.json"));
        await vi.advanceTimersByTimeAsync(DEPLOY_SETTLE_MS);
        expect(s.changed).toHaveBeenCalledTimes(1);
    });

    it("watches once per target, and nothing without one", () => {
        const s = setup();
        s.watch.follow(ROOT, "dev");
        s.watch.follow(ROOT, "dev");
        expect(s.files.watchers.size).toBe(1);
        s.watch.follow(ROOT, undefined);
        expect(s.files.watchers.size).toBe(0);
    });

    it("stops on dispose, with a report that is still pending", async () => {
        const s = setup();
        s.watch.follow(ROOT, "dev");
        s.files.touch(file("dev", "deployment.json"));
        s.watch.dispose();
        await vi.advanceTimersByTimeAsync(DEPLOY_SETTLE_MS);
        expect(s.changed).not.toHaveBeenCalled();
        expect(s.files.watchers.size).toBe(0);
    });
});

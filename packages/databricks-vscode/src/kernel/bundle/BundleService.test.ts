import fs from "node:fs";
import path from "node:path";
import { newPatCredentials } from "@databricks/sdk-auth/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noFileSearch } from "../../platform/fileSearch";
import { MutableState, when } from "../../platform/reactive";
import { StateStore } from "../../platform/state";
import { ApiClients } from "../connection/ApiClients";
import { fakeCli, FakeProcessRunner } from "../../test-support/fakeCli";
import { FakeHttpClient } from "../../test-support/fakeHttp";
import { FakeWorkspaceFiles } from "../../test-support/fakeWorkspaceFiles";
import { FakeFileEvents } from "../../test-support/fakeFiles";
import { fakeLog, fakeMemento } from "../../test-support/fakes";
import { useTempDirs } from "../../test-support/tempDir";
import type { RunOptions, RunResult } from "../../platform/process";
import type { Connection, ConnectionState } from "../connection/ConnectionService";
import { ProjectService } from "../project/ProjectService";
import { BundleLog, type BundleLogChannel } from "./BundleLog";
import { BundleService } from "./BundleService";
import { REMOTE_STATE_INTERVAL_MS } from "./RemoteStateWatch";

const tempDir = useTempDirs();
const FIXTURES = path.join(__dirname, "..", "cli", "commands", "fixtures", "bundle");
const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name), "utf-8");
const HOST = "https://mock.databricks.test";
const BUNDLE = `bundle: {name: demo}\ntargets:\n  dev_test: {default: true, workspace: {host: ${HOST}}}\n  dev_test2: {}\n`;

function connected(profile = "DEFAULT"): ConnectionState {
    const connection = {
        host: HOST,
        profile,
        authType: "pat",
        userName: "e2e@example.com",
        source: { kind: "onlyForHost", host: HOST },
        api: {},
        child: { kind: "profile", host: HOST, profile, authType: "pat" },
    } as unknown as Connection;
    return { status: "connected", connection };
}

/** A log channel that keeps its lines. */
function recordingChannel(): BundleLogChannel & { lines: string[]; created: number } {
    const lines: string[] = [];
    const channel = {
        lines,
        created: 0,
        trace: (m: string) => lines.push(m),
        debug: (m: string) => lines.push(m),
        info: (m: string) => lines.push(m),
        warn: (m: string) => lines.push(m),
        error: (m: string) => lines.push(`error: ${m}`),
        show: () => {},
        dispose: () => {},
    };
    return channel;
}

/**
 * The real project detection over a temp folder, a scripted CLI, and a
 * connection the test controls. Validate answers with the job fixture unless
 * a test scripts it otherwise.
 */
function setup(
    options: {
        runner?: FakeProcessRunner;
        content?: string;
        /** Runs before each bundle call's environment, as the target check does. */
        check?: () => Promise<void>;
    } = {},
) {
    const t = tempDir();
    t.write("databricks.yml", options.content ?? BUNDLE);
    const runner = options.runner ?? new FakeProcessRunner();
    runner.on(["bundle", "validate"], { stdout: fixture("job.dev_test.validate.json") });
    runner.on(["bundle", "summary"], { stdout: fixture("job.dev_test.summary.json") });
    const { cli } = fakeCli(runner);
    const files = new FakeFileEvents();
    const state = new StateStore({ global: fakeMemento(), workspace: fakeMemento() });
    const folders = new MutableState<readonly string[]>([t.dir]);
    const project = new ProjectService({
        folders,
        files,
        search: noFileSearch,
        state,
        log: fakeLog(),
        debounceMs: 20,
    });
    const connection = new MutableState<ConnectionState>(
        { status: "connecting" },
        (a, b) => a === b,
    );
    const channel = recordingChannel();
    const bundleLog = new BundleLog(() => {
        channel.created++;
        return channel;
    });
    const service = new BundleService({
        project: project.snapshot,
        connection,
        cli,
        choosesCompute: true,
        env: async (c, { variables, clusterId }) => {
            await options.check?.();
            return {
                DATABRICKS_CONFIG_PROFILE: c.profile ?? "",
                ...Object.fromEntries(
                    Object.entries(variables).map(([k, v]) => [`BUNDLE_VAR_${k}`, v]),
                ),
                ...(clusterId !== undefined ? { DATABRICKS_CLUSTER_ID: clusterId } : {}),
            };
        },
        log: fakeLog(),
        bundleLog,
        debounceMs: 5,
        files,
        deployFilesSettleMs: 5,
    });
    const bundleCalls = () =>
        runner.argv.filter((a) => a[0] === "bundle").map((a) => a.slice(0, 2).join(" "));
    const start = async () => {
        project.start();
        service.start();
        await when(project.initialized, (i) => i);
    };
    /** Waits until both stages have nothing scheduled or in flight. */
    const settle = async () => {
        await new Promise((r) => setTimeout(r, 30));
        await service.validated.settled();
        await service.deployed.settled();
    };
    /**
     * `settle`, then `check`, until `check` passes: a file or connection change reaches validate
     * through three debounce timers, which the Windows runner can wake ~16 ms late each.
     */
    const settleUntil = (check: () => void) =>
        vi.waitFor(async () => {
            await project.settled();
            await settle();
            check();
        });
    return {
        t,
        runner,
        files,
        folders,
        project,
        connection,
        service,
        channel,
        bundleCalls,
        start,
        settle,
        settleUntil,
    };
}

describe("BundleService", () => {
    it("starts no validate or summary that the target check refuses", async () => {
        let refuse = false;
        const s = setup({
            check: async () => {
                if (refuse) {
                    throw new Error("paused in this session window");
                }
            },
        });
        await s.start();
        refuse = true;
        s.connection.set(connected());
        await s.settle();
        expect(s.bundleCalls()).toEqual([]);
    });

    it("starts no summary whose target check refuses, after its validate has passed", async () => {
        // The first check (the validate) passes; every later one refuses.
        let allowed = 1;
        const s = setup({
            check: async () => {
                if (allowed-- <= 0) {
                    throw new Error("paused in this session window");
                }
            },
        });
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() => expect(s.bundleCalls()).toEqual(["bundle validate"]));
    });

    it("validates and then summarizes once a project target is connected", async () => {
        const s = setup();
        await s.start();
        await s.settle();
        expect(s.bundleCalls()).toEqual([]);
        expect(s.channel.created).toBe(1);

        s.connection.set(connected());
        await s.settleUntil(() =>
            expect(s.runner.argv.filter((a) => a[0] === "bundle")).toEqual([
                ["bundle", "validate", "--target", "dev_test", "--output", "json"],
                [
                    "bundle",
                    "summary",
                    "--target",
                    "dev_test",
                    "--include-locations",
                    "--output",
                    "json",
                ],
            ]),
        );
        const call = s.runner.calls.find((c) => c.args[1] === "validate")!;
        expect(call.options.cwd).toBe(s.t.dir);
        expect(call.options.env).toEqual({ DATABRICKS_CONFIG_PROFILE: "DEFAULT" });
        expect(s.service.validated.value).toMatchObject({
            status: "ready",
            value: { root: s.t.dir, target: "dev_test", host: HOST },
        });
        expect(s.service.deployed.latest?.summary.resources?.jobs).toHaveProperty(
            "vscode_integration_test",
        );
        expect(s.channel.lines).toEqual([
            "Reading local bundle configuration for target dev_test...",
            "Finished reading local bundle configuration.",
            "Refreshing bundle configuration for target dev_test...",
            "Bundle configuration refreshed.",
        ]);
    });

    it("validates again with BUNDLE_VAR_* when the variable overrides change, and not when they don't", async () => {
        const s = setup();
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
        );
        const before = s.bundleCalls().length;

        const file = s.t.write(
            ".databricks/bundle/dev_test/vscode.bundlevars.json",
            JSON.stringify({ greeting: "salut" }),
        );
        await s.project.reloadTargetFiles();
        await s.settleUntil(() =>
            expect(s.bundleCalls().slice(before)).toEqual(["bundle validate"]),
        );
        const validate = s.runner.calls.filter((c) => c.args[1] === "validate").at(-1)!;
        expect(validate.options.env).toEqual({
            DATABRICKS_CONFIG_PROFILE: "DEFAULT",
            BUNDLE_VAR_greeting: "salut",
        });

        // Rewritten with the same values: nothing to validate.
        fs.writeFileSync(file, JSON.stringify({ greeting: "salut" }, null, 4));
        await s.project.reloadTargetFiles();
        await s.settle();
        expect(s.bundleCalls().slice(before)).toEqual(["bundle validate"]);

        await s.project.resetVariables();
        await s.settleUntil(() =>
            expect(s.bundleCalls().slice(before)).toEqual(["bundle validate", "bundle validate"]),
        );
        expect(s.runner.calls.filter((c) => c.args[1] === "validate").at(-1)!.options.env).toEqual({
            DATABRICKS_CONFIG_PROFILE: "DEFAULT",
        });
        // Validate never writes the variables file.
        expect(fs.existsSync(file)).toBe(false);
    });

    it("validates again with DATABRICKS_CLUSTER_ID while the cluster override is checked (COMP-06)", async () => {
        const s = setup();
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
        );
        const before = s.bundleCalls().length;
        const validates = () => s.runner.calls.filter((c) => c.args[1] === "validate");

        // Attached, not checked: nothing changes for the CLI.
        await s.project.saveOverrides({ clusterId: "c-1" });
        await s.settle();
        expect(s.bundleCalls().slice(before)).toEqual([]);

        await s.project.saveOverrides({ useClusterOverride: true });
        await s.settleUntil(() =>
            expect(s.bundleCalls().slice(before)).toEqual(["bundle validate"]),
        );
        expect(validates().at(-1)!.options.env).toEqual({
            DATABRICKS_CONFIG_PROFILE: "DEFAULT",
            DATABRICKS_CLUSTER_ID: "c-1",
        });

        // Detached: the bundle's own cluster again.
        await s.project.saveOverrides({ clusterId: undefined });
        await s.settleUntil(() =>
            expect(s.bundleCalls().slice(before)).toEqual(["bundle validate", "bundle validate"]),
        );
        expect(validates().at(-1)!.options.env).toEqual({ DATABRICKS_CONFIG_PROFILE: "DEFAULT" });
    });

    it("starts at most two processes for a burst of five saves", async () => {
        const s = setup();
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
        );
        const before = s.bundleCalls().length;
        for (let i = 0; i < 5; i++) {
            s.t.write(
                "databricks.yml",
                `${BUNDLE}# save ${i}\nvariables: {v: {default: "${i}"}}\n`,
            );
            s.files.touch(s.t.path("databricks.yml"));
            await new Promise((r) => setTimeout(r, 2));
        }
        // validate output is the same fixture, so only validate reruns here.
        await s.settleUntil(() =>
            expect(s.bundleCalls().slice(before)).toEqual(["bundle validate"]),
        );
    });

    it("summarizes again only when validate's output changes", async () => {
        const runner = new FakeProcessRunner();
        const s = setup({ runner });
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
        );

        runner.on(["bundle", "validate"], { stdout: fixture("variables.dev_test.validate.json") });
        s.t.write("databricks.yml", `${BUNDLE}# edited\nvariables: {catalog: {default: main}}\n`);
        s.files.touch(s.t.path("databricks.yml"));
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual([
                "bundle validate",
                "bundle summary",
                "bundle validate",
                "bundle summary",
            ]),
        );
    });

    it("aborts a validate that a newer change supersedes", async () => {
        const runner = new FakeProcessRunner();
        const signals: AbortSignal[] = [];
        const s = setup({ runner });
        runner.on(["bundle", "validate"], (_args: string[], options: RunOptions) => {
            signals.push(options.signal!);
            return new Promise((resolve) => {
                const done = () => resolve({ cancelled: options.signal!.aborted, exitCode: null });
                options.signal!.addEventListener("abort", done);
                // The second validate answers at once.
                if (signals.length > 1) {
                    resolve({ stdout: fixture("job.dev_test.validate.json") });
                }
            });
        });
        await s.start();
        s.connection.set(connected());
        await vi.waitFor(() => expect(signals).toHaveLength(1));
        s.connection.set(connected("OTHER"));
        await s.settleUntil(() => expect(signals).toHaveLength(2));
        expect(signals[0]!.aborted).toBe(true);
        expect(s.service.validated.value.status).toBe("ready");
        expect(s.runner.calls.filter((c) => c.args[1] === "validate").at(-1)?.options.env).toEqual({
            DATABRICKS_CONFIG_PROFILE: "OTHER",
        });
    });

    it("never starts a process when read", async () => {
        const s = setup();
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
        );
        const count = s.runner.calls.length;
        void s.service.validated.value;
        void s.service.deployed.latest;
        await s.service.validated.settled();
        await s.service.deployed.settled();
        expect(s.runner.calls.length).toBe(count);
    });

    it("forces a summary with --force-pull on an explicit refresh, even if nothing changed", async () => {
        const s = setup();
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
        );
        await s.service.refreshRemoteState({ forcePull: true });
        expect(s.runner.argv.filter((a) => a[0] === "bundle").slice(2)).toEqual([
            ["bundle", "validate", "--target", "dev_test", "--output", "json"],
            [
                "bundle",
                "summary",
                "--target",
                "dev_test",
                "--include-locations",
                "--output",
                "json",
                "--force-pull",
            ],
        ]);
    });

    it("reports a failed refresh, and logs the failure", async () => {
        const runner = new FakeProcessRunner();
        const s = setup({ runner });
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
        );
        runner.on(["bundle", "summary"], { exitCode: 1, stderr: "Error: boom" });
        await expect(s.service.refreshRemoteState({ forcePull: true })).rejects.toThrow(
            "Error: boom",
        );
        expect(s.channel.lines.at(-1)).toBe("error: Failed to refresh bundle configuration.");
        // The last good summary stays readable.
        expect(s.service.deployed.latest?.summary.resources?.jobs).toBeDefined();
    });

    it("validates the new target when it changes, without showing the old one's results", async () => {
        const s = setup();
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
        );
        const seen: string[] = [];
        s.service.deployed.onDidChange((st) => seen.push(st.status));
        await s.project.selectTarget("dev_test2");
        expect(s.service.deployed.latest).toBeUndefined();
        await s.settleUntil(() =>
            expect(s.runner.argv.filter((a) => a[1] === "validate").at(-1)).toContain("dev_test2"),
        );
        expect(seen[0]).toBe("idle");
    });

    it("clears both results when signed out, and keeps them while reconnecting", async () => {
        const s = setup();
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() => expect(s.service.deployed.latest).toBeDefined());
        s.connection.set({ status: "connecting" });
        expect(s.service.deployed.latest).toBeDefined();
        s.connection.set({ status: "signedOut", reason: "You signed out." });
        expect(s.service.validated.value).toEqual({ status: "idle" });
        expect(s.service.deployed.value).toEqual({ status: "idle" });
    });

    describe("when validate fails", () => {
        const cases: {
            name: string;
            result: Partial<RunResult>;
            stderr?: string;
            logged: string[];
        }[] = [
            {
                name: "exit 1 with valid JSON on stdout",
                result: { exitCode: 1, stdout: fixture("job.dev_test.validate.json") },
                stderr: "Error: job vscode_integration_test has no tasks\n",
                logged: [
                    "Error: job vscode_integration_test has no tasks",
                    "error: Failed to read local bundle configuration.",
                ],
            },
            {
                name: "warnings on stderr and truncated JSON on stdout",
                result: { stdout: fixture("job.dev_test.validate.json").slice(0, 200) },
                stderr: "Warning: unknown field: foo\n  at targets.dev_test\n",
                logged: [
                    "Warning: unknown field: foo",
                    "  at targets.dev_test",
                    "error: Failed to read local bundle configuration. Can't parse the output of databricks bundle validate",
                ],
            },
            {
                name: "empty stdout and exit 0",
                result: { stdout: "" },
                logged: [
                    "error: Failed to read local bundle configuration. Can't parse the output of databricks bundle validate",
                ],
            },
            {
                name: "an auth error",
                result: { exitCode: 1 },
                stderr: "Error: cannot get access token: default auth: cannot configure default credentials. 401 Unauthorized\n",
                logged: [
                    "Error: cannot get access token: default auth: cannot configure default credentials. 401 Unauthorized",
                    "error: Failed to read local bundle configuration.",
                ],
            },
        ];

        it.each(cases)(
            "$name: logs why, keeps no config, and still shows the deployed resources",
            async ({ result, stderr, logged }) => {
                const runner = new FakeProcessRunner();
                const s = setup({ runner });
                runner.on(["bundle", "validate"], (_a: string[], options: RunOptions) => {
                    if (stderr !== undefined) {
                        options.onStderr?.(stderr);
                    }
                    return { ...result, stderr: stderr ?? "" };
                });
                await s.start();
                s.connection.set(connected());
                await s.settleUntil(() => {
                    expect(s.channel.lines.slice(0, logged.length + 1)).toEqual([
                        "Reading local bundle configuration for target dev_test...",
                        ...logged,
                    ]);
                    expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]);
                });
                expect(s.channel.lines).not.toContain(
                    "Finished reading local bundle configuration.",
                );
                expect(s.service.validated.value.status).toBe("error");
                expect(s.service.validated.latest).toBeUndefined();
                // As before, the deployed state is read on its own.
                expect(s.service.deployed.latest?.summary.resources?.jobs).toHaveProperty(
                    "vscode_integration_test",
                );
            },
        );

        it("keeps the last good config when a later validate fails, and refreshes report the failure", async () => {
            const runner = new FakeProcessRunner();
            const s = setup({ runner });
            await s.start();
            s.connection.set(connected());
            await s.settleUntil(() =>
                expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
            );
            runner.on(["bundle", "validate"], { exitCode: 1, stderr: "Error: boom" });
            await expect(s.service.refreshRemoteState({ forcePull: true })).rejects.toThrow(
                "Error: boom",
            );
            expect(s.service.validated.value.status).toBe("error");
            expect(s.service.validated.latest?.config.workspace?.file_path).toBe(
                JSON.parse(fixture("job.dev_test.validate.json")).workspace.file_path,
            );
        });
    });

    describe("after a target switch", () => {
        /** Answers the first call for `dev_test` only when released, whatever happens meanwhile, as a process that exits just as it's killed. */
        function late(runner: FakeProcessRunner, command: string, stdout: string) {
            let release!: () => void;
            const released = new Promise<void>((r) => (release = r));
            let held = false;
            runner.on(["bundle", command, "--target", "dev_test"], async () => {
                if (held) {
                    return { stdout };
                }
                held = true;
                await released;
                return { stdout };
            });
            return release;
        }

        it("drops a validate of the old target that answers late", async () => {
            const runner = new FakeProcessRunner();
            const s = setup({ runner });
            runner.on(["bundle", "validate", "--target", "dev_test2"], {
                stdout: fixture("two-targets.dev_test2.validate.json"),
            });
            runner.on(["bundle", "summary", "--target", "dev_test2"], {
                stdout: fixture("two-targets.dev_test2.summary.json"),
            });
            const release = late(runner, "validate", fixture("job.dev_test.validate.json"));
            await s.start();
            s.connection.set(connected());
            // The old target's validate is under way, and held, when the target changes.
            await vi.waitFor(() =>
                expect(runner.argv.filter((a) => a[1] === "validate").map((a) => a[3])).toContain(
                    "dev_test",
                ),
            );
            await s.project.selectTarget("dev_test2");
            await s.settleUntil(() =>
                expect(runner.argv.filter((a) => a[1] === "summary").map((a) => a[3])).toEqual([
                    "dev_test2",
                ]),
            );
            release();
            await s.settle();
            expect(s.service.validated.value).toMatchObject({
                status: "ready",
                value: { target: "dev_test2" },
            });
            expect(s.service.validated.latest?.config.bundle?.target).toBe("dev_test2");
            expect(s.service.deployed.latest).toMatchObject({
                target: "dev_test2",
                summary: { bundle: { target: "dev_test2" } },
            });
            expect(runner.argv.filter((a) => a[1] === "summary").map((a) => a[3])).toEqual([
                "dev_test2",
            ]);
        });

        it("drops a summary of the old target that answers late", async () => {
            const runner = new FakeProcessRunner();
            const s = setup({ runner });
            runner.on(["bundle", "validate", "--target", "dev_test2"], {
                stdout: fixture("two-targets.dev_test2.validate.json"),
            });
            runner.on(["bundle", "summary", "--target", "dev_test2"], {
                stdout: fixture("two-targets.dev_test2.summary.json"),
            });
            const release = late(runner, "summary", fixture("job.dev_test.summary.json"));
            await s.start();
            s.connection.set(connected());
            // Held, so `settle` would wait on it: wait for the call itself.
            await vi.waitFor(() =>
                expect(runner.argv.filter((a) => a[1] === "summary").map((a) => a[3])).toEqual([
                    "dev_test",
                ]),
            );
            await s.project.selectTarget("dev_test2");
            // The new target's summary waits behind the held one, so only its validate can be awaited.
            await s.settleUntil(() => expect(s.service.validated.latest?.target).toBe("dev_test2"));
            release();
            await s.settleUntil(() =>
                expect(s.service.deployed.value).toMatchObject({
                    status: "ready",
                    value: { target: "dev_test2" },
                }),
            );
            expect(s.service.deployed.latest?.summary.bundle?.target).toBe("dev_test2");
            expect(s.service.deployed.latest?.summary).toMatchObject(
                JSON.parse(fixture("two-targets.dev_test2.summary.json")),
            );
        });

        it("finishes a deploy on the old target, then summarizes the new one", async () => {
            const runner = new FakeProcessRunner();
            const s = setup({ runner });
            runner.on(["bundle", "validate", "--target", "dev_test2"], {
                stdout: fixture("two-targets.dev_test2.validate.json"),
            });
            runner.on(["bundle", "summary", "--target", "dev_test2"], {
                stdout: fixture("two-targets.dev_test2.summary.json"),
            });
            let release!: () => void;
            const gate = new Promise<void>((r) => (release = r));
            runner.on(["bundle", "deploy"], async () => {
                await gate;
                return {};
            });
            await s.start();
            s.connection.set(connected());
            await s.settleUntil(() =>
                expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
            );
            s.channel.lines.length = 0;
            const deploying = s.service.operations.deploy();
            await vi.waitFor(() => expect(s.bundleCalls()).toContain("bundle deploy"));
            await s.project.selectTarget("dev_test2");
            await s.settleUntil(() => expect(s.service.validated.latest?.target).toBe("dev_test2"));
            // Nothing of the old target shows meanwhile, and no summary reads the state the deploy writes.
            expect(s.service.deployed.value).toEqual({ status: "idle" });

            release();
            expect((await deploying).target).toBe("dev_test");
            await s.settleUntil(() =>
                expect(
                    runner.argv
                        .filter((a) => a[0] === "bundle")
                        .slice(2)
                        .map((a) => `${a[1]} ${a[3]}`),
                ).toEqual(["deploy dev_test", "validate dev_test2", "summary dev_test2"]),
            );
            expect(s.service.deployed.latest).toMatchObject({
                target: "dev_test2",
                summary: { bundle: { target: "dev_test2" } },
            });
            expect(s.service.operations.busy.value).toBe(false);
            expect(s.channel.lines).toEqual([
                "Deploying the bundle for target dev_test...",
                "Reading local bundle configuration for target dev_test2...",
                "Finished reading local bundle configuration.",
                "Bundle deployed successfully.",
                "Refreshing bundle configuration for target dev_test2...",
                "Bundle configuration refreshed.",
            ]);
        });
    });

    it("streams the CLI's stderr into the bundle log", async () => {
        const runner = new FakeProcessRunner();
        const s = setup({ runner });
        runner.on(["bundle", "validate"], (_a: string[], options: RunOptions) => {
            options.onStderr?.("Warning: unknown field: foo\n");
            return { stdout: fixture("job.dev_test.validate.json") };
        });
        await s.start();
        s.connection.set(connected());
        await s.settleUntil(() => expect(s.channel.lines).toContain("Warning: unknown field: foo"));
    });
});

describe("BundleService remote state checks", () => {
    /** The `state_path` of the validate fixture. */
    const STATE = "/Workspace/Users/e2e@example.com/.bundle/job_bundle/dev_test/state";
    const LIST = "/api/2.0/workspace/list";

    /** A connection whose workspace calls go to `http`, as a signed-in one's do. */
    function connectedTo(http: FakeHttpClient): ConnectionState {
        const connection = {
            host: HOST,
            profile: "DEFAULT",
            authType: "pat",
            userName: "e2e@example.com",
            source: { kind: "onlyForHost", host: HOST },
            api: new ApiClients({
                host: HOST,
                credentials: newPatCredentials("dapi-1"),
                httpClient: http,
            }),
            child: { kind: "profile", host: HOST, profile: "DEFAULT", authType: "pat" },
        } as unknown as Connection;
        return { status: "connected", connection };
    }

    function setupWorkspace({ deployed = true } = {}) {
        const http = new FakeHttpClient();
        const files = new FakeWorkspaceFiles(http);
        if (deployed) {
            files.file(`${STATE}/resources.json`, "{}");
        }
        const s = setup();
        return {
            ...s,
            http,
            /** The local deploy files' watcher: `touch` reports a write of one. */
            fileEvents: s.files,
            files,
            /** Moves the monotonic clock the checks measure their interval with, by `n` intervals. */
            later: (n = 1) => vi.advanceTimersByTime(n * REMOTE_STATE_INTERVAL_MS),
            /** The workspace calls the checks made. */
            lists: () => http.to(LIST).length,
        };
    }

    /** Starts the target and waits for its validate and summary, which load the cache. */
    async function loaded(s: ReturnType<typeof setupWorkspace>) {
        await s.start();
        s.connection.set(connectedTo(s.http));
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]),
        );
    }

    /**
     * A load, then a check: nothing is recorded before a check, so this one refreshes
     * once with `--force-pull`, which records the folder as seen.
     */
    async function loadedAndRecorded(s: ReturnType<typeof setupWorkspace>) {
        await loaded(s);
        s.later();
        await s.service.checkRemoteState();
        await s.settle();
    }

    /**
     * A Refresh whose forced summary is held open while a deploy's files are reported:
     * the report is kept, and checked once the refresh has loaded. `changed` says the
     * remote state moved too.
     */
    async function reportDuringSummary(s: ReturnType<typeof setupWorkspace>, changed: boolean) {
        let blocking = false;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        s.runner.on(["bundle", "summary"], async () => {
            if (blocking) {
                await gate;
            }
            return { stdout: fixture("job.dev_test.summary.json") };
        });
        await loadedAndRecorded(s);
        blocking = true;
        const refreshing = s.service.refreshRemoteState({ forcePull: true });
        // The Refresh's validate, then its summary, which is held open.
        await vi.waitFor(() => expect(s.bundleCalls()).toHaveLength(5));
        if (changed) {
            s.files.file(`${STATE}/resources.json`, "{}");
        }
        s.fileEvents.touch(path.join(s.t.dir, ".databricks/bundle/dev_test/deployment.json"));
        // Not `settle()`: it waits for the deployed state, which is loading until the summary ends.
        await new Promise((resolve) => setTimeout(resolve, 30));
        blocking = false;
        release();
        await refreshing;
    }

    /**
     * The summary the CLI prints for the job: from the cache, which only a
     * `--force-pull` replaces, the job is `created` with no id until it's deployed.
     */
    function summaryOf(deployed: boolean): string {
        const summary = JSON.parse(fixture("job.dev_test.summary.json"));
        const job = summary.resources.jobs.vscode_integration_test;
        if (deployed) {
            job.id = "1";
            delete job.modified_status;
        }
        return JSON.stringify(summary);
    }

    /**
     * A validate held open while a deploy's files are reported. Its outcome is
     * unchanged, so the CLI runs no summary; `changed` says the remote state moved too.
     */
    async function reportDuringValidate(s: ReturnType<typeof setupWorkspace>, changed: boolean) {
        let blocking = false;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        s.runner.on(["bundle", "validate"], async () => {
            if (blocking) {
                await gate;
            }
            return { stdout: fixture("job.dev_test.validate.json") };
        });
        await loadedAndRecorded(s);
        blocking = true;
        s.service.validated.invalidate("test");
        await vi.waitFor(() => expect(s.bundleCalls()).toHaveLength(4));
        if (changed) {
            s.files.file(`${STATE}/resources.json`, "{}");
        }
        s.fileEvents.touch(path.join(s.t.dir, ".databricks/bundle/dev_test/deployment.json"));
        // Not `settle()`: it waits for the validated state, which is loading until the validate ends.
        await new Promise((resolve) => setTimeout(resolve, 30));
        blocking = false;
        release();
    }

    beforeEach(() => {
        // Both clocks, so that `advanceTimersByTime` moves what a check reads: `performance` (the interval) and `Date`.
        vi.useFakeTimers({ toFake: ["Date", "performance"] });
        vi.setSystemTime(1_700_000_000_000);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("a load records nothing, so the first check pulls once, with a summary alone", async () => {
        const s = setupWorkspace();
        await loaded(s);
        const summaries = () =>
            s.runner.argv.filter((a) => a[0] === "bundle" && a[1] === "summary");
        // A plain load: the CLI's cache, and no stamp recorded.
        expect(summaries().at(-1)).not.toContain("--force-pull");

        // Nothing is recorded, so the first check pulls, without validating again.
        s.later();
        await s.service.checkRemoteState();
        await s.settleUntil(() =>
            expect(s.bundleCalls()).toEqual([
                "bundle validate",
                "bundle summary",
                "bundle summary",
            ]),
        );
        expect(summaries().at(-1)).toContain("--force-pull");

        // The pull recorded the folder: unchanged, nothing refreshes.
        s.later(2);
        await s.service.checkRemoteState();
        await s.settle();
        expect(s.bundleCalls()).toHaveLength(3);

        // A deploy elsewhere: the next check pulls again.
        s.files.file(`${STATE}/resources.json`, "{}");
        s.later(3);
        await s.service.checkRemoteState();
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(4));
        expect(summaries().at(-1)).toContain("--force-pull");
    });

    it("records the folder its listing showed before the read, so a change during the read is seen by the next check", async () => {
        const s = setupWorkspace();
        await loadedAndRecorded(s);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        s.runner.on(["bundle", "summary"], async (args: string[]) => {
            if (args.includes("--force-pull")) {
                await gate;
            }
            return { stdout: fixture("job.dev_test.summary.json") };
        });
        // A deploy elsewhere: the folder changes, and the check's forced read is held open.
        s.files.file(`${STATE}/resources.json`, "{}");
        s.later();
        const checking = s.service.checkRemoteState();
        await vi.waitFor(() => expect(s.bundleCalls()).toHaveLength(4));
        // Another deploy writes while the read runs: after the listing, which didn't show it.
        s.files.file(`${STATE}/resources.json`, "{}");
        release();
        await checking;
        await s.settle();
        expect(s.bundleCalls()).toHaveLength(4);

        // The stamp recorded was the first deploy's, so the next check finds the second and reads it.
        s.later();
        await s.service.checkRemoteState();
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(5));
    });

    it("a validate that finishes during a check's forced read leaves the read forced", async () => {
        const s = setupWorkspace();
        let remoteDeployed = false;
        let cacheDeployed = false;
        let validateOutput = fixture("job.dev_test.validate.json");
        let gated = false;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        // A plain summary shows the cache; only a `--force-pull` reads what the remote state is.
        s.runner.on(["bundle", "summary"], async (args: string[]) => {
            if (args.includes("--force-pull")) {
                if (gated) {
                    await gate;
                }
                cacheDeployed = remoteDeployed;
            }
            return { stdout: summaryOf(cacheDeployed) };
        });
        s.runner.on(["bundle", "validate"], () => ({ stdout: validateOutput }));
        await loadedAndRecorded(s);
        const job = () =>
            s.service.deployed.latest?.summary.resources?.jobs?.vscode_integration_test;

        // A deploy elsewhere: the check's forced read starts, and is held open.
        remoteDeployed = true;
        s.files.file(`${STATE}/resources.json`, "{}");
        gated = true;
        s.later();
        const checking = s.service.checkRemoteState();
        await vi.waitFor(() => expect(s.bundleCalls()).toHaveLength(4));
        // The user saves databricks.yml meanwhile: validate finishes with a new outcome.
        validateOutput = JSON.stringify({ ...JSON.parse(validateOutput), changed: true });
        s.service.validated.invalidate("test");
        // The second validate, which the held read must survive.
        await vi.waitFor(() =>
            expect(s.bundleCalls().filter((c) => c === "bundle validate")).toHaveLength(2),
        );
        release();
        await checking;
        await s.settle();

        // The summary that replaced the held read was still forced, so it shows the remote state.
        const summaries = s.runner.argv.filter((a) => a[0] === "bundle" && a[1] === "summary");
        expect(summaries.at(-1)).toContain("--force-pull");
        expect(job()?.id).toBe("1");
    });

    it("a deploy that fails before the CLI reads the remote state leaves a change it didn't read unrecorded", async () => {
        const s = setupWorkspace();
        let remoteDeployed = false;
        let cacheDeployed = false;
        s.runner.on(["bundle", "summary"], (args: string[]) => {
            if (args.includes("--force-pull")) {
                cacheDeployed = remoteDeployed;
            }
            return { stdout: summaryOf(cacheDeployed) };
        });
        await loadedAndRecorded(s);
        const job = () =>
            s.service.deployed.latest?.summary.resources?.jobs?.vscode_integration_test;

        // CI deploys: the folder changes, and no check has seen it yet.
        remoteDeployed = true;
        s.files.file(`${STATE}/resources.json`, "{}");
        // This machine's deploy fails before the CLI reads the state: its summary shows the cache.
        s.runner.on(["bundle", "deploy"], { exitCode: 1, stderr: "Error: cancelled" });
        await s.service.operations.deploy().catch(() => {});
        await s.settle();
        expect(job()?.id).toBeUndefined();

        // The check still sees the change, and reads it.
        s.later();
        await s.service.checkRemoteState();
        await s.settle();
        expect(job()?.id).toBe("1");
    });

    it("a Refresh records nothing, so a deploy elsewhere after it is still checked and read", async () => {
        const s = setupWorkspace();
        await loadedAndRecorded(s);
        // validate and a forced summary.
        await s.service.refreshRemoteState({ forcePull: true });
        s.files.file(`${STATE}/resources.json`, "{}");
        s.later();
        await s.service.checkRemoteState();
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(6));
    });

    it("a refresh that a check runs and fails leaves the view as it was, and a focus check doesn't run it again", async () => {
        const s = setupWorkspace();
        await loadedAndRecorded(s);
        const shown = s.service.deployed.latest;
        let failing = true;
        s.runner.on(["bundle", "summary"], (args: string[]) =>
            args.includes("--force-pull") && failing
                ? { exitCode: 1, stderr: "Error: boom" }
                : { stdout: fixture("job.dev_test.summary.json") },
        );
        s.files.file(`${STATE}/resources.json`, "{}");
        s.later();
        await s.service.checkRemoteState();
        await s.settle();
        expect(s.bundleCalls()).toHaveLength(4);
        // The view keeps the last good summary: a failed refresh doesn't empty it.
        expect(s.service.deployed.value.status).toBe("error");
        expect(s.service.deployed.latest).toBe(shown);
        expect(s.channel.lines).toContain("error: Failed to refresh bundle configuration.");

        // A focus check finds the same listing: it doesn't run the failed refresh again.
        s.later();
        await s.service.checkRemoteState();
        await s.settle();
        expect(s.bundleCalls()).toHaveLength(4);

        // A deploy's files run it again, and this time it loads.
        failing = false;
        s.fileEvents.touch(path.join(s.t.dir, ".databricks/bundle/dev_test/deployment.json"));
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(5));
        expect(s.service.deployed.value.status).toBe("ready");
    });

    it("a folder that a deploy on this machine holds is left alone, and refreshed once its final writes land", async () => {
        const s = setupWorkspace();
        await loadedAndRecorded(s);
        const lock = `${STATE}/deploy.lock`;
        const deployment = path.join(s.t.dir, ".databricks/bundle/dev_test/deployment.json");
        const resources = path.join(s.t.dir, ".databricks/bundle/dev_test/resources.json");
        // A deploy elsewhere starts: it takes the lock, and its start rewrites the state.
        s.files.file(lock, "{}");
        s.files.file(`${STATE}/resources.json`, '{"pulling":true}');
        s.fileEvents.touch(deployment);
        await s.settle();
        expect(s.bundleCalls()).toHaveLength(3);
        expect(s.lists()).toBe(2);

        // It ends: the lock goes, and its final writes trigger the check.
        s.files.objects.delete(lock);
        s.files.file(`${STATE}/resources.json`, '{"deployed":true}');
        s.fileEvents.touch(resources);
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(4));
        expect(s.bundleCalls().at(-1)).toBe("bundle summary");
        expect(s.lists()).toBe(3);
    });

    it("keeps each clone of a bundle apart: a second clone sharing the state folder is checked against its own record", async () => {
        const s = setupWorkspace();
        await loadedAndRecorded(s);
        // A second clone of the same bundle: the same target, workspace and state folder.
        const clone = tempDir();
        clone.write("databricks.yml", BUNDLE);
        s.folders.set([clone.dir]);
        // The clone has no record yet, so its switch-in check reads the state, whatever the first clone recorded.
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(6));
        const summaries = s.runner.argv.filter((a) => a[0] === "bundle" && a[1] === "summary");
        expect(summaries.at(-1)).toContain("--force-pull");
    });

    it("a validate's new output shows the cache until a check reads the remote state", async () => {
        const s = setupWorkspace();
        // The CLI's cache: a plain summary shows it, and only --force-pull reads the remote state.
        let remoteDeployed = false;
        let cacheDeployed = false;
        let validateOutput = fixture("job.dev_test.validate.json");
        s.runner.on(["bundle", "summary"], (args: string[]) => {
            if (args.includes("--force-pull")) {
                cacheDeployed = remoteDeployed;
            }
            return { stdout: summaryOf(cacheDeployed) };
        });
        s.runner.on(["bundle", "validate"], () => ({ stdout: validateOutput }));
        await loadedAndRecorded(s);

        // A deploy elsewhere; the validate output changes too, so the next summary is a plain one.
        remoteDeployed = true;
        s.files.file(`${STATE}/resources.json`, "{}");
        validateOutput = JSON.stringify({ ...JSON.parse(validateOutput), changed: true });
        s.service.validated.invalidate("test");
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(5));
        const job = () =>
            s.service.deployed.latest?.summary.resources?.jobs?.vscode_integration_test;
        expect(job()?.id).toBeUndefined();

        s.later();
        await s.service.checkRemoteState();
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(6));
        expect(job()?.id).toBe("1");
    });

    it("checks a target switched back to once its summary settles, so a deploy made meanwhile shows", async () => {
        const s = setupWorkspace();
        // dev_test2 has its own state folder, as a target does.
        const STATE2 = STATE.replace("/dev_test/", "/dev_test2/");
        s.runner.on(["bundle", "validate"], (args: string[]) => {
            const config = JSON.parse(fixture("job.dev_test.validate.json"));
            if (args.includes("dev_test2")) {
                config.workspace.state_path = STATE2;
            }
            return { stdout: JSON.stringify(config) };
        });
        await loadedAndRecorded(s);
        await s.project.selectTarget("dev_test2");
        // dev_test2 has no recorded stamp, so its check pulls once.
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(6));
        // A deploy to dev_test while it isn't selected.
        s.files.file(`${STATE}/resources.json`, "{}");
        await s.project.selectTarget("dev_test");
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(9));
        const summaries = s.runner.argv.filter((a) => a[0] === "bundle" && a[1] === "summary");
        // The switch back shows the cache; the check after it pulls.
        expect(summaries.at(-2)).not.toContain("--force-pull");
        expect(summaries.at(-1)).toContain("--force-pull");
    });

    it("a reload cut short by a switch to another target records nothing, so the switch back reads the folder again", async () => {
        const s = setupWorkspace();
        await loadedAndRecorded(s);
        // A deploy elsewhere changes the folder; the check's forced read for this target is held open.
        s.files.file(`${STATE}/resources.json`, "{}");
        let holding = true;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        s.runner.on(["bundle", "summary"], async (args: string[]) => {
            if (holding && args.includes("--force-pull")) {
                await gate;
            }
            return { stdout: fixture("job.dev_test.summary.json") };
        });
        const forced = () =>
            s.runner.argv.filter(
                (a) => a[0] === "bundle" && a[1] === "summary" && a.includes("--force-pull"),
            ).length;
        s.later();
        const checking = s.service.checkRemoteState();
        await vi.waitFor(() => expect(forced()).toBe(2));
        // The user switches to dev_test2: the reload is cut short and resolves as idle.
        await s.project.selectTarget("dev_test2");
        holding = false;
        await checking;
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(7));
        // Back to dev_test: nothing was recorded for it, so its check reads the folder.
        await s.project.selectTarget("dev_test");
        await s.settleUntil(() => expect(forced()).toBe(4));
        const summaries = s.runner.argv.filter((a) => a[0] === "bundle" && a[1] === "summary");
        expect(summaries.at(-1)).toContain("--force-pull");
        release();
    });

    it("two targets that share a state folder keep separate records", async () => {
        const s = setupWorkspace();
        await loadedAndRecorded(s);
        // dev_test2 names the same state folder, as an explicit `workspace.state_path` can.
        await s.project.selectTarget("dev_test2");
        // dev_test2 has no record of its own, so its check reads the folder, whatever dev_test recorded.
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(6));
        const summaries = s.runner.argv.filter((a) => a[0] === "bundle" && a[1] === "summary");
        expect(summaries.at(-1)).toContain("--force-pull");
    });

    it("switching targets lifts a failed refresh's hold, so switching back reads the folder at once", async () => {
        const s = setupWorkspace();
        await loadedAndRecorded(s);
        s.files.file(`${STATE}/resources.json`, "{}");
        let failing = true;
        s.runner.on(["bundle", "summary"], (args: string[]) =>
            args.includes("--force-pull") && failing
                ? { exitCode: 1, stderr: "Error: boom" }
                : { stdout: fixture("job.dev_test.summary.json") },
        );
        s.later();
        await s.service.checkRemoteState();
        await s.settle();
        expect(s.service.deployed.value.status).toBe("error");
        failing = false;
        // dev_test2's validate fails, so it never refreshes and can't clear the hold: only the switch can.
        s.runner.on(["bundle", "validate"], (args: string[]) =>
            args.includes("dev_test2")
                ? { exitCode: 1, stderr: "Error: no dev_test2" }
                : { stdout: fixture("job.dev_test.validate.json") },
        );
        await s.project.selectTarget("dev_test2");
        // Its validate's error still gets a plain summary, and nothing else: no check runs for it.
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(6));
        // Back within the five minutes' hold: the switch lifted it, so the folder is read at once.
        await s.project.selectTarget("dev_test");
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(9));
        const summaries = s.runner.argv.filter((a) => a[0] === "bundle" && a[1] === "summary");
        expect(summaries.at(-1)).toContain("--force-pull");
        expect(s.service.deployed.value.status).toBe("ready");
    });

    it("refreshes when a folder that didn't exist is created by a deploy elsewhere", async () => {
        const s = setupWorkspace({ deployed: false });
        await loadedAndRecorded(s);
        s.files.file(`${STATE}/resources.json`, "{}");
        s.later();
        await s.service.checkRemoteState();
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(4));
    });

    it("is silent when the folder can't be read: no CLI call, no error", async () => {
        const s = setupWorkspace();
        await loaded(s);
        s.http.on("GET", LIST, {
            status: 403,
            body: { error_code: "PERMISSION_DENIED", message: "Permission denied" },
        });
        s.files.file(`${STATE}/resources.json`, "{}");
        s.later();
        await expect(s.service.checkRemoteState()).resolves.toBeUndefined();
        await s.settle();
        expect(s.bundleCalls()).toEqual(["bundle validate", "bundle summary"]);
        expect(s.channel.lines.filter((l) => l.startsWith("error:"))).toEqual([]);
    });

    it("a Refresh isn't held up by a check whose listing hangs", async () => {
        const s = setupWorkspace();
        await loaded(s);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        s.http.on("GET", LIST, async () => {
            await gate;
            return { body: {} };
        });
        s.later();
        const checking = s.service.checkRemoteState();
        await vi.waitFor(() => expect(s.lists()).toBe(1));
        await s.service.refreshRemoteState({ forcePull: true });
        expect(s.service.deployed.value.status).toBe("ready");
        release();
        await checking;
        await s.settle();
    });

    it("a deploy's local file writes trigger a check that reads the remote change, without a focus change", async () => {
        const s = setupWorkspace();
        await loadedAndRecorded(s);
        s.files.file(`${STATE}/resources.json`, "{}");
        s.fileEvents.touch(path.join(s.t.dir, ".databricks/bundle/dev_test/deployment.json"));
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(4));
    });

    it("a deploy on this machine costs one forced read after it, and is recorded after that", async () => {
        const s = setupWorkspace();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const deployment = path.join(s.t.dir, ".databricks/bundle/dev_test/deployment.json");
        const resources = path.join(s.t.dir, ".databricks/bundle/dev_test/resources.json");
        s.runner.on(["bundle", "deploy"], async () => {
            s.files.file(`${STATE}/resources.json`, "{}");
            s.fileEvents.touch(deployment);
            s.fileEvents.touch(resources);
            await gate;
            return {};
        });
        await loadedAndRecorded(s);

        const deploying = s.service.operations.deploy();
        await vi.waitFor(() => expect(s.bundleCalls()).toContain("bundle deploy"));
        // The files' settle time passes while the deploy runs: nothing is checked.
        await s.settle();
        release();
        await deploying;
        // The deploy's own summary, then the check its files kept: the folder changed, so one forced read.
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(6));
        await s.settle();
        // Recorded now: a later check finds nothing new.
        s.later();
        await s.service.checkRemoteState();
        await s.settle();
        expect(s.bundleCalls()).toHaveLength(6);
    });

    it("checks a change reported during a summary once it settles, and refreshes it", async () => {
        const s = setupWorkspace();
        await reportDuringSummary(s, true);
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(6));
    });

    it("checks a report made during a summary once, and refreshes nothing when unchanged", async () => {
        const s = setupWorkspace();
        await reportDuringSummary(s, false);
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(s.bundleCalls()).toHaveLength(5);
        // The baseline's listing, then one check once the refresh loaded: the Refresh itself lists nothing.
        expect(s.lists()).toBe(2);
    });

    it("checks a report kept while validate runs once it completes, and refreshes a change", async () => {
        const s = setupWorkspace();
        await reportDuringValidate(s, true);
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(5));
    });

    it("checks a report kept while validate runs once it completes, and refreshes nothing when unchanged", async () => {
        const s = setupWorkspace();
        await reportDuringValidate(s, false);
        await s.settleUntil(() => expect(s.lists()).toBe(2));
        expect(s.bundleCalls()).toHaveLength(4);
    });

    it("checks nothing while signed out", async () => {
        const s = setupWorkspace();
        await s.start();
        await s.service.checkRemoteState();
        expect(s.lists()).toBe(0);
        expect(s.bundleCalls()).toEqual([]);
    });

    it("checks nothing while a deploy runs, and the first check after it refreshes once", async () => {
        const s = setupWorkspace();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        // The deploy rewrites the state, then waits.
        s.runner.on(["bundle", "deploy"], async () => {
            s.files.file(`${STATE}/resources.json`, '{"deployed":true}');
            await gate;
            return {};
        });
        await loadedAndRecorded(s);

        const deploying = s.service.operations.deploy();
        await vi.waitFor(() => expect(s.bundleCalls()).toContain("bundle deploy"));
        const listed = s.lists();
        s.later();
        await s.service.checkRemoteState();
        expect(s.lists()).toBe(listed);

        release();
        await deploying;
        // The deploy's plain summary, then the kept check: the folder changed, so one forced read.
        await s.settleUntil(() => expect(s.bundleCalls()).toHaveLength(6));
        s.later();
        await s.service.checkRemoteState();
        await s.settle();
        expect(s.bundleCalls()).toHaveLength(6);
    });
});

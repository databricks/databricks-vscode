import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { internalCommand } from "../platform/commands";
import { MutableState } from "../platform/reactive";
import { fakeFeatureHost, fakeKernel, fakeLog, invokeTool } from "../test-support/fakes";
import { SERVERLESS_SESSION } from "../test-support/sessionEnv";
import { host as vscode } from "../test-support/vscode";
import type { Connection, ConnectionState } from "./connection/ConnectionService";
import {
    bindToConnection,
    bindToProjectSession,
    registerFeatures,
    type Feature,
    type FeatureAction,
} from "./feature";
import type { Project } from "./project/ProjectService";

const project = (root: string): Project => ({
    root,
    rootFile: `${root}/databricks.yml`,
    files: [`${root}/databricks.yml`],
    config: { variables: {}, targets: [] },
});

function lifetimes() {
    const log: string[] = [];
    const start = (name: string) => {
        log.push(`start ${name}`);
        return { dispose: () => log.push(`stop ${name}`) };
    };
    return { log, start };
}

describe("bindToProjectSession", () => {
    it("starts per project and target, and stops when either changes or the project goes away", () => {
        const active = new MutableState<Project | undefined>(undefined, (a, b) => a === b);
        const target = new MutableState<string | undefined>(undefined);
        const { log, start } = lifetimes();
        const binding = bindToProjectSession(
            { active, target },
            (s) => start(`${s.project.root}:${s.target}`),
            fakeLog(),
        );
        const a = project("/a");
        active.set(a);
        target.set("dev");
        target.set("prod");
        active.set(project("/b"));
        active.set(undefined);
        expect(log).toEqual([
            "start /a:undefined",
            "stop /a:undefined",
            "start /a:dev",
            "stop /a:dev",
            "start /a:prod",
            "stop /a:prod",
            "start /b:prod",
            "stop /b:prod",
        ]);
        binding.dispose();
    });

    it("stops the session when disposed, and logs a failing start", () => {
        const active = new MutableState<Project | undefined>(project("/a"), (a, b) => a === b);
        const target = new MutableState<string | undefined>("dev");
        const { log, start } = lifetimes();
        bindToProjectSession({ active, target }, (s) => start(s.project.root), fakeLog()).dispose();
        expect(log).toEqual(["start /a", "stop /a"]);

        const errors = fakeLog();
        bindToProjectSession(
            { active, target },
            () => {
                throw new Error("boom");
            },
            errors,
        );
        expect(errors.entries.map((e) => e.message)).toEqual(["A project-scoped start failed"]);
    });
});

describe("bindToConnection", () => {
    it("doesn't restart when only the connection's reason changes", () => {
        const api = { get: () => undefined } as unknown as Connection["api"];
        const connection = {
            profile: "DEFAULT",
            source: { kind: "defaultProfile" },
            api,
        } as Connection;
        const state = new MutableState<ConnectionState>(
            { status: "connected", connection },
            (a, b) => a === b,
        );
        const service = {
            state,
            get connection() {
                const s = state.value;
                return s.status === "connected" ? s.connection : undefined;
            },
        };
        const { log, start } = lifetimes();
        bindToConnection(service, (c) => start(c.profile!), fakeLog());
        state.set({
            status: "connected",
            connection: { ...connection, source: { kind: "onlyProfileForHost", host: "h" } },
        });
        expect(log).toEqual(["start DEFAULT"]);
        state.set({ status: "signedOut", reason: "x" });
        expect(log).toEqual(["start DEFAULT", "stop DEFAULT"]);
    });
});

describe("registerFeatures, and a feature's session entries", () => {
    const INTERNAL = internalCommand<undefined, string>("probe.internal");
    const probe: Feature = {
        id: "probe",
        session: {
            "probe.off": { unavailable: "It can't run here.", instead: "Do this instead." },
            "probe.adapted": { adapted: "It runs differently." },
            [INTERNAL.id]: { unavailable: "Nor can this.", instead: "Nor this." },
        },
        register(ctx) {
            // A scope it would fail on first, were it checked.
            ctx.commands.register("probe.off", () => "ran", { scope: "project" });
            ctx.commands.register("probe.adapted", () => "ran");
            ctx.commands.register("probe.undeclared", () => "ran");
            ctx.commands.registerInternal(INTERNAL, () => "ran");
        },
    };
    const run = (id: string) => vscode.commands.get(id)!();

    beforeEach(() => vscode.reset());

    it("refuses, in a session window, what the feature declares unavailable there, with why and what to do instead", async () => {
        const fake = fakeFeatureHost(fakeKernel({ host: SERVERLESS_SESSION }));
        const [registered] = registerFeatures([probe], fake.host);
        expect(registered!.commandIds).toEqual([
            "probe.off",
            "probe.adapted",
            "probe.undeclared",
            INTERNAL.id,
        ]);
        expect(await run("probe.off")).toBeUndefined();
        expect(await run(INTERNAL.id)).toBeUndefined();
        expect(vscode.errors).toEqual([
            { message: "It can't run here. Do this instead.", actions: [] },
            { message: "Nor can this. Nor this.", actions: [] },
        ]);
        expect(fake.executions.map((e) => [e.command, e.success])).toEqual([
            ["probe.off", false],
            [INTERNAL.id, false],
        ]);
        expect(await run("probe.adapted")).toBe("ran");
        expect(await run("probe.undeclared")).toBe("ran");
    });

    it("runs every command in a local window", async () => {
        const fake = fakeFeatureHost(fakeKernel());
        registerFeatures([probe], fake.host);
        // The project scope is checked again.
        expect(await run("probe.off")).toBeUndefined();
        expect(vscode.errors).toEqual([
            { message: "Open a Databricks project first.", actions: [] },
        ]);
        expect(await run(INTERNAL.id)).toBe("ran");
    });
});

describe("registerFeatures, and a feature's actions", () => {
    const input = z.object({});
    /** An action whose tool reports what its context gave it. */
    const action = (id: string, name: string): FeatureAction<typeof input, string> => ({
        id,
        input,
        run: async (_input, { kernel, signal }) =>
            `${kernel.capabilities.identity}${signal.aborted ? ", aborted" : ""}`,
        tool: {
            name,
            displayName: name,
            modelDescription: "Probes.",
            userDescription: "Probes.",
            toolReferenceName: name,
            invocationMessage: "Probing",
            result: (text) => text,
        },
    });
    const probe: Feature = {
        id: "probe",
        session: {
            "probe.off": { unavailable: "It can't run here.", instead: "Do this instead." },
            "probe.on": "same",
        },
        register(ctx) {
            ctx.actions.register(action("probe.off", "probe_off"));
            ctx.actions.register(action("probe.on", "probe_on"));
        },
    };

    beforeEach(() => vscode.reset());

    it("registers each action's tool, which runs with the kernel", async () => {
        const fake = fakeFeatureHost(fakeKernel());
        const [registered] = registerFeatures([probe], fake.host);

        expect(registered!.actionIds).toEqual(["probe.off", "probe.on"]);
        await expect(invokeTool("probe_on")).resolves.toBe("profiles");
        await expect(invokeTool("probe_off")).resolves.toBe("profiles");
        expect(fake.invocations.map((i) => [i.tool, i.success])).toEqual([
            ["probe_on", true],
            ["probe_off", true],
        ]);
    });

    it("refuses, in a session window, an action the feature declares unavailable there, with why and what to do instead", async () => {
        const fake = fakeFeatureHost(fakeKernel({ host: SERVERLESS_SESSION }));
        registerFeatures([probe], fake.host);

        await expect(invokeTool("probe_off")).rejects.toThrow(
            /^It can't run here\. Do this instead\.$/,
        );
        await expect(invokeTool("probe_on")).resolves.toBe("session");
        // An agent's refusal is its tool call's answer, not a notification.
        expect(vscode.errors).toEqual([]);
        expect(fake.invocations.map((i) => i.errorCode)).toEqual([
            "UNAVAILABLE_IN_SESSION",
            undefined,
        ]);
    });

    it("registers an action's command, which collects the input and runs the action, and refuses it in a session window as its tool", async () => {
        const collected: unknown[][] = [];
        const ran: string[] = [];
        const bound: Feature = {
            id: "bound",
            session: {
                "bound.on": "same",
                "bound.off": { unavailable: "Not in a session.", instead: "Use a local window." },
            },
            register(ctx) {
                // Window scope: the command gets only the executeCommand arguments.
                const on = action("bound.on", "bound_on");
                const recorded: typeof on = {
                    ...on,
                    run: async (input, context) => {
                        const result = await on.run(input, context);
                        ran.push(result);
                        return result;
                    },
                };
                ctx.actions.register(recorded, {
                    command: {
                        collect: async (_scope, ...args) => {
                            collected.push(args);
                            return {};
                        },
                    },
                });
                ctx.actions.register(action("bound.off", "bound_off"), {
                    command: { collect: async () => ({}) },
                });
            },
        };
        const local = fakeFeatureHost(fakeKernel());
        const [registered] = registerFeatures([bound], local.host);

        expect(registered!.commandIds).toEqual(["bound.on", "bound.off"]);
        // The command runs the action, and returns nothing: the result is the tool's.
        expect(await vscode.commands.get("bound.on")!("a", 1)).toBeUndefined();
        expect(ran).toEqual(["profiles"]);
        expect(collected).toEqual([["a", 1]]);
        expect(local.executions.map((e) => [e.command, e.success])).toEqual([["bound.on", true]]);
        expect(local.invocations).toEqual([]);

        vscode.reset();
        registerFeatures([bound], fakeFeatureHost(fakeKernel({ host: SERVERLESS_SESSION })).host);
        expect(await vscode.commands.get("bound.off")!()).toBeUndefined();
        expect(vscode.errors).toEqual([
            { message: "Not in a session. Use a local window.", actions: [] },
        ]);
        await expect(invokeTool("bound_off")).rejects.toThrow(
            /^Not in a session\. Use a local window\.$/,
        );
        await expect(invokeTool("bound_on")).resolves.toBe("session");
    });

    it("unregisters the tools of a feature that fails to register", () => {
        const fake = fakeFeatureHost(fakeKernel());
        const [registered] = registerFeatures(
            [
                {
                    id: "broken",
                    register(ctx) {
                        ctx.actions.register(action("broken.on", "broken_on"));
                        throw new Error("broken");
                    },
                },
            ],
            fake.host,
        );

        expect(registered!.error).toBeDefined();
        expect(vscode.tools.size).toBe(0);
        expect(fake.host.actions.registered()).toEqual([]);
    });
});

import { describe, expect, it, vi } from "vitest";
import path from "node:path";
import { Emitter } from "../../platform/event";
import type { GenieDetection } from "../../kernel/genie/install";
import type { GenieMode } from "../../kernel/genie/modes";
import { fakeServer, NO_REPLY, type Json } from "../../test-support/genieServer";
import type { PageMessage, PageOut } from "./pageProtocol";
import { GenieChat, type GenieEnvironment } from "./chat";
import type { TurnFile } from "./hunks";

const flush = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => {
    for (let i = 0; i < 8; i++) {
        await flush();
    }
};

const READY = { status: "ready", path: "genie", version: "0.6.0" } as GenieDetection;
const DIFF =
    "diff --git a/calc.py b/calc.py\n--- a/calc.py\n+++ b/calc.py\n@@ -1,2 +1,2 @@\n def add(a, b):\n-    return a - b\n+    return a + b\n";

function fakeSurface() {
    const messages = new Emitter<PageMessage>();
    const gone = new Emitter<void>();
    const posted: PageOut[] = [];
    return {
        surface: {
            onMessage: messages.event,
            onDidDispose: gone.event,
            visible: true,
            render: () => undefined,
            post: (m: PageOut) => {
                posted.push(m);
            },
        },
        send: (m: PageMessage) => messages.fire(m),
        close: () => gone.fire(),
        posted,
    };
}

/** Genie's two profiles: the access profile (for its models) and the default workspace. */
interface GenieProfiles {
    access?: string;
    default?: string;
}

const profileOf = (profile: string | undefined) =>
    profile === undefined ? null : { profile, host: "https://h" };

/**
 * A Genie that keeps its profiles, as the real one keeps them in its config: `databricks/workspace/read` reports
 * them, and the two writes change them. A test can replace an answer in the server's table, for a refusal.
 */
function fakeGenieProfiles(initial: GenieProfiles) {
    const state: GenieProfiles = { ...initial };
    const answers: Record<string, unknown> = {
        "databricks/workspace/read": () => ({
            accessProfile: profileOf(state.access),
            defaultWorkspace: profileOf(state.default),
            threadWorkspace: null,
            managedMcpConfiguredCount: 0,
            managedMcpNeedsSignInCount: 0,
        }),
        "account/databricks/setup": (params: Json) => {
            state.access = params.profile as string;
            return {};
        },
        "databricks/workspace/select": (params: Json) => {
            state.default = params.profile as string;
            return { writeStatus: "ok", appliedToThread: false };
        },
    };
    return { state, answers };
}

/** Genie's message for a profile it refuses, worded as its real answer is (the name substituted). */
const refusalMessage = (profile: string) =>
    `Could not configure profile \`${profile}\`:\nAI Gateway does not accept this credential (caller_not_accepted: unapproved_oauth_app). Genie Code needs an OAuth sign-in of the Databricks CLI for this workspace; personal access tokens are not supported. Run \`databricks auth login\` using the CLI in Genie's \`genie-path\` directory, then choose that profile.\nChoose a profile and retry.`;

/** Genie's answer to a sign-in it refuses: a successful result whose outcome is "rejected". */
const refused = (profile: string): Json => ({
    outcome: "rejected",
    message: refusalMessage(profile),
});

/** The writes Genie was sent to its profiles, in order. */
const PROFILE_WRITES = ["account/databricks/setup", "databricks/workspace/select"];
function writes(server: { written: Json[] }): string[] {
    return server.written
        .map((m) => m.method)
        .filter(
            (method): method is string =>
                typeof method === "string" && PROFILE_WRITES.includes(method),
        );
}

function setUp(
    options: {
        detect?: GenieDetection;
        answers?: Record<string, unknown>;
        /** Genie's profiles at the start: by default, both are the window's ("dev"). */
        genie?: GenieProfiles;
        /** The workspace connection's profile; `undefined` when signed out. The default is "dev". */
        workspace?: string;
        /** The Unity Gateway sign-in's profile; `undefined` when signed out. */
        unityGateway?: string;
        /** The answer to a confirmation, which the banner's action asks for. */
        confirm?: boolean;
        saved?: GenieMode;
        requestTimeoutMs?: number;
        /** `GENIE_HOME` in Genie's environment, when set. */
        genieHome?: string;
        /** Holds the check for Genie until it resolves, as a slow `genie --version` would. */
        gate?: Promise<unknown>;
        /** What each file's undo reports: VS Code's applied edit, or not. */
        undoResult?: "undone" | "failed" | "unsaved";
        /** Answers the conversations list; by default, the first conversation. */
        pick?: GenieEnvironment["pickThread"];
    } = {},
) {
    const profiles = fakeGenieProfiles(options.genie ?? { access: "dev", default: "dev" });
    const table: Record<string, unknown> = {
        "initialize": {},
        ...profiles.answers,
        // Genie reports the settings it started the thread with; without a mode it has its own default.
        "thread/start": (params: Json) => ({
            thread: { id: "th-1" },
            model: "genie-model",
            sandbox: params.sandbox ?? "workspace-write",
            approvalPolicy: params.approvalPolicy ?? "on-request",
            approvalsReviewer: params.approvalsReviewer ?? "auto_review",
        }),
        "turn/start": { turn: { id: "tu-1" } },
        "thread/settings/update": {},
        ...options.answers,
    };
    const server = fakeServer(table);
    const logs: string[] = [];
    const turns: unknown[] = [];
    const approvals: unknown[] = [];
    const proposed: { path: string; diff: string }[] = [];
    const undone: string[][] = [];
    const opened: string[] = [];
    const confirms: { message: string; action: string }[] = [];
    const answer = { confirm: options.confirm ?? true };
    const window = {
        workspace: "workspace" in options ? options.workspace : "dev",
        unityGateway: options.unityGateway,
    };
    const changed = new Emitter<void>();
    const notices: string[] = [];
    const signIns: string[] = [];
    let saved: GenieMode | undefined = options.saved;
    const env: GenieEnvironment = {
        cwd: "/work",
        processes: server.processes,
        version: "0.0.1",
        platform: "linux",
        detect: async () => {
            await options.gate;
            return options.detect ?? READY;
        },
        childEnv: () => ({
            PATH: "/bin",
            ...(options.genieHome === undefined ? {} : { GENIE_HOME: options.genieHome }),
        }),
        log: (line) => logs.push(line),
        unityGatewayProfile: () => window.unityGateway,
        workspaceProfile: () => window.workspace,
        onProfilesChanged: (listener) => changed.event(() => listener()),
        ...(options.requestTimeoutMs !== undefined
            ? { requestTimeoutMs: options.requestTimeoutMs }
            : {}),
        signIn: async () => {
            signIns.push("signIn");
        },
        unityGatewaySignIn: async () => {
            signIns.push("unityGatewaySignIn");
        },
        unityGatewaySignOut: async () => {
            signIns.push("unityGatewaySignOut");
        },
        confirm: async (message, action) => {
            confirms.push({ message, action });
            return answer.confirm;
        },
        savedMode: {
            get: () => saved,
            set: async (mode) => {
                saved = mode;
            },
        },
        openFile: async (file) => {
            opened.push(file);
        },
        reviewProposed: async (file) => {
            proposed.push(file);
        },
        reviewTurn: async () => undefined,
        undo: async (files: readonly TurnFile[]) => {
            undone.push(files.map((f) => f.name));
            return files.map(() => options.undoResult ?? ("undone" as const));
        },
        copy: async () => undefined,
        pickThread: options.pick ?? (async (threads) => threads[0]?.id),
        notify: (message) => notices.push(message),
        telemetry: {
            turn: (p) => turns.push(p),
            approval: (p) => approvals.push(p),
        },
    };
    const chat = new GenieChat(env);
    return {
        chat,
        server,
        table,
        profiles,
        notices,
        /** Genie's own answers, to put back after a test replaces one with a refusal. */
        genieAnswers: profiles.answers,
        logs,
        turns,
        approvals,
        proposed,
        undone,
        opened,
        confirms,
        answer,
        signIns,
        saved: () => saved,
        /** Signs the window's connection or Unity Gateway in or out: `undefined` is signed out. */
        setProfiles: (next: { workspace?: string; unityGateway?: string }) => {
            window.workspace = next.workspace;
            window.unityGateway = next.unityGateway;
            changed.fire();
        },
    };
}

describe("GenieChat setup", () => {
    it("shows the install command, and the PowerShell one on Windows, when genie isn't there", async () => {
        const { chat } = setUp({ detect: { status: "notInstalled" } });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toMatchObject({ kind: "notInstalled", windows: false });
        expect((chat.view().setup as { command: string }).command).toContain("install.sh");
        chat.dispose();
    });

    it("says when genie is too old", async () => {
        const { chat } = setUp({ detect: { status: "tooOld", path: "genie", version: "0.5.0" } });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "tooOld", version: "0.5.0", minimum: "0.6.0" });
        chat.dispose();
    });

    it("notes a Genie newer than the one the panel was tested with, and still sets up", async () => {
        const { chat } = setUp({ detect: { status: "ready", path: "genie", version: "0.7.0" } });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().newerGenie).toEqual({ tested: "0.6", version: "0.7" });
        expect(chat.view().setup).toEqual({ kind: "ready" });
        chat.dispose();
    });

    it("notes nothing for the tested version, or a patch of it", async () => {
        for (const version of ["0.6.0", "0.6.9"]) {
            const { chat } = setUp({ detect: { status: "ready", path: "genie", version } });
            const page = fakeSurface();
            chat.attach(page.surface);
            page.send({ type: "ready" });
            await settle();
            expect(chat.view().setup).toEqual({ kind: "ready" });
            expect(chat.view().newerGenie).toBeUndefined();
            chat.dispose();
        }
    });

    it("asks for a sign-in when neither Genie nor the window has a profile", async () => {
        const { chat } = setUp({ workspace: undefined, genie: {} });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "needsSignIn" });
        chat.dispose();
    });

    it("offers the window's profile for both, and writes nothing until its button is clicked", async () => {
        const { chat, server, profiles } = setUp({ workspace: "dev", genie: {} });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toMatchObject({
            kind: "confirmSetUp",
            access: "dev",
            default: "dev",
            configFile: "~/.genie/config.toml",
        });
        expect(writes(server)).toEqual([]);
        page.send({ type: "setUp" });
        await settle();
        expect(writes(server)).toEqual(["account/databricks/setup", "databricks/workspace/select"]);
        expect(server.requestsFor("account/databricks/setup")[0]?.params).toEqual({
            profile: "dev",
        });
        expect(server.requestsFor("databricks/workspace/select")[0]?.params).toEqual({
            profile: "dev",
        });
        expect(profiles.state).toEqual({ access: "dev", default: "dev" });
        expect(chat.view().setup).toEqual({ kind: "ready" });
        chat.dispose();
    });

    it("sets Unity Gateway's profile for models and the workspace's for workspace work, in that order", async () => {
        const { chat, server, profiles } = setUp({
            unityGateway: "ug",
            workspace: "dev",
            genie: {},
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toMatchObject({
            kind: "confirmSetUp",
            access: "ug",
            default: "dev",
        });
        expect(chat.view().setup).toMatchObject({
            summary:
                "Genie Code will use ug for its models and dev for workspace work (jobs, bundle deploys and MCP servers).",
        });
        page.send({ type: "setUp" });
        await settle();
        expect(writes(server)).toEqual(["account/databricks/setup", "databricks/workspace/select"]);
        expect(server.requestsFor("account/databricks/setup")[0]?.params).toEqual({
            profile: "ug",
        });
        expect(profiles.state).toEqual({ access: "ug", default: "dev" });
        chat.dispose();
    });

    it("offers only the access profile when the window has no workspace connection", async () => {
        const { chat, server, profiles } = setUp({
            workspace: undefined,
            unityGateway: "ug",
            genie: {},
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        const card = chat.view().setup;
        expect(card).toMatchObject({ kind: "confirmSetUp", access: "ug" });
        expect(card).not.toHaveProperty("default");
        expect(card).toMatchObject({ summary: "Genie Code will use ug for its models." });
        page.send({ type: "setUp" });
        await settle();
        expect(writes(server)).toEqual(["account/databricks/setup"]);
        expect(profiles.state).toEqual({ access: "ug" });
        expect(chat.view().setup).toEqual({ kind: "ready" });
        chat.dispose();
    });

    it("leaves Genie's default workspace as it is when it has one", async () => {
        const { chat, server, profiles } = setUp({ workspace: "dev", genie: { default: "other" } });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        const card = chat.view().setup;
        expect(card).toMatchObject({ kind: "confirmSetUp", access: "dev" });
        expect(card).not.toHaveProperty("default");
        page.send({ type: "setUp" });
        await settle();
        expect(writes(server)).toEqual(["account/databricks/setup"]);
        expect(profiles.state).toEqual({ access: "dev", default: "other" });
        // Genie's default is another workspace than the window's: the banner says so, once Genie is set up.
        expect(chat.view().setup).toEqual({ kind: "ready" });
        expect(chat.view().mismatch).toEqual({
            default: { current: "other", expected: "dev" },
            action: "Use dev",
        });
        chat.dispose();
    });

    it("offers only the default workspace when Genie has an access profile", async () => {
        const { chat, server, profiles } = setUp({ workspace: "dev", genie: { access: "dev" } });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        const card = chat.view().setup;
        expect(card).toMatchObject({ kind: "confirmSetUp", default: "dev" });
        expect(card).not.toHaveProperty("access");
        page.send({ type: "setUp" });
        await settle();
        expect(writes(server)).toEqual(["databricks/workspace/select"]);
        expect(profiles.state).toEqual({ access: "dev", default: "dev" });
        chat.dispose();
    });

    it("is ready when Genie has an access profile and the window has no workspace to default to", async () => {
        const { chat, server } = setUp({
            workspace: undefined,
            unityGateway: "dev",
            genie: { access: "dev" },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "ready" });
        expect(chat.view().mismatch).toBeUndefined();
        expect(writes(server)).toEqual([]);
        chat.dispose();
    });

    it("is ready, and writes nothing, when Genie already has both profiles", async () => {
        const { chat, server } = setUp({
            workspace: "dev",
            genie: { access: "dev", default: "dev" },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "ready" });
        expect(chat.view().mismatch).toBeUndefined();
        expect(writes(server)).toEqual([]);
        chat.dispose();
    });

    it("shows Genie's own message when it refuses the sign-in, and keeps the card's offer", async () => {
        const { chat, server } = setUp({
            workspace: "dev",
            genie: {},
            answers: { "account/databricks/setup": { fail: [-32000, "unapproved_oauth_app"] } },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "setUp" });
        await settle();
        expect(chat.view().setup).toEqual({
            kind: "signInRefused",
            profile: "dev",
            source: "workspace",
            message: "unapproved_oauth_app",
        });
        expect(writes(server)).toEqual(["account/databricks/setup"]);
        chat.dispose();
    });

    it("shows a refused Unity Gateway profile as Unity Gateway's sign-in, and writes nothing else", async () => {
        const { chat, server, profiles } = setUp({
            unityGateway: "rejected-ug",
            workspace: "dev",
            genie: {},
            answers: { "account/databricks/setup": refused("rejected-ug") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toMatchObject({
            kind: "confirmSetUp",
            access: "rejected-ug",
            default: "dev",
        });
        page.send({ type: "setUp" });
        await settle();
        // Genie's default isn't written once its access profile is refused, and the state names the sign-in it came from.
        expect(chat.view().setup).toEqual({
            kind: "signInRefused",
            profile: "rejected-ug",
            source: "unityGateway",
            message: refusalMessage("rejected-ug"),
            signOut: true,
        });
        expect(writes(server)).toEqual(["account/databricks/setup"]);
        expect(profiles.state).toEqual({});
        chat.dispose();
    });

    it("shows a refused workspace profile as the workspace connection's, and writes nothing else", async () => {
        const { chat, server, profiles } = setUp({
            workspace: "rejected-dev",
            genie: {},
            answers: { "account/databricks/setup": refused("rejected-dev") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "setUp" });
        await settle();
        expect(chat.view().setup).toEqual({
            kind: "signInRefused",
            profile: "rejected-dev",
            source: "workspace",
            message: refusalMessage("rejected-dev"),
        });
        expect(writes(server)).toEqual(["account/databricks/setup"]);
        expect(profiles.state).toEqual({});
        chat.dispose();
    });

    it("doesn't offer signing out of Unity Gateway when the workspace connection has the same profile", async () => {
        const { chat } = setUp({
            unityGateway: "rejected-dev",
            workspace: "rejected-dev",
            genie: {},
            answers: { "account/databricks/setup": refused("rejected-dev") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "setUp" });
        await settle();
        const setup = chat.view().setup;
        expect(setup).toMatchObject({ kind: "signInRefused", source: "unityGateway" });
        expect(setup).not.toHaveProperty("signOut");
        chat.dispose();
    });

    it("shows a refusal of the banner's change in the banner, not as a note, and writes nothing", async () => {
        const { chat, server, profiles } = setUp({
            workspace: "dev",
            genie: { access: "other", default: "other" },
            answers: { "account/databricks/setup": refused("dev") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "useWindowProfiles" });
        await settle();
        // The default isn't written after Genie refuses the access profile. The banner keeps both differences, but
        // offers no Use for the refused profile: it shows Genie's message and the actions for the workspace sign-in.
        expect(writes(server)).toEqual(["account/databricks/setup"]);
        expect(profiles.state).toEqual({ access: "other", default: "other" });
        // Genie's message is the banner's, shown once: it isn't repeated as a note.
        expect(chat.view().items).toEqual([]);
        expect(chat.view().mismatch).toEqual({
            access: { current: "other", expected: "dev" },
            default: { current: "other", expected: "dev" },
            refused: { profile: "dev", source: "workspace", message: refusalMessage("dev") },
        });
        expect(chat.view().setup).toEqual({ kind: "ready" });
        chat.dispose();
    });

    it("writes nothing when the banner is clicked again for a profile Genie refused", async () => {
        const { chat, server, profiles, confirms } = setUp({
            workspace: "dev",
            genie: { access: "other", default: "other" },
            answers: { "account/databricks/setup": refused("dev") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms).toHaveLength(1);
        // The banner no longer offers the refused profile, so a click that still arrives asks nothing and writes nothing.
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms).toHaveLength(1);
        expect(writes(server)).toEqual(["account/databricks/setup"]);
        expect(profiles.state).toEqual({ access: "other", default: "other" });
        expect(chat.view().mismatch).toMatchObject({
            refused: { profile: "dev", source: "workspace" },
        });
        expect(chat.view().mismatch).not.toHaveProperty("action");
        chat.dispose();
    });

    it("keeps the Use action for the other profile when Unity Gateway's is refused, and sets that one alone", async () => {
        const { chat, server, profiles, confirms } = setUp({
            unityGateway: "rejected-ug",
            workspace: "dev",
            genie: { access: "other", default: "other" },
            answers: { "account/databricks/setup": refused("rejected-ug") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(writes(server)).toEqual(["account/databricks/setup"]);
        expect(chat.view().mismatch).toEqual({
            access: { current: "other", expected: "rejected-ug" },
            default: { current: "other", expected: "dev" },
            action: "Use dev",
            refused: {
                profile: "rejected-ug",
                source: "unityGateway",
                message: refusalMessage("rejected-ug"),
                signOut: true,
            },
        });
        // The workspace's profile is still offered, and the click sets it alone: the refused one is not sent again.
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms.map((c) => c.action)).toEqual(["Use these profiles", "Use dev"]);
        expect(writes(server)).toEqual(["account/databricks/setup", "databricks/workspace/select"]);
        expect(server.requestsFor("databricks/workspace/select")[0]?.params).toEqual({
            profile: "dev",
        });
        expect(profiles.state).toEqual({ access: "other", default: "dev" });
        chat.dispose();
    });

    it("offers the Use action again once the window signs in to a profile Genie accepts", async () => {
        const { chat, server, profiles, confirms, setProfiles, table, genieAnswers } = setUp({
            workspace: "dev",
            genie: { access: "other", default: "other" },
            answers: { "account/databricks/setup": refused("dev") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(chat.view().mismatch).toHaveProperty("refused");

        // A sign-in to another profile is a change the banner offers as usual, and Genie accepts that one.
        table["account/databricks/setup"] = genieAnswers["account/databricks/setup"];
        setProfiles({ workspace: "ok" });
        await settle();
        expect(chat.view().mismatch).toEqual({
            access: { current: "other", expected: "ok" },
            default: { current: "other", expected: "ok" },
            action: "Use these profiles",
        });
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms.at(-1)?.action).toBe("Use these profiles");
        expect(profiles.state).toEqual({ access: "ok", default: "ok" });
        expect(chat.view().mismatch).toBeUndefined();
        expect(server.requestsFor("account/databricks/setup").map((m) => m.params)).toEqual([
            { profile: "dev" },
            { profile: "ok" },
        ]);
        chat.dispose();
    });

    it("offers the Use action again once the window signs in again to the profile Genie refused, under the same name", async () => {
        const { chat, server, profiles, confirms, setProfiles, table, genieAnswers } = setUp({
            workspace: "dev",
            genie: { access: "other", default: "dev" },
            answers: { "account/databricks/setup": refused("dev") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(chat.view().mismatch).toEqual({
            access: { current: "other", expected: "dev" },
            refused: { profile: "dev", source: "workspace", message: refusalMessage("dev") },
        });

        // Genie's message says to sign in again under that profile. Genie accepts it now, and the window signs in to
        // "dev" again: the same name, so the refusal from before must not stay.
        table["account/databricks/setup"] = genieAnswers["account/databricks/setup"];
        setProfiles({ workspace: "dev" });
        await settle();
        expect(chat.view().mismatch).toEqual({
            access: { current: "other", expected: "dev" },
            action: "Use dev",
        });
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms.map((c) => c.action)).toEqual(["Use dev", "Use dev"]);
        expect(writes(server)).toEqual(["account/databricks/setup", "account/databricks/setup"]);
        expect(profiles.state).toEqual({ access: "dev", default: "dev" });
        expect(chat.view().mismatch).toBeUndefined();
        chat.dispose();
    });

    it("offers the Use action again on Retry, which reads Genie again", async () => {
        const { chat } = setUp({
            workspace: "dev",
            genie: { access: "other", default: "dev" },
            answers: { "account/databricks/setup": refused("dev") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(chat.view().mismatch).toHaveProperty("refused");
        page.send({ type: "retry" });
        await settle();
        expect(chat.view().mismatch).toEqual({
            access: { current: "other", expected: "dev" },
            action: "Use dev",
        });
        chat.dispose();
    });

    it("shows a profile Genie accepts but doesn't show as a refusal, and doesn't offer the card again", async () => {
        const { chat, server, profiles } = setUp({
            workspace: "dev",
            genie: {},
            answers: {
                "account/databricks/setup": { outcome: "selected", defaultWorkspaceProfile: null },
            },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "setUp" });
        await settle();
        // Genie confirmed the profile, so the state says it wasn't saved, not that it was refused.
        expect(chat.view().setup).toEqual({
            kind: "signInRefused",
            profile: "dev",
            source: "workspace",
            message: "Genie Code accepted dev, but its settings don't show it.",
            accepted: true,
        });
        expect(writes(server)).toEqual(["account/databricks/setup", "databricks/workspace/select"]);
        expect(profiles.state).toEqual({ default: "dev" });
        chat.dispose();
    });

    it("runs the sign-ins from a refusal's buttons: Unity Gateway's, and the workspace's", async () => {
        const { chat, signIns } = setUp({
            unityGateway: "rejected-ug",
            workspace: "dev",
            genie: {},
            answers: { "account/databricks/setup": refused("rejected-ug") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "setUp" });
        await settle();
        page.send({ type: "unityGatewaySignIn" });
        page.send({ type: "unityGatewaySignOut" });
        page.send({ type: "signIn" });
        await settle();
        expect(signIns).toEqual(["unityGatewaySignIn", "unityGatewaySignOut", "signIn"]);
        chat.dispose();
    });

    it("offers the card on Retry once the window's profile is one Genie accepts, and its click sets it", async () => {
        const { chat, server, table, genieAnswers, setProfiles, profiles } = setUp({
            workspace: "rejected-dev",
            genie: {},
            answers: { "account/databricks/setup": refused("rejected-dev") },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "setUp" });
        await settle();
        expect(chat.view().setup).toMatchObject({ kind: "signInRefused", profile: "rejected-dev" });
        // The window switches to a profile Genie accepts. Retry reads Genie again: it still has no access profile,
        // so the card offers the new one, and nothing is written before the card's button is clicked.
        setProfiles({ workspace: "dev" });
        table["account/databricks/setup"] = genieAnswers["account/databricks/setup"];
        page.send({ type: "retry" });
        await settle();
        expect(chat.view().setup).toMatchObject({
            kind: "confirmSetUp",
            access: "dev",
            default: "dev",
        });
        expect(writes(server)).toEqual(["account/databricks/setup"]);
        page.send({ type: "setUp" });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "ready" });
        expect(profiles.state).toEqual({ access: "dev", default: "dev" });
        chat.dispose();
    });

    it("names the default workspace when Genie refuses it, and Retry offers it again", async () => {
        const { chat, server, table, genieAnswers, profiles } = setUp({
            workspace: "dev",
            genie: {},
            answers: { "databricks/workspace/select": { fail: [-32000, "not allowed here"] } },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "setUp" });
        await settle();
        expect(chat.view().setup).toEqual({
            kind: "defaultRefused",
            profile: "dev",
            message: "not allowed here",
        });
        // The access profile was set before the refusal, and is kept.
        expect(profiles.state.access).toBe("dev");
        // Genie accepts the default now: Retry offers it, and the click sets it.
        table["databricks/workspace/select"] = genieAnswers["databricks/workspace/select"];
        page.send({ type: "retry" });
        await settle();
        expect(chat.view().setup).toMatchObject({ kind: "confirmSetUp", default: "dev" });
        expect(chat.view().setup).not.toHaveProperty("access");
        page.send({ type: "setUp" });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "ready" });
        expect(server.requestsFor("account/databricks/setup")).toHaveLength(1);
        expect(server.requestsFor("databricks/workspace/select")).toHaveLength(2);
        chat.dispose();
    });

    it("puts the sign-in prompt back when the window signs out while the card shows, and the card again when it signs in", async () => {
        const { chat, server, setProfiles } = setUp({ workspace: "dev", genie: {} });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toMatchObject({ kind: "confirmSetUp" });
        setProfiles({ workspace: undefined });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "needsSignIn" });
        expect(writes(server)).toEqual([]);
        setProfiles({ workspace: "dev" });
        await settle();
        expect(chat.view().setup).toMatchObject({
            kind: "confirmSetUp",
            access: "dev",
            default: "dev",
        });
        chat.dispose();
    });

    it("names GENIE_HOME's config in the card when Genie's environment sets it", async () => {
        const { chat } = setUp({
            workspace: "dev",
            genie: {},
            genieHome: path.join("/", "genie-home"),
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toMatchObject({
            configFile: path.join("/", "genie-home", "config.toml"),
        });
        chat.dispose();
    });
});

describe("GenieChat profile banner", () => {
    it("shows Unity Gateway's sign-in after setup, and its action sets the access profile only", async () => {
        const { chat, server, profiles, confirms, setProfiles } = setUp({
            workspace: "dev",
            genie: {},
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "setUp" });
        await settle();
        expect(chat.view().mismatch).toBeUndefined();

        setProfiles({ workspace: "dev", unityGateway: "ug" });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "ready" });
        expect(chat.view().mismatch).toEqual({
            access: { current: "dev", expected: "ug" },
            action: "Use ug",
        });

        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms).toEqual([
            {
                message:
                    "Genie Code will use ug for its models. Genie saves this in its config (~/.genie/config.toml), which its terminal app uses too.",
                action: "Use ug",
            },
        ]);
        expect(writes(server)).toEqual([
            "account/databricks/setup",
            "databricks/workspace/select",
            "account/databricks/setup",
        ]);
        expect(server.requestsFor("account/databricks/setup")[1]?.params).toEqual({
            profile: "ug",
        });
        expect(server.requestsFor("databricks/workspace/select")).toHaveLength(1);
        expect(profiles.state).toEqual({ access: "ug", default: "dev" });
        expect(chat.view().mismatch).toBeUndefined();
        chat.dispose();
    });

    it("sets only the default workspace when only the default differs", async () => {
        const { chat, server, profiles, confirms } = setUp({
            workspace: "dev",
            genie: { access: "dev", default: "other" },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().mismatch).toEqual({
            default: { current: "other", expected: "dev" },
            action: "Use dev",
        });
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms).toEqual([
            {
                message:
                    "Genie Code will use dev for workspace work (jobs, bundle deploys and MCP servers). Genie saves this in its config (~/.genie/config.toml), which its terminal app uses too.",
                action: "Use dev",
            },
        ]);
        expect(writes(server)).toEqual(["databricks/workspace/select"]);
        expect(profiles.state).toEqual({ access: "dev", default: "dev" });
        expect(chat.view().mismatch).toBeUndefined();
        chat.dispose();
    });

    it("asks once, and sets both profiles when both differ, the access profile first", async () => {
        const { chat, server, profiles, confirms } = setUp({
            unityGateway: "ug",
            workspace: "dev",
            genie: { access: "old", default: "other" },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().mismatch).toEqual({
            access: { current: "old", expected: "ug" },
            default: { current: "other", expected: "dev" },
            action: "Use these profiles",
        });
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms).toHaveLength(1);
        expect(confirms[0]?.action).toBe("Use these profiles");
        expect(writes(server)).toEqual(["account/databricks/setup", "databricks/workspace/select"]);
        expect(profiles.state).toEqual({ access: "ug", default: "dev" });
        chat.dispose();
    });

    it("does nothing while a reply runs", async () => {
        const { chat, server, confirms } = setUp({
            workspace: "dev",
            genie: { access: "dev", default: "other" },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "a long task", withContext: false });
        await settle();
        expect(chat.view().busy).toBe(true);
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms).toEqual([]);
        expect(writes(server)).toEqual([]);
        chat.dispose();
    });

    it("writes nothing when the user declines the change", async () => {
        const { chat, server, profiles } = setUp({
            workspace: "dev",
            genie: { access: "dev", default: "other" },
            confirm: false,
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(writes(server)).toEqual([]);
        expect(profiles.state).toEqual({ access: "dev", default: "other" });
        expect(chat.view().mismatch).toBeDefined();
        chat.dispose();
    });

    it("shows Genie's message in the banner, not as a note, when it refuses the change", async () => {
        const { chat, server } = setUp({
            workspace: "dev",
            genie: { access: "dev", default: "other" },
            answers: { "databricks/workspace/select": { fail: [-32000, "not allowed here"] } },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(writes(server)).toEqual(["databricks/workspace/select"]);
        expect(chat.view().items).toEqual([]);
        expect(chat.view().mismatch).toEqual({
            default: { current: "other", expected: "dev" },
            refused: { profile: "dev", source: "workspace", message: "not allowed here" },
        });
        chat.dispose();
    });

    it("shows a banner change Genie doesn't answer in time as a note, since the banner shows only a refusal", async () => {
        const { chat, server } = setUp({
            workspace: "dev",
            genie: { access: "dev", default: "other" },
            answers: { "databricks/workspace/select": NO_REPLY },
            requestTimeoutMs: 30,
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "useWindowProfiles" });
        await vi.waitFor(() =>
            expect(chat.view().items.at(-1)).toMatchObject({ kind: "note", tone: "error" }),
        );
        expect(writes(server)).toEqual(["databricks/workspace/select"]);
        expect(chat.view().items.at(-1)).toMatchObject({
            text: "databricks/workspace/select didn't answer within 0 seconds",
        });
        expect(chat.view().mismatch).toEqual({
            default: { current: "other", expected: "dev" },
            action: "Use dev",
        });
        chat.dispose();
    });
});

/** The view the page was sent last, from what the surface posted. */
function lastView(posted: readonly PageOut[]) {
    return posted.flatMap((m) => (m.type === "view" ? [m.view] : [])).at(-1);
}

/** Genie's answers for a folder with one finished conversation in it, which a history load opens. */
const ONE_CONVERSATION: Record<string, unknown> = {
    "thread/list": { data: [{ id: "old", preview: "earlier", cwd: "/work" }] },
    "thread/resume": {
        thread: { id: "old" },
        sandbox: "read-only",
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
    },
    "thread/turns/list": {
        data: [
            {
                id: "tu-old",
                status: "completed",
                items: [
                    { type: "userMessage", id: "u", content: [{ type: "text", text: "hi" }] },
                    { type: "agentMessage", id: "a", text: "hello" },
                ],
            },
        ],
    },
};

describe("GenieChat conversation", () => {
    it("shows the empty state once Genie is ready, until a message is sent", async () => {
        const { chat } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().empty).toBe(true);
        expect(lastView(page.posted)?.empty).toBe(true);
        page.send({ type: "send", text: "hi", withContext: false });
        await settle();
        expect(chat.view().items.at(0)).toMatchObject({ kind: "user", text: "hi" });
        expect(chat.view().empty).toBe(false);
        expect(lastView(page.posted)?.empty).toBe(false);
        chat.dispose();
    });

    it("doesn't show the empty state while Genie is set up", async () => {
        const { chat } = setUp({ detect: { status: "notInstalled" } });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup.kind).toBe("notInstalled");
        expect(chat.view().empty).toBe(false);
        chat.dispose();
    });

    it("hides the empty state while a conversation opens, and shows it again when the list is dismissed", async () => {
        let answer: (id: string | undefined) => void = () => undefined;
        const { chat } = setUp({
            answers: ONE_CONVERSATION,
            pick: () =>
                new Promise((resolve) => {
                    answer = resolve;
                }),
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "history" });
        await settle();
        // The list is open: the conversation area is the timeline's, empty for now, with no empty state over it.
        expect(lastView(page.posted)?.empty).toBe(false);
        answer(undefined);
        await settle();
        expect(lastView(page.posted)?.empty).toBe(true);
        chat.dispose();
    });

    it("clears the conversation for a new one, and shows the empty state then", async () => {
        const { chat } = setUp({ answers: ONE_CONVERSATION });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "history" });
        await settle();
        expect(chat.view().items.length).toBeGreaterThan(0);
        expect(chat.view().empty).toBe(false);
        page.send({ type: "newConversation" });
        await settle();
        expect(chat.view().items).toEqual([]);
        expect(lastView(page.posted)).toMatchObject({ items: [], empty: true });
        chat.dispose();
    });

    it("starts a thread with the saved mode, streams a reply, groups commands and shows the edit and the changed files", async () => {
        const { chat, server, turns, saved } = setUp({ saved: "readOnly" });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "Fix calc.py", withContext: false });
        await settle();
        expect(server.requestsFor("thread/start")[0]?.params).toMatchObject({
            sandbox: "read-only",
            approvalsReviewer: "user",
        });
        expect(server.requestsFor("turn/start")[0]?.params).toEqual({
            threadId: "th-1",
            input: [{ type: "text", text: "Fix calc.py" }],
        });
        expect(chat.view().busy).toBe(true);
        server.push({
            method: "item/agentMessage/delta",
            params: { threadId: "th-1", itemId: "m1", delta: "On it" },
        });
        server.push({
            method: "item/started",
            params: {
                threadId: "th-1",
                turnId: "tu-1",
                item: { type: "commandExecution", id: "c1", command: "ls", status: "inProgress" },
            },
        });
        server.push({
            method: "item/completed",
            params: {
                threadId: "th-1",
                turnId: "tu-1",
                item: {
                    type: "commandExecution",
                    id: "c1",
                    command: "ls",
                    status: "completed",
                    exitCode: 0,
                },
            },
        });
        server.push({
            method: "item/started",
            params: {
                threadId: "th-1",
                turnId: "tu-1",
                item: { type: "commandExecution", id: "c2", command: "cat", status: "inProgress" },
            },
        });
        server.push({
            method: "item/started",
            params: {
                threadId: "th-1",
                turnId: "tu-1",
                item: {
                    type: "fileChange",
                    id: "f1",
                    status: "inProgress",
                    changes: [
                        {
                            path: "/work/calc.py",
                            kind: { type: "update" },
                            diff: "@@ -1 +1 @@\n-a\n+b\n",
                        },
                    ],
                },
            },
        });
        server.push({
            method: "turn/diff/updated",
            params: { threadId: "th-1", turnId: "tu-1", diff: DIFF },
        });
        server.push({
            method: "item/autoApprovalReview/completed",
            params: {
                threadId: "th-1",
                turnId: "tu-1",
                reviewId: "r1",
                targetItemId: "f1",
                review: { status: "approved", riskLevel: "low", rationale: "in project" },
            },
        });
        server.push({
            method: "turn/completed",
            params: {
                threadId: "th-1",
                turn: { id: "tu-1", status: "completed", durationMs: 1200 },
            },
        });
        await settle();
        const kinds = chat.view().items.map((i) => i.kind);
        expect(kinds).toEqual(["user", "agent", "steps", "edit", "review", "changes"]);
        const steps = chat.view().items.find((i) => i.kind === "steps");
        expect(steps?.kind === "steps" && steps.commands.map((c) => c.status)).toEqual([
            "done",
            "running",
        ]);
        expect(chat.view().items.find((i) => i.kind === "changes")).toMatchObject({
            files: [{ name: "calc.py", added: 1, removed: 1, undo: "available" }],
        });
        expect(chat.view().busy).toBe(false);
        expect(turns).toEqual([
            {
                status: "completed",
                durationMs: 1200,
                commands: 2,
                files: 1,
                approvals: 0,
                mode: "readOnly",
            },
        ]);
        expect(saved()).toBe("readOnly");
        chat.dispose();
    });

    it("asks in Read Only for an edit, sends the answer, and records the decision", async () => {
        const { chat, server, approvals } = setUp({ saved: "readOnly" });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "edit", withContext: false });
        await settle();
        server.push({
            method: "item/started",
            params: {
                threadId: "th-1",
                turnId: "tu-1",
                item: {
                    type: "fileChange",
                    id: "f1",
                    status: "inProgress",
                    changes: [
                        { path: "/work/a.py", kind: { type: "add" }, diff: "@@ -0,0 +1 @@\n+x\n" },
                    ],
                },
            },
        });
        server.push({
            id: 41,
            method: "item/fileChange/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "f1", reason: "write a.py" },
        });
        await settle();
        const approval = chat.view().items.find((i) => i.kind === "approval");
        expect(approval).toMatchObject({
            kind: "approval",
            approvalId: "41",
            targetId: "f1",
            request: "file",
            state: "waiting",
            summary: [{ name: "a.py", path: "/work/a.py" }],
        });
        page.send({ type: "decide", approvalId: 41, decision: "acceptForSession" });
        await settle();
        expect(server.written).toContainEqual({ id: 41, result: { decision: "acceptForSession" } });
        expect(chat.view().items.find((i) => i.kind === "approval")).toMatchObject({
            state: "approvedForSession",
        });
        expect(approvals).toEqual([
            { kind: "file", decision: "acceptForSession", mode: "readOnly" },
        ]);
        chat.dispose();
    });

    it("keeps talking to a view that is closed and shown again", async () => {
        const { chat, server } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.close();
        page.send({ type: "ready" });
        await settle();
        page.posted.length = 0;
        page.send({ type: "send", text: "again", withContext: false });
        await settle();
        server.push({
            method: "item/agentMessage/delta",
            params: { threadId: "th-1", itemId: "m", delta: "Back" },
        });
        await settle();
        expect(page.posted.some((m) => m.type === "item" && m.item.kind === "agent")).toBe(true);
        chat.dispose();
    });

    it("declines an approval when no page is left to answer it", async () => {
        const { chat, server } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "edit", withContext: false });
        await settle();
        server.push({
            id: 9,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "c" },
        });
        await settle();
        page.close();
        await settle();
        expect(server.written).toContainEqual({ id: 9, result: { decision: "decline" } });
        chat.dispose();
    });

    it("sends the editor context with the message when the chip is on", async () => {
        const { chat, server } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        chat.setContext({ file: "calc.py", startLine: 2, endLine: 3, hasSelection: true });
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "explain", withContext: true });
        await settle();
        const started = server.requestsFor("turn/start")[0]?.params as
            | { input: { text: string }[] }
            | undefined;
        const input = started?.input[0]?.text;
        expect(input).toContain("the user is looking at calc.py, lines 2-3 selected");
        expect(chat.view().items[0]).toMatchObject({ kind: "user", context: "calc.py:2-3" });
        chat.dispose();
    });

    it("changes the mode of the thread, and remembers it for the next one", async () => {
        const { chat, server, saved } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "first", withContext: false });
        await settle();
        page.send({ type: "setMode", mode: "fullAccess" });
        await settle();
        expect(server.requestsFor("thread/settings/update")[0]?.params).toMatchObject({
            threadId: "th-1",
            approvalPolicy: "never",
        });
        expect(saved()).toBe("fullAccess");
        chat.dispose();
    });

    it("undoes a file as one edit, and says so when the file changed since", async () => {
        const { chat, server, undone } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "fix", withContext: false });
        await settle();
        server.push({
            method: "turn/diff/updated",
            params: { threadId: "th-1", turnId: "tu-1", diff: DIFF },
        });
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
        });
        await settle();
        page.send({ type: "undo", turnId: "tu-1" });
        await settle();
        expect(undone).toEqual([["calc.py"]]);
        expect(chat.view().items.find((i) => i.kind === "changes")).toMatchObject({
            files: [{ undo: "undone" }],
        });
        chat.dispose();
    });

    it("shows this folder's conversation when fifty newer ones are kept in other folders", async () => {
        // Genie applies the folder before the limit, as its thread/list does: the folder's own conversation is listed
        // even though fifty newer ones are elsewhere.
        const kept = [
            ...Array.from({ length: 50 }, (_, i) => ({
                id: `elsewhere-${i}`,
                preview: "in another folder",
                updatedAt: 2000 - i,
                cwd: `/other/${i}`,
            })),
            { id: "here", preview: "this folder", updatedAt: 1, cwd: "/work" },
        ];
        const { chat } = setUp({
            answers: {
                "thread/list": (params: Json) => ({
                    data: kept
                        .filter((t) => t.cwd === params.cwd)
                        .slice(0, typeof params.limit === "number" ? params.limit : undefined),
                }),
                "thread/resume": {
                    thread: { id: "here" },
                    model: "m",
                    sandbox: "read-only",
                    approvalPolicy: "on-request",
                    approvalsReviewer: "user",
                },
                "thread/turns/list": {
                    data: [
                        {
                            id: "tu-here",
                            status: "completed",
                            items: [
                                {
                                    type: "userMessage",
                                    id: "u",
                                    content: [{ type: "text", text: "hi" }],
                                },
                                { type: "agentMessage", id: "a", text: "hello" },
                            ],
                        },
                    ],
                },
            },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "history" });
        await settle();
        expect(chat.view().items).toEqual([
            { id: "u", kind: "user", text: "hi" },
            { id: "a", kind: "agent", text: "hello", streaming: false },
        ]);
        chat.dispose();
    });

    it("resumes a conversation from history, with its turns", async () => {
        const { chat } = setUp({
            answers: {
                "thread/list": {
                    data: [
                        { id: "old", preview: "earlier", cwd: "/work" },
                        { id: "elsewhere", preview: "x", cwd: "/other" },
                    ],
                },
                "thread/resume": {
                    thread: { id: "old" },
                    model: "m",
                    sandbox: "read-only",
                    approvalPolicy: "on-request",
                    approvalsReviewer: "user",
                },
                "thread/turns/list": {
                    data: [
                        {
                            id: "tu-old",
                            status: "completed",
                            items: [
                                {
                                    type: "userMessage",
                                    id: "u",
                                    content: [{ type: "text", text: "hi" }],
                                },
                                { type: "agentMessage", id: "a", text: "hello" },
                            ],
                        },
                    ],
                },
            },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "history" });
        await settle();
        expect(chat.view().items).toEqual([
            { id: "u", kind: "user", text: "hi" },
            { id: "a", kind: "agent", text: "hello", streaming: false },
        ]);
        chat.dispose();
    });
});

describe("GenieChat, round 1", () => {
    it("shows the mode in effect before a thread exists: Genie's default for a new thread", async () => {
        const { chat } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().mode).toBe("approveForMe");
        chat.dispose();
    });

    it("holds a stop until Genie has started the turn, then sends it", async () => {
        const { chat, server } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "long task", withContext: false });
        page.send({ type: "stop" });
        await settle();
        expect(server.requestsFor("turn/start")).toHaveLength(1);
        expect(server.requestsFor("turn/interrupt")).toEqual([
            expect.objectContaining({ params: { threadId: "th-1", turnId: "tu-1" } }),
        ]);
        chat.dispose();
    });

    it("doesn't offer 'for this session' for an approval Genie wants answered each time", async () => {
        const { chat, server } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "run", withContext: false });
        await settle();
        server.push({
            id: 31,
            method: "item/commandExecution/requestApproval",
            params: {
                threadId: "th-1",
                turnId: "tu-1",
                itemId: "c",
                kind: "humanCommand",
                command: "deploy",
            },
        });
        await settle();
        const approval = chat.view().items.find((i) => i.kind === "approval");
        expect(approval).toMatchObject({ allowSession: false, commandKind: "humanCommand" });
        page.send({ type: "decide", approvalId: 31, decision: "acceptForSession" });
        await settle();
        expect(server.written).not.toContainEqual({
            id: 31,
            result: { decision: "acceptForSession" },
        });
        chat.dispose();
    });

    it("frees the panel when Genie doesn't start a turn in time, with a note", async () => {
        const { chat } = setUp({ answers: { "turn/start": NO_REPLY }, requestTimeoutMs: 30 });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "hello", withContext: false });
        await vi.waitFor(() => expect(chat.view().busy).toBe(false));
        const last = chat.view().items.at(-1) as { kind: string; text: string; tone: string };
        expect(last).toMatchObject({ kind: "note", tone: "error" });
        expect(last.text).toContain("turn/start didn't answer within 0 seconds");
        expect(last.text).toContain("The panel is free again");
        chat.dispose();
    });

    it("says when Genie doesn't list the conversations in time, and stays usable", async () => {
        const { chat } = setUp({ answers: { "thread/list": NO_REPLY }, requestTimeoutMs: 30 });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "history" });
        await vi.waitFor(() =>
            expect(chat.view().items.at(-1)).toMatchObject({ kind: "note", tone: "error" }),
        );
        expect(chat.view().busy).toBe(false);
        chat.dispose();
    });

    it("starts the thread with the mode chosen just before the message was sent", async () => {
        const { chat, server } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "setMode", mode: "approveForMe" });
        page.send({ type: "send", text: "hello", withContext: false });
        await settle();
        expect(server.requestsFor("thread/start")[0]?.params).toMatchObject({
            approvalsReviewer: "auto_review",
        });
        expect(chat.view().mode).toBe("approveForMe");
        chat.dispose();
    });

    it("starts a new thread in Approve for me when no mode was chosen", async () => {
        const { chat, server } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "hello", withContext: false });
        await settle();
        expect(server.requestsFor("thread/start")[0]?.params).toMatchObject({
            sandbox: "workspace-write",
            approvalsReviewer: "auto_review",
        });
        expect(chat.view().mode).toBe("approveForMe");
        chat.dispose();
    });

    it("shows no banner for a ready page with no default workspace, and a workspace sign-in offers it: its action sets the default alone", async () => {
        const { chat, server, profiles, confirms, setProfiles } = setUp({
            workspace: undefined,
            genie: { access: "dev" },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "ready" });
        expect(chat.view().mismatch).toBeUndefined();

        setProfiles({ workspace: "dev" });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "ready" });
        expect(chat.view().mismatch).toEqual({
            default: { expected: "dev" },
            action: "Use dev",
        });
        // The sign-in writes nothing: the banner's action does, after the confirmation.
        expect(writes(server)).toEqual([]);

        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms).toEqual([
            {
                message:
                    "Genie Code will use dev for workspace work (jobs, bundle deploys and MCP servers). Genie saves this in its config (~/.genie/config.toml), which its terminal app uses too.",
                action: "Use dev",
            },
        ]);
        expect(writes(server)).toEqual(["databricks/workspace/select"]);
        expect(server.requestsFor("account/databricks/setup")).toHaveLength(0);
        expect(profiles.state).toEqual({ access: "dev", default: "dev" });
        expect(chat.view().mismatch).toBeUndefined();
        chat.dispose();
    });

    it("shows the banner for a ready page that has lost its access profile, and its action sets the access profile alone", async () => {
        const { chat, server, profiles, confirms, setProfiles } = setUp({
            workspace: "dev",
            genie: { access: "dev", default: "dev" },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        expect(chat.view().mismatch).toBeUndefined();

        // Genie lost its access profile outside the panel. The next sign-in change reads Genie again.
        profiles.state.access = undefined;
        setProfiles({ workspace: "dev" });
        await settle();
        expect(chat.view().setup).toEqual({ kind: "ready" });
        expect(chat.view().profile).toBeUndefined();
        expect(chat.view().mismatch).toEqual({
            access: { expected: "dev" },
            action: "Use dev",
        });

        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms).toEqual([
            {
                message:
                    "Genie Code will use dev for its models. Genie saves this in its config (~/.genie/config.toml), which its terminal app uses too.",
                action: "Use dev",
            },
        ]);
        expect(writes(server)).toEqual(["account/databricks/setup"]);
        expect(server.requestsFor("databricks/workspace/select")).toHaveLength(0);
        expect(profiles.state).toEqual({ access: "dev", default: "dev" });
        expect(chat.view().mismatch).toBeUndefined();
        chat.dispose();
    });

    it("writes nothing for a missing profile until the user confirms the change", async () => {
        const { chat, server, profiles, confirms, setProfiles } = setUp({
            workspace: undefined,
            genie: { access: "dev" },
            confirm: false,
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        setProfiles({ workspace: "dev" });
        await settle();
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms).toHaveLength(1);
        expect(writes(server)).toEqual([]);
        expect(profiles.state).toEqual({ access: "dev" });
        expect(chat.view().mismatch).toBeDefined();
        chat.dispose();
    });

    it("doesn't offer a missing default while a reply runs", async () => {
        const { chat, server, confirms, setProfiles } = setUp({
            workspace: undefined,
            genie: { access: "dev" },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "a long task", withContext: false });
        await settle();
        setProfiles({ workspace: "dev" });
        await settle();
        expect(chat.view().busy).toBe(true);
        expect(chat.view().mismatch).toBeDefined();
        page.send({ type: "useWindowProfiles" });
        await settle();
        expect(confirms).toEqual([]);
        expect(writes(server)).toEqual([]);
        chat.dispose();
    });
});

describe("GenieChat, round 5", () => {
    /** Each turn/start answers with the next turn's ID: tu-1, tu-2, ... */
    const numberedTurns = () => {
        let turn = 0;
        return () => ({ turn: { id: `tu-${++turn}` } });
    };

    it("cancels the approvals waiting when Genie exits, and refuses a late Approve", async () => {
        const { chat, server, approvals } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "edit", withContext: false });
        await settle();
        server.push({
            id: 41,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "c", command: "make" },
        });
        await settle();
        server.crash();
        await settle();
        expect(chat.view().items.find((i) => i.kind === "approval")).toMatchObject({
            state: "cancelled",
        });
        expect(approvals).toContainEqual({
            kind: "command",
            decision: "cancel",
            mode: "approveForMe",
        });
        page.send({ type: "decide", approvalId: 41, decision: "accept" });
        await settle();
        expect(server.written.some((m) => m.id === 41 && "result" in m)).toBe(false);
        expect(chat.view().items.at(-1)).toMatchObject({ kind: "note", tone: "error" });
        chat.dispose();
    });

    it("cancels the approvals waiting when a stop goes unconfirmed, and keeps the changes card", async () => {
        const { chat, server, undone, approvals } = setUp({
            answers: { "turn/interrupt": NO_REPLY },
            requestTimeoutMs: 30,
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "edit", withContext: false });
        await settle();
        server.push({
            method: "turn/diff/updated",
            params: { threadId: "th-1", turnId: "tu-1", diff: DIFF },
        });
        server.push({
            id: 8,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "c" },
        });
        await settle();
        page.send({ type: "stop" });
        await vi.waitFor(() => expect(chat.view().busy).toBe(false));
        expect(server.written).toContainEqual({ id: 8, result: { decision: "cancel" } });
        expect(chat.view().items.find((i) => i.kind === "approval")).toMatchObject({
            state: "cancelled",
        });
        expect(approvals).toContainEqual(expect.objectContaining({ decision: "cancel" }));
        expect(chat.view().items.find((i) => i.kind === "changes")).toMatchObject({
            files: [{ name: "calc.py", undo: "available" }],
        });
        page.send({ type: "undo", turnId: "tu-1" });
        await settle();
        expect(undone).toEqual([["calc.py"]]);
        chat.dispose();
    });

    it("keeps the changes card and Undo when the process crashes mid-reply", async () => {
        const { chat, server, undone } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "fix", withContext: false });
        await settle();
        server.push({
            method: "turn/diff/updated",
            params: { threadId: "th-1", turnId: "tu-1", diff: DIFF },
        });
        await settle();
        server.crash();
        await settle();
        expect(chat.view().busy).toBe(false);
        expect(chat.view().items.find((i) => i.kind === "changes")).toMatchObject({
            files: [{ name: "calc.py", undo: "available" }],
        });
        page.send({ type: "undo", turnId: "tu-1" });
        await settle();
        expect(undone).toEqual([["calc.py"]]);
        chat.dispose();
    });

    it("refuses a send while the conversation loads, and tells the page the text wasn't sent", async () => {
        const { chat, server } = setUp({
            answers: {
                "thread/list": { data: [{ id: "old", preview: "earlier", cwd: "/work" }] },
                "thread/resume": NO_REPLY,
            },
            requestTimeoutMs: 200,
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "history" });
        await settle();
        page.send({ type: "send", text: "typed meanwhile", withContext: false });
        await settle();
        expect(page.posted).toContainEqual({ type: "sendResult", accepted: false });
        expect(server.requestsFor("turn/start")).toEqual([]);
        expect(chat.view().items.some((i) => i.kind === "user")).toBe(false);
        await vi.waitFor(() =>
            expect(chat.view().items.at(-1)).toMatchObject({ kind: "note", tone: "error" }),
        );
        chat.dispose();
    });

    it("tells the page a send was accepted, and refuses one sent while a reply runs", async () => {
        const { chat } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "one", withContext: false });
        page.send({ type: "send", text: "two", withContext: false });
        await settle();
        expect(page.posted.filter((m) => m.type === "sendResult")).toEqual([
            { type: "sendResult", accepted: true },
            { type: "sendResult", accepted: false },
        ]);
        expect(chat.view().items.filter((i) => i.kind === "user")).toHaveLength(1);
        chat.dispose();
    });

    it("resumes a conversation whose mode isn't one of the four as Genie's default, not the last mode", async () => {
        const { chat } = setUp({
            saved: "fullAccess",
            answers: {
                "thread/list": { data: [{ id: "old", preview: "earlier", cwd: "/work" }] },
                "thread/resume": {
                    thread: { id: "old" },
                    model: "m",
                    sandbox: "something-else",
                    approvalPolicy: "on-request",
                    approvalsReviewer: "user",
                },
                "thread/turns/list": { data: [] },
            },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "history" });
        await settle();
        expect(chat.view().mode).toBeUndefined();
        chat.dispose();
    });

    it("keeps the mode a new thread asked for when Genie's answer names no settings", async () => {
        const { chat } = setUp({
            saved: "readOnly",
            answers: { "thread/start": { thread: { id: "th-1" } } },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "hello", withContext: false });
        await settle();
        expect(chat.view().mode).toBe("readOnly");
        chat.dispose();
    });

    it("shows a mode change only once Genie accepts it, and a refusal as a note", async () => {
        const { chat, server, saved } = setUp({
            answers: { "thread/settings/update": { fail: [-32000, "sandbox is locked"] } },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "first", withContext: false });
        await settle();
        page.send({ type: "setMode", mode: "fullAccess" });
        await settle();
        expect(server.requestsFor("thread/settings/update")).toHaveLength(1);
        expect(chat.view().mode).toBe("approveForMe");
        expect(saved()).toBeUndefined();
        expect(chat.view().items.at(-1)).toMatchObject({
            kind: "note",
            tone: "error",
            text: expect.stringContaining("sandbox is locked"),
        });
        chat.dispose();
    });

    it("starts no Genie process when the panel is disposed during its check", async () => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const { chat, server } = setUp({ gate });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        chat.dispose();
        release();
        await settle();
        expect(server.starts()).toBe(0);
    });

    it("keeps the exit's stderr when Genie crashes while it starts", async () => {
        const { chat, server } = setUp({ answers: { initialize: NO_REPLY } });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        server.stderr("libssl: missing");
        server.crash();
        await settle();
        expect(chat.view().setup).toEqual({
            kind: "stopped",
            message: "Genie Code stopped (exit code 1).",
            detail: "libssl: missing",
        });
        chat.dispose();
    });

    it("refuses Undo while a reply runs", async () => {
        const { chat, server, undone } = setUp({ answers: { "turn/start": numberedTurns() } });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "one", withContext: false });
        await settle();
        server.push({
            method: "turn/diff/updated",
            params: { threadId: "th-1", turnId: "tu-1", diff: DIFF },
        });
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
        });
        await settle();
        page.send({ type: "send", text: "two", withContext: false });
        await settle();
        page.send({ type: "undo", turnId: "tu-1" });
        await settle();
        expect(undone).toEqual([]);
        expect(chat.view().items.at(-1)).toMatchObject({ kind: "note", tone: "info" });
        chat.dispose();
    });

    it("says why Conversations can't open yet, when Genie isn't ready", async () => {
        const { chat, notices } = setUp({ detect: { status: "notInstalled" } as GenieDetection });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "history" });
        await settle();
        expect(notices).toEqual([expect.stringContaining("isn't ready yet")]);
        chat.dispose();
    });

    it("doesn't finish the new reply when a stopped turn completes late", async () => {
        const { chat, server } = setUp({
            answers: { "turn/start": numberedTurns(), "turn/interrupt": NO_REPLY },
            requestTimeoutMs: 30,
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "one", withContext: false });
        await settle();
        page.send({ type: "stop" });
        await vi.waitFor(() => expect(chat.view().busy).toBe(false));
        page.send({ type: "send", text: "two", withContext: false });
        await settle();
        expect(chat.view().busy).toBe(true);
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "interrupted" } },
        });
        await settle();
        expect(chat.view().busy).toBe(true);
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-2", status: "completed" } },
        });
        await settle();
        expect(chat.view().busy).toBe(false);
        chat.dispose();
    });

    it("keeps the panel busy when turn/start times out after Genie has started the reply, so Stop reaches it", async () => {
        const { chat, server } = setUp({
            answers: { "turn/start": NO_REPLY, "turn/interrupt": {} },
            requestTimeoutMs: 30,
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "long task", withContext: false });
        await settle();
        server.push({
            method: "item/started",
            params: { threadId: "th-1", turnId: "tu-9", item: { type: "agentMessage", id: "m" } },
        });
        await vi.waitFor(() =>
            expect(chat.view().items.at(-1)).toMatchObject({ kind: "note", tone: "error" }),
        );
        expect(chat.view().busy).toBe(true);
        page.send({ type: "stop" });
        await settle();
        expect(server.requestsFor("turn/interrupt")).toEqual([
            expect.objectContaining({ params: { threadId: "th-1", turnId: "tu-9" } }),
        ]);
        chat.dispose();
    });

    it("says when VS Code didn't apply an Undo, and keeps the file's Undo, so the note's Try again works", async () => {
        const { chat, server, undone } = setUp({ undoResult: "failed" });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "fix", withContext: false });
        await settle();
        server.push({
            method: "turn/diff/updated",
            params: { threadId: "th-1", turnId: "tu-1", diff: DIFF },
        });
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
        });
        await settle();
        page.send({ type: "undo", turnId: "tu-1" });
        await settle();
        expect(chat.view().items.find((i) => i.kind === "changes")).toMatchObject({
            files: [{ undo: "available" }],
        });
        expect(chat.view().items.at(-1)).toMatchObject({
            kind: "note",
            tone: "error",
            text: expect.stringContaining("VS Code didn't apply"),
        });
        page.send({ type: "undo", turnId: "tu-1" });
        await settle();
        expect(undone).toEqual([["calc.py"], ["calc.py"]]);
        chat.dispose();
    });

    it("keeps the Undo of a file with unsaved edits, so the note's undo again works", async () => {
        const { chat, server, undone } = setUp({ undoResult: "unsaved" });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "fix", withContext: false });
        await settle();
        server.push({
            method: "turn/diff/updated",
            params: { threadId: "th-1", turnId: "tu-1", diff: DIFF },
        });
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
        });
        await settle();
        page.send({ type: "undo", turnId: "tu-1" });
        await settle();
        expect(chat.view().items.find((i) => i.kind === "changes")).toMatchObject({
            files: [{ undo: "unsaved" }],
        });
        expect(chat.view().items.at(-1)).toMatchObject({
            kind: "note",
            tone: "error",
            text: expect.stringContaining("then undo again"),
        });
        page.send({ type: "undo", turnId: "tu-1" });
        await settle();
        expect(undone).toEqual([["calc.py"], ["calc.py"]]);
        chat.dispose();
    });
});

describe("GenieChat, round 6", () => {
    it("cancels the approvals of a turn that completes, and refuses a late Approve", async () => {
        const { chat, server, approvals } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "edit", withContext: false });
        await settle();
        server.push({
            id: 41,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "c", command: "make" },
        });
        server.push({
            method: "turn/completed",
            params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
        });
        await settle();
        expect(chat.view().items.find((i) => i.kind === "approval")).toMatchObject({
            state: "cancelled",
        });
        expect(approvals).toContainEqual({
            kind: "command",
            decision: "cancel",
            mode: "approveForMe",
        });
        page.send({ type: "decide", approvalId: 41, decision: "accept" });
        await settle();
        expect(server.written.filter((m) => m.id === 41)).toEqual([]);
        expect(chat.view().items.find((i) => i.kind === "approval")).toMatchObject({
            state: "cancelled",
        });
        expect(chat.view().items.at(-1)).toMatchObject({
            kind: "note",
            tone: "error",
            text: expect.stringContaining("no longer waiting"),
        });
        chat.dispose();
    });

    it("refuses a new conversation while the conversation loads, with a note, and shows the one it opens", async () => {
        const { chat } = setUp({
            answers: {
                "thread/list": { data: [{ id: "old", preview: "earlier", cwd: "/work" }] },
                "thread/resume": {
                    thread: { id: "old" },
                    sandbox: "read-only",
                    approvalPolicy: "on-request",
                    approvalsReviewer: "user",
                },
                "thread/turns/list": {
                    data: [
                        {
                            id: "tu-old",
                            status: "completed",
                            items: [
                                {
                                    type: "userMessage",
                                    id: "u",
                                    content: [{ type: "text", text: "hi" }],
                                },
                                { type: "agentMessage", id: "a", text: "hello" },
                            ],
                        },
                    ],
                },
            },
        });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "history" });
        page.send({ type: "newConversation" });
        expect(chat.view().items.at(-1)).toMatchObject({
            kind: "note",
            text: expect.stringContaining("opening a conversation"),
        });
        await settle();
        expect(chat.view().items).toEqual([
            { id: "u", kind: "user", text: "hi" },
            { id: "a", kind: "agent", text: "hello", streaming: false },
        ]);
        chat.dispose();
    });
});

describe("GenieChat when the panel is turned off", () => {
    it("ends the session: Genie's process stops, and a page that opens again starts it afresh with the conversation", async () => {
        const { chat, server } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "first", withContext: false });
        await settle();
        expect(server.starts()).toBe(1);

        chat.endSession();
        await settle();
        expect(server.kills()).toBe(1);
        expect(chat.view()).toMatchObject({ setup: { kind: "checking" }, busy: false });
        // The reply was still running, so its stop is said; the conversation is kept.
        expect(chat.view().items.map((i) => i.kind)).toEqual(["user", "note"]);

        // The next page to say it's ready starts Genie, which resumes the thread the conversation was in.
        const again = fakeSurface();
        chat.attach(again.surface);
        again.send({ type: "ready" });
        await settle();
        expect(server.starts()).toBe(2);
        expect(chat.view().setup).toMatchObject({ kind: "ready" });
        expect(chat.view().items[0]).toMatchObject({ kind: "user", text: "first" });
        chat.dispose();
    });

    it("cancels the approvals it waited for, and stops a reply in progress with a note", async () => {
        const { chat, server, approvals } = setUp();
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();
        page.send({ type: "send", text: "edit", withContext: false });
        await settle();
        server.push({
            id: 41,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "th-1", turnId: "tu-1", itemId: "c", command: "make" },
        });
        await settle();

        chat.endSession();
        await settle();
        expect(server.kills()).toBe(1);
        expect(chat.view().items.find((i) => i.kind === "approval")).toMatchObject({
            state: "cancelled",
        });
        expect(chat.view().items.at(-1)).toMatchObject({
            kind: "note",
            text: "Genie Code is off, so the reply was stopped.",
        });
        expect(approvals).toContainEqual({
            kind: "command",
            decision: "cancel",
            mode: "approveForMe",
        });
        expect(chat.view().busy).toBe(false);
        chat.dispose();
    });

    it("starts no Genie for a setup that was under way when the panel was turned off", async () => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const { chat, server } = setUp({ gate });
        const page = fakeSurface();
        chat.attach(page.surface);
        page.send({ type: "ready" });
        await settle();

        chat.endSession();
        release();
        await settle();
        expect(server.starts()).toBe(0);
        expect(chat.view().setup).toMatchObject({ kind: "checking" });
        chat.dispose();
    });
});

import fs from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerFeatures } from "../../kernel/feature";
import type { GenieDetection } from "../../kernel/genie/install";
import { UserFacingError } from "../../platform/errors";
import { fakeFeatureHost, fakeKernel, fakeLog, fakeSettings } from "../../test-support/fakes";
import { SERVERLESS_SESSION } from "../../test-support/sessionEnv";
import { useTempDirs } from "../../test-support/tempDir";
import { commands, host as vscodeHost } from "../../test-support/vscode";
import { genie } from "./index";
import { openGenieTerminal, type GenieTerminalEnvironment, type SignedInProfile } from "./terminal";

const tempDir = useTempDirs();

const READY: GenieDetection = { status: "ready", path: "/opt/genie/bin/genie", version: "0.6.0" };
const UNITY_GATEWAY: SignedInProfile = {
    profile: "unity-gateway",
    host: "https://gateway-workspace.example.com",
    workspaceId: "1111111111",
};
const WORKSPACE: SignedInProfile = {
    profile: "workspace",
    host: "https://fake-workspace.example.com",
    workspaceId: "2222222222",
};

/** The child environment as `kernel.childEnv()` gives it in a window signed in with `workspace`. */
function childEnv(extra: Record<string, string> = {}): Record<string, string> {
    return {
        PATH: "/usr/bin",
        HOME: "/home/me",
        DATABRICKS_CONFIG_FILE: "/home/me/.databrickscfg",
        DATABRICKS_HOST: WORKSPACE.host,
        DATABRICKS_CONFIG_PROFILE: "workspace",
        DATABRICKS_CLI_UPSTREAM: "databricks-vscode-terminal",
        BUNDLE_VAR_env: "dev",
        ...extra,
    };
}

/** The command's environment: a ready Genie, both sign-ins, and a home and folder of the test's own. */
function environment(overrides: Partial<GenieTerminalEnvironment> = {}) {
    const home = tempDir();
    const folder = tempDir().dir;
    const copied: string[] = [];
    const log = fakeLog();
    const signIn = vi.fn(async () => {});
    const openDocs = vi.fn(async () => {});
    const env: GenieTerminalEnvironment = {
        folder,
        platform: "linux",
        home: home.dir,
        detect: async () => READY,
        childEnv: () => childEnv(),
        unityGateway: () => UNITY_GATEWAY,
        workspace: () => WORKSPACE,
        signIn,
        copy: async (text) => {
            copied.push(text);
        },
        openDocs,
        log,
        ...overrides,
    };
    return {
        env,
        home,
        folder,
        copied,
        signIn,
        openDocs,
        layer: home.path(".genie", "databricks-vscode.config.toml"),
        warnings: () => log.entries.filter((e) => e.level === "warn").map((e) => e.message),
    };
}

/** The error `openGenieTerminal` rejects with. */
async function failure(env: GenieTerminalEnvironment): Promise<UserFacingError> {
    const error: unknown = await openGenieTerminal(env).then(
        () => undefined,
        (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(UserFacingError);
    return error as UserFacingError;
}

function readLayer(file: string): Record<string, unknown> {
    return parse(fs.readFileSync(file, "utf8"));
}

describe("Open Genie Code in terminal", () => {
    beforeEach(() => vscodeHost.reset());

    it("runs genie -p databricks-vscode in the folder, as the terminal's process, shown", async () => {
        const s = environment();
        await openGenieTerminal(s.env);
        expect(vscodeHost.terminals).toHaveLength(1);
        const terminal = vscodeHost.terminals[0]!;
        expect(terminal.creationOptions).toMatchObject({
            name: "Genie Code",
            shellPath: "/opt/genie/bin/genie",
            shellArgs: ["-p", "databricks-vscode"],
            cwd: s.folder,
            // Hidden until shown, so the Python extension doesn't type its activation into Genie; not restored on reload.
            hideFromUser: true,
            isTransient: true,
        });
        expect(terminal.shown).toBe(1);
    });

    it("gives Genie exactly its environment: no extension's collection, no connection, the config file kept", async () => {
        const s = environment();
        await openGenieTerminal(s.env);
        const options = vscodeHost.terminals[0]!.creationOptions;
        expect(options.strictEnv).toBe(true);
        expect(options.env).toEqual({
            PATH: "/usr/bin",
            HOME: "/home/me",
            DATABRICKS_CONFIG_FILE: "/home/me/.databrickscfg",
            TERM_PROGRAM: "vscode",
            COLORTERM: "truecolor",
        });
    });

    it("writes the layer in ~/.genie: Unity Gateway's profile for the models, the workspace's as the default", async () => {
        const s = environment();
        await openGenieTerminal(s.env);
        expect(readLayer(s.layer)).toMatchObject({
            model_provider: "databricks",
            model_providers: {
                databricks: {
                    base_url:
                        "https://gateway-workspace.example.com/ai-gateway/clients/genie-cli/openai/v1",
                    auth: { args: expect.arrayContaining(["--profile", "unity-gateway"]) },
                    http_headers: { "x-databricks-workspace-id": "1111111111" },
                },
            },
            workspaces: { default_workspace_profile: "workspace" },
        });
        if (process.platform !== "win32") {
            expect(fs.statSync(s.layer).mode & 0o777).toBe(0o600);
        }
    });

    it("leaves the user's own config.toml as it is", async () => {
        const s = environment();
        const own = s.home.write(".genie/config.toml", 'model_provider = "openai"\n');
        await openGenieTerminal(s.env);
        expect(fs.readFileSync(own, "utf8")).toBe('model_provider = "openai"\n');
        expect(fs.readdirSync(path.dirname(own)).sort()).toEqual([
            "config.toml",
            "databricks-vscode.config.toml",
        ]);
    });

    it("uses the workspace connection's profile for the models without a Unity Gateway sign-in", async () => {
        const s = environment({ unityGateway: () => undefined });
        await openGenieTerminal(s.env);
        expect(readLayer(s.layer)).toMatchObject({
            model_providers: {
                databricks: {
                    base_url:
                        "https://fake-workspace.example.com/ai-gateway/clients/genie-cli/openai/v1",
                    auth: { args: expect.arrayContaining(["--profile", "workspace"]) },
                },
            },
            workspaces: { default_workspace_profile: "workspace" },
        });
    });

    it("names no default workspace with only a Unity Gateway sign-in", async () => {
        const s = environment({ workspace: () => undefined });
        await openGenieTerminal(s.env);
        expect(readLayer(s.layer).workspaces).toBeUndefined();
    });

    it("writes the layer in GENIE_HOME when Genie's environment sets it", async () => {
        const genieHome = tempDir().path("genie-home");
        const s = environment({ childEnv: () => childEnv({ GENIE_HOME: genieHome }) });
        await openGenieTerminal(s.env);
        expect(fs.existsSync(path.join(genieHome, "databricks-vscode.config.toml"))).toBe(true);
        expect(fs.existsSync(s.layer)).toBe(false);
    });

    it("keeps what Genie saved in the layer, and updates the profiles", async () => {
        const s = environment();
        s.home.write(
            ".genie/databricks-vscode.config.toml",
            '[projects."/work/project"]\ntrust_level = "trusted"\n\n[workspaces]\ndefault_workspace_profile = "old"\n',
        );
        await openGenieTerminal(s.env);
        expect(readLayer(s.layer)).toMatchObject({
            projects: { "/work/project": { trust_level: "trusted" } },
            workspaces: { default_workspace_profile: "workspace" },
        });
    });

    it("uses ~/.genie when GENIE_HOME is empty", async () => {
        const s = environment({ childEnv: () => childEnv({ GENIE_HOME: "" }) });
        await openGenieTerminal(s.env);
        expect(fs.existsSync(s.layer)).toBe(true);
    });

    it("replaces a layer that isn't TOML, and logs that it did", async () => {
        const s = environment();
        s.home.write(".genie/databricks-vscode.config.toml", "not = = toml [");
        await openGenieTerminal(s.env);
        expect(readLayer(s.layer)).toMatchObject({
            workspaces: { default_workspace_profile: "workspace" },
        });
        expect(s.warnings()).toEqual([`${s.layer} wasn't valid TOML: it is replaced`]);
        expect(vscodeHost.terminals).toHaveLength(1);
    });

    it("leaves an unchanged layer as it is", async () => {
        const s = environment();
        await openGenieTerminal(s.env);
        fs.utimesSync(s.layer, new Date(0), new Date(0));
        await openGenieTerminal(s.env);
        expect(fs.statSync(s.layer).mtimeMs).toBe(0);
        expect(vscodeHost.terminals).toHaveLength(2);
    });

    it("opens a Genie newer than the tested one, and logs that it is newer", async () => {
        const s = environment({
            detect: async () => ({
                status: "ready",
                path: "/opt/genie/bin/genie",
                version: "0.7.0",
            }),
        });
        await openGenieTerminal(s.env);
        expect(vscodeHost.terminals).toHaveLength(1);
        expect(s.warnings()).toEqual([expect.stringContaining("0.7.0 is newer than 0.6.0")]);
    });

    it("logs no warning for the tested Genie", async () => {
        const s = environment();
        await openGenieTerminal(s.env);
        expect(s.warnings()).toEqual([]);
    });

    it("asks to sign in without a sign-in, and opens nothing", async () => {
        const s = environment({ unityGateway: () => undefined, workspace: () => undefined });
        const error = await failure(s.env);
        expect(error.code).toBe("GENIE_NO_SIGN_IN");
        expect(error.actions.map((a) => a.title)).toEqual(["Sign in"]);
        await error.actions[0]!.run();
        expect(s.signIn).toHaveBeenCalledOnce();
        expect(vscodeHost.terminals).toEqual([]);
        expect(fs.existsSync(s.layer)).toBe(false);
    });

    it("shows the install command when Genie isn't installed, and opens nothing", async () => {
        const s = environment({ detect: async () => ({ status: "notInstalled" }) });
        const error = await failure(s.env);
        expect(error.code).toBe("GENIE_NOT_INSTALLED");
        expect(error.userMessage).toContain("install.sh | bash");
        expect(error.actions.map((a) => a.title)).toEqual([
            "Copy install command",
            "Open documentation",
        ]);
        await error.actions[0]!.run();
        await error.actions[1]!.run();
        expect(s.copied).toEqual([expect.stringContaining("install.sh | bash")]);
        expect(s.openDocs).toHaveBeenCalledOnce();
        expect(vscodeHost.terminals).toEqual([]);
        expect(fs.existsSync(s.layer)).toBe(false);
    });

    it("shows the PowerShell install command on Windows", async () => {
        const s = environment({
            platform: "win32",
            detect: async () => ({ status: "notInstalled" }),
        });
        const error = await failure(s.env);
        expect(error.userMessage).toContain("install.ps1 | iex");
        await error.actions[0]!.run();
        expect(s.copied).toEqual([expect.stringContaining("install.ps1 | iex")]);
    });

    it("asks to update a Genie older than the minimum", async () => {
        const s = environment({
            detect: async () => ({
                status: "tooOld",
                path: "/opt/genie/bin/genie",
                version: "0.5.2",
            }),
        });
        const error = await failure(s.env);
        expect(error.code).toBe("GENIE_TOO_OLD");
        expect(error.userMessage).toContain("0.5.2 is older than 0.6.0");
        await error.actions[0]!.run();
        expect(s.copied).toEqual(["genie update"]);
        expect(vscodeHost.terminals).toEqual([]);
    });

    it("says so when Genie's version can't be read", async () => {
        const s = environment({
            detect: async () => ({
                status: "unreadable",
                path: "/opt/genie/bin/genie",
                output: "garbage\n",
            }),
        });
        const error = await failure(s.env);
        expect(error.code).toBe("GENIE_UNREADABLE");
        expect(error.userMessage).toContain("/opt/genie/bin/genie: garbage");
    });

    it("asks for a folder first", async () => {
        const s = environment({ folder: "" });
        expect((await failure(s.env)).code).toBe("GENIE_NO_FOLDER");
        expect(vscodeHost.terminals).toEqual([]);
    });

    it("refuses a GENIE_HOME that isn't absolute, rather than write the layer elsewhere", async () => {
        const s = environment({ childEnv: () => childEnv({ GENIE_HOME: "~/genie" }) });
        expect((await failure(s.env)).code).toBe("GENIE_HOME_NOT_ABSOLUTE");
        expect(vscodeHost.terminals).toEqual([]);
    });

    it("opens nothing when the layer can't be written", async () => {
        const blocked = tempDir().write("not-a-folder", "a file");
        const s = environment({ childEnv: () => childEnv({ GENIE_HOME: blocked }) });
        const error = await failure(s.env);
        expect(error.code).toBe("GENIE_LAYER_NOT_WRITTEN");
        expect(error.userMessage).toContain(path.join(blocked, "databricks-vscode.config.toml"));
        expect(vscodeHost.terminals).toEqual([]);
    });
});

describe("Open Genie Code in terminal, in a session window", () => {
    beforeEach(() => vscodeHost.reset());

    it("is unavailable in a session window, and opens nothing", async () => {
        const kernel = fakeKernel({
            host: SERVERLESS_SESSION,
            settings: fakeSettings({ "databricks.experiments.optInto": ["views.genie"] }),
        });
        registerFeatures([genie], fakeFeatureHost(kernel).host);
        await commands.executeCommand("databricks.genie.openInTerminal");
        expect(vscodeHost.errors.map((e) => e.message)).toEqual([
            expect.stringContaining("a session window has neither"),
        ]);
        expect(vscodeHost.terminals).toEqual([]);
    });
});

import fs from "node:fs/promises";
import path from "node:path";
import { window, type TerminalOptions } from "vscode";
import { genieTerminalEnv } from "../../kernel/genie/env";
import {
    GENIE_INSTALL_COMMAND,
    GENIE_INSTALL_COMMAND_WINDOWS,
    isNewerThanTested,
    MINIMUM_GENIE_VERSION,
    TESTED_GENIE_VERSION,
    type GenieDetection,
} from "../../kernel/genie/install";
import {
    GENIE_LAYER,
    GENIE_LAYER_FILE,
    mergeLayer,
    type LayerProfiles,
} from "../../kernel/genie/layer";
import { UserFacingError } from "../../platform/errors";
import type { Logger } from "../../platform/log";

/** The terminal's name, as its tab shows it. */
const GENIE_TERMINAL_NAME = "Genie Code";

/** A sign-in of the window: its profile, and the workspace that profile signs in to. */
export interface SignedInProfile {
    /** Undefined only for a session window's connection, where the command isn't available. */
    readonly profile?: string;
    readonly host: string;
    readonly workspaceId?: string;
}

/** What "Open Genie Code in terminal" needs from the editor and the kernel (`index.ts` builds it). */
export interface GenieTerminalEnvironment {
    /** The window's first folder, where Genie runs; "" without one. */
    readonly folder: string;
    readonly platform: NodeJS.Platform;
    /** The user's home folder: Genie keeps its config in `~/.genie`, unless `GENIE_HOME` names another folder. */
    readonly home: string;
    /** The terminal tab's icon. */
    readonly iconPath?: TerminalOptions["iconPath"];
    detect(): Promise<GenieDetection>;
    /** The child environment, as `kernel.childEnv()` gives it. */
    childEnv(): Readonly<Record<string, string>>;
    /** The Unity Gateway sign-in, when signed in: Genie's models are its workspace's. */
    unityGateway(): SignedInProfile | undefined;
    /** The workspace connection, when signed in. */
    workspace(): SignedInProfile | undefined;
    signIn(): Promise<void>;
    copy(text: string): Promise<void>;
    openDocs(): Promise<void>;
    readonly log: Logger;
}

/**
 * Opens Genie Code CLI's terminal app in a VS Code terminal, in the window's folder, with the window's profiles:
 * Unity Gateway's for Genie's models when signed in, else the workspace connection's, and the workspace
 * connection's as Genie's default workspace. They are written to Genie's config layer for the extension
 * (`kernel/genie/layer.ts`), which `genie -p` reads over the user's own config without changing it.
 *
 * The terminal runs `genie` itself, not a shell, so it closes when Genie exits, and no shell profile adds variables.
 * Its environment is exactly `genieTerminalEnv` (`strictEnv`): VS Code doesn't merge its own environment or apply
 * any extension's environment collection, so neither the editor's nor an extension's `DATABRICKS_*` variables reach
 * Genie. Each run opens a new terminal with its own Genie, as running `genie` in a new terminal does.
 */
export async function openGenieTerminal(env: GenieTerminalEnvironment): Promise<void> {
    if (env.folder === "") {
        throw new UserFacingError("GENIE_NO_FOLDER", "Open a folder to use Genie Code in it.");
    }
    const detection = await env.detect();
    const genie = ready(detection, env);
    if (
        detection.status === "ready" &&
        isNewerThanTested(detection.version, TESTED_GENIE_VERSION)
    ) {
        // The layer copies the provider keys Genie 0.6.0 writes, which a newer Genie may read differently.
        env.log.warn(
            `Genie Code ${detection.version} is newer than ${TESTED_GENIE_VERSION}, which the layer was tested with`,
        );
    }
    const profiles = windowProfiles(env);
    const terminalEnv = genieTerminalEnv(env.childEnv());
    const layer = await writeLayer(genieHome(terminalEnv, env.home), profiles, env.log);
    env.log.info(
        `Opening Genie Code in a terminal: ${genie} -p ${GENIE_LAYER} in ${env.folder}, with ${layer}: ` +
            `models from profile ${profiles.access.profile}, default workspace ${profiles.defaultWorkspace ?? "(none)"}`,
    );
    const terminal = window.createTerminal({
        name: GENIE_TERMINAL_NAME,
        shellPath: genie,
        shellArgs: ["-p", GENIE_LAYER],
        cwd: env.folder,
        env: terminalEnv,
        strictEnv: true,
        // Until `show()`, as the bundle init wizard's terminal: the Python extension doesn't type its environment's
        // activation into a terminal created hidden, where it would land in Genie's prompt.
        hideFromUser: true,
        // A reload doesn't restart Genie in a restored terminal: the layer is written when the command runs.
        isTransient: true,
        ...(env.iconPath !== undefined ? { iconPath: env.iconPath } : {}),
    });
    terminal.show();
}

/** The path of a `genie` that can run, or the error that says how to get one. */
function ready(detection: GenieDetection, env: GenieTerminalEnvironment): string {
    switch (detection.status) {
        case "ready":
            return detection.path;
        case "notInstalled": {
            const command =
                env.platform === "win32" ? GENIE_INSTALL_COMMAND_WINDOWS : GENIE_INSTALL_COMMAND;
            throw new UserFacingError(
                "GENIE_NOT_INSTALLED",
                `Genie Code isn't installed. Install it in a terminal, then run this again: ${command}`,
                {
                    actions: [
                        { title: "Copy install command", run: () => env.copy(command) },
                        { title: "Open documentation", run: () => env.openDocs() },
                    ],
                },
            );
        }
        case "tooOld":
            throw new UserFacingError(
                "GENIE_TOO_OLD",
                `Genie Code ${detection.version} is older than ${MINIMUM_GENIE_VERSION}, which this needs. ` +
                    "Update it in a terminal with genie update, then run this again.",
                {
                    actions: [
                        { title: "Copy update command", run: () => env.copy("genie update") },
                    ],
                },
            );
        case "unreadable":
            throw new UserFacingError(
                "GENIE_UNREADABLE",
                `Couldn't read the version of Genie Code at ${detection.path}: ${detection.output.trim()}`,
            );
    }
}

/** The window's profiles for Genie, or the error that asks the user to sign in. */
function windowProfiles(env: GenieTerminalEnvironment): LayerProfiles {
    const workspace = env.workspace();
    const access = env.unityGateway() ?? workspace;
    if (access?.profile === undefined) {
        throw new UserFacingError(
            "GENIE_NO_SIGN_IN",
            "Sign in to a Databricks workspace to use Genie Code. Genie then uses that sign-in.",
            { actions: [{ title: "Sign in", run: () => env.signIn() }] },
        );
    }
    return {
        access: {
            profile: access.profile,
            host: access.host,
            ...(access.workspaceId !== undefined ? { workspaceId: access.workspaceId } : {}),
        },
        ...(workspace?.profile !== undefined ? { defaultWorkspace: workspace.profile } : {}),
    };
}

/**
 * Genie's config folder: `GENIE_HOME` when Genie's environment sets it, else `~/.genie`. A `GENIE_HOME` that isn't
 * absolute is refused: Genie doesn't expand `~` in it, and a relative one depends on the folder each process starts
 * in, so the layer could be written where Genie doesn't read it.
 */
function genieHome(env: Readonly<Record<string, string>>, home: string): string {
    const configured = env.GENIE_HOME;
    if (configured === undefined || configured === "") {
        return path.join(home, ".genie");
    }
    if (!path.isAbsolute(configured)) {
        throw new UserFacingError(
            "GENIE_HOME_NOT_ABSOLUTE",
            `GENIE_HOME is "${configured}", which isn't an absolute path. Set it to a full path, or unset it, and reload the window.`,
        );
    }
    return configured;
}

/** Writes the layer for `profiles` in `genieHome`, keeping Genie's own keys in it, and returns its path. */
async function writeLayer(
    genieHome: string,
    profiles: LayerProfiles,
    log: Logger,
): Promise<string> {
    const file = path.join(genieHome, GENIE_LAYER_FILE);
    try {
        const current = await readIfExists(file);
        const merged = mergeLayer(current, profiles);
        if (merged.replacedInvalid) {
            log.warn(`${file} wasn't valid TOML: it is replaced`);
        }
        if (merged.text !== current) {
            await fs.mkdir(genieHome, { recursive: true });
            // Readable by the user only, as Genie keeps its config.toml: it names the user's profiles and workspaces.
            // The mode applies when the file is created.
            await fs.writeFile(file, merged.text, { encoding: "utf8", mode: 0o600 });
        }
    } catch (error) {
        throw new UserFacingError(
            "GENIE_LAYER_NOT_WRITTEN",
            `Couldn't write Genie Code's config for this window, ${file}: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
        );
    }
    return file;
}

async function readIfExists(file: string): Promise<string | undefined> {
    try {
        return await fs.readFile(file, "utf8");
    } catch (error) {
        if ((error as { code?: unknown }).code === "ENOENT") {
            return undefined;
        }
        throw error;
    }
}

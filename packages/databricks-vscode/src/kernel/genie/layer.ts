import { parse, stringify } from "smol-toml";

/**
 * Genie Code CLI's config layer for the window's profiles: `$GENIE_HOME/databricks-vscode.config.toml`, which
 * `genie -p databricks-vscode` reads over the user's `config.toml`, key by key, and leaves that file as it is.
 *
 * The layer has to hold a whole provider, not only the profile: under `-p` Genie saves its own state into the layer
 * (folder trust, its TUI's flags), and it checks the layer on its own when it does, so a layer without the provider's
 * `command` fails that save. Those keys of Genie's are kept when the extension updates the layer.
 */

/** The `-p` value. A plain name: Genie refuses a path, so the file is in `GENIE_HOME`. */
export const GENIE_LAYER = "databricks-vscode";

/** The layer's file name in `GENIE_HOME`. */
export const GENIE_LAYER_FILE = `${GENIE_LAYER}.config.toml`;

/** A profile Genie uses for its models: the provider's auth command signs in with it. */
interface AccessProfile {
    readonly profile: string;
    readonly host: string;
    /** Sent as `x-databricks-workspace-id`, as Genie's own setup does. Missing when the workspace didn't send one. */
    readonly workspaceId?: string;
}

/** The window's profiles, as Genie's layer names them. */
export interface LayerProfiles {
    /** Genie's access workspace: its models are this workspace's AI Gateway's. */
    readonly access: AccessProfile;
    /** Genie's default workspace: jobs, bundles and SQL. None when the window has no workspace connection. */
    readonly defaultWorkspace?: string;
}

/** The provider's key, in `model_providers` and as `model_provider`: the one Genie's own setup writes. */
const PROVIDER = "databricks";

/**
 * The provider Genie 0.6.0's setup writes for a profile (`account/databricks/setup`): Genie builds the URL as
 * `<host>/ai-gateway/clients/genie-cli/openai/v1`, and signs in with the Databricks CLI it bundles. The values are
 * Genie's own, so a newer Genie that changes them is a change to make here (`TESTED_GENIE_VERSION`).
 */
function provider(access: AccessProfile): Record<string, unknown> {
    return {
        name: "Unity Gateway",
        base_url: `${new URL(access.host).origin}/ai-gateway/clients/genie-cli/openai/v1`,
        wire_api: "responses",
        auth: {
            command: "databricks",
            args: [
                "auth",
                "token",
                "--profile",
                access.profile,
                "--timeout",
                "15s",
                "--output",
                "text",
            ],
            timeout_ms: 60_000,
            refresh_interval_ms: 900_000,
        },
        ...(access.workspaceId !== undefined
            ? { http_headers: { "x-databricks-workspace-id": access.workspaceId } }
            : {}),
    };
}

/** What `mergeLayer` gives: the layer's text, and whether the old text was replaced because it wasn't TOML. */
export interface MergedLayer {
    readonly text: string;
    readonly replacedInvalid: boolean;
}

/**
 * The layer for `profiles`, over the layer's current text (undefined when there's none). The extension's keys are
 * `model_provider`, the whole `model_providers.databricks` (so a header for another workspace doesn't stay), and
 * `workspaces.default_workspace_profile` (removed when the window has no default). Everything else, which Genie wrote,
 * stays. A text that isn't TOML is replaced: the file is the extension's.
 */
export function mergeLayer(current: string | undefined, profiles: LayerProfiles): MergedLayer {
    let layer: Record<string, unknown> = {};
    let replacedInvalid = false;
    if (current !== undefined && current.trim() !== "") {
        try {
            layer = parse(current);
        } catch {
            replacedInvalid = true;
        }
    }
    layer.model_provider = PROVIDER;
    layer.model_providers = {
        ...table(layer.model_providers),
        [PROVIDER]: provider(profiles.access),
    };
    const workspaces = table(layer.workspaces);
    if (profiles.defaultWorkspace !== undefined) {
        workspaces.default_workspace_profile = profiles.defaultWorkspace;
    } else {
        delete workspaces.default_workspace_profile;
    }
    if (Object.keys(workspaces).length > 0) {
        layer.workspaces = workspaces;
    } else {
        delete layer.workspaces;
    }
    return { text: stringify(layer), replacedInvalid };
}

/** A TOML table's entries, copied; anything else (missing, or a value of another type) is an empty table. */
function table(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? { ...(value as Record<string, unknown>) }
        : {};
}

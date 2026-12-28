import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { GENIE_LAYER, GENIE_LAYER_FILE, mergeLayer, type LayerProfiles } from "./layer";

const PROFILES: LayerProfiles = {
    access: {
        profile: "unity-gateway",
        host: "https://fake-workspace.example.com",
        workspaceId: "1234567890",
    },
    defaultWorkspace: "workspace",
};

/**
 * What Genie 0.6.0's own setup (`account/databricks/setup`) wrote to config.toml for a profile, with the host,
 * workspace ID and profile replaced by the test's.
 */
const GENIE_SETUP = `model_provider = "databricks"

[model_providers.databricks]
name = "Unity Gateway"
base_url = "https://fake-workspace.example.com/ai-gateway/clients/genie-cli/openai/v1"
wire_api = "responses"

[model_providers.databricks.auth]
command = "databricks"
args = ["auth", "token", "--profile", "unity-gateway", "--timeout", "15s", "--output", "text"]
timeout_ms = 60000
refresh_interval_ms = 900000

[model_providers.databricks.http_headers]
x-databricks-workspace-id = "1234567890"
`;

/** What Genie 0.6.0's terminal app saved in the layer under \`-p\`: its TUI's flag and a folder's trust. */
const GENIE_SAVED = `
[tui]
screen_reader_detection_done = true

[projects."/work/project"]
trust_level = "trusted"
`;

describe("Genie's config layer for the window's profiles", () => {
    it("is named for -p and lives in GENIE_HOME as <name>.config.toml", () => {
        expect(GENIE_LAYER).toBe("databricks-vscode");
        expect(GENIE_LAYER_FILE).toBe("databricks-vscode.config.toml");
    });

    it("holds the provider Genie's own setup writes, and the default workspace", () => {
        const { text, replacedInvalid } = mergeLayer(undefined, PROFILES);
        expect(replacedInvalid).toBe(false);
        expect(parse(text)).toEqual({
            ...parse(GENIE_SETUP),
            workspaces: { default_workspace_profile: "workspace" },
        });
    });

    it("is this TOML (golden)", () => {
        expect(mergeLayer(undefined, PROFILES).text).toBe(
            [
                'model_provider = "databricks"',
                "",
                "[model_providers.databricks]",
                'name = "Unity Gateway"',
                'base_url = "https://fake-workspace.example.com/ai-gateway/clients/genie-cli/openai/v1"',
                'wire_api = "responses"',
                "",
                "[model_providers.databricks.auth]",
                'command = "databricks"',
                'args = [ "auth", "token", "--profile", "unity-gateway", "--timeout", "15s", "--output", "text" ]',
                "timeout_ms = 60000",
                "refresh_interval_ms = 900000",
                "",
                "[model_providers.databricks.http_headers]",
                'x-databricks-workspace-id = "1234567890"',
                "",
                "[workspaces]",
                'default_workspace_profile = "workspace"',
                "",
            ].join("\n"),
        );
    });

    it("uses the host's origin: a trailing slash or path isn't part of the gateway's URL", () => {
        const { text } = mergeLayer(undefined, {
            access: { profile: "p", host: "https://fake-workspace.example.com/" },
        });
        expect(parse(text)).toMatchObject({
            model_providers: {
                databricks: {
                    base_url:
                        "https://fake-workspace.example.com/ai-gateway/clients/genie-cli/openai/v1",
                },
            },
        });
    });

    it("keeps what Genie saved in the layer: its TUI's flags, the folders' trust, a model choice", () => {
        const current = `model = "a-model"\n${GENIE_SETUP}${GENIE_SAVED}`;
        const layer = parse(mergeLayer(current, PROFILES).text);
        expect(layer).toMatchObject({
            model: "a-model",
            tui: { screen_reader_detection_done: true },
            projects: { "/work/project": { trust_level: "trusted" } },
        });
    });

    it("replaces the provider whole when the profiles change, so the old workspace's header goes", () => {
        const before = mergeLayer(undefined, PROFILES).text;
        const after = parse(
            mergeLayer(`${before}${GENIE_SAVED}`, {
                access: { profile: "other", host: "https://other-workspace.example.com" },
            }).text,
        );
        expect(after.model_providers).toEqual({
            databricks: {
                name: "Unity Gateway",
                base_url:
                    "https://other-workspace.example.com/ai-gateway/clients/genie-cli/openai/v1",
                wire_api: "responses",
                auth: {
                    command: "databricks",
                    args: [
                        "auth",
                        "token",
                        "--profile",
                        "other",
                        "--timeout",
                        "15s",
                        "--output",
                        "text",
                    ],
                    timeout_ms: 60000,
                    refresh_interval_ms: 900000,
                },
            },
        });
        // No default workspace in the window: the layer has none, so the user's own applies.
        expect(after.workspaces).toBeUndefined();
        expect(after.projects).toEqual({ "/work/project": { trust_level: "trusted" } });
    });

    it("keeps another provider and another workspaces key that Genie wrote", () => {
        const current = `[model_providers.other]\nname = "Other"\n\n[workspaces]\nsome_key = "kept"\ndefault_workspace_profile = "old"\n`;
        const layer = parse(mergeLayer(current, PROFILES).text);
        expect(layer.model_providers).toMatchObject({ other: { name: "Other" } });
        expect(layer.workspaces).toEqual({
            some_key: "kept",
            default_workspace_profile: "workspace",
        });
    });

    it("gives the same text when nothing changed, so the file isn't written again", () => {
        const once = mergeLayer(`${GENIE_SETUP}${GENIE_SAVED}`, PROFILES).text;
        expect(mergeLayer(once, PROFILES).text).toBe(once);
    });

    it("replaces a layer that isn't TOML, and says so", () => {
        const { text, replacedInvalid } = mergeLayer("this isn't = = toml [", PROFILES);
        expect(replacedInvalid).toBe(true);
        expect(text).toBe(mergeLayer(undefined, PROFILES).text);
    });

    it("quotes a profile name TOML needs quoted", () => {
        const profile = 'a "quoted" profile\\name';
        const { text } = mergeLayer(undefined, {
            access: { profile, host: "https://fake-workspace.example.com" },
            defaultWorkspace: profile,
        });
        expect(parse(text)).toMatchObject({
            model_providers: { databricks: { auth: { args: expect.arrayContaining([profile]) } } },
            workspaces: { default_workspace_profile: profile },
        });
    });
});

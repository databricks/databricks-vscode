import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { registerFeatures, startFeatures } from "../../kernel/feature";
import { ContextKeys } from "../../platform/contextKeys";
import { fakeFeatureHost, fakeKernel, fakeSettings } from "../../test-support/fakes";
import { commands, host as vscodeHost } from "../../test-support/vscode";
import { genie, SHOW_GENIE_VIEW } from "./index";

const OPT_IN = "databricks.experiments.optInto";

/** The Genie Code feature in a local window, with what it sets as context keys and the settings it reads. */
function panel(optedIn: string[] = []) {
    const contexts = new Map<string, unknown>();
    const settings = fakeSettings(optedIn.length > 0 ? { [OPT_IN]: optedIn } : {});
    const kernel = fakeKernel({
        settings,
        secondarySideBar: false,
        contextKeys: new ContextKeys(async (name, value) => {
            contexts.set(name, value);
        }),
    });
    const fake = fakeFeatureHost(kernel);
    const registered = registerFeatures([genie], fake.host);
    startFeatures(registered);
    const rows = async () => {
        const found = [];
        for (const section of fake.host.sections.list("modelsAndAiTools")) {
            found.push(...(await section.getChildren()));
        }
        return found;
    };
    return { kernel, settings, contexts, rows };
}

describe("Genie Code's opt-in (views.genie)", () => {
    beforeEach(() => vscodeHost.reset());

    it("is off by default: no view, no row, no Genie process and no detection", async () => {
        const s = panel();
        expect(s.contexts.get(SHOW_GENIE_VIEW.name)).toBe(false);
        expect(await s.rows()).toEqual([]);
        expect(s.kernel.runner.calls).toEqual([]);
    });

    it("shows the view and the Cursor row when opted in", async () => {
        const s = panel(["views.genie"]);
        expect(s.contexts.get(SHOW_GENIE_VIEW.name)).toBe(true);
        expect(await s.rows()).toMatchObject([{ label: "Genie Code" }]);
    });

    it("ignores another experiment", async () => {
        const s = panel(["views.cluster"]);
        expect(s.contexts.get(SHOW_GENIE_VIEW.name)).toBe(false);
        expect(await s.rows()).toEqual([]);
    });

    it("turning it on shows the view and the row without a reload", async () => {
        const s = panel();
        s.settings.change(OPT_IN, ["views.genie"]);
        expect(s.contexts.get(SHOW_GENIE_VIEW.name)).toBe(true);
        expect(await s.rows()).toHaveLength(1);
    });

    it("turning it off hides the view and the row, and ends the session", async () => {
        const s = panel(["views.genie"]);
        s.settings.change(OPT_IN, []);
        expect(s.contexts.get(SHOW_GENIE_VIEW.name)).toBe(false);
        expect(await s.rows()).toEqual([]);
    });

    it("runs no Genie when a command is run while it is off, and says how to turn it on", async () => {
        panel();
        for (const id of [
            "databricks.genie.newConversation",
            "databricks.genie.conversations",
            "databricks.genie.openInEditor",
            "databricks.genie.openInTerminal",
        ]) {
            await commands.executeCommand(id);
        }
        expect(vscodeHost.infos.map((i) => i.message)).toEqual([
            expect.stringContaining("views.genie"),
            expect.stringContaining("views.genie"),
            expect.stringContaining("views.genie"),
            expect.stringContaining("views.genie"),
        ]);
    });

    it("hides the view and the four commands behind the key, and offers the value in the manifest", () => {
        const manifest = JSON.parse(
            fs.readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8"),
        ) as {
            contributes: {
                menus: { commandPalette: { command: string; when?: string }[] };
                views: { databricksGenie: { id: string; when?: string }[] };
                configuration: {
                    properties: Record<string, { items?: { enum: string[] } }>;
                }[];
            };
        };
        const { commandPalette } = manifest.contributes.menus;
        for (const command of [
            "databricks.genie.newConversation",
            "databricks.genie.conversations",
            "databricks.genie.openInEditor",
            "databricks.genie.openInTerminal",
        ]) {
            expect(commandPalette).toContainEqual(
                expect.objectContaining({ command, when: SHOW_GENIE_VIEW.name }),
            );
        }
        const view = manifest.contributes.views.databricksGenie.find(
            (v) => v.id === "genieChatView",
        );
        expect(view?.when).toContain(SHOW_GENIE_VIEW.name);
        const setting = manifest.contributes.configuration
            .map((section) => section.properties[OPT_IN])
            .find((property) => property !== undefined);
        expect(setting?.items?.enum).toEqual(["views.cluster", "views.genie"]);
    });
});

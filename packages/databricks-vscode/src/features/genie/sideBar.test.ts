import { beforeEach, describe, expect, it } from "vitest";
import { registerFeatures } from "../../kernel/feature";
import { fakeFeatureHost, fakeKernel, fakeSettings } from "../../test-support/fakes";
import { commands, host as vscodeHost } from "../../test-support/vscode";
import { SERVERLESS_SESSION } from "../../test-support/sessionEnv";
import { genie } from "./index";

/** Genie Code is opt-in: its row shows only with `views.genie`. */
const OPTED_IN = fakeSettings({ "databricks.experiments.optInto": ["views.genie"] });

/** The Genie Code row the Models & AI tools view shows, or none. */
async function rowsIn(kernel: ReturnType<typeof fakeKernel>) {
    const fake = fakeFeatureHost(kernel);
    registerFeatures([genie], fake.host);
    const sections = fake.host.sections.list("modelsAndAiTools");
    const rows = [];
    for (const section of sections) {
        rows.push(...(await section.getChildren()));
    }
    return rows;
}

describe("Genie Code's row in Models & AI tools", () => {
    beforeEach(() => vscodeHost.reset());

    it("shows, where the editor's side bar can't hold the panel", async () => {
        const [row, ...others] = await rowsIn(
            fakeKernel({ secondarySideBar: false, settings: OPTED_IN }),
        );
        expect(others).toEqual([]);
        expect(row).toMatchObject({
            label: "Genie Code",
            description: "In the Explorer",
            contextValue: "databricks.genie.row",
            command: { command: "genieChatView.focus" },
        });
        expect(row?.tooltip).toMatch(/Explorer/);
    });

    it("clicking it reveals the Genie Code view", async () => {
        const [row] = await rowsIn(fakeKernel({ secondarySideBar: false, settings: OPTED_IN }));
        const command = row?.command;
        expect(command).toBeDefined();
        const before = vscodeHost.executed.length;
        // What VS Code does on a click: runs the row's command with its arguments.
        await commands.executeCommand(command!.command, ...(command!.arguments ?? []));
        expect(vscodeHost.executed.slice(before)).toEqual([
            { command: "genieChatView.focus", args: [] },
        ]);
    });

    it("is absent where the editor's side bar holds the panel", async () => {
        expect(await rowsIn(fakeKernel({ secondarySideBar: true, settings: OPTED_IN }))).toEqual(
            [],
        );
    });

    it("is absent while the panel is off", async () => {
        expect(await rowsIn(fakeKernel({ secondarySideBar: false }))).toEqual([]);
    });

    it("is absent in a session window, where the panel is unavailable", async () => {
        const session = fakeKernel({
            host: SERVERLESS_SESSION,
            secondarySideBar: false,
            settings: OPTED_IN,
        });
        expect(await rowsIn(session)).toEqual([]);
    });
});

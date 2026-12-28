import assert from "node:assert";
import fs from "node:fs/promises";
import path from "node:path";
import { getBasicBundleConfig, writeRootBundleConfig } from "./utils/bundle-fixtures.ts";
import { waitForLogin } from "./utils/configuration.ts";
import { dismissNotifications } from "./utils/dismiss-notifications.ts";
import { editorTitleMenuEntries } from "./utils/context-menu.ts";
import { openFile } from "./utils/editor.ts";

/**
 * The "Run on Databricks" editor menu (RUN-11), which the frozen
 * specs reach only through the palette. A Python file of the project gets
 * the menu with the run and debug entries; signed out, the menu offers to
 * sign in, as the old menu did. VS Code's own Run button, next to it, offers
 * the Databricks Connect entries too, and makes the one last run its button
 * (`dbconnect_debug` runs it that way); signed out, it doesn't offer them.
 */

const RUN_MENU = "Run on Databricks";
const RUN_ENTRIES = [
    "Upload and Run File",
    "Run File as Workflow",
    "Run current file with Databricks Connect",
    "Debug current file with Databricks Connect",
];
const SIGN_IN = "Sign in to Databricks workspace";
/** The dropdown of VS Code's Run button. */
const RUN_BUTTON = "Run or Debug...";
const RUN_BUTTON_ENTRIES = [
    "Run current file with Databricks Connect",
    "Debug current file with Databricks Connect",
];

describe("Run on Databricks menu", async function () {
    this.timeout(3 * 60 * 1000);

    before(async () => {
        assert(process.env.WORKSPACE_PATH, "WORKSPACE_PATH doesn't exist");
        const root = process.env.WORKSPACE_PATH;
        await writeRootBundleConfig(getBasicBundleConfig(), root);
        await fs.mkdir(path.join(root, "src"), { recursive: true });
        await fs.writeFile(path.join(root, "src", "run_menu.py"), "print('hello')\n");
        await waitForLogin("DEFAULT");
        await dismissNotifications();
        await openFile("run_menu.py");
    });

    it("should offer the run and debug entries for a Python file", async () => {
        const labels = await editorTitleMenuEntries(RUN_MENU);
        for (const entry of RUN_ENTRIES) {
            assert(labels.includes(entry), `The menu has no "${entry}": ${labels.join(", ")}`);
        }
        assert(!labels.includes(SIGN_IN), "The menu offers to sign in while signed in");
    });

    it("should offer the Databricks Connect entries in the editor's Run button too", async () => {
        const labels = await editorTitleMenuEntries(RUN_BUTTON);
        for (const entry of RUN_BUTTON_ENTRIES) {
            assert(
                labels.includes(entry),
                `The Run button has no "${entry}": ${labels.join(", ")}`,
            );
        }
    });

    it("should offer to sign in when signed out", async () => {
        await browser.executeWorkbench(async (vscode) => {
            await vscode.commands.executeCommand("databricks.connection.logout");
        });
        await browser.waitUntil(
            async () => (await editorTitleMenuEntries(RUN_MENU)).includes(SIGN_IN),
            {
                timeout: 30_000,
                interval: 2_000,
                timeoutMsg: `The menu doesn't offer "${SIGN_IN}" when signed out`,
            },
        );
    });

    it("should not offer Databricks Connect in the Run button while signed out", async () => {
        await browser.waitUntil(
            async () => {
                const labels = await editorTitleMenuEntries(RUN_BUTTON);
                return !RUN_BUTTON_ENTRIES.some((entry) => labels.includes(entry));
            },
            {
                timeout: 30_000,
                interval: 2_000,
                timeoutMsg: "The Run button offers Databricks Connect while signed out",
            },
        );
    });
});

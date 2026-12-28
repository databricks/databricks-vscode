import assert from "node:assert";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { sleep, type WebView } from "wdio-vscode-service";
import { waitForLogin } from "./utils/configuration.ts";
import { dismissNotifications } from "./utils/dismiss-notifications.ts";
import { waitUntilSeen } from "./utils/wait.ts";

/*
 * The Genie Code panel when `genie` isn't installed. This window's PATH is the machine's, and the spec fails if a
 * `genie` is found on it, in GENIE_INSTALL_DIR, in ~/.local/bin or in ~/.genie: the state can't be shown with one there. The
 * window has no fake genie (wdio.mock.conf.ts), so the panel shows the install command and the docs link. The mock's
 * genie is a POSIX shell script, as the mock suite is, so this spec runs where that suite does.
 */

const COMMAND_PATTERN = /install\.sh \| bash$/;
const DOCS_TEXT = "Genie Code CLI documentation";
const SCREENSHOTS =
    process.env.GENIE_SCREENSHOTS ?? path.join(os.tmpdir(), "databricks-vscode-e2e", "genie");

/** The `genie` files this window could find: on the PATH, in GENIE_INSTALL_DIR, in ~/.local/bin, in ~/.genie. */
async function genieFiles(): Promise<string[]> {
    const dirs = [
        ...(process.env.PATH ?? "").split(path.delimiter),
        process.env.GENIE_INSTALL_DIR ?? "",
        path.join(os.homedir(), ".local", "bin"),
        path.join(os.homedir(), ".genie", "packages", "standalone", "current", "bin"),
    ].filter((dir) => dir !== "");
    const found: string[] = [];
    for (const dir of dirs) {
        const file = path.join(dir, "genie");
        if (
            await fs.access(file).then(
                () => true,
                () => false,
            )
        ) {
            found.push(file);
        }
    }
    return found;
}

async function genieWebview(): Promise<WebView> {
    const workbench = await browser.getWorkbench();
    let lastError = "none";
    for (let attempt = 0; attempt < 30; attempt++) {
        await browser.switchToFrame(null);
        try {
            return await workbench.getWebviewByTitle(/^Genie Code$/);
        } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
            await sleep(1000);
        }
    }
    throw new Error(`The Genie Code page didn't open: ${lastError}`);
}

/** Waits for an element of the page, as genie.e2e.ts does: wdio's 5 s default is too short for a page still loading. */
async function waitForPageElement(selector: string): Promise<void> {
    await waitUntilSeen(
        async () => $(selector).isExisting(),
        { timeout: 60_000, timeoutMsg: `The page doesn't show ${selector}` },
        () => "",
    );
}

async function inPage<T>(action: () => Promise<T>): Promise<T> {
    const page = await genieWebview();
    await page.open();
    try {
        return await action();
    } finally {
        await page.close();
    }
}

describe("Genie Code panel without genie", function () {
    this.timeout(3 * 60 * 1000);

    before(async () => {
        const found = await genieFiles();
        assert.deepEqual(
            found,
            [],
            `genie is installed here, so this window can't show the not-installed state: ${found.join(", ")}`,
        );
        // The panel's view is shown by a context key the extension sets when it activates: wait for activation first.
        await waitForLogin("DEFAULT");
    });

    it("shows the install command with a Copy button, and the docs link", async () => {
        await browser.executeWorkbench((vscode) =>
            vscode.commands.executeCommand("genieChatView.focus"),
        );
        let command = "";
        await inPage(async () => {
            await waitUntilSeen(
                async () => (await $("#setup").getText()).includes("Genie Code isn't installed"),
                {
                    timeout: 120_000,
                    interval: 500,
                    timeoutMsg: "The panel doesn't say Genie Code isn't installed",
                },
                () => "the page did not show the not-installed state",
            );
            command = await $("#setup pre").getText();
            assert.match(command, COMMAND_PATTERN);
            assert.match((await $("#setup a").getAttribute("href")) ?? "", /genie-code-cli/);
            assert.equal(await $("#setup a").getText(), DOCS_TEXT);
            assert(await $("button=Retry").isExisting(), "no Retry button");
            await waitForPageElement("button=Copy");
            await $("button=Copy").click();
        });
        // The Copy button puts the command on the clipboard.
        await browser.waitUntil(
            async () =>
                (await browser.executeWorkbench((vscode) => vscode.env.clipboard.readText())) ===
                command,
            {
                timeout: 15_000,
                interval: 300,
                timeoutMsg: "Copy didn't put the install command on the clipboard",
            },
        );
        // The AI tools prompt of Databricks is in the way of the panel in the shot.
        await dismissNotifications();
        // The light and high contrast runs take the setup's shot only, as genie.e2e.ts does (GENIE_THEME).
        if ((process.env.GENIE_THEME ?? "dark") !== "dark") {
            return;
        }
        await fs.mkdir(SCREENSHOTS, { recursive: true });
        await browser.executeWorkbench((vscode) =>
            vscode.commands.executeCommand("notifications.clearAll"),
        );
        await browser.saveScreenshot(path.join(SCREENSHOTS, "not-installed.png"));
    });
});

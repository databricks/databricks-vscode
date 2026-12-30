import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
    getUniqueResourceName,
    profileHost,
    writeRootBundleConfig,
} from "./utils/bundle-fixtures.ts";
import { waitForInput, waitForLogin } from "./utils/configuration.ts";
import { dismissNotifications } from "./utils/dismiss-notifications.ts";

/*
 * Ported from the frozen suite. The body is verbatim, but for one addition:
 * it accepts "Default" in the base environment step that follows a serverless
 * choice when the workspace lists base environments. The imports differ:
 * the helpers are in this package's `utils/`, and the
 * host comes from the [DEFAULT] profile when DATABRICKS_HOST isn't set,
 * which this harness doesn't set (as in `target_selection.char`). Opt-in with
 * TEST_SSH_E2E=true: the harness then installs Remote-SSH and routes the
 * CLI's `code` to the test editor (`utils/ssh.ts`).
 */

describe("Remote SSH connection", function () {
    // Above the sum of the waits below, so a slow but progressing run is
    // reported by the wait that stalled — with its targeted timeoutMsg — and
    // still runs the cleanup in the `finally`. Budget: login 120 + input 10 +
    // picker 30 + base environment step 60 + window 180 + probe 480 + explorer 30 +
    // editor 30 + close 30 + probe cleanup 30 = 1000s.
    this.timeout(18 * 60_000);

    it("opens a real remote window and preserves large transfers over time", async function () {
        const root = process.env.WORKSPACE_PATH;
        const resultPath = process.env.TEST_SSH_RESULT_PATH;
        assert(root && resultPath, "SSH e2e runner configuration is missing");
        await dismissNotifications();
        await writeRootBundleConfig(
            {
                bundle: { name: getUniqueResourceName("ssh") },
                targets: {
                    test: {
                        default: true,
                        workspace: { host: process.env.DATABRICKS_HOST ?? profileHost() },
                    },
                },
            },
            root,
        );
        await waitForLogin("DEFAULT");
        await browser.executeWorkbench((vscode, testPath) => {
            // Electron resolves a login-shell PATH; keep the CLI's IDE launch isolated.
            process.env.PATH = testPath;
            void vscode.commands.executeCommand("databricks.ssh.startTunnel");
        }, process.env.PATH);
        const picker = await waitForInput();
        await picker.setText("Serverless");
        const item = await browser.waitUntil(() => picker.findQuickPick("Serverless"), {
            timeout: 30_000,
            timeoutMsg: "Serverless SSH compute was not offered",
        });
        assert(item, "Serverless SSH compute was not offered");
        const localWindow = await browser.getWindowHandle();
        const initialWindows = await browser.getWindowHandles();
        await item.select();
        // When the workspace lists base environments, serverless asks for one
        // before the tunnel starts; the compute picker shows until they are
        // listed. Default keeps the environment as it is: this tests the
        // tunnel, not environments.
        const baseEnvironment = await browser.waitUntil(
            async () => {
                let input;
                try {
                    input = await waitForInput();
                } catch {
                    // No picker left: the step was skipped and the tunnel is starting.
                    return "no step";
                }
                if ((await input.getTitle()) !== "Select base environment for SSH tunnel") {
                    return false;
                }
                return (await input.findQuickPick("Default")) ?? false;
            },
            {
                timeout: 60_000,
                interval: 1000,
                timeoutMsg: "Neither the base environment step nor a new window showed",
            },
        );
        if (baseEnvironment !== "no step") {
            await baseEnvironment.select();
        }

        let result: {
            phase?: string;
            error?: string;
            bytesPerRound?: number;
            completedRounds?: number;
            authority?: string;
            fileName?: string;
            editorText?: string;
        } = {};
        let uiPassed = false;
        let remoteWindow: string | undefined;
        try {
            remoteWindow = await browser.waitUntil(
                async () => {
                    const handles = await browser.getWindowHandles();
                    return handles.find((handle) => !initialWindows.includes(handle));
                },
                {
                    timeout: 180_000,
                    interval: 1000,
                    timeoutMsg: "Remote SSH did not open a new window",
                },
            );
            assert(remoteWindow);
            await browser.switchToWindow(remoteWindow);
            await browser.waitUntil(
                async () => {
                    await dismissRemoteWelcome();
                    try {
                        result = JSON.parse(await fs.readFile(resultPath, "utf8"));
                    } catch (error) {
                        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                            return false;
                        }
                        throw error;
                    }
                    return result.phase === "ui-ready" || result.error !== undefined;
                },
                {
                    timeout: 8 * 60_000,
                    interval: 1000,
                    timeoutMsg:
                        "Remote SSH did not finish three 8 MiB round trips; inspect Remote SSH and tunnel logs",
                },
            );
            assert.equal(result.error, undefined);
            assert(result.fileName && result.editorText);
            await dismissRemoteWelcome();
            const file = browser.$(
                `//div[contains(@class, 'explorer-folders-view')]//*[contains(@class, 'label-name') and normalize-space(.)='${result.fileName}']`,
            );
            const explorer = await (
                await browser.getWorkbench()
            )
                .getActivityBar()
                .getViewControl("Explorer");
            assert(explorer, "Remote window has no Explorer view");
            await explorer.openView();
            await browser.waitUntil(
                async () => {
                    await dismissRemoteWelcome();
                    return (await file.isExisting()) && (await file.isDisplayed());
                },
                {
                    timeout: 30_000,
                    interval: 500,
                    timeoutMsg: "Remote Explorer did not display the test file",
                },
            );
            await file.doubleClick();
            await browser.waitUntil(
                async () => {
                    const tab = browser.$(".tabs-container .tab.active .label-name");
                    const lines = browser.$(".monaco-editor .view-lines");
                    // The DOM's text, not getText(): that returns only what is visible, and the
                    // tab label and the line are cut off in a narrow window. Monaco renders
                    // spaces as no-break spaces.
                    const text = async (element: ReturnType<typeof browser.$>) =>
                        String(await element.getProperty("textContent")).replaceAll("\u00a0", " ");
                    return (
                        (await tab.isDisplayed()) &&
                        (await text(tab)) === result.fileName &&
                        (await lines.isDisplayed()) &&
                        (await text(lines)).includes(result.editorText!)
                    );
                },
                {
                    timeout: 30_000,
                    timeoutMsg:
                        "Remote file clicked in Explorer did not open with the expected text",
                },
            );
            uiPassed = true;
        } catch (error) {
            await browser
                .saveScreenshot(
                    path.join(
                        process.env.TEST_E2E_ROOT || ".",
                        "logs",
                        "ssh-remote-ui-failure.png",
                    ),
                )
                .catch(() => {});
            throw error;
        } finally {
            await fs.writeFile(`${resultPath}.ui-complete`, uiPassed ? "passed" : "failed");
            if (!uiPassed && remoteWindow) {
                // The "failed" marker makes the probe delete its remote files
                // and close this window itself, so wait for that first; force
                // it shut only if the probe is wedged past its own watchdogs,
                // since nothing else closes it on this path. The tunnel goes
                // away with the local window's extension host.
                try {
                    await browser.waitUntil(
                        async () => {
                            const handles = await browser.getWindowHandles();
                            return !handles.includes(remoteWindow!);
                        },
                        { timeout: 30_000, interval: 1000 },
                    );
                } catch {
                    await browser.closeWindow().catch(() => {});
                }
            }
            await browser.switchToWindow(localWindow);
        }
        await browser.waitUntil(
            async () => {
                result = JSON.parse(await fs.readFile(resultPath, "utf8"));
                return result.phase === "passed" || result.error !== undefined;
            },
            {
                timeout: 30_000,
                interval: 500,
                timeoutMsg: "Remote probe did not finish cleanup",
            },
        );
        assert.equal(result.error, undefined);
        assert.equal(result.phase, "passed");
        assert.equal(result.bytesPerRound, 8 * 1024 * 1024);
        assert.equal(result.completedRounds, 3);
        assert.match(result.authority!, /^ssh-remote\+/);
    });
});

/**
 * Dismiss optional VS Code onboarding without using a personal editor account.
 *
 * Best-effort: called from `waitUntil` conditions, where a rejection aborts the
 * whole wait, and the onboarding UI is racy — elements go stale mid-click and
 * buttons don't always vanish once clicked. Log and let the next poll retry.
 */
async function dismissRemoteWelcome() {
    for (const label of ["continue without signing in", "get started"]) {
        try {
            const actions = await browser
                .$$(
                    `//*[self::button or @role='button' or self::a][translate(normalize-space(.), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')='${label}']`,
                )
                .getElements();
            for (const action of actions) {
                if (await action.isDisplayed()) {
                    await action.click();
                    await action.waitForDisplayed({
                        reverse: true,
                        timeout: 10_000,
                    });
                    console.log(`Remote welcome: clicked "${label}"`);
                    break;
                }
            }
        } catch (error) {
            console.log(`Remote welcome: "${label}" not dismissed: ${String(error)}`);
        }
    }
}

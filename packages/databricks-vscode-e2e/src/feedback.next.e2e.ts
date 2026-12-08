import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { InputBox } from "wdio-vscode-service";
import {
    getBasicBundleConfig,
    profileHost,
    writeRootBundleConfig,
} from "./utils/bundle-fixtures.ts";
import { waitForLogin, waitForNotification } from "./utils/configuration.ts";
import { dismissNotifications } from "./utils/dismiss-notifications.ts";

const PALETTE_TITLE = "Databricks: Send feedback";
/** The mock workspace's host, which the `[DEFAULT]` profile names in a mock run. */
const MOCK_HOST = "https://mock.databricks.test";
// Unique per run: `feedback.log` outlives a run, so a fixed message would also
// match an earlier run's entry.
const MESSAGE = `e2e: the feedback command works (${new Date().toISOString()}, pid ${process.pid})`;

/**
 * "Send feedback" from the palette: the message, the contact opt-in, and the
 * confirmation with the CLI's reference. Sending runs only against the mock
 * workspace, which records the feedback in `$MOCK_DIR/feedback.log`: a real
 * workspace would file it as real feedback. `MOCK_DIR` alone isn't proof, since
 * it may still be exported in a shell that runs `test:e2e:spec:real`, so the
 * profile's host must be the mock's too.
 */
describe("Send feedback", async function () {
    this.timeout(3 * 60 * 1000);

    const shots = process.env.FEEDBACK_SHOTS ?? path.join(os.tmpdir(), "feedback-shots");

    before(async () => {
        assert(process.env.WORKSPACE_PATH, "WORKSPACE_PATH doesn't exist");
        fs.mkdirSync(shots, { recursive: true });
        await writeRootBundleConfig(getBasicBundleConfig({}, false), process.env.WORKSPACE_PATH);
        await waitForLogin("DEFAULT");
        await dismissNotifications();
    });

    it("lists Send feedback in the palette", async () => {
        const workbench = await browser.getWorkbench();
        const input = await workbench.openCommandPrompt();
        await input.setText(`>${PALETTE_TITLE}`);
        await browser.pause(1_000);
        await browser.saveScreenshot(path.join(shots, "1-palette.png"));
        const labels = await Promise.all((await input.getQuickPicks()).map((p) => p.getLabel()));
        await input.cancel();
        assert(
            labels.includes(PALETTE_TITLE),
            `The palette showed ${labels.join(", ") || "nothing"}`,
        );
    });

    it("sends the message, without contact, and shows the reference", async function () {
        if (!process.env.MOCK_DIR || profileHost() !== MOCK_HOST) {
            // A real workspace would file this as real feedback.
            this.skip();
        }
        await browser.executeWorkbench(async (vscode) => {
            void vscode.commands.executeCommand("databricks.feedback.send");
        });
        const workbench = await browser.getWorkbench();
        const message = await new InputBox(workbench.locatorMap).wait();
        await message.setText(MESSAGE);
        await browser.saveScreenshot(path.join(shots, "2-message.png"));
        await message.confirm();

        const contact = await new InputBox(workbench.locatorMap).wait();
        await browser.waitUntil(async () => (await contact.getQuickPicks()).length > 0, {
            timeout: 10_000,
        });
        await browser.saveScreenshot(path.join(shots, "3-contact.png"));
        await contact.selectQuickPick("No");

        await waitForNotification("Thank you! Your feedback was sent.");
        await browser.saveScreenshot(path.join(shots, "4-sent.png"));

        const log = fs.readFileSync(path.join(process.env.MOCK_DIR!, "feedback.log"), "utf8");
        const sent = log
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as { text: string; can_be_contacted?: boolean })
            .filter((entry) => entry.text === MESSAGE)
            // The newest: a retried spec sends the same message again.
            .at(-1);
        assert(sent, `feedback.log has no entry for "${MESSAGE}": ${log}`);
        assert.strictEqual(sent.can_be_contacted ?? false, false);
    });

    after(async () => {
        await dismissNotifications();
    });
});

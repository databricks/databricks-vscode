import assert from "node:assert";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { InputBox } from "wdio-vscode-service";
import { getConfigurationItem, waitForLogin } from "./utils/configuration.ts";
import { dismissNotifications } from "./utils/dismiss-notifications.ts";
import { getTabByTitle } from "./utils/editor.ts";
import {
    choosePermission,
    inPage,
    openGenieView,
    openPermissions,
    permissionRow,
    pickPermission,
    sent,
    terminalLaunches,
    typedIntoTerminal,
    waitForEmptyState,
    waitForPageElement,
    waitForPageText,
    type Sent,
} from "./utils/genie.ts";
import { waitUntilSeen } from "./utils/wait.ts";

/*
 * The Genie Code panel, against the mock's fake `genie` (mock/genie). This window has the fake first on its PATH
 * (wdio.mock.conf.ts), and its workspace folder is a copy of src/resources/seed/genie, so the edit is made to a
 * file of the run's own. The fake's answers are fixed: an edit to calc.py that asks for approval in Read Only, and one
 * conversation kept in history. Its log of what the extension sent is FAKE_GENIE_LOG. The fake is a POSIX shell
 * script, as the mock suite is, so these specs run where that suite does.
 *
 * The scenarios depend on each other in order: the setup card (Genie has no profile yet), the thread's mode, the edit,
 * the changes card, the mode change, then the history. Only the page, the quick pick and the editor are driven; the
 * page's text is what is asserted.
 */

const PROMPT = "Fix the bug in calc.py so add(2, 3) returns 5.";
const ORIGINAL = "def add(a, b):\n    return a - b\n";
const EDITED = "def add(a, b):\n    return a + b\n";
const HISTORY_PROMPT = "Explain add() in calc.py.";
const HISTORY_REPLY = "add(a, b) returns the sum of a and b.";
const HISTORY_THREAD = "thread-history";
const SCREENSHOTS =
    process.env.GENIE_SCREENSHOTS ?? path.join(os.tmpdir(), "databricks-vscode-e2e", "genie");
/**
 * The colour theme the run's window uses (dark when unset). The light and high contrast runs take the screenshots of
 * the states whose look the theme changes most; the dark run takes them all.
 */
const THEME = process.env.GENIE_THEME ?? "dark";
const THEME_SCREENSHOTS = new Set(["setup", "empty", "approval-waiting", "changes", "picker"]);

function workspace(): string {
    const folder = process.env.WORKSPACE_PATH;
    assert(folder, "WORKSPACE_PATH isn't set");
    return folder;
}

/** Waits until the fake has been sent a message that `match` accepts, and returns the first such. */
async function waitForSent(what: string, match: (m: Sent) => boolean): Promise<Sent> {
    await waitUntilSeen(
        async () => (await sent()).some(match),
        { timeout: 60_000, interval: 500, timeoutMsg: `The fake genie was sent no ${what}` },
        () => "the log has no such message",
    );
    const found = (await sent()).find(match);
    assert(found, what);
    return found;
}

async function readCalc(): Promise<string> {
    return fs.readFile(path.join(workspace(), "calc.py"), "utf8");
}

async function waitForCalc(expected: string): Promise<void> {
    let seen = "";
    await waitUntilSeen(
        async () => {
            seen = await readCalc();
            return seen === expected;
        },
        { timeout: 30_000, interval: 500, timeoutMsg: "calc.py isn't as expected" },
        () => `calc.py is ${JSON.stringify(seen)}`,
    );
}

/** A screenshot of the window, with the notifications cleared first: their toasts cover the panel's footer. */
async function screenshot(name: string): Promise<void> {
    if (THEME !== "dark" && !THEME_SCREENSHOTS.has(name)) {
        return;
    }
    await fs.mkdir(SCREENSHOTS, { recursive: true });
    await browser.executeWorkbench((vscode) =>
        vscode.commands.executeCommand("notifications.clearAll"),
    );
    await browser.saveScreenshot(path.join(SCREENSHOTS, `${name}.png`));
}

async function closeEditors(): Promise<void> {
    const workbench = await browser.getWorkbench();
    await workbench.getEditorView().closeAllEditors();
}

describe("Genie Code panel with the fake genie", function () {
    this.timeout(4 * 60 * 1000);

    before(async () => {
        assert(
            process.env.FAKE_GENIE_LOG,
            "FAKE_GENIE_LOG isn't set: run this spec through wdio.mock.conf.ts",
        );
        assert.equal(await readCalc(), ORIGINAL, "the workspace's calc.py isn't the seed's");
        await waitForLogin("DEFAULT");
        await dismissNotifications();
    });

    it("shows no Genie Code row in Models & AI tools, as VS Code's side bar holds the panel", async () => {
        // The row is for an editor whose secondary side bar can't hold the panel, such as Cursor's.
        assert(
            await getConfigurationItem("Models", "MODELS & AI TOOLS"),
            "Models & AI tools has no Models row",
        );
        assert.equal(await getConfigurationItem("Genie Code", "MODELS & AI TOOLS"), undefined);
    });

    it("asks before it sets Genie up, then sets it up with the connection's profile on the card's button", async () => {
        await openGenieView();
        await inPage(async () => {
            // Genie has no profile yet: the card says what its button writes, and nothing is sent to Genie before it.
            await waitForPageText(
                "Genie Code will use DEFAULT for its models and for workspace work",
            );
            await waitForPageText("which its terminal app uses too");
            await screenshot("setup");
            assert(
                !(await sent()).some((m) => m.method === "account/databricks/setup"),
                "Genie was set up before the card's button was clicked",
            );
            await $("button=Set up Genie Code").click();
            await waitUntilSeen(
                async () => (await $("#profile").getText()) === "DEFAULT",
                {
                    timeout: 60_000,
                    interval: 300,
                    timeoutMsg: "The header doesn't show the profile after the setup",
                },
                () => "the header shows no profile",
            );
            assert.match(
                (await $("#profile-item").getAttribute("title")) ?? "",
                /fake-workspace\.example\.com/,
            );
            // The conversation is empty once Genie is set up, and the empty state says what the panel is for.
            await waitForEmptyState();
            await screenshot("ready");
        });
        // The access profile is written first, then the default workspace: both with the connection's profile.
        const log = await sent();
        const access = log.findIndex((m) => m.method === "account/databricks/setup");
        const workspace = log.findIndex((m) => m.method === "databricks/workspace/select");
        assert(
            access !== -1 && workspace > access,
            `Genie's writes are not in order: ${log.map((m) => m.method).join(", ")}`,
        );
        assert.equal(log[access]?.params?.profile, "DEFAULT");
        assert.equal(log[workspace]?.params?.profile, "DEFAULT");
    });

    it("asks for approval before an edit, in Read Only", async () => {
        await openGenieView();
        await inPage(async () => {
            // Before any thread, the choice is only kept: the first thread starts with it.
            await waitForPageElement("#mode-button");
            // The message box stops at the limit the extension accepts, and only the announcer is a live region: the
            // status line's seconds would be read out every second.
            assert.equal(await $("#input").getAttribute("maxlength"), "20000");
            assert.equal(await $("#status").getAttribute("role"), null);
            assert.equal(await $("#announce").getAttribute("role"), "status");
            await pickPermission("Read Only");
            assert.equal(await $("#mode-label").getText(), "Read Only");
            await $("#input").setValue(PROMPT);
            await $("#send").click();
            await waitForPageText("Genie wants to edit 1 file");
            // The first message took the empty state's place: it is not shown again while the conversation has items.
            assert.equal(
                await $("#empty").isDisplayed(),
                false,
                "the empty state stays after a message",
            );
            await waitForPageText("Review in editor");
            await waitForPageText("Waiting for your approval");
            // The card names the file once: the title, and no sentence that repeats it.
            assert(
                !(await $("#timeline").getText()).includes("wants to edit calc.py"),
                "the approval card repeats its title",
            );
            // While the reply runs, the send button is Stop: the same place, with its own label and tooltip.
            assert.equal(await $("#send").getAttribute("aria-label"), "Stop");
            assert.equal(await $("#send").getAttribute("title"), "Stop");
        });

        const start = await waitForSent("thread/start", (m) => m.method === "thread/start");
        assert.equal(start.params?.sandbox, "read-only");
        assert.equal(start.params?.approvalPolicy, "on-request");
        assert.equal(start.params?.approvalsReviewer, "user");
        assert.equal(start.params?.cwd, workspace());
        assert.equal(await readCalc(), ORIGINAL, "calc.py changed before the approval");
        await screenshot("approval-waiting");
    });

    it("shows the proposed edit in the editor, before the answer", async () => {
        await openGenieView();
        await inPage(async () => {
            await waitForPageElement("button=Review in editor");
            await $("button=Review in editor").click();
        });
        await getTabByTitle("proposed edit", 30_000);
        await screenshot("review-diff");
        await closeEditors();
        assert.equal(await readCalc(), ORIGINAL);
    });

    it("applies the edit on Approve, and shows the approval", async () => {
        await openGenieView();
        await inPage(async () => {
            await waitForPageElement("button=Approve");
            await $("button=Approve").click();
            // Once answered, the card is one line: its decision, and what it was for.
            await waitForPageText("Approved: edit calc.py");
        });
        await waitForCalc(EDITED);
        await waitForSent("the answer to the approval", (m) => m.result?.decision === "accept");
    });

    it("lists the changed file, and Review shows it against the file before the turn", async () => {
        await openGenieView();
        await inPage(async () => {
            await waitForPageText("1 file changed");
            // The reply ended while its end was in view, so the timeline still shows its end.
            const end = await browser.execute(() => {
                const timeline = document.getElementById("timeline")!;
                return timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
            });
            assert.ok(end < 40, `the timeline is ${end}px short of its end after the reply`);
        });
        await screenshot("changes");
        await inPage(async () => {
            await waitForPageElement("button[aria-label='Review calc.py']");
            await $("button[aria-label='Review calc.py']").click();
        });
        await getTabByTitle("after Genie", 30_000);
        await closeEditors();
    });

    it("Undo puts calc.py back as the turn left it", async () => {
        await openGenieView();
        await inPage(async () => {
            await waitForPageElement("button[aria-label='Undo calc.py']");
            await $("button[aria-label='Undo calc.py']").click();
            await waitForPageText("Undone");
        });
        await waitForCalc(ORIGINAL);
    });

    it("tells Genie of a permission mode change in the thread", async () => {
        await openGenieView();
        await inPage(async () => {
            await waitForPageElement("#mode-button");
            // The picker lists the four modes with what each one does; it is shown open. Escape closes it and gives
            // the focus back to its button, from where it opens again.
            await openPermissions();
            // Each mode has its one line; the full explanation is the option's tooltip.
            const readOnly = permissionRow("Read Only");
            assert.equal(await readOnly.$(".desc").getText(), "Asks before any edit");
            assert.match(
                (await readOnly.getAttribute("title")) ?? "",
                /Genie can read files in the current workspace/,
            );
            await screenshot("picker");
            await browser.keys("Escape");
            assert.equal(await $("#menu").isDisplayed(), false, "Escape left the list open");
            assert.equal(await browser.execute(() => document.activeElement?.id), "mode-button");
            await openPermissions();
            await choosePermission("Default");
            assert.equal(await $("#mode-label").getText(), "Default");
        });
        await waitForSent(
            "thread/settings/update to the Default mode",
            (m) =>
                m.method === "thread/settings/update" &&
                m.params?.sandboxPolicy?.type === "workspaceWrite" &&
                m.params?.approvalsReviewer === "user",
        );
    });

    it("shows the reviewer's note when Approve for me sends an edit to the reviewer", async () => {
        await openGenieView();
        await browser.executeWorkbench((vscode) =>
            vscode.commands.executeCommand("databricks.genie.newConversation"),
        );
        await inPage(async () => {
            await waitForPageElement("#mode-button");
            // A new conversation is empty again, and shows the empty state.
            await waitForEmptyState();
            await screenshot("empty");
            await pickPermission("Approve for me");
            await $("#input").setValue(PROMPT);
            await $("#send").click();
            await waitForPageText("Reviewer:");
        });
        await screenshot("approve-for-me");
    });

    it("resumes a conversation from history, with its messages", async () => {
        await openGenieView();
        // In the side bar, New and Conversations are the view's title commands: the page's own buttons are the editor
        // tab's, and hidden here.
        await browser.executeWorkbench((vscode) =>
            vscode.commands.executeCommand("databricks.genie.newConversation"),
        );
        await inPage(() =>
            waitUntilSeen(
                async () => (await $("#timeline").getText()).trim() === "",
                {
                    timeout: 30_000,
                    interval: 300,
                    timeoutMsg: "New conversation didn't clear the timeline",
                },
                () => "the timeline still has messages",
            ),
        );
        // Not awaited: the command resolves when the list is answered, and the spec drives the list.
        await browser.executeWorkbench((vscode) => {
            void vscode.commands.executeCommand("databricks.genie.conversations");
        });

        const workbench = await browser.getWorkbench();
        const input = await new InputBox(workbench.locatorMap).wait();
        await browser.waitUntil(async () => (await input.getQuickPicks()).length > 0, {
            timeout: 15_000,
            interval: 300,
            timeoutMsg: "The conversations list didn't open",
        });
        const labels = await Promise.all((await input.getQuickPicks()).map((p) => p.getLabel()));
        assert(labels.includes(HISTORY_PROMPT), `The list has ${labels.join(", ")}`);
        await screenshot("history-picker");
        await input.selectQuickPick(HISTORY_PROMPT);

        await inPage(async () => {
            await waitForPageText(HISTORY_REPLY);
            // A resumed turn's commands are shown, as the conversation had them.
            await waitForPageText("Ran 1 command");
            const timeline = await $("#timeline").getText();
            assert(
                timeline.includes(HISTORY_PROMPT),
                "the resumed conversation has no user message",
            );
            assert(!timeline.includes("Approved"), "the edit's conversation is still shown");
        });
        await screenshot("history");
        await waitForSent(
            "thread/resume of the history thread",
            (m) => m.method === "thread/resume" && m.params?.threadId === HISTORY_THREAD,
        );
    });

    it("opens Genie's terminal app with the window's profile, and leaves Genie's own config as it is", async () => {
        const genieHome = process.env.FAKE_GENIE_HOME;
        assert(genieHome, "FAKE_GENIE_HOME isn't set: run this spec through wdio.mock.conf.ts");
        // The setup above wrote it, as Genie writes its own config.
        const config = path.join(genieHome, "config.toml");
        const before = await fs.readFile(config, "utf8").catch(() => null);
        // The editor's extension host has the variable, so its absence in Genie's terminal below means something.
        assert.equal(
            await browser.executeWorkbench(() => process.env.DATABRICKS_GENIE_E2E_AMBIENT),
            "from-the-editor",
        );
        await browser.executeWorkbench((vscode) =>
            vscode.commands.executeCommand("databricks.genie.openInTerminal"),
        );
        await waitUntilSeen(
            async () => (await terminalLaunches()).length > 0,
            { timeout: 30_000, interval: 500, timeoutMsg: "Genie's terminal app didn't start" },
            () => "the fake's log has no start of its terminal app",
        );
        const [launch] = await terminalLaunches();
        assert(launch);
        assert.deepEqual(launch.argv, ["-p", "databricks-vscode"]);
        assert.equal(await fs.realpath(launch.cwd), await fs.realpath(workspace()));
        // The extension's terminal collection adds DATABRICKS_CLI_UPSTREAM to every other terminal, the editor's own
        // environment has DATABRICKS_GENIE_E2E_AMBIENT (wdio.mock.conf.ts), and the connection's variables are the
        // CLI's. Genie gets only the config file its profiles are in.
        assert.deepEqual(launch.variables, ["DATABRICKS_CONFIG_FILE"]);
        assert.equal(launch.termProgram, "vscode");
        assert.equal(launch.colorTerm, "truecolor");
        const layer = launch.layer ?? "";
        assert(
            layer.includes('"--profile", "DEFAULT"'),
            `The layer has no DEFAULT profile:\n${layer}`,
        );
        assert(layer.includes('default_workspace_profile = "DEFAULT"'), `The layer:\n${layer}`);
        assert(layer.includes("/ai-gateway/clients/genie-cli/openai/v1"), `The layer:\n${layer}`);
        assert.equal(
            await fs.readFile(config, "utf8").catch(() => null),
            before,
            "Opening the terminal changed Genie's own config.toml",
        );
        const names = await browser.executeWorkbench((vscode) =>
            vscode.window.terminals.map((terminal: { name: string }) => terminal.name),
        );
        assert(names.includes("Genie Code"), `The terminals are ${names.join(", ")}`);
        await screenshot("terminal");
        // Nothing, such as an environment's activation, was typed into Genie's prompt.
        assert.deepEqual(await typedIntoTerminal(), []);
    });
});

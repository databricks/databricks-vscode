import assert from "node:assert";
import fs from "node:fs/promises";
import { sleep, type WebView } from "wdio-vscode-service";
import { waitUntilSeen } from "./wait.ts";

/*
 * What the Genie Code specs share: the fake genie's log, and the Genie Code page, the side bar view's webview, which
 * the specs drive and read. The page's text is what they assert.
 */

/** A line of the fake's log: a message the extension sent. */
export interface Sent {
    readonly id?: number;
    readonly method?: string;
    readonly params?: {
        readonly cwd?: string;
        readonly threadId?: string;
        readonly sandbox?: string;
        readonly approvalPolicy?: string;
        readonly approvalsReviewer?: string;
        readonly sandboxPolicy?: { readonly type?: string };
        /** The profile of `account/databricks/setup` and `databricks/workspace/select`. */
        readonly profile?: string;
    };
    /** The answer to an approval request. */
    readonly result?: { readonly decision?: string };
}

/** What the fake's terminal app (`genie -p <layer>`) logged when it started: see mock/genie/fake-genie.mjs. */
export interface TerminalLaunch {
    readonly argv: string[];
    readonly cwd: string;
    /** The names of the `DATABRICKS_*` and `BUNDLE_VAR_*` variables it got. */
    readonly variables: string[];
    readonly configFile?: string;
    readonly termProgram?: string;
    readonly colorTerm?: string;
    /** The layer's text in Genie's config folder, or null when there was none. */
    readonly layer: string | null;
}

/** The fake's log as entries: the messages the extension sent, its terminal app's starts, and what was typed into it. */
async function logEntries(): Promise<(Sent & { terminal?: TerminalLaunch; typed?: string })[]> {
    const log = process.env.FAKE_GENIE_LOG;
    assert(log, "FAKE_GENIE_LOG isn't set: run this spec through wdio.mock.conf.ts");
    const text = await fs.readFile(log, "utf8").catch(() => "");
    return text
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as Sent & { terminal?: TerminalLaunch; typed?: string });
}

/** Each start of the fake's terminal app, in order. */
export async function terminalLaunches(): Promise<TerminalLaunch[]> {
    return (await logEntries()).flatMap((e) => (e.terminal !== undefined ? [e.terminal] : []));
}

/** What was typed into the fake's terminal app, line by line. */
export async function typedIntoTerminal(): Promise<string[]> {
    return (await logEntries()).flatMap((e) => (e.typed !== undefined ? [e.typed] : []));
}

export async function sent(): Promise<Sent[]> {
    return (await logEntries()).filter((e) => e.terminal === undefined && e.typed === undefined);
}

/** The Genie Code page: the side bar view's webview, found by its title. */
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

/**
 * Waits for an element of the page, the first one a visit uses: a visit reads the page once it has opened, and
 * wdio's 5 s default is too short for a page that is still loading on a busy runner. A click right after it is
 * left at wdio's default check interval.
 */
export async function waitForPageElement(selector: string): Promise<void> {
    await waitUntilSeen(
        async () => $(selector).isExisting(),
        { timeout: 60_000, timeoutMsg: `The page doesn't show ${selector}` },
        () => "",
    );
}

/**
 * Waits for the empty state a conversation with nothing in it shows, and checks its title. The state is plain text, not
 * a live region. Runs inside the page.
 */
export async function waitForEmptyState(): Promise<void> {
    await waitUntilSeen(
        async () => $("#empty").isDisplayed(),
        { timeout: 30_000, interval: 300, timeoutMsg: "The page doesn't show the empty state" },
        () => "",
    );
    assert.equal(await $("#empty-title").getText(), "Genie Code");
}

/** Runs `action` inside the page. */
export async function inPage<T>(action: () => Promise<T>): Promise<T> {
    const page = await genieWebview();
    await page.open();
    try {
        return await action();
    } finally {
        await page.close();
    }
}

/** Waits until the page's visible text has `text`. Runs inside the page. */
export async function waitForPageText(text: string): Promise<void> {
    let seen = "";
    await waitUntilSeen(
        async () => {
            seen = await $("#app").getText();
            return seen.includes(text);
        },
        { timeout: 120_000, interval: 500, timeoutMsg: `The page doesn't show "${text}"` },
        () => `the page shows: ${seen.replace(/\s+/g, " ").slice(0, 600)}`,
    );
}

/** Opens the permission picker, the list above its button. Runs inside the page. */
export async function openPermissions(): Promise<void> {
    await $("#mode-button").click();
    await $("#menu").waitForDisplayed({ timeout: 10_000 });
}

/** The row of the open list for the permission mode `label`, by its title. Runs inside the page. */
export function permissionRow(label: string) {
    return $(
        `//div[@id='menu']//div[@role='option'][.//span[@class='title' and normalize-space()='${label}']]`,
    );
}

/**
 * Chooses the permission mode `label` from the open list, and waits until the picker shows it: the label changes only
 * once the extension has taken the choice, a round trip after the click. Runs inside the page.
 */
export async function choosePermission(label: string): Promise<void> {
    await permissionRow(label).click();
    await browser.waitUntil(async () => (await $("#mode-label").getText()) === label, {
        timeout: 10_000,
        timeoutMsg: `The permission picker didn't show "${label}" after it was chosen`,
    });
}

/** Opens the permission picker and chooses `label`. Runs inside the page. */
export async function pickPermission(label: string): Promise<void> {
    await openPermissions();
    await choosePermission(label);
}

/** Shows the side bar view: the page loads in it. */
export async function openGenieView(): Promise<void> {
    await browser.executeWorkbench((vscode) =>
        vscode.commands.executeCommand("genieChatView.focus"),
    );
}

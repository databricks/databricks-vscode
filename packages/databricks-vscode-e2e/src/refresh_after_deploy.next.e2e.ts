// A `databricks bundle deploy` typed in VS Code's terminal updates the Project view's Resources group by itself.
// It tests the file trigger: the deploy's files must reach DeployFilesWatch, which logs "A deploy wrote" at info
// level to the extension's JSON log, and the job's row must show its link within 30 s of the command's end. Neither
// a focus change nor Refresh is involved, so a focus-triggered check can't make this pass.
// The target's folder (.databricks/bundle/dev_test) is seeded, so it exists before VS Code starts. Otherwise the
// extension's sign-in creates it mid-session, and Linux's recursive watcher can miss the files of a folder created
// that way (parcel-bundler/watcher#97): this spec would then fail about one run in eight. The product covers that
// case with focus (DeployFilesWatch); this spec doesn't test the caveat.
import assert from "node:assert";
import path from "node:path";
import type { CustomTreeSection, TreeItem } from "wdio-vscode-service";
import { createProjectWithJob, getUniqueResourceName } from "./utils/bundle-fixtures.ts";
import { getActionButton, waitForLogin } from "./utils/configuration.ts";
import { dismissNotifications } from "./utils/dismiss-notifications.ts";
import { waitForBundleExplorer, waitForResourceViewItem } from "./utils/explorer.ts";
import { extensionLogEntries } from "./utils/extension-log.ts";

const LINK = "Open link externally";
/** One window, from the deploy's command ending: the trigger logs, and the refresh shows the link. */
const UPDATE_WAIT_MS = 30_000;
/** The line DeployFilesWatch logs when a deploy's file is written. */
const DEPLOY_WROTE = "A deploy wrote";
/** The bundled CLI, which the terminal puts first on PATH. */
const CLI_DIR = path.join(import.meta.dirname, "../../databricks-vscode/bin");

interface EndedCommand {
    commandLine: string;
    exitCode: number | null;
}

/** A terminal of VS Code's own, with bash, where shell integration reports each command's end. */
async function openTerminal(cwd: string) {
    const env: Record<string, string> = {
        PATH: `${CLI_DIR}:${process.env.PATH ?? ""}`,
        ...(process.env.DATABRICKS_CONFIG_FILE
            ? { DATABRICKS_CONFIG_FILE: process.env.DATABRICKS_CONFIG_FILE }
            : {}),
        // The CLI reaches the mock through its proxy only (mock/README.md); a real workspace needs none.
        HTTPS_PROXY: process.env.MOCK_PROXY_PORT
            ? `http://127.0.0.1:${process.env.MOCK_PROXY_PORT}`
            : (process.env.HTTPS_PROXY ?? ""),
        NO_PROXY: "localhost,127.0.0.1",
    };
    await browser.executeWorkbench(
        (vscode, options: { cwd: string; env: Record<string, string> }) => {
            const g = globalThis as Record<string, unknown>;
            const terminal = vscode.window.createTerminal({
                name: "Deploy",
                shellPath: "/bin/bash",
                cwd: options.cwd,
                env: options.env,
            });
            g.__deployTerminal = terminal;
            g.__deployEnds = [];
            vscode.window.onDidEndTerminalShellExecution((e: unknown) => {
                const end = e as {
                    execution: { commandLine: { value: string } };
                    exitCode?: number;
                };
                (g.__deployEnds as unknown[]).push({
                    commandLine: end.execution.commandLine.value,
                    exitCode: end.exitCode ?? null,
                });
            });
            terminal.show(true);
        },
        { cwd, env },
    );
    await browser.waitUntil(
        () =>
            browser.executeWorkbench(() => {
                const terminal = (globalThis as Record<string, unknown>).__deployTerminal as
                    | { shellIntegration?: unknown }
                    | undefined;
                return Boolean(terminal?.shellIntegration);
            }),
        {
            timeout: 60_000,
            interval: 500,
            timeoutMsg: "The terminal's shell integration never started",
        },
    );
}

async function typeInTerminal(text: string) {
    await browser.executeWorkbench((vscode, command: string) => {
        (
            globalThis as unknown as Record<
                string,
                { sendText: (text: string, addNewLine?: boolean) => void }
            >
        ).__deployTerminal!.sendText(command, true);
    }, text);
}

/** Whether the trigger has logged a deploy's file: the JSON log holds every level, as the output channel doesn't. */
async function deployWroteLogged(): Promise<boolean> {
    return (await extensionLogEntries()).some((entry) => entry.message.includes(DEPLOY_WROTE));
}

/** The first command in the terminal that mentions `bundle` and has ended, or null. */
function endedBundleCommand(): Promise<EndedCommand | null> {
    return browser.executeWorkbench(() => {
        const ends = ((globalThis as Record<string, unknown>).__deployEnds ?? []) as EndedCommand[];
        return ends.find((e) => /\bbundle\b/.test(e.commandLine)) ?? null;
    });
}

describe("Resources group after a deploy in the terminal", function () {
    this.timeout(6 * 60 * 1000);
    let section: CustomTreeSection;
    let jobName: string;

    /** The job's row, hovered, so its inline actions show. */
    async function jobRow(timeout: number): Promise<TreeItem> {
        const job = await waitForResourceViewItem(section, "Jobs", jobName, timeout);
        await job.elem.moveTo();
        return job;
    }

    /** Whether the job's row shows its link. A row that can't be found throws: it isn't "no link". */
    async function linkShown(): Promise<boolean> {
        return (await getActionButton(await jobRow(5_000), LINK)) !== undefined;
    }

    before(async () => {
        assert(process.env.WORKSPACE_PATH, "WORKSPACE_PATH doesn't exist");
        assert(process.env.TEST_DEFAULT_CLUSTER_ID, "TEST_DEFAULT_CLUSTER_ID doesn't exist");
        jobName = (
            await createProjectWithJob(
                getUniqueResourceName("refresh_after_deploy"),
                process.env.WORKSPACE_PATH,
                process.env.TEST_DEFAULT_CLUSTER_ID,
            )
        ).name!;
        await dismissNotifications();
    });

    it("waits for the job in the Resources group, not yet deployed", async () => {
        await waitForLogin("DEFAULT");
        section = await waitForBundleExplorer();
        assert.strictEqual(await linkShown(), false, "a job never deployed has a link");
    });

    it("logs the deploy's files, and shows the job's link, within 30 s of the command's end", async () => {
        await openTerminal(process.env.WORKSPACE_PATH!);
        await typeInTerminal("databricks bundle deploy -t dev_test");
        let ended: EndedCommand | null = null;
        await browser.waitUntil(
            async () => {
                ended = await endedBundleCommand();
                return ended !== null;
            },
            { timeout: 4 * 60 * 1000, interval: 1_000, timeoutMsg: "The deploy never ended" },
        );
        assert.strictEqual(ended!.exitCode, 0, `The deploy exited with ${ended!.exitCode}`);

        let logged = false;
        let shown = false;
        let lastRead: unknown;
        try {
            await browser.waitUntil(
                async () => {
                    logged = logged || (await deployWroteLogged());
                    if (!shown) {
                        shown = await linkShown().catch((e: unknown) => {
                            lastRead = e;
                            return false;
                        });
                    }
                    return logged && shown;
                },
                { timeout: UPDATE_WAIT_MS, interval: 1_000 },
            );
        } catch (e) {
            throw new Error(
                `Within ${UPDATE_WAIT_MS} ms of the command's end, the deploy's files ${logged ? "were" : "were not"} logged and the job's link ${shown ? "showed" : "did not show"} (last read: ${String(lastRead)})`,
                { cause: e },
            );
        }
    });
});

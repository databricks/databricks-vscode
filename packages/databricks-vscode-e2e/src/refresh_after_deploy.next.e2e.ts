// A `databricks bundle deploy` run outside the extension updates the Project view's Resources group by itself.
// The deploy runs as a child process of this test, not in a VS Code terminal: it is outside the extension just the
// same, and its promise settles when the process exits, so "the command's end" is exact on every platform. A terminal
// needed bash, a POSIX PATH and shell integration, which the Windows runs of the integration matrix don't have.
// It tests the file trigger: the deploy's files must reach DeployFilesWatch, which logs "A deploy wrote" at info
// level to the extension's JSON log, and the job's row must show its link within 30 s of the command's end. Neither
// a focus change nor Refresh is involved, so a focus-triggered check can't make this pass.
// The target's folder (.databricks/bundle/dev_test) is seeded, so it exists before VS Code starts. Otherwise the
// extension's sign-in creates it mid-session, and Linux's recursive watcher can miss the files of a folder created
// that way (parcel-bundler/watcher#97): this spec would then fail about one run in eight. The product covers that
// case with focus (DeployFilesWatch); this spec doesn't test the caveat.
import assert from "node:assert";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { CustomTreeSection, TreeItem } from "wdio-vscode-service";
import { createProjectWithJob, getUniqueResourceName } from "./utils/bundle-fixtures.ts";
import { getActionButton, waitForLogin } from "./utils/configuration.ts";
import { dismissNotifications } from "./utils/dismiss-notifications.ts";
import { waitForBundleExplorer, waitForResourceViewItem } from "./utils/explorer.ts";
import { extensionLogEntries } from "./utils/extension-log.ts";

const execFileAsync = promisify(execFile);
const LINK = "Open link externally";
/** One window, from the deploy's command ending: the trigger logs, and the refresh shows the link. */
const UPDATE_WAIT_MS = 30_000;
const DEPLOY_TIMEOUT_MS = 4 * 60 * 1000;
/** The line DeployFilesWatch logs when a deploy's file is written. */
const DEPLOY_WROTE = "A deploy wrote";
/** The bundled CLI, named as the extension's `bundledCliPath` names it. */
const CLI = path.join(
    import.meta.dirname,
    "../../databricks-vscode/bin",
    process.platform === "win32" ? "databricks.exe" : "databricks",
);

/** Runs the deploy in `cwd`, and resolves when the CLI exits: it throws, with the CLI's stderr, if the deploy fails. */
async function deployOutside(cwd: string): Promise<void> {
    try {
        await execFileAsync(CLI, ["bundle", "deploy", "-t", "dev_test"], {
            cwd,
            timeout: DEPLOY_TIMEOUT_MS,
            env: {
                ...process.env,
                // The CLI reaches the mock through its proxy only (mock/README.md); a real workspace needs none.
                HTTPS_PROXY: process.env.MOCK_PROXY_PORT
                    ? `http://127.0.0.1:${process.env.MOCK_PROXY_PORT}`
                    : (process.env.HTTPS_PROXY ?? ""),
                NO_PROXY: "localhost,127.0.0.1",
            },
        });
    } catch (e) {
        // Node's message is only "Command failed: <cmd>"; the CLI's own error is in `stderr`.
        const { code, stderr } = e as { code?: number | string; stderr?: string };
        throw new Error(`The deploy exited with ${code}: ${stderr ?? ""}`, { cause: e });
    }
}

/** Whether the trigger has logged a deploy's file: the JSON log holds every level, as the output channel doesn't. */
async function deployWroteLogged(): Promise<boolean> {
    return (await extensionLogEntries()).some((entry) => entry.message.includes(DEPLOY_WROTE));
}

describe("Resources group after a deploy outside the extension", function () {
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
        await deployOutside(process.env.WORKSPACE_PATH!);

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

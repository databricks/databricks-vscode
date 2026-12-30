import assert from "node:assert";
import type { CustomTreeSection } from "wdio-vscode-service";
import { getActionButton, waitForLogin } from "./configuration.ts";
import { dismissNotifications } from "./dismiss-notifications.ts";
import { getViewSection, waitForGroup } from "./view.ts";

/* Ported from the old suite's `dabsExplorerUtils.ts`, and `waitForDeployment` from its `commonUtils.ts`. */

/** The bundle's resources, a group of the PROJECT view: its rows are "Jobs", "Pipelines"…. */
export const RESOURCES = "Resources";

export async function getResourceViewItem(
    resourceExplorer: CustomTreeSection,
    resourceType: "Jobs" | "Pipelines",
    resourceName: string,
) {
    const jobs = await resourceExplorer.openItem(RESOURCES, resourceType);
    for (const job of jobs) {
        if ((await job.elem.getText()).includes(resourceName)) {
            return job;
        }
    }
}

/**
 * Waits for the `resourceType` row whose label holds `resourceName`. The
 * Resources group can show before that row is readable, so one read
 * (`getResourceViewItem`) can miss it. On a timeout, the error lists the rows
 * the last read saw.
 */
export async function waitForResourceViewItem(
    resourceExplorer: CustomTreeSection,
    resourceType: "Jobs" | "Pipelines",
    resourceName: string,
    timeout = 20_000,
) {
    let found: Awaited<ReturnType<typeof getResourceViewItem>>;
    let rows: string[] = [];
    try {
        await browser.waitUntil(
            async () => {
                try {
                    const items = await resourceExplorer.openItem(RESOURCES, resourceType);
                    rows = await Promise.all(items.map((item) => item.elem.getText()));
                    found = items.find((_, i) => rows[i]!.includes(resourceName));
                } catch (e) {
                    rows = [`(reading the rows failed: ${String(e)})`];
                }
                return found !== undefined;
            },
            { timeout, interval: 1_000 },
        );
    } catch {
        throw new Error(
            `${resourceName} not found in ${RESOURCES} > ${resourceType} within ${timeout}ms; ` +
                `its rows were: ${rows.length ? rows.map((r) => JSON.stringify(r)).join(", ") : "none"}`,
        );
    }
    return found!;
}

function isStaleElementError(error: unknown): boolean {
    return error instanceof Error && /stale element/i.test(`${error.name} ${error.message}`);
}

/**
 * Hovers the `resourceType` row for `resourceName` and clicks its inline
 * action `label`. The view redraws its rows when the bundle's deployed state
 * loads, as right after login, which detaches a row read moments earlier. A
 * click on a detached element never reaches VS Code, so reading the row again
 * and retrying can't run the action twice.
 */
export async function clickResourceAction(
    resourceExplorer: CustomTreeSection,
    resourceType: "Jobs" | "Pipelines",
    resourceName: string,
    label: string,
    attempts = 5,
) {
    for (let attempt = 1; ; attempt++) {
        try {
            const item = await waitForResourceViewItem(
                resourceExplorer,
                resourceType,
                resourceName,
            );
            await item.elem.moveTo();
            const button = await getActionButton(item, label);
            assert(button, `"${label}" button not found on ${resourceName}`);
            await button.click();
            return;
        } catch (e) {
            if (!isStaleElementError(e) || attempt >= attempts) {
                throw e;
            }
            console.log(
                `"${label}" on ${resourceName} went stale (attempt ${attempt} of ${attempts}), retrying`,
            );
            await browser.pause(1_000);
        }
    }
}

export async function geTaskViewItem(
    resourceExplorerView: CustomTreeSection,
    resourceName: string,
    taskName: string,
) {
    const tasks = await getResourceSubItems(resourceExplorerView, "Jobs", resourceName, "Tasks");
    for (const task of tasks) {
        if ((await task.elem.getText()).includes(taskName)) {
            return task;
        }
    }
}

export async function getResourceSubItems(
    resourceExplorerView: CustomTreeSection,
    resourceType: "Jobs" | "Pipelines",
    resourceName: string,
    ...subItemNames: string[]
) {
    const resourceViewItem = await waitForResourceViewItem(
        resourceExplorerView,
        resourceType,
        resourceName,
    );
    return await resourceExplorerView.openItem(
        RESOURCES,
        resourceType,
        await resourceViewItem.elem.getText(),
        ...subItemNames,
    );
}

/** The run row's statuses while a run is under way (`SimplifiedRunState`). */
const ACTIVE_RUN_STATUSES = new Set(["Pending", "Running", "Terminating", "Cancelling"]);
/** The statuses a run that has ended can't leave. */
const FINAL_RUN_STATUSES = new Set(["Success", "Failed", "Skipped", "Cancelled", "Terminated"]);

/**
 * Waits for the run row to show `successLabel`. Once the row has shown the
 * run under way, another final status fails at once rather than at `timeout`:
 * the row may show the previous run's status before it picks the new one up.
 */
export async function waitForRunStatus(
    resourceExplorerView: CustomTreeSection,
    resourceType: "Jobs" | "Pipelines",
    resourceName: string,
    successLabel: string,
    timeout: number = 120_000,
) {
    console.log("Waiting for run to finish");
    let sawActive = false;
    let ended: string | undefined;
    await browser.waitUntil(
        async () => {
            const item = await getResourceViewItem(
                resourceExplorerView,
                resourceType,
                resourceName,
            );
            if (item === undefined) {
                console.log(`Item ${resourceName} not found`);
                return false;
            }

            const runStatusItem = await item.findChildItem("Run Status");
            if (runStatusItem === undefined) {
                console.log("Run status item not found");
                return false;
            }

            const description = await runStatusItem.getDescription();
            console.log(`Run status: ${description}`);

            if (description === successLabel) {
                return true;
            }
            if (description === undefined) {
                return false;
            }
            if (ACTIVE_RUN_STATUSES.has(description)) {
                sawActive = true;
            } else if (sawActive && FINAL_RUN_STATUSES.has(description)) {
                ended = description;
                return true;
            }
            return false;
        },
        {
            timeout,
            interval: 5_000,
            timeoutMsg: `The run status didn't reach success within ${timeout}ms`,
        },
    );
    if (ended !== undefined) {
        throw new Error(`The run ended as ${ended}, not ${successLabel}`);
    }
}

export async function waitForDeployment() {
    console.log("Waiting for deployment to finish");
    await waitForBundleOutput("Bundle deployed successfully");
}

/**
 * The channel's text since its last clear. The output view renders only the
 * lines that fit, so later lines, such as a validate's, can push `message` out
 * of it before a poll reads it. VS Code also gives extensions the channel as an
 * `output:` document, which has all of it.
 */
async function bundleLogText(outputView: { getText(): Promise<string[]> }): Promise<string> {
    const text = await browser.executeWorkbench(
        (vscode) =>
            vscode.workspace.textDocuments
                .find(
                    (d: { uri: { scheme: string; path: string }; getText(): string }) =>
                        d.uri.scheme === "output" && d.uri.path.includes("Databricks Bundle Logs"),
                )
                ?.getText() as string | undefined,
    );
    return text ?? (await outputView.getText()).join("");
}

/**
 * Waits until the "Databricks Bundle Logs" output channel shows `message` and
 * the explorer's refresh after it.
 */
export async function waitForBundleOutput(
    message: string,
    { timeout = 60_000, interval = 1_000 } = {},
) {
    const workbench = await browser.getWorkbench();
    await browser.waitUntil(
        async () => {
            try {
                await browser.executeWorkbench(async (vscode) => {
                    await vscode.commands.executeCommand("workbench.panel.output.focus");
                });
                const outputView = await workbench.getBottomBar().openOutputView();

                if ((await outputView.getCurrentChannel()) !== "Databricks Bundle Logs") {
                    await outputView.selectChannel("Databricks Bundle Logs");
                }

                const logs = await bundleLogText(outputView);
                console.log("------------ Bundle Output ------------");
                console.log(logs);
                const at = logs.indexOf(message);
                return at >= 0 && logs.includes("Bundle configuration refreshed", at);
            } catch {
                return false;
            }
        },
        {
            timeout,
            interval,
            timeoutMsg: `Can't find '${message}' message in output channel`,
        },
    );
}

/** Waits until the PROJECT view's `Resources` group shows, which needs resources in the bundle. */
export async function waitForResourcesGroup(section: CustomTreeSection, timeoutMs = 20_000) {
    await waitForGroup(section, RESOURCES, timeoutMs);
}

/**
 * Waits for the extension to activate and log in to the DEFAULT profile, then
 * for the bundle's resources to load into the PROJECT view's Resources group.
 */
export async function waitForBundleExplorer(): Promise<CustomTreeSection> {
    assert(await getViewSection("PROJECT"));
    await waitForLogin("DEFAULT");
    await dismissNotifications();
    const section = (await getViewSection("PROJECT")) as CustomTreeSection | undefined;
    assert(section);
    await waitForResourcesGroup(section);
    return section;
}

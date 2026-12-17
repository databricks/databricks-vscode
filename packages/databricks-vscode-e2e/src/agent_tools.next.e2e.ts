import assert from "node:assert";
import {
    getBasicBundleConfig,
    profileHost,
    writeRootBundleConfig,
} from "./utils/bundle-fixtures.ts";
import { getConfigurationItem, waitForInput, waitForLogin } from "./utils/configuration.ts";
import { dismissNotifications } from "./utils/dismiss-notifications.ts";

const TOOL = "databricks_get_project_state";
const SELECT = "databricks_select_target";

/** Runs a language model tool as an extension would, outside a chat request, and returns its text. */
async function invokeTool(name: string, input: object): Promise<string> {
    return browser.executeWorkbench(
        async (vscode, tool: string, toolInput: object) => {
            try {
                const result = await vscode.lm.invokeTool(tool, {
                    input: toolInput,
                    toolInvocationToken: undefined,
                });
                return result.content
                    .map((part: { value?: unknown }) =>
                        typeof part.value === "string" ? part.value : "",
                    )
                    .join("");
            } catch (e) {
                return `Error: ${e instanceof Error ? e.message : String(e)}`;
            }
        },
        name,
        input,
    );
}

/** Waits until the Target row shows `name`. */
async function waitForTarget(name: string) {
    let last: string | undefined;
    await browser
        .waitUntil(
            async () => {
                const item = await getConfigurationItem("Target");
                last = item && `${await item.getLabel()}: ${await item.getDescription()}`;
                return last === `Target: ${name}`;
            },
            { timeout: 60_000, interval: 1_000 },
        )
        .catch(() => {
            throw new Error(`The Target row never showed ${name}; it shows "${last}"`);
        });
}

/**
 * The language model tools, as an agent reaches them: VS Code lists the
 * contribution, and `lm.invokeTool` runs it outside a chat request, which is
 * how an extension calls a tool, without Copilot. A tool that asked for a
 * confirmation would show a modal there and never resolve, so a result also
 * shows the read-only tool asks for none.
 */
describe("Agent tools", async function () {
    this.timeout(3 * 60 * 1000);

    before(async () => {
        assert(process.env.WORKSPACE_PATH, "WORKSPACE_PATH doesn't exist");
        const host = process.env.DATABRICKS_HOST ?? profileHost();
        await writeRootBundleConfig(
            getBasicBundleConfig(
                {
                    targets: {
                        prod_test: {
                            mode: "production",
                            workspace: {
                                host,
                                root_path: "/Workspace/Shared/.bundle/${bundle.name}/prod_test",
                            },
                        },
                    },
                },
                false,
            ),
            process.env.WORKSPACE_PATH,
        );
        await waitForLogin("DEFAULT");
        await dismissNotifications();
    });

    it("lists the project-state tool among the window's language model tools", async () => {
        const names = await browser.executeWorkbench((vscode) =>
            vscode.lm.tools.map((t: { name: string }) => t.name),
        );
        assert(names.includes(TOOL), `lm.tools has ${names.join(", ") || "no tools"}`);
    });

    it("reports the window's connection and target, with no confirmation and no credentials", async () => {
        const text = await browser.executeWorkbench(async (vscode, name: string) => {
            const result = await vscode.lm.invokeTool(name, {
                input: {},
                toolInvocationToken: undefined,
            });
            return result.content
                .map((part: { value?: unknown }) =>
                    typeof part.value === "string" ? part.value : "",
                )
                .join("");
        }, TOOL);
        const state = JSON.parse(text.slice(text.indexOf("\n") + 1)) as {
            connection: { status: string; host?: string };
            project: { target: { name: string; mode?: string } | null } | null;
        };
        assert.strictEqual(state.connection.status, "connected", text);
        assert.strictEqual(new URL(state.connection.host!).host, new URL(profileHost()).host, text);
        assert.deepStrictEqual(
            state.project?.target && {
                name: state.project.target.name,
                mode: state.project.target.mode,
            },
            { name: "dev_test", mode: "development" },
            text,
        );
        assert(!/dapi|token\s*=/i.test(text), `The result names a credential: ${text}`);
    });

    it("selects another target for the agent, and the Project view follows", async () => {
        await waitForTarget("dev_test");

        const text = await invokeTool(SELECT, { target: "prod_test" });
        assert(text.startsWith("Selected."), text);
        await waitForTarget("prod_test");
    });

    it("answers a target the bundle doesn't have with the ones it has", async () => {
        const text = await invokeTool(SELECT, { target: "staging" });
        assert.match(
            text,
            /The bundle has no target "staging"\. Its targets are dev_test, prod_test\./,
        );
        await waitForTarget("prod_test");
    });

    it("selects a target from the command's picker too, the same action", async () => {
        // Not awaited: the command resolves only once the picker closes.
        await browser.executeWorkbench((vscode) => {
            void vscode.commands.executeCommand("databricks.connection.bundle.selectTarget");
        });
        const input = await waitForInput();
        assert(await input.findQuickPick("dev_test"), "dev_test is absent in the target picker");
        await input.selectQuickPick("dev_test");
        await waitForTarget("dev_test");
    });
});

import assert from "node:assert";
import {
    getBasicBundleConfig,
    profileHost,
    writeRootBundleConfig,
} from "./utils/bundle-fixtures.ts";
import { waitForLogin } from "./utils/configuration.ts";
import { dismissNotifications } from "./utils/dismiss-notifications.ts";

const TOOL = "databricks_get_project_state";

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
        await writeRootBundleConfig(getBasicBundleConfig({}, false), process.env.WORKSPACE_PATH);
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
});

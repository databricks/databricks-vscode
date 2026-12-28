import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceFolder } from "vscode";
import {
    CURRENT_FILE_CONFIGURATION,
    CurrentFileConfigurationProvider,
    DatabricksDebugConfigurationProvider,
    type DatabricksPythonDebugConfiguration,
    type DebugConfigurationDeps,
} from "./DatabricksDebugConfigurationProvider";

const BOOTSTRAP = "/extension/resources/python/dbconnect-bootstrap.py";
const VARIABLES = {
    DATABRICKS_CONFIG_PROFILE: "DEFAULT",
    DATABRICKS_SERVERLESS_COMPUTE_ID: "auto",
    DATABRICKS_TOKEN: "",
};

function resolve(
    configuration: DatabricksPythonDebugConfiguration,
    variables: Record<string, string> | undefined = VARIABLES,
) {
    const provider = new DatabricksDebugConfigurationProvider({
        bootstrapPath: BOOTSTRAP,
        variables: async () => variables,
    });
    return provider.resolveDebugConfigurationWithSubstitutedVariables(undefined, configuration);
}

describe("DatabricksDebugConfigurationProvider (RUN-06)", () => {
    it("runs databricks: true sessions through the bootstrap, with the program first", async () => {
        const resolved = await resolve({
            type: "debugpy",
            name: "x",
            request: "launch",
            databricks: true,
            program: "/project/a.py",
            args: ["--n", "1"],
        });
        expect(resolved).toMatchObject({
            program: BOOTSTRAP,
            args: ["/project/a.py", "--n", "1"],
            env: VARIABLES,
        });
    });

    it("gives ms-python's test sessions the variables, without the bootstrap", async () => {
        for (const configuration of [
            { type: "python", name: "x", request: "test" },
            {
                type: "debugpy",
                name: "Debug Unit Test",
                request: "launch",
                program: "/project/t.py",
            },
            {
                type: "debugpy",
                name: "x",
                request: "launch",
                program: "/project/t.py",
                env: { RUN_TEST_IDS_PORT: "1234" },
            },
        ]) {
            const resolved = await resolve({ ...configuration });
            expect(resolved.program).toBe(configuration.program);
            expect(resolved.env).toMatchObject(VARIABLES);
        }
    });

    it("lets the session's own env win", async () => {
        const resolved = await resolve({
            type: "debugpy",
            name: "x",
            request: "launch",
            databricks: true,
            program: "/a.py",
            env: { DATABRICKS_CONFIG_PROFILE: "OTHER", MINE: "1" },
        });
        expect(resolved.env).toEqual({
            ...VARIABLES,
            DATABRICKS_CONFIG_PROFILE: "OTHER",
            MINE: "1",
        });
    });

    it("adds only the Databricks variables, not the host's environment", async () => {
        const resolved = await resolve({
            type: "debugpy",
            name: "x",
            request: "launch",
            databricks: true,
            program: "/a.py",
        });
        expect(new Set(Object.keys(resolved.env ?? {}))).toEqual(new Set(Object.keys(VARIABLES)));
    });

    it("leaves other sessions untouched", async () => {
        const configuration = {
            type: "debugpy",
            name: "Python: Current File",
            request: "launch",
            program: "/a.py",
        };
        expect(await resolve({ ...configuration })).toEqual(configuration);
    });

    it("adds nothing without a session or a connection", async () => {
        const resolved = await resolve(
            { type: "debugpy", name: "x", request: "launch", databricks: true, program: "/a.py" },
            undefined,
        );
        expect(resolved).toMatchObject({ program: BOOTSTRAP, args: ["/a.py"], env: {} });
    });
});

describe("the run gate, before variables are substituted (RUN-05, RUN-06)", () => {
    const PYTHON = "/project/.venv/bin/python";

    function gated(gate: DebugConfigurationDeps["gate"]) {
        return new DatabricksDebugConfigurationProvider({
            bootstrapPath: BOOTSTRAP,
            variables: async () => VARIABLES,
            gate,
        });
    }

    it("gates a databricks: true session that names no interpreter, and pins the one the gate checked", async () => {
        const gate = vi.fn(async () => ({ python: PYTHON }));
        const resolved = await gated(gate).resolveDebugConfiguration(undefined, {
            type: "debugpy",
            name: CURRENT_FILE_CONFIGURATION,
            request: "launch",
            databricks: true,
            program: "${file}",
        });
        expect(gate).toHaveBeenCalledOnce();
        expect(resolved).toMatchObject({ program: "${file}", python: PYTHON });
    });

    it("stops the launch when the gate stops it", async () => {
        const resolved = await gated(async () => ({ stop: true })).resolveDebugConfiguration(
            undefined,
            { type: "debugpy", name: "x", request: "launch", databricks: true, program: "${file}" },
        );
        expect(resolved).toBeUndefined();
    });

    it("doesn't gate a session that names its interpreter, as the extension's own debug session does", async () => {
        const gate = vi.fn(async () => ({ stop: true as const }));
        const configuration = {
            type: "debugpy",
            name: "Databricks Connect",
            request: "launch",
            databricks: true,
            program: "/project/a.py",
            python: PYTHON,
        };
        expect(
            await gated(gate).resolveDebugConfiguration(undefined, { ...configuration }),
        ).toEqual(configuration);
        expect(gate).not.toHaveBeenCalled();
    });

    it.each([
        ["the deprecated pythonPath", { pythonPath: PYTHON }],
        ["a preLaunchTask, which VS Code runs after this", { preLaunchTask: "make venv" }],
    ])("doesn't gate a session with %s", async (_, extra) => {
        const gate = vi.fn(async () => ({ stop: true as const }));
        const configuration = {
            type: "debugpy",
            name: "x",
            request: "launch",
            databricks: true,
            program: "${file}",
            ...extra,
        };
        expect(
            await gated(gate).resolveDebugConfiguration(undefined, { ...configuration }),
        ).toEqual(configuration);
        expect(gate).not.toHaveBeenCalled();
    });

    it("leaves other sessions alone, and a databricks: true one as it is without a project session", async () => {
        const gate = vi.fn(async () => undefined);
        const other = {
            type: "debugpy",
            name: "Python: Current File",
            request: "launch",
            program: "/a.py",
        };
        expect(await gated(gate).resolveDebugConfiguration(undefined, { ...other })).toEqual(other);
        expect(gate).not.toHaveBeenCalled();
        const databricks = { ...other, name: "x", databricks: true };
        expect(await gated(gate).resolveDebugConfiguration(undefined, { ...databricks })).toEqual(
            databricks,
        );
        expect(gate).toHaveBeenCalledOnce();
    });
});

describe("CurrentFileConfigurationProvider (RUN-06)", () => {
    const ROOT = path.resolve("/work/project");
    const folder = (fsPath: string) =>
        ({ uri: { fsPath }, name: path.basename(fsPath), index: 0 }) as unknown as WorkspaceFolder;

    it("offers a debugpy session of the active file with Databricks Connect, for the project's workspace folder", async () => {
        const provider = new CurrentFileConfigurationProvider(async () => ROOT);
        for (const f of [ROOT, path.dirname(ROOT)]) {
            expect(await provider.provideDebugConfigurations(folder(f))).toEqual([
                {
                    type: "debugpy",
                    request: "launch",
                    name: "Databricks Connect: Current File",
                    databricks: true,
                    program: "${file}",
                    console: "integratedTerminal",
                    cwd: ROOT,
                },
            ]);
        }
    });

    it("offers nothing without a project, for another folder, or for the user settings' configurations", async () => {
        expect(
            await new CurrentFileConfigurationProvider(
                async () => undefined,
            ).provideDebugConfigurations(folder(ROOT)),
        ).toEqual([]);
        const provider = new CurrentFileConfigurationProvider(async () => ROOT);
        for (const other of [path.resolve("/work/other"), `${ROOT}-2`, path.join(ROOT, "src")]) {
            expect(await provider.provideDebugConfigurations(folder(other))).toEqual([]);
        }
        expect(await provider.provideDebugConfigurations(undefined)).toEqual([]);
    });
});

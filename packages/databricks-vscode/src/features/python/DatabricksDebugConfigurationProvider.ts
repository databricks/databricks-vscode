import path from "node:path";
import type { DebugConfiguration, DebugConfigurationProvider, WorkspaceFolder } from "vscode";

/** A `python` or `debugpy` launch configuration, with the attribute we contribute. */
export interface DatabricksPythonDebugConfiguration extends DebugConfiguration {
    /** Runs the program through `dbconnect-bootstrap.py`, with the project's Databricks variables. */
    databricks?: boolean;
    program?: string;
    args?: string[];
    env?: Record<string, string | undefined>;
    console?: "integratedTerminal" | "externalTerminal" | "internalConsole";
    /** The interpreter debugpy runs. */
    python?: string;
    /** The deprecated name of `python`, which debugpy reads when `python` is unset. */
    pythonPath?: string;
    /** A task VS Code runs before the session, after `resolveDebugConfiguration`. */
    preLaunchTask?: string;
    /** The working directory. */
    cwd?: string;
}

export interface DebugConfigurationDeps {
    /** `resources/python/dbconnect-bootstrap.py`. */
    readonly bootstrapPath: string;
    /** The project's Databricks variables, as the env file has them; undefined without a session or a connection. */
    variables(): Promise<Record<string, string> | undefined>;
    /**
     * The run gate, for a `databricks: true` session that names no
     * interpreter: the interpreter to pin, or stop, the gate having said why.
     * Undefined without a project session whose Python the extension
     * manages, which leaves the session as it is.
     */
    gate?(): Promise<{ readonly python: string } | { readonly stop: true } | undefined>;
}

/** The ms-python test runner's sessions, as the old provider recognised them. */
function isTest(configuration: DebugConfiguration): boolean {
    const env = configuration["env"] as Record<string, unknown> | undefined;
    return (
        env?.["RUN_TEST_IDS_PORT"] !== undefined ||
        configuration.request === "test" ||
        configuration.name === "Debug Unit Test"
    );
}

/**
 * Gives `python` and `debugpy` sessions the project's Databricks variables
 * (RUN-06): those with `databricks: true`, which also run through the
 * bootstrap, and ms-python's test sessions, so pytest can use Databricks
 * Connect. Other sessions are untouched. Ports the old
 * `DatabricksDebugConfigurationProvider`.
 *
 * Only the Databricks variables are added. The old "Debug current file
 * with Databricks Connect" also copied the extension host's whole
 * environment into the configuration; it no longer does. The session's own
 * `env` wins, as before.
 */
export class DatabricksDebugConfigurationProvider implements DebugConfigurationProvider {
    constructor(private readonly deps: DebugConfigurationDeps) {}

    /**
     * Before variables are substituted: a `databricks: true` session that
     * names no `python`, as F5 on "Databricks Connect: Current File" or a
     * `launch.json` configuration starts, goes through the gate "Debug
     * current file with Databricks Connect" does (RUN-05), and runs on the
     * interpreter it checked. Undefined stops the launch, as VS Code reads it.
     * That command's own session names the interpreter its gate checked, as
     * does a configuration that picks one (`python`, or the deprecated
     * `pythonPath`), and neither goes through it again. Nor does one with a
     * `preLaunchTask`: VS Code runs the task after this, and the task may be
     * what makes the environment ready.
     */
    async resolveDebugConfiguration(
        _folder: WorkspaceFolder | undefined,
        configuration: DatabricksPythonDebugConfiguration,
    ): Promise<DatabricksPythonDebugConfiguration | undefined> {
        if (
            configuration.databricks !== true ||
            configuration.python !== undefined ||
            configuration.pythonPath !== undefined ||
            configuration.preLaunchTask !== undefined
        ) {
            return configuration;
        }
        const gate = await this.deps.gate?.();
        if (gate === undefined) {
            return configuration;
        }
        return "stop" in gate ? undefined : { ...configuration, python: gate.python };
    }

    async resolveDebugConfigurationWithSubstitutedVariables(
        _folder: WorkspaceFolder | undefined,
        configuration: DatabricksPythonDebugConfiguration,
    ): Promise<DatabricksPythonDebugConfiguration> {
        if (configuration.databricks !== true && !isTest(configuration)) {
            return configuration;
        }
        // Only explicit Databricks configurations run through the bootstrap; tests don't.
        if (configuration.databricks === true) {
            const program = configuration.program;
            configuration.program = this.deps.bootstrapPath;
            configuration.args = [
                ...(program !== undefined ? [program] : []),
                ...(configuration.args ?? []),
            ];
        }
        configuration.env = { ...(await this.deps.variables()), ...configuration.env };
        return configuration;
    }
}

/** What F5's list of configurations calls the active file's Databricks Connect session (RUN-06). */
export const CURRENT_FILE_CONFIGURATION = "Databricks Connect: Current File";

/** Whether `child` is `parent` or inside it. */
function isWithin(parent: string, child: string): boolean {
    const relative = path.relative(parent, child);
    return (
        relative === "" ||
        (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
}

/**
 * "Databricks Connect: Current File", one of the dynamic configurations F5
 * lists under "Databricks...", so F5 and Ctrl+F5 debug and run the active
 * file with Databricks Connect without a `launch.json` (RUN-06). VS Code keeps
 * the one picked, and from then on F5 alone starts it. It is a `debugpy`
 * session with `databricks: true`, which `DatabricksDebugConfigurationProvider`
 * gates and runs through the bootstrap.
 *
 * It is registered for this extension's own `databricks` debug type: VS Code
 * asks one dynamic provider per type, and for `debugpy` that is the Python
 * Debugger's, with its own configurations. VS Code keeps a pick under the
 * provider's type, not the configuration's, and asks the provider for it
 * again after a reload: the `onDebugDynamicConfigurations:databricks`
 * activation event tells it whose it is before the extension is active.
 *
 * It is offered for the workspace folder of a project whose Python the
 * extension manages, signed in or not, so the pick is still there when VS
 * Code asks before the sign-in is back; signed out, the gate asks to sign
 * in. `root()` waits for project detection, as VS Code may ask before the
 * project is found, and is undefined without such a project, as in a
 * session window.
 * The user settings' configurations (no folder) don't list it twice.
 */
export class CurrentFileConfigurationProvider implements DebugConfigurationProvider {
    constructor(private readonly root: () => Promise<string | undefined>) {}

    async provideDebugConfigurations(
        folder: WorkspaceFolder | undefined,
    ): Promise<DatabricksPythonDebugConfiguration[]> {
        const root = await this.root();
        if (root === undefined || folder === undefined || !isWithin(folder.uri.fsPath, root)) {
            return [];
        }
        return [
            {
                type: "debugpy",
                request: "launch",
                name: CURRENT_FILE_CONFIGURATION,
                databricks: true,
                program: "${file}",
                console: "integratedTerminal",
                cwd: root,
            },
        ];
    }
}

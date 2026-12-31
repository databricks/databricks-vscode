import type { ProcessRunner, RunResult } from "../../platform/process";
import type { GenieLocations, VersionProbe } from "./install";

/** How long `genie --version` may take before it counts as failed. */
const PROBE_TIMEOUT_MS = 10_000;

/** Runs `<binary> --version` in the child environment, through the process layer. */
function probeVersion(processes: ProcessRunner, env: Readonly<Record<string, string>>) {
    return async (binary: string): Promise<VersionProbe> => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
        try {
            const result: RunResult = await processes.run(binary, ["--version"], {
                env: { ...env },
                closeStdin: true,
                signal: controller.signal,
            });
            if (result.cancelled) {
                return { kind: "failed", message: "genie --version didn't finish in time" };
            }
            if (result.exitCode !== 0) {
                return {
                    kind: "failed",
                    message: result.stderr.trim() || `exit code ${result.exitCode}`,
                };
            }
            return { kind: "ok", output: `${result.stdout}\n${result.stderr}` };
        } catch (error) {
            return isMissing(error)
                ? { kind: "missing" }
                : {
                      kind: "failed",
                      message: error instanceof Error ? error.message : String(error),
                  };
        } finally {
            clearTimeout(timer);
        }
    };
}

/** The file system and environment `detectGenie` looks in. */
export function genieLocations(
    processes: ProcessRunner,
    env: Readonly<Record<string, string>>,
    options: {
        readonly home: string;
        readonly installDir?: string;
        readonly genieHome?: string;
        readonly platform: NodeJS.Platform;
        readonly exists: (path: string) => boolean;
        readonly join: (dir: string, name: string) => string;
    },
): GenieLocations {
    return {
        probe: probeVersion(processes, env),
        exists: options.exists,
        home: options.home,
        ...(options.installDir !== undefined ? { installDir: options.installDir } : {}),
        ...(options.genieHome !== undefined ? { genieHome: options.genieHome } : {}),
        executable: options.platform === "win32" ? "genie.exe" : "genie",
        join: options.join,
    };
}

function isMissing(error: unknown): boolean {
    return (
        typeof error === "object" &&
        error !== null &&
        (error as { code?: unknown }).code === "ENOENT"
    );
}

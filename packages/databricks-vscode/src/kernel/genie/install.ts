/**
 * Finding Genie Code CLI's `genie` and checking its version. The panel never
 * runs the install script: it shows the command, and the user runs it.
 */

/** The oldest `genie` the panel works with (`app-server` and the methods it uses). */
export const MINIMUM_GENIE_VERSION = "0.6.0";

/** The `genie` the panel was tested with. Raise it only after running the panel against that Genie and reading its release notes. */
export const TESTED_GENIE_VERSION = "0.6.0";

export const GENIE_DOCS_URL = "https://docs.databricks.com/aws/en/genie-code/genie-code-cli";

/** The install command of Genie's own docs; the user runs it. */
export const GENIE_INSTALL_COMMAND =
    "curl -fsSL https://github.com/databricks/genie-code-cli/releases/latest/download/install.sh | bash";

/** The Windows command of Genie's own docs, for PowerShell. */
export const GENIE_INSTALL_COMMAND_WINDOWS =
    "irm https://github.com/databricks/genie-code-cli/releases/latest/download/install.ps1 | iex";

export type GenieDetection =
    /** No `genie` on the PATH, in `GENIE_INSTALL_DIR` or in `~/.local/bin`. */
    | { readonly status: "notInstalled" }
    | { readonly status: "tooOld"; readonly path: string; readonly version: string }
    | { readonly status: "ready"; readonly path: string; readonly version: string }
    /** `genie` ran, but its version output had no version in it. */
    | { readonly status: "unreadable"; readonly path: string; readonly output: string };

/** What running `genie --version` gave: the output, no binary at that name, or a failure to run. */
export type VersionProbe =
    | { readonly kind: "ok"; readonly output: string }
    | { readonly kind: "missing" }
    | { readonly kind: "failed"; readonly message: string };

export interface GenieLocations {
    /** Runs `<binary> --version`; `binary` is a bare name (looked up on the PATH) or an absolute path. */
    probe(binary: string): Promise<VersionProbe>;
    /** Whether a file exists at `path`. */
    exists(path: string): boolean;
    /** `GENIE_INSTALL_DIR`, where the install script puts its `genie` link, when set. */
    installDir?: string;
    /** The user's home folder: `~/.local/bin` is where the install script puts `genie` by default. */
    home: string;
    /** The binary's file name: `genie`, or `genie.exe` on Windows. */
    executable: string;
    /** Joins a folder and a file name for this platform. */
    join(dir: string, name: string): string;
}

/** Looks for `genie`: on the PATH, then in `GENIE_INSTALL_DIR`, then in `~/.local/bin`. */
export async function detectGenie(locations: GenieLocations): Promise<GenieDetection> {
    const found = await firstFound(locations, [
        locations.executable,
        ...(locations.installDir === undefined
            ? []
            : [locations.join(locations.installDir, locations.executable)]),
        locations.join(
            locations.join(locations.join(locations.home, ".local"), "bin"),
            locations.executable,
        ),
    ]);
    if (found === undefined) {
        return { status: "notInstalled" };
    }
    if (found.probe.kind === "failed") {
        return { status: "unreadable", path: found.path, output: found.probe.message };
    }
    const version = parseVersion(found.probe.output);
    if (version === undefined) {
        return { status: "unreadable", path: found.path, output: found.probe.output.trim() };
    }
    return compareVersions(version, MINIMUM_GENIE_VERSION) < 0
        ? { status: "tooOld", path: found.path, version }
        : { status: "ready", path: found.path, version };
}

async function firstFound(
    locations: GenieLocations,
    candidates: readonly string[],
): Promise<{ path: string; probe: Exclude<VersionProbe, { kind: "missing" }> } | undefined> {
    for (const candidate of candidates) {
        // An absolute path is checked before it's run, so a missing one isn't reported as failed.
        if (candidate.includes("/") || candidate.includes("\\")) {
            if (!locations.exists(candidate)) {
                continue;
            }
        }
        const probe = await locations.probe(candidate);
        if (probe.kind !== "missing") {
            return { path: candidate, probe };
        }
    }
    return undefined;
}

/** The version in `genie --version`'s output, such as `0.6.0` from `genie 0.6.0`. */
export function parseVersion(output: string): string | undefined {
    const match = /(\d+)\.(\d+)\.(\d+)/.exec(output);
    return match === null ? undefined : `${match[1]}.${match[2]}.${match[3]}`;
}

/**
 * Whether `version` is newer than `tested`, for the panel's notice. Genie keeps its app-server compatible within a
 * major version: for 0.x a newer minor counts (0.7.0 is newer than 0.6.0) and so does any 1.x; from 1.0 on, only a
 * newer major does. A patch never counts. Both are `x.y.z`.
 */
export function isNewerThanTested(version: string, tested: string): boolean {
    const [major, minor] = majorAndMinor(version);
    const [testedMajor, testedMinor] = majorAndMinor(tested);
    if (major !== testedMajor) {
        return major > testedMajor;
    }
    return major === 0 && minor > testedMinor;
}

function majorAndMinor(version: string): [number, number] {
    const [major = 0, minor = 0] = version.split(".").map(Number);
    return [major, minor];
}

/** Negative when `a` is older than `b`, zero when equal, positive when newer. Both are `x.y.z`. */
export function compareVersions(a: string, b: string): number {
    const left = a.split(".").map(Number);
    const right = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) {
        const diff = (left[i] ?? 0) - (right[i] ?? 0);
        if (diff !== 0) {
            return diff;
        }
    }
    return 0;
}

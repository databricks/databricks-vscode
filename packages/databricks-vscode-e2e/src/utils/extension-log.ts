import assert from "node:assert";
import fs from "node:fs/promises";
import path from "node:path";

const EXTENSION_ID = "databricks.databricks";
/** The extension's JSON log: the file sink writes every entry, at every level, which the output channel filters. */
const LOG_FILE_NAME = "sdk-and-extension-logs.json";

export interface LogEntry {
    level: string;
    logger: string;
    message: string;
    data?: unknown[];
}

/** The window's user data folder, which the service passes to VS Code. */
function userDataDir(): string {
    const args =
        (browser.requestedCapabilities as { "goog:chromeOptions"?: { args?: string[] } })[
            "goog:chromeOptions"
        ]?.args ?? [];
    const arg = args.find((a) => a.startsWith("--user-data-dir="));
    assert(arg, `No --user-data-dir in ${args.join(" ")}`);
    return arg.slice("--user-data-dir=".length);
}

/** The extension's JSON log entries in this window's newest log session. */
export async function extensionLogEntries(): Promise<LogEntry[]> {
    const logs = path.join(userDataDir(), "logs");
    const files = (await fs.readdir(logs, { recursive: true }))
        .filter((f) => f.endsWith(path.join(EXTENSION_ID, LOG_FILE_NAME)))
        .sort();
    assert(files.length > 0, `No ${LOG_FILE_NAME} under ${logs}`);
    const text = await fs.readFile(path.join(logs, files[files.length - 1]!), "utf-8");
    // The extension may be writing the last line as we read.
    return text
        .split("\n")
        .filter((line) => line.trim() !== "")
        .flatMap((line) => {
            try {
                return [JSON.parse(line) as LogEntry];
            } catch {
                return [];
            }
        });
}

import fs from "node:fs/promises";
import path from "node:path";

/*
 * Ported from the old suite's `sshE2eUtils.ts`, for `ssh_connection.ucws`.
 * The harness calls it from `beforeSession`, in the worker, so the
 * environment it sets reaches the VS Code it starts and the spec.
 */

/** The folders the SSH spec's editor uses. */
export interface SshEditorPaths {
    /** The downloaded VS Code's CLI. */
    readonly code: string;
    readonly extensionsDir: string;
    /** The capability's `storagePath`: the service puts the user data in `settings/` below it. */
    readonly storageDir: string;
    /** Holds `ssh-test-probe`. */
    readonly resourcesDir: string;
    /** The home folder the tunnel's CLI and Remote-SSH write into. Emptied first. */
    readonly home: string;
}

/**
 * Routes the CLI's real `code` invocation back to the test editor: a `code`
 * that runs the downloaded VS Code with the test's user data and
 * extensions, and the probe extension, which reports from the remote
 * window. It is on PATH and in DATABRICKS_SSH_IDE_COMMAND: the extension
 * otherwise passes the CLI the downloaded VS Code's own `code`, which would
 * see no Remote-SSH and install it from the Marketplace. The CLI updates the
 * editor's user settings in the home folder, which is linked to the test
 * editor's. Returns the SSH config file the CLI writes, for
 * `remote.SSH.configFile`.
 */
export async function prepareSshEditor(paths: SshEditorPaths): Promise<string> {
    const { code, extensionsDir, storageDir, resourcesDir, home } = paths;
    await fs.rm(home, { recursive: true, force: true });
    const bin = path.join(home, "bin");
    await fs.mkdir(bin, { recursive: true });
    const appData = path.join(home, "AppData", "Roaming");
    const settingsParent =
        process.platform === "darwin"
            ? path.join(home, "Library", "Application Support", "Code")
            : process.platform === "win32"
              ? path.join(appData, "Code")
              : path.join(home, ".config", "Code");
    const settings = path.join(storageDir, "settings", "User");
    // The editor's logs folder, which CI copies into the run's logs.
    const logs = path.join(storageDir, "settings", "logs");
    await fs.mkdir(logs, { recursive: true });
    await fs.mkdir(settings, { recursive: true });
    await fs.mkdir(settingsParent, { recursive: true });
    // Let the CLI update the actual test editor's settings through its normal path.
    await fs.symlink(
        settings,
        path.join(settingsParent, "User"),
        process.platform === "win32" ? "junction" : "dir",
    );
    const args = [
        code,
        "--user-data-dir",
        path.join(storageDir, "settings"),
        "--extensions-dir",
        extensionsDir,
        "--extensionDevelopmentPath",
        path.join(resourcesDir, "ssh-test-probe"),
        // As the test editor runs (wdio passes it). Without it, on a runner where
        // the downloaded editor's SUID sandbox helper isn't set up, the editor
        // aborts before it can hand the window to the test editor, and `code`
        // still exits 0, because it starts the editor detached.
        ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    ];
    if (process.platform === "win32") {
        // Unexercised: the spec runs on POSIX, and the harness pins a default
        // terminal profile only for Linux and macOS. Kept for when Windows is enabled.
        const command = args.map((arg) => `"${arg}"`).join(" ");
        await fs.writeFile(
            path.join(bin, "code.cmd"),
            `@echo off\r\nif "%~1"=="--remote" (\r\ncall ${command} %* --folder-uri "vscode-remote://%~2/tmp"\r\nexit /b\r\n)\r\ncall ${command} %*\r\n`,
        );
    } else {
        const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;
        const command = args.map(quote).join(" ");
        const log = quote(path.join(logs, "ssh-ide-command.log"));
        // Development windows need an explicit folder URI; use a writable remote scratch directory.
        // Each call and its exit status, and a `--remote` call's output, go to the run's logs,
        // which CI uploads when the spec fails.
        await fs.writeFile(
            path.join(bin, "code"),
            [
                "#!/bin/sh",
                `echo "$(date -u +%H:%M:%S) code $*" >> ${log}`,
                'if [ "$1" = "--remote" ]; then',
                // --verbose waits for the editor's main process and prints its log:
                // whether it handed the window to the running test editor.
                `  ${command} --verbose "$@" --folder-uri "vscode-remote://$2/tmp" >> ${log} 2>&1`,
                "else",
                `  ${command} "$@"`,
                "fi",
                "status=$?",
                `echo "$(date -u +%H:%M:%S) exit $status" >> ${log}`,
                "exit $status",
                "",
            ].join("\n"),
            { mode: 0o755 },
        );
    }
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
    process.env.DATABRICKS_SSH_IDE_COMMAND = path.join(
        bin,
        process.platform === "win32" ? "code.cmd" : "code",
    );
    // The CLI's own log, at info: it names the editor command and arguments it launches.
    process.env.DATABRICKS_LOG_FILE = path.join(logs, "databricks-cli.log");
    process.env.DATABRICKS_LOG_LEVEL = "info";
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.APPDATA = appData;
    process.env.TEST_SSH_RESULT_PATH = path.join(home, "ssh-result.json");
    return path.join(home, ".ssh", "config");
}

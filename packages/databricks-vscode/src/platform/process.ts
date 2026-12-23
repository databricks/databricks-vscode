import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

/**
 * The process seam. Every child process the extension starts goes
 * through it: one-shot commands through `run`, long-running ones through
 * `start`. It carries no `vscode` import, and spawning and killing are
 * injectable, so all of it is unit-tested without real processes.
 *
 * Ported from the old `cli/cliProcess.ts`. Cancellation is an `AbortSignal`
 * rather than a `CancellationToken`.
 */

/** Injectable spawn seam. The real implementation is Node's `child_process.spawn`. */
export type SpawnFn = (
    command: string,
    args: string[],
    options: {
        cwd?: string;
        env?: NodeJS.ProcessEnv;
        detached?: boolean;
        shell?: boolean;
        windowsVerbatimArguments?: boolean;
    },
) => ChildProcessWithoutNullStreams;

/** Injectable process-tree terminator. */
type TerminateFn = (child: ChildProcessWithoutNullStreams) => void;

/** OS primitives used by `terminateProcessTree`, injectable for tests. */
export interface TerminatePrimitives {
    platform: NodeJS.Platform;
    /** Sends `signal` to `pid`; a negative pid targets the process group. */
    kill(pid: number, signal: NodeJS.Signals): void;
    /** A fire-and-forget helper process, such as `taskkill`. */
    spawnHelper(command: string, args: string[]): void;
}

const realTerminatePrimitives: TerminatePrimitives = {
    platform: process.platform,
    kill: (pid, signal) => process.kill(pid, signal),
    spawnHelper: (command, args) => {
        // Unref so the helper can't keep the event loop alive, and swallow a
        // spawn error (taskkill not on PATH) so it can't become an uncaught
        // exception in the extension host.
        const helper = nodeSpawn(command, args);
        helper.unref();
        helper.on("error", () => {});
    },
};

/**
 * Kills the whole process tree. On Windows a plain `SIGTERM` doesn't reach a
 * CLI spawned through `cmd.exe`, so the tree is force-killed with
 * `taskkill /T /F`. On POSIX the child leads its own process group (it is
 * spawned detached), so signalling the negated pid also reaches grandchildren
 * such as `uv`; if the group is already gone, the child is killed directly.
 */
export function terminateProcessTree(
    child: ChildProcessWithoutNullStreams,
    prims: TerminatePrimitives = realTerminatePrimitives,
    signal: NodeJS.Signals = "SIGTERM",
): void {
    const pid = child.pid;
    if (prims.platform === "win32") {
        if (pid) {
            prims.spawnHelper("taskkill", ["/pid", String(pid), "/T", "/F"]);
            return;
        }
    } else if (pid) {
        try {
            prims.kill(-pid, signal);
            return;
        } catch {
            // The group is gone or the child isn't its leader: kill directly.
        }
    }
    child.kill(signal);
}

const defaultTerminate: TerminateFn = (child) => terminateProcessTree(child);
const defaultForceTerminate: TerminateFn = (child) =>
    terminateProcessTree(child, realTerminatePrimitives, "SIGKILL");

/** How long a cancelled child may ignore `SIGTERM` before it gets `SIGKILL`. */
const DEFAULT_KILL_GRACE_MS = 5000;

/**
 * Escapes a command for `cmd.exe` on Windows: `/d` disables AutoRun, `/c`
 * runs and exits, and the whole command is one double-quoted string passed
 * with `windowsVerbatimArguments`, so paths with spaces survive Node's own
 * quoting. On POSIX the command is unchanged.
 */
export function getEscapedCommandAndArgs(
    command: string,
    args: string[],
    platform: NodeJS.Platform = process.platform,
): { cmd: string; args: string[]; windowsVerbatimArguments?: boolean } {
    if (platform === "win32") {
        return {
            cmd: "cmd.exe",
            args: ["/d", "/c", `""${command}" ${args.map((a) => `"${a}"`).join(" ")}"`],
            windowsVerbatimArguments: true,
        };
    }
    return { cmd: command, args };
}

/**
 * The name `env` has the variable under: Windows matches it without regard to
 * case, and a second spelling would be a second variable to the child.
 */
export function envKey(
    env: Readonly<Record<string, string | undefined>>,
    name: string,
    platform: NodeJS.Platform = process.platform,
): string {
    return platform === "win32"
        ? (Object.keys(env).find((k) => k.toUpperCase() === name) ?? name)
        : name;
}

/** `path` with `platform`'s separators and PATH delimiter. */
export function platformPath(platform: NodeJS.Platform = process.platform): typeof path.posix {
    return platform === "win32" ? path.win32 : path.posix;
}

export interface RunResult {
    /**
     * Full stdout for `run`, decoded once at the end, so a split code point survives. For `start`, the last 64 KiB
     * of stdout (a character cut at its start is shown as U+FFFD), and no stderr: those lines went to the callbacks.
     */
    readonly stdout: string;
    /** Full stderr for `run`; empty for `start`, whose stderr lines went to its callback. */
    readonly stderr: string;
    /** The exit code, or `null` when the process was killed by a signal. */
    readonly exitCode: number | null;
    /** True when the run was aborted through its signal. */
    readonly cancelled: boolean;
}

export interface RunOptions {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    /** Aborting terminates the whole process tree. */
    signal?: AbortSignal;
    /**
     * Written to stdin, which is then closed. Use it for secrets, such as the
     * token `databricks configure` reads, so they never appear in argv.
     */
    input?: string;
    /**
     * Closes stdin right after spawning, so a CLI prompt reads EOF instead of
     * blocking forever. Implied by `input`.
     */
    closeStdin?: boolean;
    /** Runs through the OS shell, for bare command names such as `az`. */
    shell?: boolean;
    /** Routes the command through `cmd.exe` on Windows (`getEscapedCommandAndArgs`). */
    escapeCommandForWindows?: boolean;
    /** Decoded stdout chunks as they arrive. */
    onStdout?: (chunk: string) => void;
    /** Decoded stderr chunks as they arrive. */
    onStderr?: (chunk: string) => void;
    /** Grace period between `SIGTERM` and `SIGKILL` on cancellation. */
    killGraceMs?: number;
    spawnFn?: SpawnFn;
    terminateFn?: TerminateFn;
    forceTerminateFn?: TerminateFn;
}

/**
 * Runs a child process and resolves with its output and exit code.
 *
 * Resolves on any exit: a non-zero code is not an error here, because what it
 * means is the caller's policy. A cancelled run resolves with `cancelled:
 * true`. Rejects only when the process can't be spawned or a stream fails
 * (`ENOENT`, `EPIPE`).
 */
export function run(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
    return new Promise<RunResult>((resolve, reject) => {
        spawnChild(command, args, options, { onExit: resolve, onError: reject });
    });
}

/** How many bytes of a long-lived process's stdout its result keeps: the last ones. */
const START_STDOUT_TAIL_BYTES = 64 * 1024;

/** A long-running process started by `start`. */
export interface ProcessHandle {
    readonly pid: number | undefined;
    /**
     * Settles when the process exits, like `run`. Its stdout is the last 64 KiB (see `RunResult`) and its stderr
     * is empty: the lines went to the callbacks, and the output of a process that runs for days isn't kept whole.
     */
    readonly exited: Promise<RunResult>;
    /**
     * Writes to the process's stdin, which `start` leaves open, such as one
     * JSON-RPC line for a server. A write after the process has exited is
     * dropped: `exited` says when that happened.
     */
    write(text: string): void;
    /** Terminates the process tree, escalating to `SIGKILL` after the grace period. */
    kill(): void;
}

export interface StartOptions extends Omit<RunOptions, "onStdout" | "onStderr"> {
    /** Complete stdout lines, without their line ending. */
    onStdoutLine?: (line: string) => void;
    /** Complete stderr lines, without their line ending. */
    onStderrLine?: (line: string) => void;
}

/**
 * Starts a long-running process, such as `bundle sync --watch`. Output is
 * delivered line by line, so an event split across two chunks arrives whole;
 * a final line without a newline is delivered when the process exits.
 */
export function start(command: string, args: string[], options: StartOptions = {}): ProcessHandle {
    const out = new LineBuffer(options.onStdoutLine);
    const err = new LineBuffer(options.onStderrLine);
    const controller = new AbortController();
    const signal = options.signal
        ? AbortSignal.any([options.signal, controller.signal])
        : controller.signal;
    let pid: number | undefined;
    let stdin: ChildProcessWithoutNullStreams["stdin"] | undefined;
    let running = true;
    const exited = new Promise<RunResult>((resolve, reject) => {
        const child = spawnChild(
            command,
            args,
            {
                ...options,
                signal,
                onStdout: (chunk) => out.write(chunk),
                onStderr: (chunk) => err.write(chunk),
            },
            {
                onExit: (result) => {
                    running = false;
                    // `exited` settles even when a listener throws on a last line; the error still goes on.
                    try {
                        runAll([() => out.end(), () => err.end()]);
                    } finally {
                        resolve(result);
                    }
                },
                onError: (error) => {
                    running = false;
                    reject(error);
                },
                keep: { stdout: START_STDOUT_TAIL_BYTES, stderr: 0 },
            },
        );
        pid = child?.pid;
        stdin = child?.stdin;
    });
    return {
        get pid() {
            return pid;
        },
        exited,
        write: (text) => {
            if (running && stdin !== undefined && !stdin.destroyed && stdin.writable) {
                stdin.write(text);
            }
        },
        kill: () => controller.abort(),
    };
}

/** Splits decoded text into lines; `\r\n` and `\n` both end a line. */
export class LineBuffer {
    /** The current line's text so far, in pieces: only the new chunk is searched, and a long line is joined once. */
    private pending: string[] = [];

    constructor(private readonly onLine?: (line: string) => void) {}

    write(chunk: string): void {
        if (this.onLine === undefined) {
            return;
        }
        const lines: string[] = [];
        let from = 0;
        for (
            let newline = chunk.indexOf("\n");
            newline !== -1;
            newline = chunk.indexOf("\n", from)
        ) {
            lines.push([...this.pending, chunk.slice(from, newline)].join(""));
            this.pending = [];
            from = newline + 1;
        }
        if (from < chunk.length) {
            this.pending.push(chunk.slice(from));
        }
        this.deliver(lines);
    }

    /** Delivers a last line that has no line ending. */
    end(): void {
        const rest = this.pending.join("");
        this.pending = [];
        if (rest !== "" && this.onLine !== undefined) {
            this.onLine(rest.replace(/\r$/, ""));
        }
    }

    /**
     * Hands the lines out once they are out of the buffer, so a line whose listener throws is not delivered
     * again. Every line is delivered; the first error is rethrown after them.
     */
    private deliver(lines: readonly string[]): void {
        runAll(lines.map((line) => () => this.onLine?.(line.replace(/\r$/, ""))));
    }
}

/**
 * Runs every step, even after one throws, then rethrows the first error. A listener's error can't leave the
 * steps after it undone, nor a process's result unsettled.
 */
function runAll(steps: readonly (() => void)[]): void {
    let failed: { error: unknown } | undefined;
    for (const step of steps) {
        try {
            step();
        } catch (error) {
            failed ??= { error };
        }
    }
    if (failed !== undefined) {
        throw failed.error;
    }
}

/** The last `limit` bytes written to it: a bounded record of a stream, for a result. */
class OutputTail {
    private readonly chunks: Buffer[] = [];
    private size = 0;

    constructor(private readonly limit: number) {}

    push(chunk: Buffer): void {
        if (this.limit <= 0) {
            return;
        }
        this.chunks.push(chunk);
        this.size += chunk.length;
        // A whole chunk goes once the bytes after it still fill the limit.
        while (this.chunks.length > 1 && this.size - (this.chunks[0]?.length ?? 0) >= this.limit) {
            this.size -= this.chunks.shift()?.length ?? 0;
        }
    }

    text(): string {
        const all = Buffer.concat(this.chunks);
        return all.length > this.limit
            ? all.subarray(all.length - this.limit).toString("utf8")
            : all.toString("utf8");
    }
}

/** What `kernel/cli` and the tests depend on, rather than the functions above. */
export interface ProcessRunner {
    run(command: string, args: string[], options?: RunOptions): Promise<RunResult>;
    start(command: string, args: string[], options?: StartOptions): ProcessHandle;
}

export const nodeProcessRunner: ProcessRunner = { run, start };

function spawnChild(
    command: string,
    args: string[],
    options: RunOptions,
    callbacks: {
        onExit: (result: RunResult) => void;
        onError: (err: Error) => void;
        /** How many bytes of each stream the result keeps: all of them by default, for `run`. */
        keep?: { stdout: number; stderr: number };
    },
): ChildProcessWithoutNullStreams | undefined {
    const stdoutTail = new OutputTail(callbacks.keep?.stdout ?? Infinity);
    const stderrTail = new OutputTail(callbacks.keep?.stderr ?? Infinity);
    const spawnFn = options.spawnFn ?? nodeSpawn;
    const terminateFn = options.terminateFn ?? defaultTerminate;
    const forceTerminateFn = options.forceTerminateFn ?? defaultForceTerminate;
    const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    const {
        cmd,
        args: spawnArgs,
        windowsVerbatimArguments,
    } = options.escapeCommandForWindows
        ? getEscapedCommandAndArgs(command, args)
        : { cmd: command, args, windowsVerbatimArguments: undefined };

    let child: ChildProcessWithoutNullStreams;
    try {
        child = spawnFn(cmd, spawnArgs, {
            cwd: options.cwd,
            env: options.env,
            // Its own process group on POSIX, so cancellation can kill the
            // tree. On Windows `detached` opens a console; taskkill /T
            // handles the tree there.
            detached: process.platform !== "win32",
            shell: options.shell,
            windowsVerbatimArguments,
        });
    } catch (e) {
        callbacks.onError(e instanceof Error ? e : new Error(String(e)));
        return undefined;
    }

    // A child that exits without reading its input fails the write with
    // EPIPE. Unhandled, that is an uncaught exception in the extension host.
    // The child's exit code and stderr say why it exited, so the run still
    // settles on "close" and this error adds nothing.
    child.stdin?.on("error", () => {});
    if (options.input !== undefined) {
        child.stdin?.end(options.input);
    } else if (options.closeStdin) {
        child.stdin?.end();
    }

    // Raw bytes are kept and decoded once at the end: a multi-byte sequence can
    // straddle two "data" events. Streamed chunks go through a StringDecoder,
    // which holds back a partial code point until the next chunk.
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let settled = false;
    let cancelled = false;
    let forceKillTimer: NodeJS.Timeout | undefined;
    const signal = options.signal;

    const finish = (fn: () => void) => {
        if (settled) {
            return;
        }
        settled = true;
        if (forceKillTimer) {
            clearTimeout(forceKillTimer);
        }
        signal?.removeEventListener("abort", requestCancel);
        fn();
    };

    // Terminating can never throw out of an event handler.
    const safeTerminate = (fn: TerminateFn) => {
        try {
            fn(child);
        } catch {
            // The child is already gone.
        }
    };

    const settleResult = (exitCode: number | null) =>
        finish(() => {
            // The result is reported even when a listener throws on a last line; the error goes on after it.
            try {
                runAll([
                    () => {
                        const tail = options.onStdout ? stdoutDecoder.end() : "";
                        if (tail) {
                            options.onStdout?.(tail);
                        }
                    },
                    () => {
                        const tail = options.onStderr ? stderrDecoder.end() : "";
                        if (tail) {
                            options.onStderr?.(tail);
                        }
                    },
                ]);
            } finally {
                callbacks.onExit({
                    stdout: stdoutTail.text(),
                    stderr: stderrTail.text(),
                    exitCode,
                    cancelled,
                });
            }
        });

    // Graceful first: SIGTERM the tree and wait for "close", so the result
    // reflects a confirmed teardown. A child that ignores it within the grace
    // period gets SIGKILL, so a cancelled run always settles.
    function requestCancel() {
        cancelled = true;
        safeTerminate(terminateFn);
        if (!settled) {
            forceKillTimer = setTimeout(() => {
                if (!settled) {
                    safeTerminate(forceTerminateFn);
                }
            }, killGraceMs);
            forceKillTimer.unref?.();
        }
    }

    child.stdout.on("data", (b: Buffer) => {
        stdoutTail.push(b);
        if (options.onStdout) {
            const text = stdoutDecoder.write(b);
            if (text) {
                options.onStdout(text);
            }
        }
    });
    child.stderr.on("data", (b: Buffer) => {
        stderrTail.push(b);
        if (options.onStderr) {
            const text = stderrDecoder.write(b);
            if (text) {
                options.onStderr(text);
            }
        }
    });

    // A stream error (EPIPE) would otherwise be an uncaught exception in the
    // extension host. The detached child is still running, so kill the tree
    // before rejecting.
    const rejectFromStreamError = (err: Error) =>
        finish(() => {
            safeTerminate(terminateFn);
            callbacks.onError(err);
        });
    child.stdout.on("error", rejectFromStreamError);
    child.stderr.on("error", rejectFromStreamError);
    // A spawn error (ENOENT) means no process is running.
    child.on("error", (err: Error) => finish(() => callbacks.onError(err)));
    child.on("close", (code: number | null) => settleResult(code));

    // Subscribe only after "close" is wired: an already-aborted signal
    // cancels at once, and its terminate may close the child immediately.
    if (signal?.aborted) {
        requestCancel();
    } else {
        signal?.addEventListener("abort", requestCancel, { once: true });
    }
    return child;
}

import type { ProcessHandle, ProcessRunner, RunResult, StartOptions } from "../platform/process";

export type Json = Record<string, unknown>;

/** An answer that never comes: the request times out. */
export const NO_REPLY = Symbol("no reply");
/** How the fake server answers a request: a result, or a failure. */
export type Answer = unknown;

/**
 * A fake `genie app-server`: answers each request from `answers` on the next
 * tick, and lets a test push notifications, server requests and a crash.
 */
export function fakeServer(answers: Record<string, Answer>) {
    const written: Json[] = [];
    let current: { options: StartOptions; exit: (result: RunResult) => void } | undefined;
    let starts = 0;
    let kills = 0;
    const push = (message: unknown) => current?.options.onStdoutLine?.(JSON.stringify(message));
    const processes: ProcessRunner = {
        run: () => Promise.reject(new Error("not used")),
        start(_command, _args, options: StartOptions = {}): ProcessHandle {
            starts++;
            let exit!: (result: RunResult) => void;
            const exited = new Promise<RunResult>((resolve) => (exit = resolve));
            current = { options, exit };
            return {
                pid: 1,
                exited,
                write: (text) => {
                    for (const line of text.split("\n").filter((l) => l !== "")) {
                        const message = JSON.parse(line) as Json;
                        written.push(message);
                        if (typeof message.id !== "number" || typeof message.method !== "string") {
                            continue;
                        }
                        const answer = answers[message.method];
                        if (answer === NO_REPLY) {
                            continue;
                        }
                        setImmediate(() => {
                            if (answer === undefined) {
                                push({
                                    id: message.id,
                                    error: { code: -32601, message: "unknown" },
                                });
                            } else if (
                                typeof answer === "object" &&
                                answer !== null &&
                                "fail" in answer
                            ) {
                                const [code, text] = (answer as { fail: [number, string] }).fail;
                                push({ id: message.id, error: { code, message: text } });
                            } else {
                                const result =
                                    typeof answer === "function"
                                        ? (answer as (p: Json) => unknown)(message.params as Json)
                                        : answer;
                                push({ id: message.id, result });
                            }
                        });
                    }
                },
                kill: () => {
                    kills++;
                    exit({ stdout: "", stderr: "", exitCode: null, cancelled: true });
                },
            };
        },
    };
    return {
        processes,
        written,
        push,
        starts: () => starts,
        kills: () => kills,
        /** Genie prints a line on its stderr. */
        stderr: (line: string) => current?.options.onStderrLine?.(line),
        crash: () => current?.exit({ stdout: "", stderr: "", exitCode: 1, cancelled: false }),
        requestsFor: (method: string) => written.filter((m) => m.method === method),
    };
}

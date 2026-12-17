import { Emitter, type Disposable, type Event } from "../../platform/event";
import type { ProcessHandle, ProcessRunner } from "../../platform/process";
import { JsonRpcPeer, type RpcId } from "./rpc";

/** The client name `genie app-server` is told about itself with. */
const CLIENT_NAME = "databricks-vscode";

/** How long the handshake may take before the process counts as not started. */
const HANDSHAKE_TIMEOUT_MS = 20_000;

/** How many lines of Genie's stderr are kept, for an error to show. They are never written to the log. */
const STDERR_LINES = 20;

export interface GenieServerOptions {
    readonly processes: ProcessRunner;
    /** The `genie` to run: a bare name on the PATH, or the path `detectGenie` found. */
    readonly binary: string;
    readonly cwd: string;
    /** Genie's environment (`genieEnv`): the connection is not part of it. */
    readonly env: Readonly<Record<string, string>>;
    /** The extension's version, for the client info. */
    readonly version: string;
    /**
     * Answers a request from the server: true when it was answered, which
     * `JsonRpcPeer` otherwise does with "method not found".
     */
    readonly onRequest: (id: RpcId, method: string, params: Record<string, unknown>) => boolean;
}

/**
 * How the server process ended, when `dispose` didn't stop it. `stderr` is the
 * last lines Genie printed: it is shown with the error, not logged.
 */
export interface ServerExit {
    readonly code: number | null;
    readonly error?: string;
    readonly stderr: string;
}

export interface ServerNotification {
    readonly method: string;
    readonly params: Record<string, unknown>;
}

/**
 * One `genie app-server` process, speaking JSON-RPC over its stdin and
 * stdout. It starts the process through `processes` (so the process tree
 * kill applies), and does the `initialize` handshake, which times out.
 */
export class GenieServer implements Disposable {
    private handle: ProcessHandle | undefined;
    private peer: JsonRpcPeer | undefined;
    private stopping = false;
    private readonly recent: string[] = [];
    private readonly notifications = new Emitter<ServerNotification>();
    private readonly exits = new Emitter<ServerExit>();
    readonly onNotification: Event<ServerNotification> = this.notifications.event;
    /** Fires once, when the process ends without `dispose` having stopped it. */
    readonly onExit: Event<ServerExit> = this.exits.event;

    constructor(private readonly options: GenieServerOptions) {}

    /** Starts the process and completes the handshake. Rejects when either fails or times out. */
    async start(): Promise<void> {
        const handle = this.options.processes.start(this.options.binary, ["app-server"], {
            cwd: this.options.cwd,
            env: { ...this.options.env },
            onStdoutLine: (line) => this.peer?.receive(line),
            onStderrLine: (line) => this.keepStderr(line),
        });
        const peer = new JsonRpcPeer(
            (line) => handle.write(`${line}\n`),
            {
                notification: (method, params) => this.notifications.fire({ method, params }),
                request: (id, method, params) => this.options.onRequest(id, method, params),
            },
            (line) => this.keepStderr(line),
        );
        this.handle = handle;
        this.peer = peer;
        const ended = (error: string | undefined, code: number | null) => {
            peer.close(new Error(error ?? "genie app-server has stopped"));
            if (!this.stopping) {
                this.exits.fire({
                    code,
                    ...(error !== undefined ? { error } : {}),
                    stderr: this.recentStderr(),
                });
            }
        };
        handle.exited.then(
            (result) => ended(undefined, result.exitCode),
            (error: unknown) => ended(error instanceof Error ? error.message : String(error), null),
        );
        await peer.request(
            "initialize",
            {
                clientInfo: {
                    name: CLIENT_NAME,
                    title: "Databricks VS Code",
                    version: this.options.version,
                },
                capabilities: { experimentalApi: true },
            },
            HANDSHAKE_TIMEOUT_MS,
        );
        peer.notify("initialized");
    }

    /** The last lines Genie printed, for an error to show. */
    recentStderr(): string {
        return this.recent.join("\n");
    }

    request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
        if (this.peer === undefined) {
            return Promise.reject(new Error("genie app-server isn't running"));
        }
        return this.peer.request<T>(method, params, timeoutMs);
    }

    respond(id: RpcId, result: unknown): void {
        this.peer?.respond(id, result);
    }

    dispose(): void {
        if (this.stopping) {
            return;
        }
        this.stopping = true;
        this.handle?.kill();
        this.peer?.close(new Error("genie app-server was stopped"));
        this.notifications.dispose();
        this.exits.dispose();
    }

    private keepStderr(line: string): void {
        this.recent.push(line.slice(0, 500));
        if (this.recent.length > STDERR_LINES) {
            this.recent.shift();
        }
    }
}

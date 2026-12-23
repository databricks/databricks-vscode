/**
 * A JSON-RPC 2.0 peer over lines, as `genie app-server` speaks on stdio: one
 * JSON message per line. It makes requests and waits for their replies,
 * takes notifications, and takes requests from the server (approvals), which
 * its handler must answer. It parses leniently: a line that isn't a message
 * is kept aside and ignored, so a newer server's extra fields and unknown methods
 * don't break it.
 */

export type RpcId = number | string;

/** A reply with an error, or a failed request: `code` is the JSON-RPC code, or one of ours. */
export class RpcFailure extends Error {
    constructor(
        readonly code: number,
        message: string,
        readonly data?: unknown,
    ) {
        super(message);
        this.name = "RpcFailure";
    }
}

/** A request the server didn't answer in time. The request is forgotten: a late reply is ignored. */
export class RequestTimeout extends Error {
    constructor(method: string, timeoutMs: number) {
        super(`${method} didn't answer within ${Math.round(timeoutMs / 1000)} seconds`);
        this.name = "RequestTimeout";
    }
}

/** The JSON-RPC code for a method this peer doesn't handle. */
export const METHOD_NOT_FOUND = -32601;

export interface RpcHandlers {
    notification(method: string, params: Record<string, unknown>): void;
    /**
     * A request from the server. Return true when it was answered (through
     * `respond` or `respondError`); false answers it with "method not found",
     * so it never hangs.
     */
    request(id: RpcId, method: string, params: Record<string, unknown>): boolean;
}

export class JsonRpcPeer {
    private nextId = 1;
    private readonly pending = new Map<
        RpcId,
        { resolve: (v: unknown) => void; reject: (e: Error) => void }
    >();
    private closed: Error | undefined;

    constructor(
        private readonly send: (line: string) => void,
        private readonly handlers: RpcHandlers,
        /** Receives a line that isn't a message: its text is kept out of the log by the caller. */
        private readonly ignored: (line: string) => void = () => {},
    ) {}

    /**
     * Sends a request and resolves with its result, or rejects with an `RpcFailure`. With
     * `timeoutMs`, rejects with a `RequestTimeout` when no reply comes in time.
     */
    request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
        if (this.closed !== undefined) {
            return Promise.reject(this.closed);
        }
        const id = this.nextId++;
        return new Promise<T>((resolve, reject) => {
            const timer =
                timeoutMs === undefined
                    ? undefined
                    : setTimeout(() => {
                          this.pending.delete(id);
                          reject(new RequestTimeout(method, timeoutMs));
                      }, timeoutMs);
            this.pending.set(id, {
                resolve: (value) => {
                    clearTimeout(timer);
                    resolve(value as T);
                },
                reject: (error) => {
                    clearTimeout(timer);
                    reject(error);
                },
            });
            try {
                this.send(JSON.stringify({ id, method, params: params ?? {} }));
            } catch (error) {
                this.pending.delete(id);
                clearTimeout(timer);
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    notify(method: string, params?: unknown): void {
        this.send(JSON.stringify(params === undefined ? { method } : { method, params }));
    }

    respond(id: RpcId, result: unknown): void {
        this.send(JSON.stringify({ id, result }));
    }

    respondError(id: RpcId, code: number, message: string): void {
        this.send(JSON.stringify({ id, error: { code, message } }));
    }

    /** Handles one line from the server. */
    receive(line: string): void {
        if (line.trim() === "") {
            return;
        }
        let message: unknown;
        try {
            message = JSON.parse(line);
        } catch {
            this.ignored(line);
            return;
        }
        if (!isRecord(message)) {
            return;
        }
        const id = isRpcId(message.id) ? message.id : undefined;
        const method = typeof message.method === "string" ? message.method : undefined;
        if (id !== undefined && method !== undefined) {
            const params = isRecord(message.params) ? message.params : {};
            if (!this.handlers.request(id, method, params)) {
                this.respondError(id, METHOD_NOT_FOUND, `Not supported by this client: ${method}`);
            }
            return;
        }
        if (id !== undefined && ("result" in message || "error" in message)) {
            this.settle(id, message);
            return;
        }
        if (method !== undefined && id === undefined) {
            this.handlers.notification(method, isRecord(message.params) ? message.params : {});
        }
    }

    /** Fails every request still waiting, and every later one: the server is gone. */
    close(reason: Error): void {
        this.closed = reason;
        for (const waiting of this.pending.values()) {
            waiting.reject(reason);
        }
        this.pending.clear();
    }

    private settle(id: RpcId, message: Record<string, unknown>): void {
        const waiting = this.pending.get(id);
        if (waiting === undefined) {
            return;
        }
        this.pending.delete(id);
        if (isRecord(message.error)) {
            const code = typeof message.error.code === "number" ? message.error.code : -1;
            const text =
                typeof message.error.message === "string"
                    ? message.error.message
                    : "Request failed";
            waiting.reject(new RpcFailure(code, text, message.error.data));
        } else {
            waiting.resolve(message.result);
        }
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRpcId(value: unknown): value is RpcId {
    return typeof value === "number" || typeof value === "string";
}

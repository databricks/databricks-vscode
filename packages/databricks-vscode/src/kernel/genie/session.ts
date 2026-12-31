import { Emitter, type Disposable, type Event } from "../../platform/event";
import type { ProcessRunner } from "../../platform/process";
import { modeInfo, modeOf, type GenieMode } from "./modes";
import {
    isRecord,
    parseApprovalRequest,
    parseItem,
    parseNotification,
    type ApprovalRequest,
    type GenieEvent,
    type Json,
    type ThreadItem,
} from "./protocol";
import { RpcFailure, type RpcId } from "./rpc";
import { GenieServer, type ServerExit } from "./server";

/**
 * Genie refused a profile: `message` is Genie's own words, which say why and what to do. Genie answers a refusal
 * either with an error reply, or with a result whose outcome isn't "selected"; the second has no JSON-RPC code, so
 * `code` is the panel's own.
 */
export class ProfileRefused extends RpcFailure {
    constructor(
        readonly profile: string,
        message: string,
        code = REFUSED_CODE,
    ) {
        super(code, message);
        this.name = "ProfileRefused";
    }
}

/** The code of a refusal Genie answered with a result. */
const REFUSED_CODE = -32001;

/** What the user chose for an approval: Genie's own decision names. */
export type ApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";

/** An approval request, with the ID the answer goes back under. */
export interface PendingApproval extends ApprovalRequest {
    readonly approvalId: RpcId;
}

/** A Databricks profile Genie uses, with its host. Both are missing when Genie has none. */
interface WorkspaceProfile {
    readonly profile?: string;
    readonly host?: string;
}

/**
 * Genie's two Databricks profiles, from `databricks/workspace/read`: the one
 * it signs in with for its models (the access profile), and its default
 * workspace, for jobs, bundle deploys and MCP servers.
 */
export interface GenieWorkspaces {
    readonly access: WorkspaceProfile;
    readonly default: WorkspaceProfile;
}

/** A thread's settings, as the server reports them when it starts or resumes one. */
export interface ThreadState {
    readonly id: string;
    /** The mode the settings are, or undefined when they are none of the four. */
    readonly mode?: GenieMode;
    readonly model?: string;
}

export interface ThreadSummary {
    readonly id: string;
    readonly preview: string;
    /** Seconds since the epoch, as the server gives it. */
    readonly updatedAt?: number;
    readonly cwd?: string;
}

export interface TurnRecord {
    readonly id: string;
    readonly status: string;
    readonly items: readonly ThreadItem[];
}

export interface GenieSessionOptions {
    readonly processes: ProcessRunner;
    /** The `genie` to run: a bare name, or the path `detectGenie` found. */
    readonly binary: string;
    /** The workspace folder: the threads' working directory. */
    readonly cwd: string;
    /** The child's environment (`kernel.childEnv()`). */
    readonly env: Readonly<Record<string, string>>;
    readonly version: string;
    /**
     * How long a request may take before the panel stops waiting; the default is 20 seconds. A stop
     * (`turn/interrupt`) waits this long too, when it's set; otherwise 10 seconds.
     */
    readonly requestTimeoutMs?: number;
}

/** How long a request to Genie may take before the panel stops waiting for it. */
const REQUEST_TIMEOUT_MS = 20_000;
/** How long a stop may take to be confirmed. */
const INTERRUPT_TIMEOUT_MS = 10_000;
/** How many turns a page asks for, and how many pages a conversation is read in. */
const TURNS_PER_PAGE = 100;
const MAX_TURN_PAGES = 50;

/**
 * The conversation with one `genie app-server` process: its threads and turns,
 * the permission modes, the sign-in profile, and the approvals the server asks
 * for. The process starts on the first call that needs it, and starts again
 * after it has exited. It knows nothing of VS Code: the feature shows its
 * events and answers its approvals.
 */
export class GenieSession implements Disposable {
    private server: GenieServer | undefined;
    private starting: Promise<GenieServer> | undefined;
    private threadId: string | undefined;
    private turnId: string | undefined;
    private readonly approvals = new Map<RpcId, PendingApproval>();
    /** Turns that are over, or were replaced by a newer one: their events and approvals are not the current turn's. */
    private readonly finishedTurns = new Set<string>();
    /** The turn each item of the thread belongs to, for the deltas and reviews that name only an item. */
    private readonly itemTurns = new Map<string, string>();
    /** The thread the two records above are of. Leaving a thread keeps them: resuming it keeps its finished turns finished. */
    private recordedThread: string | undefined;
    private readonly events = new Emitter<GenieEvent>();
    private readonly approvalRequests = new Emitter<PendingApproval>();
    private readonly exits = new Emitter<ServerExit>();
    private launching: GenieServer | undefined;
    private disposed = false;

    /** Every event of the current thread's turns, in order. */
    readonly onEvent: Event<GenieEvent> = this.events.event;
    /** An approval the server asks for. The answer is `decide`. */
    readonly onApproval: Event<PendingApproval> = this.approvalRequests.event;
    /** The process ended while the session was in use. Calling again starts it. */
    readonly onExit: Event<ServerExit> = this.exits.event;

    constructor(private readonly options: GenieSessionOptions) {}

    private get timeoutMs(): number {
        return this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    }

    /** The thread the session is on, once one is started or resumed. */
    get currentThreadId(): string | undefined {
        return this.threadId;
    }

    /** The turn the panel is on: the one whose events and approvals it shows. Known from its answer, or its first event. */
    get currentTurnId(): string | undefined {
        return this.turnId;
    }

    /** The last lines Genie printed, for an error to show. They are shown, never logged. */
    stderrTail(): string {
        return this.server?.recentStderr() ?? this.launching?.recentStderr() ?? "";
    }

    /** Approvals waiting for an answer. */
    get pendingApprovals(): readonly PendingApproval[] {
        return [...this.approvals.values()];
    }

    // The setup methods, in this file: Genie 0.6.0's `account/databricks/setup` (`useProfile`), `databricks/workspace/select`
    // (`selectDefaultWorkspace`) and `databricks/workspace/read` (`workspaces`). A later Genie may replace them.
    /** Genie's access profile and default workspace, as `databricks/workspace/read` gives them. */
    async workspaces(): Promise<GenieWorkspaces> {
        const server = await this.connect();
        const result = await server.request<Json>("databricks/workspace/read", {}, this.timeoutMs);
        return {
            access: parseWorkspaceProfile(result.accessProfile),
            default: parseWorkspaceProfile(result.defaultWorkspace),
        };
    }

    /**
     * Sets Genie's access profile to `profile`, as Genie's own first run does. Genie writes it to its config.
     * Rejects with a `ProfileRefused` carrying Genie's message when Genie doesn't accept the profile. Genie
     * answers an accepted profile with the outcome "selected"; a result with no outcome (an older Genie) counts
     * as accepted only when Genie's next read shows the profile.
     */
    async useProfile(profile: string): Promise<void> {
        const server = await this.connect();
        const result = await refusedBy(
            profile,
            server.request<Json>("account/databricks/setup", { profile }, this.timeoutMs),
        );
        if (result.outcome === "selected") {
            return;
        }
        if (typeof result.outcome !== "string") {
            const { access } = await this.workspaces();
            if (access.profile === profile) {
                return;
            }
            throw new ProfileRefused(profile, `Genie Code didn't keep ${profile} as its profile.`);
        }
        throw new ProfileRefused(
            profile,
            textOr(result.message, `Genie Code didn't accept ${profile}.`),
        );
    }

    /**
     * Sets Genie's default workspace to `profile`, for jobs, bundle deploys and MCP servers. Genie writes it
     * to its config. Rejects with a `ProfileRefused` carrying Genie's notice when Genie doesn't write it.
     */
    async selectDefaultWorkspace(profile: string): Promise<void> {
        const server = await this.connect();
        const result = await refusedBy(
            profile,
            server.request<Json>("databricks/workspace/select", { profile }, this.timeoutMs),
        );
        if (result.writeStatus !== "ok") {
            throw new ProfileRefused(
                profile,
                textOr(
                    result.notice,
                    `Genie Code didn't write ${profile} as its default workspace.`,
                ),
            );
        }
    }

    /** Starts a thread, which is kept by Genie's history. Its mode is the given one, or Genie's default. */
    async startThread(mode?: GenieMode): Promise<ThreadState> {
        const server = await this.connect();
        const result = await server.request<Json>(
            "thread/start",
            {
                cwd: this.options.cwd,
                ephemeral: false,
                ...(mode === undefined ? {} : modeInfo(mode).start),
            },
            this.timeoutMs,
        );
        return this.adopt(result, undefined);
    }

    /** Resumes a thread from history on this process. */
    async resumeThread(threadId: string): Promise<ThreadState> {
        const server = await this.connect();
        const result = await server.request<Json>("thread/resume", { threadId }, this.timeoutMs);
        return this.adopt(result, threadId);
    }

    /**
     * The threads Genie has kept in this folder, newest first, of every model provider: by default Genie lists only
     * the provider the app-server loaded when it started, which a process started before setup has none of. Genie
     * applies the folder before the limit, so the folder's newest threads are the ones listed, whatever the other
     * folders hold.
     */
    async listThreads(limit = 50): Promise<ThreadSummary[]> {
        const server = await this.connect();
        const result = await server.request<Json>(
            "thread/list",
            { cwd: this.options.cwd, limit, modelProviders: [] },
            this.timeoutMs,
        );
        return (Array.isArray(result.data) ? result.data : []).flatMap((value) => {
            if (!isRecord(value) || typeof value.id !== "string") {
                return [];
            }
            return [
                {
                    id: value.id,
                    preview: typeof value.preview === "string" ? value.preview : "",
                    ...(typeof value.updatedAt === "number" ? { updatedAt: value.updatedAt } : {}),
                    ...(typeof value.cwd === "string" ? { cwd: value.cwd } : {}),
                },
            ];
        });
    }

    /**
     * The turns of a thread, oldest first, with their items in full. A long
     * conversation is read page by page, through the server's cursor.
     */
    async readTurns(threadId: string): Promise<TurnRecord[]> {
        const server = await this.connect();
        const turns: TurnRecord[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < MAX_TURN_PAGES; page++) {
            const result = await server.request<Json>(
                "thread/turns/list",
                {
                    threadId,
                    limit: TURNS_PER_PAGE,
                    sortDirection: "asc",
                    itemsView: "full",
                    ...(cursor === undefined ? {} : { cursor }),
                },
                this.timeoutMs,
            );
            for (const value of Array.isArray(result.data) ? result.data : []) {
                if (!isRecord(value) || typeof value.id !== "string") {
                    continue;
                }
                const items = Array.isArray(value.items)
                    ? value.items.flatMap((item) => parseItem(item) ?? [])
                    : [];
                turns.push({
                    id: value.id,
                    status: typeof value.status === "string" ? value.status : "unknown",
                    items,
                });
            }
            cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
            if (cursor === undefined) {
                return turns;
            }
        }
        throw new Error(`The conversation has more than ${MAX_TURN_PAGES * TURNS_PER_PAGE} turns`);
    }

    /** Changes the mode of the current thread, for its next turns. Without a thread, nothing is sent. */
    async setMode(mode: GenieMode): Promise<void> {
        if (this.threadId === undefined) {
            return;
        }
        const server = await this.connect();
        await server.request(
            "thread/settings/update",
            { threadId: this.threadId, ...modeInfo(mode).update },
            this.timeoutMs,
        );
    }

    /** Forgets the current thread: the next `startThread` or `resumeThread` makes another. Genie keeps the thread in its history. */
    leaveThread(): void {
        this.threadId = undefined;
        this.turnId = undefined;
    }

    /** Starts a turn on the current thread. Its events arrive through `onEvent`. */
    async startTurn(text: string): Promise<string> {
        if (this.threadId === undefined) {
            throw new Error("No thread is started");
        }
        const server = await this.connect();
        // The turn before is over for the panel: its late events are not this turn's.
        if (this.turnId !== undefined) {
            this.endTurn(this.turnId);
        }
        const result = await server.request<Json>(
            "turn/start",
            {
                threadId: this.threadId,
                input: [{ type: "text", text }],
            },
            this.timeoutMs,
        );
        const turn = isRecord(result.turn) ? result.turn : {};
        const id = typeof turn.id === "string" ? turn.id : "";
        // The answer names the turn, unless its events already said it was over.
        if (id !== "" && !this.finishedTurns.has(id)) {
            this.turnId = id;
        }
        return id;
    }

    /**
     * Stops the turn in progress. Its approvals still waiting are answered
     * "cancel", so the server doesn't wait for them.
     */
    async interrupt(): Promise<void> {
        const threadId = this.threadId;
        const turnId = this.turnId;
        for (const approval of this.approvals.values()) {
            this.decide(approval.approvalId, "cancel");
        }
        if (threadId === undefined || turnId === undefined || this.server === undefined) {
            return;
        }
        await this.server.request(
            "turn/interrupt",
            { threadId, turnId },
            this.options.requestTimeoutMs ?? INTERRUPT_TIMEOUT_MS,
        );
    }

    /** Answers an approval. False when it isn't waiting (it was answered, or the process ended). */
    decide(approvalId: RpcId, decision: ApprovalDecision): boolean {
        if (!this.approvals.delete(approvalId)) {
            return false;
        }
        this.server?.respond(approvalId, { decision });
        return true;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.approvals.clear();
        // A process still in its handshake is stopped too; `launch` drops it when it finishes.
        this.launching?.dispose();
        this.launching = undefined;
        this.server?.dispose();
        this.server = undefined;
        this.events.dispose();
        this.approvalRequests.dispose();
        this.exits.dispose();
    }

    private adopt(result: Json, threadId: string | undefined): ThreadState {
        const thread = isRecord(result.thread) ? result.thread : {};
        const id = typeof thread.id === "string" ? thread.id : threadId;
        if (id === undefined) {
            throw new Error("Genie didn't return a thread");
        }
        // Another thread's turns are no longer this one's. The same thread's finished turns stay finished.
        if (id !== this.recordedThread) {
            this.finishedTurns.clear();
            this.itemTurns.clear();
            this.recordedThread = id;
        }
        this.threadId = id;
        this.turnId = undefined;
        const mode = modeOf(result);
        return {
            id,
            ...(mode !== undefined ? { mode } : {}),
            ...(typeof result.model === "string" ? { model: result.model } : {}),
        };
    }

    private connect(): Promise<GenieServer> {
        if (this.disposed) {
            return Promise.reject(new Error("The Genie session was disposed"));
        }
        if (this.server !== undefined) {
            return Promise.resolve(this.server);
        }
        this.starting ??= this.launch();
        return this.starting;
    }

    private async launch(): Promise<GenieServer> {
        const server = new GenieServer({
            processes: this.options.processes,
            binary: this.options.binary,
            cwd: this.options.cwd,
            env: this.options.env,
            version: this.options.version,
            onRequest: (id, method, params) => this.onServerRequest(id, method, params),
        });
        this.launching = server;
        server.onNotification(({ method, params }) => this.onNotification(method, params));
        server.onExit((exit) => {
            if (this.server === server) {
                this.server = undefined;
                this.turnId = undefined;
            }
            this.failPendingApprovals();
            this.exits.fire(exit);
        });
        try {
            await server.start();
        } catch (error) {
            server.dispose();
            throw error;
        } finally {
            this.starting = undefined;
            this.launching = undefined;
        }
        // The session may have been disposed during the handshake: this process must not outlive it.
        if (this.disposed) {
            server.dispose();
            throw new Error("The Genie session was disposed");
        }
        this.server = server;
        return server;
    }

    private onNotification(method: string, params: Json): void {
        const event = parseNotification(method, params);
        if (event === undefined || !this.isThisThread(params)) {
            return;
        }
        // A message that names its turn is the panel's only if that is the current turn, or none is current yet.
        if (typeof params.turnId === "string" && !this.claimTurn(params.turnId)) {
            return;
        }
        if (event.kind === "agentDelta" || event.kind === "commandOutput") {
            if (!this.isCurrentItem(event.itemId)) {
                return;
            }
        } else if (event.kind === "autoReview") {
            if (event.targetItemId !== undefined && !this.isCurrentItem(event.targetItemId)) {
                return;
            }
        } else if (
            (event.kind === "itemStarted" ||
                event.kind === "itemCompleted" ||
                event.kind === "turnDiff" ||
                event.kind === "turnCompleted" ||
                event.kind === "error") &&
            event.turnId !== undefined
        ) {
            if (!this.claimTurn(event.turnId)) {
                return;
            }
            if (event.kind === "itemStarted" || event.kind === "itemCompleted") {
                this.itemTurns.set(event.item.id, event.turnId);
            }
            if (event.kind === "turnCompleted") {
                this.endTurn(event.turnId);
            }
        }
        this.events.fire(event);
    }

    private onServerRequest(id: RpcId, method: string, params: Json): boolean {
        const request = parseApprovalRequest(method, params);
        if (request === undefined) {
            return false;
        }
        // Genie waits for an answer to an approval the panel doesn't show, so it is declined, not left.
        if (!this.isThisThread(params) || !this.claimTurn(request.turnId)) {
            this.server?.respond(id, { decision: "decline" });
            return true;
        }
        const approval: PendingApproval = { ...request, approvalId: id };
        this.approvals.set(id, approval);
        this.approvalRequests.fire(approval);
        return true;
    }

    /** The server can't take answers any more once it has exited, so the pending approvals are dropped. */
    private failPendingApprovals(): void {
        this.approvals.clear();
    }

    /**
     * Whether a message is the panel's to show: it names the current thread, or names none (the server sends
     * some without a `threadId`). While no thread is current, no message is.
     */
    private isThisThread(params: Json): boolean {
        if (this.threadId === undefined) {
            return false;
        }
        const named = params.threadId;
        return named === undefined || named === null || named === this.threadId;
    }

    /**
     * Whether an event or request for `turnId` is the current turn's. While no turn is current, the first turn
     * seen is taken as it: turn/start may not have answered yet, or may have timed out, and Stop needs a turn.
     * A turn that has ended is never taken.
     */
    private claimTurn(turnId: string): boolean {
        if (this.finishedTurns.has(turnId)) {
            return false;
        }
        this.turnId ??= turnId;
        return this.turnId === turnId;
    }

    /**
     * The turn is over, so Genie no longer waits for its approvals: they are dropped, and a late answer to one is
     * refused rather than sent.
     */
    private endTurn(turnId: string): void {
        this.finishedTurns.add(turnId);
        if (this.turnId === turnId) {
            this.turnId = undefined;
        }
        for (const [id, approval] of this.approvals) {
            if (approval.turnId === turnId) {
                this.approvals.delete(id);
            }
        }
    }

    /** A delta or review for an item is the current turn's, or for an item whose turn isn't known. */
    private isCurrentItem(itemId: string): boolean {
        const owner = this.itemTurns.get(itemId);
        return owner === undefined || owner === this.turnId;
    }
}

/** A profile is an object in Genie 0.6.0, `null` when Genie has none; a bare name is accepted too. */
function parseWorkspaceProfile(value: unknown): WorkspaceProfile {
    if (typeof value === "string") {
        return { profile: value };
    }
    if (!isRecord(value)) {
        return {};
    }
    return {
        ...(typeof value.profile === "string" ? { profile: value.profile } : {}),
        ...(typeof value.host === "string" ? { host: value.host } : {}),
    };
}

/**
 * Genie's answer to a write for a profile. An error reply is its refusal, with its message; a request that timed
 * out, or a process that stopped, is not a refusal, and passes on as it is.
 */
async function refusedBy<T>(profile: string, request: Promise<T>): Promise<T> {
    try {
        return await request;
    } catch (error) {
        if (error instanceof RpcFailure) {
            throw new ProfileRefused(profile, error.message, error.code);
        }
        throw error;
    }
}

/** Genie's own words, when it gave some as text; the panel's `fallback` otherwise. */
function textOr(value: unknown, fallback: string): string {
    return typeof value === "string" && value.trim() !== "" ? value : fallback;
}

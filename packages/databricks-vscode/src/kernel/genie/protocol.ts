/**
 * What the panel reads from `genie app-server`'s messages. Parsing is lenient:
 * a field that's missing or of another type is left out, and a notification
 * or item the panel doesn't use is not an event (`undefined`), so a newer
 * Genie doesn't break it. Method names and fields follow Codex's app-server
 * protocol, which Genie builds on.
 */

export type Json = Record<string, unknown>;

/** An item of a thread: a message, a command, an edit, and so on. `type` says which. */
export interface ThreadItem {
    readonly type: string;
    readonly id: string;
    readonly raw: Json;
}

export type GenieEvent =
    | { readonly kind: "itemStarted"; readonly turnId: string; readonly item: ThreadItem }
    | { readonly kind: "itemCompleted"; readonly turnId: string; readonly item: ThreadItem }
    | { readonly kind: "agentDelta"; readonly itemId: string; readonly delta: string }
    | { readonly kind: "commandOutput"; readonly itemId: string; readonly delta: string }
    | {
          readonly kind: "autoReview";
          readonly reviewId: string;
          readonly targetItemId?: string;
          readonly status?: string;
          readonly risk?: string;
          readonly authorization?: string;
          readonly rationale?: string;
      }
    | { readonly kind: "turnDiff"; readonly turnId: string; readonly diff: string }
    | {
          readonly kind: "turnCompleted";
          readonly turnId: string;
          readonly status: string;
          readonly durationMs?: number;
          readonly error?: string;
      }
    | {
          readonly kind: "error";
          readonly message: string;
          readonly willRetry: boolean;
          /** The turn the error is for, when Genie names it. */
          readonly turnId?: string;
      };

/** A request from the server that asks the user to approve something. */
export interface ApprovalRequest {
    readonly kind: "file" | "command";
    /** The thread the request is for, when the request names one: one that names none is the current thread's. */
    readonly threadId?: string;
    readonly turnId: string;
    readonly itemId: string;
    readonly reason?: string;
    /** The command, for a command approval, when the request names it. */
    readonly command?: string;
    readonly cwd?: string;
    /**
     * A command approval's kind as Genie names it: `command`, `humanCommand` (accept, decline or cancel
     * only) or `writeStdin` (input to a running command). Undefined for an edit.
     */
    readonly commandKind?: string;
    /** The host a network access approval is for, when Genie names it. */
    readonly networkHost?: string;
}

const APPROVAL_METHODS = {
    file: "item/fileChange/requestApproval",
    command: "item/commandExecution/requestApproval",
} as const;

export function isRecord(value: unknown): value is Json {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

function num(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** An item from a notification or a turn's list, or undefined when it has no type and id. */
export function parseItem(value: unknown): ThreadItem | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    const type = str(value.type);
    const id = str(value.id);
    return type === undefined || id === undefined ? undefined : { type, id, raw: value };
}

/** The notification as an event the panel uses; undefined for the rest. */
export function parseNotification(method: string, params: Json): GenieEvent | undefined {
    switch (method) {
        case "item/started":
        case "item/completed": {
            const item = parseItem(params.item);
            const turnId = str(params.turnId);
            if (item === undefined || turnId === undefined) {
                return undefined;
            }
            return method === "item/started"
                ? { kind: "itemStarted", turnId, item }
                : { kind: "itemCompleted", turnId, item };
        }
        case "item/agentMessage/delta":
            return delta("agentDelta", params);
        case "item/commandExecution/outputDelta":
            return delta("commandOutput", params);
        case "item/autoApprovalReview/completed": {
            const review = isRecord(params.review) ? params.review : {};
            const reviewId = str(params.reviewId) ?? "";
            return {
                kind: "autoReview",
                reviewId,
                ...optional("targetItemId", str(params.targetItemId)),
                ...optional("status", str(review.status)),
                ...optional("risk", str(review.riskLevel)),
                ...optional("authorization", str(review.userAuthorization)),
                ...optional("rationale", str(review.rationale)),
            };
        }
        case "turn/diff/updated": {
            const turnId = str(params.turnId);
            const diff = str(params.diff);
            return turnId === undefined || diff === undefined
                ? undefined
                : { kind: "turnDiff", turnId, diff };
        }
        case "turn/completed": {
            const turn = isRecord(params.turn) ? params.turn : undefined;
            const turnId = str(turn?.id);
            if (turn === undefined || turnId === undefined) {
                return undefined;
            }
            const error = isRecord(turn.error) ? str(turn.error.message) : undefined;
            return {
                kind: "turnCompleted",
                turnId,
                status: str(turn.status) ?? "unknown",
                ...optional("durationMs", num(turn.durationMs)),
                ...optional("error", error),
            };
        }
        case "error": {
            const error = isRecord(params.error) ? params.error : {};
            return {
                kind: "error",
                message: str(error.message) ?? "Genie reported an error",
                willRetry: params.willRetry === true,
                ...optional("turnId", str(params.turnId)),
            };
        }
        default:
            return undefined;
    }
}

/** An approval request from the server, or undefined for a request the panel doesn't answer. */
export function parseApprovalRequest(method: string, params: Json): ApprovalRequest | undefined {
    const kind =
        method === APPROVAL_METHODS.file
            ? "file"
            : method === APPROVAL_METHODS.command
              ? "command"
              : undefined;
    const threadId = str(params.threadId);
    const turnId = str(params.turnId);
    const itemId = str(params.itemId);
    if (kind === undefined || turnId === undefined || itemId === undefined) {
        return undefined;
    }
    return {
        kind,
        ...optional("threadId", threadId),
        turnId,
        itemId,
        ...optional("reason", str(params.reason)),
        ...optional("command", str(params.command)),
        ...optional("cwd", str(params.cwd)),
        ...optional("commandKind", kind === "command" ? str(params.kind) : undefined),
        ...optional(
            "networkHost",
            isRecord(params.networkApprovalContext)
                ? str(params.networkApprovalContext.host)
                : undefined,
        ),
    };
}

function delta(kind: "agentDelta" | "commandOutput", params: Json): GenieEvent | undefined {
    const itemId = str(params.itemId);
    const text = str(params.delta);
    return itemId === undefined || text === undefined ? undefined : { kind, itemId, delta: text };
}

function optional<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
    return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

import path from "node:path";
// The conversation the panel shows: its items, in order, from Genie's events.
// Pure data, so the page's state is a list of plain objects and the reduction
// is unit-tested without VS Code. Each item has an id; the page updates the
// item with that id rather than re-rendering all of them.
import { isRecord, type GenieEvent, type ThreadItem, type Json } from "../../kernel/genie/protocol";
import type { TurnRecord } from "../../kernel/genie/session";
import type { FileChange } from "./hunks";
import { splitContext } from "./context";

interface FileEdit {
    /** The file relative to the workspace folder (`../NOTES.md` outside it), for display. */
    readonly name: string;
    /** The full path Genie named: the tooltip, and what review and undo use. */
    readonly path: string;
    /** `add`, `update` or `delete`, as Genie's file change says. */
    readonly kind: string;
    /** The file's hunks, as Genie's diff has them. */
    readonly diff: string;
    readonly added: number;
    readonly removed: number;
}

export interface CommandStep {
    readonly id: string;
    readonly command: string;
    readonly status: "running" | "done" | "failed";
    readonly exitCode?: number;
    readonly output: string;
}

export type ApprovalState =
    | "waiting"
    | "approved"
    | "approvedForSession"
    | "declined"
    | "cancelled";

export interface TurnFileRow {
    readonly name: string;
    readonly added: number;
    readonly removed: number;
    /** Undone with the panel's Undo, or the file has changed since and can't be. */
    readonly change: FileChange;
    readonly undo: "available" | "undone" | "changed" | "unsaved" | "unsupported";
}

export type Item =
    | {
          readonly id: string;
          readonly kind: "user";
          readonly text: string;
          readonly context?: string;
      }
    | {
          readonly id: string;
          readonly kind: "agent";
          readonly text: string;
          readonly streaming: boolean;
      }
    | { readonly id: string; readonly kind: "steps"; readonly commands: readonly CommandStep[] }
    | {
          readonly id: string;
          readonly kind: "edit";
          readonly files: readonly FileEdit[];
          readonly status: string;
      }
    | {
          readonly id: string;
          readonly kind: "approval";
          readonly approvalId: string;
          /** The item the approval is for: the edit or the command, in the conversation. */
          readonly targetId: string;
          readonly request: "file" | "command";
          /** Whether "Allow for this session" (or "Always allow") is offered: not for a command that must be answered each time. */
          readonly allowSession: boolean;
          /** Genie's command kind: `humanCommand` and `writeStdin` are answered one at a time. */
          readonly commandKind?: string;
          readonly networkHost?: string;
          /** The files an edit approval is for, by name and full path. */
          readonly summary: readonly { readonly name: string; readonly path: string }[];
          readonly reason?: string;
          readonly command?: string;
          readonly state: ApprovalState;
      }
    | {
          readonly id: string;
          readonly kind: "review";
          readonly status?: string;
          readonly risk?: string;
          readonly authorization?: string;
          readonly rationale?: string;
      }
    | {
          readonly id: string;
          readonly kind: "changes";
          readonly turnId: string;
          readonly files: readonly TurnFileRow[];
          readonly status: string;
      }
    | {
          readonly id: string;
          readonly kind: "note";
          readonly text: string;
          readonly tone: "info" | "error";
      }
    | {
          readonly id: string;
          readonly kind: "other";
          readonly label: string;
          readonly status?: string;
          readonly detail?: string;
      };

/** The state of a conversation's items, which the page keeps by id. */
export class Conversation {
    private items: Item[] = [];
    private local = 0;

    /** `root` is the workspace folder, which paths are shown relative to. */
    constructor(
        private readonly changed: (item: Item) => void,
        private readonly root = "",
    ) {}

    get all(): readonly Item[] {
        return this.items;
    }

    find(id: string): Item | undefined {
        return this.items.find((item) => item.id === id);
    }

    /** Empties the conversation, for a new one. Nothing is reported as changed. */
    reset(): void {
        this.items = [];
    }

    /** Adds a user message, with the editor context it was sent with, if any. */
    addUser(text: string, context?: string): void {
        this.add({
            id: this.localId("user"),
            kind: "user",
            text,
            ...(context !== undefined ? { context } : {}),
        });
    }

    addNote(text: string, tone: "info" | "error" = "info"): void {
        this.add({ id: this.localId("note"), kind: "note", text, tone });
    }

    addError(text: string): void {
        this.addNote(text, "error");
    }

    /** Adds or replaces an item, by id, and reports it. */
    add(item: Item): void {
        const at = this.items.findIndex((i) => i.id === item.id);
        if (at === -1) {
            this.items.push(item);
        } else {
            this.items[at] = item;
        }
        this.changed(item);
    }

    /** Applies one of a turn's events to the items. The turn's end and its diff are the caller's. */
    apply(event: GenieEvent): void {
        switch (event.kind) {
            case "itemStarted":
            case "itemCompleted":
                this.applyItem(event.item, event.kind === "itemCompleted");
                return;
            case "agentDelta": {
                const current = this.find(event.itemId);
                const text = current?.kind === "agent" ? current.text : "";
                this.add({
                    id: event.itemId,
                    kind: "agent",
                    text: text + event.delta,
                    streaming: true,
                });
                return;
            }
            case "commandOutput": {
                const step = this.stepById(event.itemId);
                if (step !== undefined) {
                    this.replaceStep({
                        ...step.command,
                        output: step.command.output + event.delta,
                    });
                }
                return;
            }
            case "autoReview": {
                this.add({
                    id: `review-${event.reviewId}`,
                    kind: "review",
                    ...(event.status !== undefined ? { status: event.status } : {}),
                    ...(event.risk !== undefined ? { risk: event.risk } : {}),
                    ...(event.authorization !== undefined
                        ? { authorization: event.authorization }
                        : {}),
                    ...(event.rationale !== undefined ? { rationale: event.rationale } : {}),
                });
                return;
            }
            case "error":
                this.addError(
                    event.willRetry ? `${event.message} Genie is trying again.` : event.message,
                );
                return;
            case "turnDiff":
            case "turnCompleted":
                return;
        }
    }

    /**
     * Replaces the items with a conversation Genie kept: each turn's items, in
     * order. A user message is shown as the user's, and a file change keeps its diff.
     */
    replay(turns: readonly TurnRecord[]): void {
        this.reset();
        for (const turn of turns) {
            for (const item of turn.items) {
                if (item.type === "userMessage") {
                    // The editor context the panel sent is the message's last paragraph: shown as the context line.
                    const { text, context } = splitContext(userText(item.raw));
                    this.add({
                        id: item.id,
                        kind: "user",
                        text,
                        ...(context !== undefined ? { context } : {}),
                    });
                } else {
                    this.applyItem(item, true);
                }
            }
        }
    }

    private applyItem(item: ThreadItem, completed: boolean): void {
        switch (item.type) {
            case "userMessage":
                // The panel adds the user's own message when it sends it, so the server's copy is not shown twice.
                return;
            case "reasoning":
                return;
            case "agentMessage": {
                const current = this.find(item.id);
                const text =
                    typeof item.raw.text === "string"
                        ? item.raw.text
                        : current?.kind === "agent"
                          ? current.text
                          : "";
                this.add({ id: item.id, kind: "agent", text, streaming: !completed });
                return;
            }
            case "commandExecution": {
                if (!completed) {
                    this.addStep({
                        id: item.id,
                        command: typeof item.raw.command === "string" ? item.raw.command : "",
                        status: "running",
                        output: "",
                    });
                    return;
                }
                const step = this.stepById(item.id);
                const exitCode =
                    typeof item.raw.exitCode === "number" ? item.raw.exitCode : undefined;
                const failed =
                    item.raw.status === "failed" || (exitCode !== undefined && exitCode !== 0);
                // A resumed conversation has no running step before this one: the command is added as finished.
                const finished: CommandStep = {
                    ...(step?.command ?? {
                        id: item.id,
                        command: typeof item.raw.command === "string" ? item.raw.command : "",
                        output:
                            typeof item.raw.aggregatedOutput === "string"
                                ? item.raw.aggregatedOutput
                                : "",
                    }),
                    status: failed ? "failed" : "done",
                    ...(exitCode !== undefined ? { exitCode } : {}),
                };
                if (step === undefined) {
                    this.addStep(finished);
                } else {
                    this.replaceStep(finished);
                }
                return;
            }
            case "fileChange": {
                const files = fileEdits(item.raw, this.root);
                this.add({
                    id: item.id,
                    kind: "edit",
                    files,
                    status: typeof item.raw.status === "string" ? item.raw.status : "inProgress",
                });
                return;
            }
            default:
                this.add({
                    id: item.id,
                    kind: "other",
                    label: humanize(item.type),
                    ...(typeof item.raw.status === "string" ? { status: item.raw.status } : {}),
                });
        }
    }

    /** A command joins the steps just before it, so consecutive commands read as one line. */
    private addStep(step: CommandStep): void {
        const last = this.items.at(-1);
        if (last?.kind === "steps") {
            this.add({ ...last, commands: [...last.commands, step] });
            return;
        }
        this.add({ id: `steps-${step.id}`, kind: "steps", commands: [step] });
    }

    private replaceStep(step: CommandStep): void {
        const group = this.items.find(
            (i) => i.kind === "steps" && i.commands.some((c) => c.id === step.id),
        );
        if (group?.kind === "steps") {
            this.add({
                ...group,
                commands: group.commands.map((c) => (c.id === step.id ? step : c)),
            });
        }
    }

    private stepById(id: string): { command: CommandStep } | undefined {
        for (const item of this.items) {
            if (item.kind === "steps") {
                const command = item.commands.find((c) => c.id === id);
                if (command !== undefined) {
                    return { command };
                }
            }
        }
        return undefined;
    }

    private localId(prefix: string): string {
        this.local += 1;
        return `${prefix}-${this.local}`;
    }
}

/** The text of a user message: its text parts, joined. */
function userText(raw: Json): string {
    const content = Array.isArray(raw.content) ? raw.content : [];
    return content
        .flatMap((part) => (isRecord(part) && typeof part.text === "string" ? [part.text] : []))
        .join("\n");
}

/** The files of a file change: its paths, kinds and diffs, with the lines added and removed. */
/** Genie's diff of a new or deleted file is its content: as hunks, each line is added (or removed). */
function asHunks(kind: string, diff: string): string {
    if (diff === "" || diff.startsWith("@@") || (kind !== "add" && kind !== "delete")) {
        return diff;
    }
    const lines = diff.replace(/\n$/, "").split("\n");
    return kind === "add"
        ? `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}`
        : `@@ -1,${lines.length} +0,0 @@\n${lines.map((l) => `-${l}`).join("\n")}`;
}

/** A file's path as the panel shows it: relative to the workspace folder, with `../` outside it. */
export function displayPath(root: string, file: string): string {
    if (root === "") {
        return file;
    }
    return path.relative(root, file).split(path.sep).join("/");
}

function fileEdits(raw: Json, root: string): FileEdit[] {
    const changes = Array.isArray(raw.changes) ? raw.changes : [];
    return changes.flatMap((change) => {
        if (!isRecord(change) || typeof change.path !== "string") {
            return [];
        }
        const diff = typeof change.diff === "string" ? change.diff : "";
        const kind =
            isRecord(change.kind) && typeof change.kind.type === "string"
                ? change.kind.type
                : "update";
        // A new file's diff is its content, and a deleted file's is its old content: as hunks, the lines count.
        const hunks = asHunks(kind, diff);
        const lines = hunks.split("\n");
        return [
            {
                name: displayPath(root, change.path),
                path: change.path,
                kind,
                diff: hunks,
                added: lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length,
                removed: lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length,
            },
        ];
    });
}

/** `commandExecution` reads as "command execution": the type's name for a line of its own. */
function humanize(type: string): string {
    return type.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
}

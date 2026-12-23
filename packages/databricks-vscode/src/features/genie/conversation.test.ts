import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseNotification } from "../../kernel/genie/protocol";
import type { ThreadItem } from "../../kernel/genie/protocol";
import { Conversation, displayPath, type Item } from "./conversation";

function conversation() {
    const changed: Item[] = [];
    return { conversation: new Conversation((item) => changed.push(item)), changed };
}

function item(type: string, id: string, raw: Record<string, unknown>): ThreadItem {
    return { type, id, raw: { type, id, ...raw } };
}

describe("Conversation.replay", () => {
    it("shows the commands of a resumed turn, finished, with their output", () => {
        const { conversation: c } = conversation();
        c.replay([
            {
                id: "tu-1",
                status: "completed",
                items: [
                    item("userMessage", "u", { content: [{ type: "text", text: "list files" }] }),
                    item("commandExecution", "c1", {
                        command: "ls",
                        exitCode: 0,
                        aggregatedOutput: "a.py\n",
                        status: "completed",
                    }),
                    item("commandExecution", "c2", {
                        command: "cat a.py",
                        exitCode: 2,
                        status: "failed",
                    }),
                    item("agentMessage", "m", { text: "Done." }),
                ],
            },
        ]);
        const steps = c.all.find((i) => i.kind === "steps");
        expect(steps).toMatchObject({
            kind: "steps",
            commands: [
                { id: "c1", command: "ls", status: "done", exitCode: 0, output: "a.py\n" },
                { id: "c2", command: "cat a.py", status: "failed", exitCode: 2, output: "" },
            ],
        });
        expect(c.all.map((i) => i.kind)).toEqual(["user", "steps", "agent"]);
    });

    it("shows the editor context of a resumed message as its context line, not in its text", () => {
        const { conversation: c } = conversation();
        c.replay([
            {
                id: "tu-1",
                status: "completed",
                items: [
                    item("userMessage", "u", {
                        content: [
                            {
                                type: "text",
                                text: "Fix the bug.\n\n(Context from the editor: the user is looking at calc.py.)",
                            },
                        ],
                    }),
                ],
            },
        ]);
        expect(c.all).toEqual([
            { id: "u", kind: "user", text: "Fix the bug.", context: "calc.py" },
        ]);
    });

    it("shows a selection in the context line as the live message does", () => {
        const { conversation: c } = conversation();
        c.replay([
            {
                id: "tu-1",
                status: "completed",
                items: [
                    item("userMessage", "u", {
                        content: [
                            {
                                type: "text",
                                text: "Explain add()\n\n(Context from the editor: the user is looking at src/calc.py, lines 2-4 selected.)",
                            },
                        ],
                    }),
                ],
            },
        ]);
        expect(c.all).toEqual([
            { id: "u", kind: "user", text: "Explain add()", context: "src/calc.py:2-4" },
        ]);
    });

    it("shows a message sent without context as it was written", () => {
        const { conversation: c } = conversation();
        c.replay([
            {
                id: "tu-1",
                status: "completed",
                items: [item("userMessage", "u", { content: [{ type: "text", text: "Hello" }] })],
            },
        ]);
        expect(c.all).toEqual([{ id: "u", kind: "user", text: "Hello" }]);
    });

    it("shows a file relative to the workspace, with ../ outside it, and keeps its full path", () => {
        const changed: Item[] = [];
        const c = new Conversation((item) => changed.push(item), "/work/project");
        c.apply({
            kind: "itemCompleted",
            turnId: "t",
            item: item("fileChange", "f", {
                changes: [
                    {
                        path: "/work/project/calc.py",
                        kind: { type: "update" },
                        diff: "@@ -1 +1 @@\n-a\n+b\n",
                    },
                    { path: "/work/NOTES.md", kind: { type: "add" }, diff: "@@ -0,0 +1 @@\n+x\n" },
                ],
            }),
        });
        const edit = changed.at(-1);
        expect(edit).toMatchObject({
            kind: "edit",
            files: [
                { name: "calc.py", path: "/work/project/calc.py" },
                { name: "../NOTES.md", path: "/work/NOTES.md" },
            ],
        });
    });

    it("leaves a path as it is without a workspace folder", () => {
        expect(displayPath("", "/work/calc.py")).toBe("/work/calc.py");
    });

    it("counts the lines of a new file, whose diff is its content", () => {
        const changed: Item[] = [];
        const c = new Conversation((item) => changed.push(item), "/work");
        c.apply({
            kind: "itemCompleted",
            turnId: "t",
            item: item("fileChange", "f", {
                changes: [{ path: "/work/NOTES.md", kind: { type: "add" }, diff: "one\ntwo\n" }],
            }),
        });
        expect(changed.at(-1)).toMatchObject({
            kind: "edit",
            files: [
                { name: "NOTES.md", added: 2, removed: 0, diff: "@@ -0,0 +1,2 @@\n+one\n+two" },
            ],
        });
    });

    it("renders the reviewer's note from Genie's real sequence, after the edit it reviewed", () => {
        // A capture of an Approve for me turn in VS Code, sanitised (fixtures/reviewed-write.json): the file change
        // starts, the review starts on it, the reviewer warns, the review completes, then the file change completes.
        const messages = JSON.parse(
            readFileSync(path.resolve(__dirname, "fixtures/reviewed-write.json"), "utf8"),
        ) as { method: string; params: Record<string, unknown> }[];
        const changed: Item[] = [];
        const c = new Conversation((item) => changed.push(item), "/workspace");
        for (const m of messages) {
            const event = parseNotification(m.method, m.params);
            if (event !== undefined) {
                c.apply(event);
            }
        }
        expect(c.all.map((i) => i.kind)).toEqual(["edit", "review"]);
        expect(c.all[1]).toMatchObject({
            kind: "review",
            status: "approved",
            risk: "low",
            authorization: "high",
        });
        expect(c.all[0]).toMatchObject({ kind: "edit", files: [{ name: "NOTES.md", added: 1 }] });
    });
});

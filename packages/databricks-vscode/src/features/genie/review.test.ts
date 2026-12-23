import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Uri } from "vscode";
import { host } from "../../test-support/vscode";
import { ReviewContent, reviewProposed, reviewTurn, undoFiles } from "./review";
import { parseTurnDiff, type TurnFile } from "./hunks";

/** Genie's edit to calc.py: the file had `a - b` and now has `a + b`. */
const HUNKS = "@@ -1,2 +1,2 @@\n def add(a, b):\n-    return a - b\n+    return a + b\n";
/** The folder, resolved as the code resolves it (`C:\\work` on Windows), so the fake files and documents match. */
const ROOT = path.resolve("/work");
const CALC = path.join(ROOT, "calc.py");
const OTHER = path.join(ROOT, "other.py");
const AFTER = "def add(a, b):\n    return a + b\n";
const BEFORE = "def add(a, b):\n    return a - b\n";

function turnFile(file = "calc.py"): TurnFile {
    const [parsed] = parseTurnDiff(
        `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${HUNKS}`,
        ROOT,
    );
    if (parsed === undefined) {
        throw new Error("the fixture has no file");
    }
    return parsed;
}

/** An editor document with `text` in it, unsaved or not; `saves` is what it was saved with. */
function openDocument(file: string, text: string, dirty: boolean) {
    const saves: string[] = [];
    host.textDocuments.push({
        uri: Uri.file(file),
        isDirty: dirty,
        getText: () => text,
        positionAt: (offset: number) => ({ line: 0, character: offset }),
        save: async () => {
            saves.push(text);
            return true;
        },
    } as never);
    return saves;
}

/** The text of a diff the review opened: its two sides, as the virtual documents hold them. */
function diffSides(content: ReviewContent): { left: string; right: string } {
    const call = host.executed.findLast((e) => e.command === "vscode.diff");
    if (call === undefined) {
        throw new Error("no diff was opened");
    }
    const [left, right] = call.args as [Uri, Uri];
    return {
        left: content.provideTextDocumentContent(left),
        right: content.provideTextDocumentContent(right),
    };
}

describe("reviewTurn", () => {
    beforeEach(() => host.reset());

    it("shows the before side from the open document, with its edits not yet saved", async () => {
        host.files.set(CALC, Buffer.from(AFTER));
        openDocument(CALC, `${AFTER}# not saved yet\n`, true);
        const content = new ReviewContent();
        await reviewTurn(content, turnFile());
        expect(diffSides(content).left).toBe(`${BEFORE}# not saved yet\n`);
    });

    it("reads the file from disk when no document is open", async () => {
        host.files.set(CALC, Buffer.from(AFTER));
        const content = new ReviewContent();
        await reviewTurn(content, turnFile());
        expect(diffSides(content).left).toBe(BEFORE);
    });
});

describe("reviewProposed", () => {
    beforeEach(() => host.reset());

    it("shows the file on disk, and Genie's edit applied to it, not the unsaved text in the editor", async () => {
        host.files.set(CALC, Buffer.from(BEFORE));
        openDocument(CALC, `${BEFORE}# not saved yet\n`, true);
        const content = new ReviewContent();
        await reviewProposed(content, { path: CALC, diff: HUNKS });
        expect(diffSides(content)).toEqual({ left: BEFORE, right: AFTER });
    });

    it("says in the review's title that the editor's unsaved edits are not in the proposal", async () => {
        host.files.set(CALC, Buffer.from(BEFORE));
        openDocument(CALC, `${BEFORE}# not saved yet\n`, true);
        await reviewProposed(new ReviewContent(), { path: CALC, diff: HUNKS });
        const call = host.executed.findLast((e) => e.command === "vscode.diff");
        expect(call?.args[2]).toContain("unsaved edits aren't in it");
    });
});

describe("undoFiles", () => {
    beforeEach(() => host.reset());

    it("puts the file back as one edit, and saves it", async () => {
        host.files.set(CALC, Buffer.from(AFTER));
        const saves = openDocument(CALC, AFTER, false);
        expect(await undoFiles([turnFile()])).toEqual(["undone"]);
        expect(host.edits).toHaveLength(1);
        expect(saves).toEqual([AFTER]);
    });

    it("reports a failed undo, and saves nothing, when VS Code doesn't apply the edit", async () => {
        host.files.set(CALC, Buffer.from(AFTER));
        host.applyEdits = false;
        const saves = openDocument(CALC, AFTER, false);
        expect(await undoFiles([turnFile()])).toEqual(["failed"]);
        expect(host.edits).toHaveLength(1);
        expect(saves).toEqual([]);
    });

    it("reports each file of a turn that VS Code didn't apply as failed", async () => {
        host.files.set(CALC, Buffer.from(AFTER));
        host.files.set(OTHER, Buffer.from(AFTER));
        openDocument(CALC, AFTER, false);
        openDocument(OTHER, AFTER, false);
        host.applyEdits = false;
        expect(await undoFiles([turnFile(), turnFile("other.py")])).toEqual(["failed", "failed"]);
    });
});

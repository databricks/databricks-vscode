import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyHunks, deletedContent, parseHunks, parseTurnDiff, undoStep } from "./hunks";

const EDIT = "@@ -1,3 +1,3 @@\n def add(a, b):\n-    return a - b\n+    return a + b\n     pass\n";
const BEFORE = "def add(a, b):\n    return a - b\n    pass\n";
const AFTER = "def add(a, b):\n    return a + b\n    pass\n";

describe("parseHunks", () => {
    it("reads each hunk's start lines and its lines", () => {
        const [hunk] = parseHunks(EDIT);
        expect(hunk).toEqual({
            oldStart: 1,
            newStart: 1,
            lines: [" def add(a, b):", "-    return a - b", "+    return a + b", "     pass"],
        });
    });

    it("drops the empty context line a trailing newline makes", () => {
        const [hunk] = parseHunks(`${EDIT}\n`);
        expect(hunk?.lines.at(-1)).toBe("     pass");
    });
});

describe("applyHunks", () => {
    it("applies forwards to the proposed side", () => {
        expect(applyHunks(BEFORE, parseHunks(EDIT))).toEqual({ text: AFTER, matched: true });
    });

    it("applies backwards to the side before the edit", () => {
        expect(applyHunks(AFTER, parseHunks(EDIT), true)).toEqual({ text: BEFORE, matched: true });
    });

    it("says the file doesn't match when its lines changed since the edit", () => {
        const edited = AFTER.replace("pass", "print(1)");
        const result = applyHunks(edited, parseHunks(EDIT), true);
        expect(result.matched).toBe(false);
    });

    it("keeps lines outside the hunks", () => {
        const long = "a\nb\nc\nd\n";
        const diff = "@@ -2,1 +2,1 @@\n-b\n+B\n";
        expect(applyHunks(long, parseHunks(diff))).toEqual({ text: "a\nB\nc\nd\n", matched: true });
    });
});

describe("parseTurnDiff", () => {
    it("splits a git-format diff into files, with their names, paths and counts", () => {
        const diff = [
            "diff --git a/calc.py b/calc.py",
            "index 1..2 100644",
            "--- a/calc.py",
            "+++ b/calc.py",
            EDIT.trimEnd(),
            "diff --git a/notes/a.md b/notes/a.md",
            "--- a/notes/a.md",
            "+++ b/notes/a.md",
            "@@ -0,0 +1 @@",
            "+hello",
        ].join("\n");
        // The paths resolve as on the platform: `C:\\work\\calc.py` on Windows.
        const root = path.resolve("/work");
        const files = parseTurnDiff(diff, root);
        expect(files.map((f) => [f.name, f.path, f.added, f.removed])).toEqual([
            ["calc.py", path.join(root, "calc.py"), 1, 1],
            ["notes/a.md", path.join(root, "notes", "a.md"), 1, 0],
        ]);
    });

    it("reads a file name with spaces in it, from the header's two sides", () => {
        const diff = [
            "diff --git a/my notes/Q1 plan.md b/my notes/Q1 plan.md",
            "--- a/my notes/Q1 plan.md",
            "+++ b/my notes/Q1 plan.md",
            "@@ -1 +1 @@",
            "-a",
            "+b",
        ].join("\n");
        expect(parseTurnDiff(diff, "/work").map((f) => [f.name, f.added, f.removed])).toEqual([
            ["my notes/Q1 plan.md", 1, 1],
        ]);
    });

    it("reads a quoted file name, which git quotes with octal escapes for its UTF-8 bytes", () => {
        const diff = [
            'diff --git "a/caf\\303\\251 \\"x\\".md" "b/caf\\303\\251 \\"x\\".md"',
            "--- a/x",
            "+++ b/x",
            "@@ -0,0 +1 @@",
            "+hi",
        ].join("\n");
        expect(parseTurnDiff(diff, "/work").map((f) => [f.name, f.added])).toEqual([
            ['café "x".md', 1],
        ]);
    });

    it("keeps the new name of a renamed file", () => {
        const diff = [
            "diff --git a/old name.md b/new name.md",
            "similarity index 90%",
            "rename from old name.md",
            "rename to new name.md",
            "--- a/old name.md",
            "+++ b/new name.md",
            "@@ -1 +1 @@",
            "-a",
            "+b",
        ].join("\n");
        expect(parseTurnDiff(diff, "/work").map((f) => f.name)).toEqual(["new name.md"]);
    });

    it("reads a rename whose one side is quoted, in either direction", () => {
        const body = ["--- a/x", "+++ b/x", "@@ -1 +1 @@", "-a", "+b"];
        // Git quotes a side with special characters on its own: here the new name only, then the old name only.
        const newQuoted = ['diff --git a/old name.md "b/caf\\303\\251 \\"x\\".md"', ...body].join(
            "\n",
        );
        const oldQuoted = ['diff --git "a/caf\\303\\251 \\"x\\".md" b/new name.md', ...body].join(
            "\n",
        );
        expect(parseTurnDiff(newQuoted, "/work").map((f) => f.name)).toEqual(['café "x".md']);
        expect(parseTurnDiff(oldQuoted, "/work").map((f) => f.name)).toEqual(["new name.md"]);
    });
});

describe("turn diff files", () => {
    it("tells a created, a deleted and a binary file from an edit", () => {
        const diff = [
            "diff --git a/new.py b/new.py",
            "new file mode 100644",
            "--- /dev/null",
            "+++ b/new.py",
            "@@ -0,0 +1 @@",
            "+print(1)",
            "diff --git a/old.py b/old.py",
            "deleted file mode 100644",
            "--- a/old.py",
            "+++ /dev/null",
            "@@ -1,2 +0,0 @@",
            "-a = 1",
            "-b = 2",
            "diff --git a/logo.png b/logo.png",
            "Binary files a/logo.png and b/logo.png differ",
        ].join("\n");
        expect(parseTurnDiff(diff, "/work").map((f) => [f.name, f.change])).toEqual([
            ["new.py", "create"],
            ["old.py", "delete"],
            ["logo.png", "binary"],
        ]);
    });

    it("restores a deleted file's content from its diff", () => {
        const [file] = parseTurnDiff(
            [
                "diff --git a/old.py b/old.py",
                "deleted file mode 100644",
                "--- a/old.py",
                "+++ /dev/null",
                "@@ -1,2 +0,0 @@",
                "-a = 1",
                "-b = 2",
            ].join("\n"),
            "/work",
        );
        expect(deletedContent(file?.hunks ?? [])).toBe("a = 1\nb = 2\n");
    });
});

describe("undoStep", () => {
    const EDIT_FILE = parseTurnDiff(
        ["diff --git a/calc.py b/calc.py", "--- a/calc.py", "+++ b/calc.py", EDIT.trimEnd()].join(
            "\n",
        ),
        "/work",
    )[0]!;
    const CREATE_FILE = parseTurnDiff(
        [
            "diff --git a/new.py b/new.py",
            "new file mode 100644",
            "--- /dev/null",
            "+++ b/new.py",
            "@@ -0,0 +1 @@",
            "+print(1)",
        ].join("\n"),
        "/work",
    )[0]!;
    const DELETE_FILE = parseTurnDiff(
        [
            "diff --git a/old.py b/old.py",
            "deleted file mode 100644",
            "--- a/old.py",
            "+++ /dev/null",
            "@@ -1,2 +0,0 @@",
            "-a = 1",
            "-b = 2",
        ].join("\n"),
        "/work",
    )[0]!;
    const BINARY = parseTurnDiff(
        ["diff --git a/logo.png b/logo.png", "Binary files a/logo.png and b/logo.png differ"].join(
            "\n",
        ),
        "/work",
    )[0]!;
    const here = (text: string, dirty = false) => ({ exists: true, text, dirty });

    it("undoes an edit to the text before the turn", () => {
        expect(undoStep(EDIT_FILE, here(AFTER))).toEqual({
            outcome: "undone",
            action: { kind: "replace", text: BEFORE },
        });
    });

    it("refuses a file whose lines changed since Genie's edit", () => {
        expect(undoStep(EDIT_FILE, here(AFTER.replace("pass", "print(1)")))).toEqual({
            outcome: "changed",
        });
    });

    it("never undoes over unsaved edits", () => {
        expect(undoStep(EDIT_FILE, here(AFTER, true))).toEqual({ outcome: "unsaved" });
    });

    it("removes a file Genie created, and only if it still holds what Genie wrote", () => {
        expect(undoStep(CREATE_FILE, here("print(1)\n"))).toEqual({
            outcome: "undone",
            action: { kind: "delete" },
        });
        expect(undoStep(CREATE_FILE, here("print(2)\n"))).toEqual({ outcome: "changed" });
        expect(undoStep(CREATE_FILE, { exists: false, text: "", dirty: false })).toEqual({
            outcome: "changed",
        });
    });

    it("creates a file Genie deleted, from the diff, and only if it's gone", () => {
        expect(undoStep(DELETE_FILE, { exists: false, text: "", dirty: false })).toEqual({
            outcome: "undone",
            action: { kind: "create", text: "a = 1\nb = 2\n" },
        });
        expect(undoStep(DELETE_FILE, here("a = 1\n"))).toEqual({ outcome: "changed" });
    });

    it("says a binary change can't be undone here, whatever the file holds", () => {
        expect(undoStep(BINARY, here("\u0000\u0001"))).toEqual({ outcome: "unsupported" });
    });

    it("shows a file outside the folder relative to it, with ../", () => {
        const [file] = parseTurnDiff(
            [
                "diff --git a//work/NOTES.md b//work/NOTES.md",
                "new file mode 100644",
                "--- /dev/null",
                "+++ b//work/NOTES.md",
                "@@ -0,0 +1 @@",
                "+done",
            ].join("\n"),
            "/work/project",
        );
        expect([file?.name, file?.path]).toEqual(["../NOTES.md", "/work/NOTES.md"]);
    });
});

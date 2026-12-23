// Genie's edits as unified-diff hunks: applying them forwards gives a file's
// proposed side, backwards its side before the edit. Pure text, so the review
// and undo code, and their tests, don't touch VS Code.
import path from "node:path";

export interface Hunk {
    readonly oldStart: number;
    readonly newStart: number;
    /** Each line with its kind first: " " context, "-" removed, "+" added. */
    readonly lines: readonly string[];
}

/** A file's text after applying hunks: `matched` is false when the file's lines weren't the ones the hunks expect. */
export interface Applied {
    readonly text: string;
    readonly matched: boolean;
}

/**
 * What a turn did to a file: an edit, a file it created, a file it deleted, or a
 * binary file (which has no hunks, so it can't be reviewed or undone here).
 */
export type FileChange = "update" | "create" | "delete" | "binary";

/** One file of a turn's diff, with what the review and undo need. */
export interface TurnFile {
    /** Absolute, resolved against the workspace folder. */
    readonly path: string;
    /** The path as the diff names it, for display. */
    readonly name: string;
    readonly change: FileChange;
    readonly hunks: readonly Hunk[];
    readonly added: number;
    readonly removed: number;
}

/**
 * What undoing a file did: undone; left as it is because its lines changed since (or it's gone); refused because
 * the editor has unsaved edits; can't be done here (a binary change); or VS Code didn't apply the edit.
 */
export type UndoResult = "undone" | "changed" | "unsaved" | "unsupported" | "failed";

/** A deleted file's content, from the hunks of its diff: every line of it was removed. */
export function deletedContent(hunks: readonly Hunk[]): string {
    const lines = hunks.flatMap((h) => h.lines.filter((l) => l[0] === "-").map((l) => l.slice(1)));
    return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/** Parses the hunks of one file's diff: `@@ -a,b +c,d @@` and their lines. */
export function parseHunks(diff: string): Hunk[] {
    const hunks: { oldStart: number; newStart: number; lines: string[] }[] = [];
    let current: { oldStart: number; newStart: number; lines: string[] } | undefined;
    for (const line of diff.split("\n")) {
        const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
        if (match !== null) {
            current = { oldStart: Number(match[1]), newStart: Number(match[2]), lines: [] };
            hunks.push(current);
        } else if (current !== undefined && /^[ +-]/.test(line)) {
            current.lines.push(line);
        } else if (current !== undefined && line === "") {
            // An empty context line, where the diff's editor stripped the space.
            current.lines.push(" ");
        }
    }
    // A trailing empty context line is the diff's final newline, not a line of the file.
    for (const hunk of hunks) {
        while (hunk.lines.length > 0 && hunk.lines[hunk.lines.length - 1] === " ") {
            hunk.lines.pop();
        }
    }
    return hunks;
}

/**
 * Applies hunks to `text`. `reverse` turns the new side back into the old
 * one. A line the hunks expect to find that isn't there clears `matched`, and
 * the result is then a best effort: the caller decides what to do with it.
 */
export function applyHunks(text: string, hunks: readonly Hunk[], reverse = false): Applied {
    const source = text.split("\n");
    const out: string[] = [];
    let pos = 0;
    let matched = true;
    const removes = reverse ? "+" : "-";
    const adds = reverse ? "-" : "+";
    for (const hunk of hunks) {
        const start = (reverse ? hunk.newStart : hunk.oldStart) - 1;
        if (start < pos) {
            matched = false;
        }
        while (pos < start && pos < source.length) {
            out.push(source[pos++] ?? "");
        }
        for (const line of hunk.lines) {
            const kind = line[0];
            const body = line.slice(1);
            if (kind === " " || kind === removes) {
                if (source[pos] !== body) {
                    matched = false;
                }
                if (kind === " ") {
                    out.push(source[pos] ?? "");
                }
                pos++;
            } else if (kind === adds) {
                out.push(body);
            }
        }
    }
    while (pos < source.length) {
        out.push(source[pos++] ?? "");
    }
    return { text: out.join("\n"), matched };
}

/** The escapes git uses inside a quoted path, as the character each stands for. */
const GIT_ESCAPES: Readonly<Record<string, string>> = {
    "a": "\x07",
    "b": "\b",
    "f": "\f",
    "n": "\n",
    "r": "\r",
    "t": "\t",
    "v": "\v",
    '"': '"',
    "\\": "\\",
};

/**
 * The path of a file's header line, `a/<path> b/<path>`: the new side. Git quotes a path that has special
 * characters, with C escapes (its bytes in octal), on both sides. Without quotes, a path may have spaces, so
 * the two sides are matched: they are the same for an edit, a new file or a deleted one; a rename's differ.
 */
function headerPath(header: string): string | undefined {
    const quoted = /^"a\/((?:[^"\\]|\\.)*)" "b\/((?:[^"\\]|\\.)*)"$/.exec(header);
    if (quoted !== null) {
        return unquoteGitPath(quoted[2] ?? "");
    }
    const same = /^a\/(.+) b\/\1$/.exec(header);
    if (same !== null) {
        return same[1];
    }
    // A rename can have one side quoted and the other not: git quotes each side that needs it, on its own.
    const newQuoted = /^a\/(.+) "b\/((?:[^"\\]|\\.)*)"$/.exec(header);
    if (newQuoted !== null) {
        return unquoteGitPath(newQuoted[2] ?? "");
    }
    const oldQuoted = /^"a\/(?:[^"\\]|\\.)*" b\/(.+)$/.exec(header);
    if (oldQuoted !== null) {
        return oldQuoted[1];
    }
    return /^a\/(.+?) b\/(.+)$/.exec(header)?.[2];
}

/** A quoted path's text, with its octal escapes as the bytes they are, decoded as UTF-8. */
function unquoteGitPath(quoted: string): string {
    const chars = Array.from(quoted);
    const bytes: number[] = [];
    for (let i = 0; i < chars.length; i++) {
        const ch = chars[i] ?? "";
        if (ch !== "\\") {
            bytes.push(...Buffer.from(ch, "utf8"));
            continue;
        }
        const octal = chars.slice(i + 1, i + 4).join("");
        if (/^[0-7]{3}$/.test(octal)) {
            bytes.push(Number.parseInt(octal, 8));
            i += 3;
            continue;
        }
        const escaped = chars[i + 1] ?? "";
        i += 1;
        bytes.push(...Buffer.from(GIT_ESCAPES[escaped] ?? escaped, "utf8"));
    }
    return Buffer.from(bytes).toString("utf8");
}

/** Splits a git-format turn diff into its files, resolved against `root`. */
export function parseTurnDiff(diff: string, root: string): TurnFile[] {
    const files: TurnFile[] = [];
    for (const section of diff.split(/^diff --git /m).slice(1)) {
        const header = (section.split("\n", 1)[0] ?? "").replace(/\r$/, "");
        const parsed = headerPath(header);
        if (parsed === undefined) {
            continue;
        }
        // Genie names a file outside the folder with its full path: shown relative to the folder, as the cards do.
        const raw = parsed;
        const full = path.isAbsolute(raw) ? raw : path.resolve(root, raw);
        const name = path.relative(root, full).split(path.sep).join("/");
        const hunks = parseHunks(section);
        const lines = hunks.flatMap((h) => h.lines);
        const change: FileChange = /^Binary files |^GIT binary patch/m.test(section)
            ? "binary"
            : /^new file mode/m.test(section)
              ? "create"
              : /^deleted file mode/m.test(section)
                ? "delete"
                : "update";
        files.push({
            path: full,
            name,
            change,
            hunks,
            added: lines.filter((l) => l[0] === "+").length,
            removed: lines.filter((l) => l[0] === "-").length,
        });
    }
    return files;
}

/**
 * What undoing one file does to the editor, decided from the file as it is now. The editor applies it,
 * as one workspace edit; a file is never saved when the user had unsaved edits in it.
 */
export type UndoStep =
    | { readonly outcome: "unsupported" | "unsaved" | "changed" }
    | { readonly outcome: "undone"; readonly action: UndoAction };

type UndoAction =
    /** A file Genie created: removed. */
    | { readonly kind: "delete" }
    /** A file Genie deleted: created again, with this content. */
    | { readonly kind: "create"; readonly text: string }
    /** An edit: the file's text replaced by the text before the turn. */
    | { readonly kind: "replace"; readonly text: string };

/** The file as the editor has it: whether it exists, its text (with "\n" line ends), and whether it has unsaved edits. */
export interface CurrentFile {
    readonly exists: boolean;
    readonly text: string;
    readonly dirty: boolean;
}

export function undoStep(file: TurnFile, current: CurrentFile): UndoStep {
    if (file.change === "binary") {
        return { outcome: "unsupported" };
    }
    // An unsaved edit is the user's: it is not undone, and not saved over.
    if (current.dirty) {
        return { outcome: "unsaved" };
    }
    if (file.change === "create") {
        if (!current.exists) {
            return { outcome: "changed" };
        }
        const restored = applyHunks(current.text, file.hunks, true);
        return restored.matched && restored.text === ""
            ? { outcome: "undone", action: { kind: "delete" } }
            : { outcome: "changed" };
    }
    if (file.change === "delete") {
        return current.exists
            ? { outcome: "changed" }
            : { outcome: "undone", action: { kind: "create", text: deletedContent(file.hunks) } };
    }
    if (!current.exists) {
        return { outcome: "changed" };
    }
    const restored = applyHunks(current.text, file.hunks, true);
    return restored.matched
        ? { outcome: "undone", action: { kind: "replace", text: restored.text } }
        : { outcome: "changed" };
}

// Reviewing Genie's edits in VS Code's diff editor, and undoing them. The
// file as it is now is the real document; the other side of a diff is a
// virtual document this provider serves, made by applying Genie's hunks.
import {
    commands,
    Position,
    Range,
    Uri,
    WorkspaceEdit,
    workspace,
    type TextDocumentContentProvider,
} from "vscode";
import { applyHunks, parseHunks, undoStep, type TurnFile, type UndoResult } from "./hunks";

export const REVIEW_SCHEME = "databricks-genie-review";

/** The virtual documents, by URI, most recent last. A diff reads its side once, so a few are kept. */
const MAX_VIRTUAL = 50;

export class ReviewContent implements TextDocumentContentProvider {
    private readonly contents = new Map<string, string>();

    provideTextDocumentContent(uri: Uri): string {
        return this.contents.get(uri.toString()) ?? "";
    }

    /** A virtual document with `text`, named after the file it stands for. */
    add(file: string, label: string, text: string): Uri {
        const uri = Uri.from({
            scheme: REVIEW_SCHEME,
            path: file,
            query: `${label}-${Date.now()}`,
        });
        this.contents.set(uri.toString(), text);
        while (this.contents.size > MAX_VIRTUAL) {
            const oldest = this.contents.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.contents.delete(oldest);
        }
        return uri;
    }
}

/**
 * A file's text as the editor has it: the open document's, unsaved edits included, or the disk's when no
 * document is open. Empty when the file doesn't exist.
 */
async function currentText(file: Uri): Promise<string> {
    const open = workspace.textDocuments.find((d) => d.uri.fsPath === file.fsPath);
    if (open !== undefined) {
        return open.getText();
    }
    return diskText(file);
}

/** A file's text on disk, which is what Genie patches. Empty when the file doesn't exist. */
async function diskText(file: Uri): Promise<string> {
    try {
        return Buffer.from(await workspace.fs.readFile(file)).toString("utf8");
    } catch {
        return "";
    }
}

/**
 * Hunks are matched on "\n". A CRLF file is matched without its "\r", and
 * written back with it.
 */
function withoutCarriageReturns(text: string): { text: string; crlf: boolean } {
    const crlf = text.includes("\r\n");
    return { text: crlf ? text.replace(/\r\n/g, "\n") : text, crlf };
}

/** Before the edit ↔ the file now. Applies the hunks backwards to the file's current text. */
export async function reviewTurn(content: ReviewContent, file: TurnFile): Promise<void> {
    const uri = Uri.file(file.path);
    const now = withoutCarriageReturns(await currentText(uri));
    const before = applyHunks(now.text, file.hunks, true).text;
    const left = content.add(
        file.path,
        "before",
        now.crlf ? before.replace(/\n/g, "\r\n") : before,
    );
    await commands.executeCommand(
        "vscode.diff",
        left,
        uri,
        `${basename(file.path)}: before ↔ after Genie`,
        { preview: true, preserveFocus: true },
    );
}

/**
 * The file on disk ↔ the file with Genie's proposed edit applied to it. Opened before the user answers the
 * approval. Genie patches the file on disk, so both sides are the disk's text: the editor's unsaved edits are in
 * neither, and the title says so when there are some.
 */
export async function reviewProposed(
    content: ReviewContent,
    file: { readonly path: string; readonly diff: string },
): Promise<void> {
    const uri = Uri.file(file.path);
    const onDisk = await diskText(uri);
    const now = withoutCarriageReturns(onDisk);
    const proposed = applyHunks(now.text, parseHunks(file.diff)).text;
    const left = content.add(file.path, "current", onDisk);
    const right = content.add(
        file.path,
        "proposed",
        now.crlf ? proposed.replace(/\n/g, "\r\n") : proposed,
    );
    const unsaved =
        workspace.textDocuments.find((d) => d.uri.fsPath === uri.fsPath)?.isDirty === true;
    await commands.executeCommand(
        "vscode.diff",
        left,
        right,
        `${basename(file.path)} ↔ Genie's proposed edit${unsaved ? " (unsaved edits aren't in it)" : ""}`,
        { preview: true, preserveFocus: true },
    );
}

/**
 * Puts each file back as it was before the turn, as one workspace edit, so
 * Ctrl+Z restores Genie's version. A file is left alone, and reported, when
 * the editor has unsaved edits in it, when its lines are no longer the ones
 * Genie wrote, or when it's a binary change. A file Genie created is removed;
 * one it deleted is created again from its diff. Only a file that had no
 * unsaved edits is saved, so the disk gets Genie's undo and nothing else. When
 * VS Code refuses the edit, nothing is saved and the files that were to change
 * are reported as failed.
 */
export async function undoFiles(files: readonly TurnFile[]): Promise<UndoResult[]> {
    const edit = new WorkspaceEdit();
    const results: UndoResult[] = [];
    const saves: Uri[] = [];
    for (const file of files) {
        const result = await planUndo(file, edit);
        results.push(result.outcome);
        if (result.outcome === "undone" && result.save) {
            saves.push(Uri.file(file.path));
        }
    }
    if (edit.size > 0) {
        if (!(await workspace.applyEdit(edit))) {
            return results.map((result) => (result === "undone" ? "failed" : result));
        }
        for (const uri of saves) {
            await (await workspace.openTextDocument(uri)).save();
        }
    }
    return results;
}

/** Adds the file's undo to `edit`, or says why it isn't done. `save` is set for an edit to a clean document. */
async function planUndo(
    file: TurnFile,
    edit: WorkspaceEdit,
): Promise<{ outcome: UndoResult; save?: boolean }> {
    const uri = Uri.file(file.path);
    const open = workspace.textDocuments.find((d) => d.uri.fsPath === uri.fsPath);
    const exists = await fileExists(uri);
    const doc =
        open ??
        (exists && file.change !== "binary" ? await workspace.openTextDocument(uri) : undefined);
    const now = withoutCarriageReturns(doc?.getText() ?? "");
    const step = undoStep(file, { exists, text: now.text, dirty: open?.isDirty === true });
    if (step.outcome !== "undone") {
        return { outcome: step.outcome };
    }
    const { action } = step;
    const toEditor = (text: string) => (now.crlf ? text.replace(/\n/g, "\r\n") : text);
    if (action.kind === "delete") {
        edit.deleteFile(uri, { ignoreIfNotExists: true });
    } else if (action.kind === "create") {
        edit.createFile(uri, { overwrite: false });
        edit.insert(uri, new Position(0, 0), toEditor(action.text));
    } else if (doc !== undefined) {
        edit.replace(
            uri,
            new Range(new Position(0, 0), doc.positionAt(doc.getText().length)),
            toEditor(action.text),
        );
    }
    // Only a file that had no unsaved edits is saved, and only Genie's undo is in it.
    return {
        outcome: "undone",
        save: action.kind !== "delete" && action.kind !== "create" && !open?.isDirty,
    };
}

async function fileExists(uri: Uri): Promise<boolean> {
    try {
        await workspace.fs.stat(uri);
        return true;
    } catch {
        return false;
    }
}

function basename(file: string): string {
    return file.split(/[\\/]/).pop() ?? file;
}

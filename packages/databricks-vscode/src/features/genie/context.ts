// The editor context the panel sends with a message, and how a conversation shows it again. The panel appends
// one sentence to the prompt; Genie stores the prompt as the user wrote it, so a replay and the History picker
// read it back here, and show the user's own text, with the context as a line of its own.
import type { EditorContext } from "./pageProtocol";

/** Where the sentence starts: the paragraph the panel adds after the user's text. */
const MARKER = "\n\n(Context from the editor:";
const MARKER_START = "\n\n(";

/** The panel's sentence, as the last paragraph of a prompt: the file, and the lines selected in it. */
const SENTENCE =
    /^([\s\S]*)\n\n\(Context from the editor: the user is looking at (.+?)(?:, lines (\d+)-(\d+) selected)?\.\)$/;

/** The prompt Genie gets: the message, then the sentence for the editor's file and selection. */
export function promptWithContext(text: string, context: EditorContext): string {
    const selection = context.hasSelection
        ? `, lines ${context.startLine}-${context.endLine} selected`
        : "";
    return `${text}\n\n(Context from the editor: the user is looking at ${context.file}${selection}.)`;
}

/** The context as the panel shows it, above the message: the file, with its lines when selected. */
export function contextLabel(context: EditorContext): string {
    return `${context.file}${context.hasSelection ? `:${context.startLine}-${context.endLine}` : ""}`;
}

/**
 * A stored prompt, split into the user's text and the context label of its last paragraph, when that paragraph
 * is the panel's sentence. Any other prompt is the user's text as it is.
 */
export function splitContext(prompt: string): { text: string; context?: string } {
    const match = SENTENCE.exec(prompt);
    if (match === null) {
        return { text: prompt };
    }
    const [, text = "", file = "", startLine, endLine] = match;
    return {
        text,
        context: startLine !== undefined ? `${file}:${startLine}-${endLine}` : file,
    };
}

/**
 * A conversation's label in the History picker: its first message's own text, without the editor context, whole
 * or cut short by Genie, collapsed to one line.
 */
export function threadLabel(preview: string): string {
    const text = withoutContext(preview).replace(/\s+/g, " ").trim();
    return text.slice(0, 120) || "Untitled conversation";
}

/** The preview before the editor context: from the sentence's paragraph on, or from a part of it Genie cut off. */
function withoutContext(preview: string): string {
    const at = preview.indexOf(MARKER);
    if (at !== -1) {
        return preview.slice(0, at);
    }
    for (let length = MARKER.length - 1; length >= MARKER_START.length; length--) {
        if (preview.endsWith(MARKER.slice(0, length))) {
            return preview.slice(0, -length);
        }
    }
    return preview;
}

import { describe, expect, it } from "vitest";
import { contextLabel, promptWithContext, splitContext, threadLabel } from "./context";

const FILE = { file: "calc.py", startLine: 1, endLine: 1, hasSelection: false };
const SELECTION = { file: "src/calc.py", startLine: 2, endLine: 4, hasSelection: true };

describe("the editor context in a prompt", () => {
    it("ends the prompt with the sentence, for a file, and for a selection in it", () => {
        expect(promptWithContext("Fix it", FILE)).toBe(
            "Fix it\n\n(Context from the editor: the user is looking at calc.py.)",
        );
        expect(promptWithContext("Fix it", SELECTION)).toBe(
            "Fix it\n\n(Context from the editor: the user is looking at src/calc.py, lines 2-4 selected.)",
        );
    });

    it("labels the context as the panel shows it above the message", () => {
        expect(contextLabel(FILE)).toBe("calc.py");
        expect(contextLabel(SELECTION)).toBe("src/calc.py:2-4");
    });

    it("splits a stored prompt back into the user's text and the context line", () => {
        expect(splitContext(promptWithContext("Fix it", FILE))).toEqual({
            text: "Fix it",
            context: "calc.py",
        });
        expect(splitContext(promptWithContext("Fix it", SELECTION))).toEqual({
            text: "Fix it",
            context: "src/calc.py:2-4",
        });
    });

    it("keeps the user's own text exactly, including a parenthesis of its own", () => {
        const text = "Why (not) fix it?\n\nSee the note.";
        expect(splitContext(promptWithContext(text, FILE))).toEqual({
            text,
            context: "calc.py",
        });
    });

    it("leaves a prompt without the sentence as it is", () => {
        expect(splitContext("Fix it")).toEqual({ text: "Fix it" });
        // The sentence only counts as the last paragraph: one in the middle is the user's.
        const middle = "A\n\n(Context from the editor: the user is looking at a.py.)\n\nB";
        expect(splitContext(middle)).toEqual({ text: middle });
    });
});

describe("the History picker's label", () => {
    it("shows the first message's own text, without the editor context", () => {
        expect(threadLabel(promptWithContext("Explain add()", SELECTION))).toBe("Explain add()");
    });

    it("shows a message without context as it is, on one line", () => {
        expect(threadLabel("List\nthe   files")).toBe("List the files");
    });

    it("drops a context Genie cut short, as well as a complete one", () => {
        expect(threadLabel("Explain add()\n\n(Context from the ed")).toBe("Explain add()");
    });

    it("keeps the label to 120 characters, and names an empty conversation", () => {
        expect(threadLabel("x".repeat(200))).toHaveLength(120);
        expect(threadLabel(promptWithContext("", FILE))).toBe("Untitled conversation");
    });
});

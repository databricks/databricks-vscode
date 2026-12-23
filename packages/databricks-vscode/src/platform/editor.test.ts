import { describe, expect, it } from "vitest";
import { secondarySideBarHoldsViews } from "./editor";

describe("secondarySideBarHoldsViews", () => {
    it.each([
        ["vscode", true],
        ["vscode-insiders", true],
        ["vscode-exploration", true],
        ["code-oss", true],
        ["vscodium", true],
        ["cursor", false],
        ["some-other-editor", false],
        ["", false],
    ])("the %s scheme: %s", (uriScheme, expected) => {
        expect(secondarySideBarHoldsViews(uriScheme)).toBe(expected);
    });
});

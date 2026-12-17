import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

type FileLink = { file: string; line?: number } | undefined;

/**
 * The page's `fileLinkFor`, loaded the way the page loads it: as a plain script, in a context of its own, so
 * there is no DOM and nothing from this test is visible to it.
 */
function loadFileLinkFor(): (code: string, changedFiles: ReadonlySet<string>) => FileLink {
    const source = readFileSync(
        path.join(__dirname, "..", "..", "..", "resources", "webview-ui", "fileLinks.js"),
        "utf8",
    );
    const page: { fileLinkFor?: (code: string, changedFiles: ReadonlySet<string>) => FileLink } =
        {};
    vm.runInNewContext(source, page);
    if (page.fileLinkFor === undefined) {
        throw new Error("fileLinks.js doesn't define fileLinkFor");
    }
    return page.fileLinkFor;
}

const fileLinkFor = loadFileLinkFor();
const NONE: ReadonlySet<string> = new Set();

describe("fileLinkFor", () => {
    it("links a path with a slash and an extension, with the line when the code names one", () => {
        expect(fileLinkFor("src/app.py", NONE)).toEqual({ file: "src/app.py" });
        expect(fileLinkFor("src/app.py:12", NONE)).toEqual({ file: "src/app.py", line: 12 });
    });

    it("links a Windows drive path with a line", () => {
        expect(fileLinkFor("C:\\repo\\app.py:12", NONE)).toEqual({
            file: "C:\\repo\\app.py",
            line: 12,
        });
        expect(fileLinkFor("C:\\repo\\app.py", NONE)).toEqual({ file: "C:\\repo\\app.py" });
    });

    it("clamps a line of 0 to 1", () => {
        expect(fileLinkFor("src/app.py:0", NONE)).toEqual({ file: "src/app.py", line: 1 });
    });

    it("keeps numbers around a slash as code", () => {
        expect(fileLinkFor("1/2.5", NONE)).toBeUndefined();
        expect(fileLinkFor("3/4.0", NONE)).toBeUndefined();
    });

    it("keeps a plain name.ext and a version as code, unless the conversation named it as changed", () => {
        expect(fileLinkFor("df.show", NONE)).toBeUndefined();
        expect(fileLinkFor("spark.sql", NONE)).toBeUndefined();
        expect(fileLinkFor("v2.0", NONE)).toBeUndefined();
        expect(fileLinkFor("calc.py", NONE)).toBeUndefined();
        expect(fileLinkFor("calc.py:12", new Set(["calc.py"]))).toEqual({
            file: "calc.py",
            line: 12,
        });
    });

    it("keeps code that is not a file as code", () => {
        expect(fileLinkFor("add(a, b)", NONE)).toBeUndefined();
        expect(fileLinkFor("docs/", NONE)).toBeUndefined();
        expect(fileLinkFor("a b.py", NONE)).toBeUndefined();
    });
});

/**
 * Which code in Genie's reply is a link to a file, and the file and line it opens. A plain function with no DOM,
 * loaded by the page before genie.js. The extension's tests load it too (features/genie/fileLinks.test.ts).
 *
 * A code span is a link when it is a path (it has a `/` or a `\`, and an extension with a letter in it, such as
 * `src/app.py` or `C:\repo\app.py:12`), or a file the conversation named as changed or edited. A plain `name.ext`
 * (an identifier, `df.show`), a version (`v2.0`) and a number around a slash (`1/2.5`) stay code. A line is at
 * least 1.
 *
 * @param {string} code the text of the code span
 * @param {{ has(name: string): boolean }} changedFiles the files the conversation named as changed or edited
 * @returns {{ file: string, line?: number } | undefined} what to open, or undefined when the code stays code
 */
function fileLinkFor(code, changedFiles) {
    const match = /^((?:[A-Za-z]:)?[^\s`:]+?)(?::(\d+))?$/.exec(code);
    if (match === null) {
        return undefined;
    }
    const name = match[1];
    const pathLike = /[\\/]/.test(name) && /\.[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*$/.test(name);
    if (!pathLike && !changedFiles.has(name)) {
        return undefined;
    }
    return {
        file: name,
        ...(match[2] === undefined ? {} : { line: Math.max(1, Number(match[2])) }),
    };
}

// genie.js calls it: the page's scripts share one global scope, and this one is set on it.
globalThis.fileLinkFor = fileLinkFor;

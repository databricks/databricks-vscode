import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DRAFT_MARKER, hasDraftNotes, mergedTitles, releaseVersion } from "./releaseVersion.mjs";

const EXTENSION = "packages/databricks-vscode/package.json";
const TYPES = "packages/databricks-vscode-types/package.json";
const CHANGELOG = "packages/databricks-vscode/CHANGELOG.md";
const NOTES = "# Unreleased\n\n## packages/databricks-vscode\n\n- A change.\n";

/** A repo with the two manifests, formatted as the real ones are, and a CHANGELOG. */
function repo({ version = "0.0.0", changelog = NOTES } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-version-"));
    const files = {
        [EXTENSION]: {
            name: "databricks",
            version,
            engines: { vscode: "^1.128.0" },
            cli: { version: "1.22.1" },
        },
        [TYPES]: { name: "@databricks/databricks-vscode-types", version: "2.0.0" },
    };
    for (const [file, manifest] of Object.entries(files)) {
        fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), `${JSON.stringify(manifest, null, 4)}\n`);
    }
    fs.writeFileSync(path.join(dir, CHANGELOG), changelog);
    return dir;
}

const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");
const snapshot = (dir) => [EXTENSION, TYPES, CHANGELOG].map((f) => read(dir, f));

await test("releaseVersion", async (t) => {
    await t.test("sets both packages' version, and nothing else in their manifests", () => {
        const dir = repo();
        releaseVersion("3.1.0", dir);
        assert.equal(
            read(dir, EXTENSION),
            `${JSON.stringify(
                {
                    name: "databricks",
                    version: "3.1.0",
                    engines: { vscode: "^1.128.0" },
                    cli: { version: "1.22.1" },
                },
                null,
                4,
            )}\n`,
        );
        assert.equal(JSON.parse(read(dir, TYPES)).version, "3.1.0");
    });

    await t.test(
        "renames the Unreleased section to the release's, and keeps earlier releases",
        () => {
            const earlier =
                "# Release: v3.1.0\n\n## packages/databricks-vscode\n\n- An older change.\n";
            const dir = repo({ version: "3.1.0", changelog: `${NOTES}\n${earlier}` });
            releaseVersion("3.1.1", dir);
            assert.equal(
                read(dir, CHANGELOG),
                `# Release: v3.1.1\n\n## packages/databricks-vscode\n\n- A change.\n\n${earlier}`,
            );
        },
    );

    await t.test("compares versions as numbers", () => {
        const dir = repo({ version: "3.9.0" });
        releaseVersion("3.10.0", dir);
        assert.equal(JSON.parse(read(dir, EXTENSION)).version, "3.10.0");
    });

    const refusals = [
        {
            what: "a version with a suffix",
            version: "3.1.0-rc1",
            message: /isn't a release version/,
        },
        { what: "a version without a patch", version: "3.1", message: /isn't a release version/ },
        { what: "a version with a v", version: "v3.1.0", message: /isn't a release version/ },
        { what: "no version", version: undefined, message: /isn't a release version/ },
        { what: "the current version", current: "3.1.0", version: "3.1.0", message: /isn't above/ },
        { what: "a lower version", current: "3.1.0", version: "3.0.9", message: /isn't above/ },
        {
            what: "a current version that isn't x.y.z",
            current: "3.0.0-bb1",
            version: "3.1.0",
            message: /has the version 3\.0\.0-bb1/,
        },
        ...[
            ["with trailing spaces", "# Unreleased  \n\n- A change.\n"],
            ["with Windows line endings", "# Unreleased\r\n\r\n- A change.\r\n"],
            ["after a blank line", "\n# Unreleased\n\n- A change.\n"],
            ["below other text", "Notes:\n\n# Unreleased\n\n- A change.\n"],
        ].map(([how, changelog]) => ({
            what: `an Unreleased heading ${how}`,
            version: "3.1.0",
            changelog,
            message: /isn't exactly its first line/,
        })),
    ];
    for (const { what, current, version, changelog, message } of refusals) {
        await t.test(`refuses ${what}, and writes nothing`, () => {
            const dir = repo({ version: current, changelog });
            const before = snapshot(dir);
            assert.throws(() => releaseVersion(version, dir, ["A change (#1)"]), message);
            assert.deepEqual(snapshot(dir), before);
        });
    }

    const earlier = "# Release: v3.1.0\n\n## packages/databricks-vscode\n\n- An older change.\n";
    const titles = [
        "[3.0] Add a Send feedback command (#2382)",
        "Release: v3.1.0 (#2330)",
        "Merge branch 'main' into release/3.x",
        "[3.0] Treat a bundle target with no mode as development  (#2378)",
    ];
    const drafted =
        "# Release: v3.2.0\n\n## packages/databricks-vscode\n\n" +
        `${DRAFT_MARKER}\n\n` +
        "- Add a Send feedback command (#2382)\n" +
        "- Treat a bundle target with no mode as development (#2378)\n" +
        `\n${earlier}`;
    for (const { what, changelog } of [
        { what: "no Unreleased section", changelog: earlier },
        { what: "an empty Unreleased section", changelog: `# Unreleased\n\n${earlier}` },
    ]) {
        await t.test(
            `with ${what}, drafts the notes from the titles, and keeps earlier releases`,
            () => {
                const dir = repo({ version: "3.1.0", changelog });
                releaseVersion("3.2.0", dir, titles);
                assert.equal(read(dir, CHANGELOG), drafted);
                assert.equal(JSON.parse(read(dir, EXTENSION)).version, "3.2.0");
                assert.equal(JSON.parse(read(dir, TYPES)).version, "3.2.0");
            },
        );
    }

    await t.test("with no titles either, drafts just the marker", () => {
        const dir = repo({ version: "3.1.0", changelog: earlier });
        releaseVersion("3.2.0", dir, []);
        assert.equal(
            read(dir, CHANGELOG),
            `# Release: v3.2.0\n\n## packages/databricks-vscode\n\n${DRAFT_MARKER}\n\n${earlier}`,
        );
    });

    await t.test("with Unreleased notes, ignores the titles", () => {
        const dir = repo({ version: "3.1.0", changelog: `${NOTES}\n${earlier}` });
        releaseVersion("3.1.1", dir, titles);
        assert.equal(
            read(dir, CHANGELOG),
            `# Release: v3.1.1\n\n## packages/databricks-vscode\n\n- A change.\n\n${earlier}`,
        );
    });
});

await test("hasDraftNotes", async (t) => {
    const earlier = "# Release: v3.1.0\n\n- An older change.\n";
    await t.test("is true for the draft releaseVersion writes", () => {
        const dir = repo({ version: "3.1.0", changelog: earlier });
        releaseVersion("3.2.0", dir, ["A change (#1)"]);
        assert.equal(hasDraftNotes(read(dir, CHANGELOG)), true);
    });
    await t.test("is false once the notes are rewritten", () => {
        assert.equal(hasDraftNotes(`# Release: v3.2.0\n\n- A change.\n\n${earlier}`), false);
    });
    await t.test("is false for Unreleased notes", () => {
        assert.equal(hasDraftNotes(`${NOTES}\n${earlier}`), false);
    });
    await t.test("is true for a draft whose marker line was only partly reworded", () => {
        const reworded = DRAFT_MARKER.replace("rewrite it before merging", "rewrite it");
        assert.notEqual(reworded, DRAFT_MARKER);
        assert.equal(hasDraftNotes(`# Release: v3.2.0\n\n${reworded}\n\n- A title (#1)\n`), true);
    });
    await t.test("only looks at the latest notes", () => {
        assert.equal(hasDraftNotes(`${NOTES}\n# Release: v3.1.0\n\n${DRAFT_MARKER}\n`), false);
    });
});

await test("mergedTitles", async (t) => {
    // A repo of its own, without the user's or the system's git config (signing, hooks). An empty file: with
    // os.devNull (`\\.\nul` there), `git init` failed on Windows.
    const emptyConfig = path.join(
        fs.mkdtempSync(path.join(os.tmpdir(), "release-version-git-")),
        "gitconfig",
    );
    fs.writeFileSync(emptyConfig, "");
    const env = {
        ...process.env,
        GIT_CONFIG_GLOBAL: emptyConfig,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@example.com",
    };
    // stderr is kept, so a failure shows git's reason.
    const git = (dir, ...args) =>
        execFileSync("git", args, { cwd: dir, env, stdio: ["ignore", "ignore", "pipe"] });
    function history({ version = "3.1.0", tag = "release-v3.1.0" } = {}) {
        const dir = repo({ version });
        git(dir, "init", "-q", "-b", "main");
        git(dir, "add", "-A");
        git(dir, "commit", "-q", "-m", "Before the release");
        git(dir, "commit", "-q", "--allow-empty", "-m", "Release: v3.1.0 (#10)");
        if (tag) git(dir, "tag", tag);
        for (const title of ["[3.0] First (#11)", "Second (#12)"]) {
            git(dir, "commit", "-q", "--allow-empty", "-m", title);
        }
        return dir;
    }

    await t.test("lists the commits since the current version's tag, oldest first", () => {
        assert.deepEqual(mergedTitles(history()), {
            tag: "release-v3.1.0",
            titles: ["[3.0] First (#11)", "Second (#12)"],
        });
    });
    await t.test("has no titles when the current version's tag is missing", () => {
        assert.deepEqual(mergedTitles(history({ tag: "release-v3.0.0" })), {
            tag: "release-v3.1.0",
            titles: undefined,
        });
    });
    await t.test("has an empty list right after the release", () => {
        const dir = history();
        git(dir, "tag", "-f", "release-v3.1.0", "HEAD");
        assert.deepEqual(mergedTitles(dir).titles, []);
    });
});

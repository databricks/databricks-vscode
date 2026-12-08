// `yarn release:version <x.y.z>`: the version bump of a release pull request.
// It sets the version of the extension and of its types package, as 2.x's
// release pull requests do, and renames the extension CHANGELOG's
// `# Unreleased` section to `# Release: v<x.y.z>`, the heading the release
// notes are read from. The next change with notes starts a new
// `# Unreleased` above it. With no `# Unreleased` notes, it writes a draft
// from the titles of the pull requests merged since the last release, to be
// rewritten on the release pull request: `yarn check` and the draft release
// workflow refuse notes that are still the draft. It checks everything before
// it writes anything.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The packages that carry the release's version; the first one's version is the current release. */
const VERSIONED = ["packages/databricks-vscode", "packages/databricks-vscode-types"];
export const CHANGELOG = "packages/databricks-vscode/CHANGELOG.md";
const UNRELEASED = "# Unreleased\n";

/** The line that marks notes as the draft, until someone rewrites them. */
export const DRAFT_MARKER =
    "Draft from the titles of the pull requests merged since the last release: rewrite it before merging.";

/** Major, minor and patch, or undefined for anything else: the Marketplace takes no suffixes. */
function parse(version) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "");
    return match ? match.slice(1).map(Number) : undefined;
}

function isAbove(a, b) {
    const i = a.findIndex((part, j) => part !== b[j]);
    return i >= 0 && a[i] > b[i];
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** The CHANGELOG's first section, up to the next top-level heading. */
function topSection(changelog) {
    return changelog.split(/^(?=# )/m).find((part) => part.startsWith("# ")) ?? "";
}

/** Whether the CHANGELOG's latest notes are still the draft that `releaseVersion` writes. */
export function hasDraftNotes(changelog) {
    return topSection(changelog).includes(DRAFT_MARKER);
}

/** The draft's list: release pull requests left out, and no `[3.0]` prefix. */
function draftItems(titles) {
    return titles
        .map((title) =>
            title
                .replace(/^\[3\.\w+\]\s*/, "")
                .replace(/\s+/g, " ")
                .trim(),
        )
        .filter((title) => title !== "" && !title.startsWith("Release: v"))
        .map((title) => `- ${title}\n`)
        .join("");
}

/**
 * Sets the release's version, and makes the CHANGELOG's `# Unreleased` notes the release's. Without them, the
 * release's notes are a draft listing `titles`, the pull requests merged since the last release.
 */
export function releaseVersion(version, dir = repoDir, titles = []) {
    const next = parse(version);
    if (next === undefined) {
        throw new Error(`${version} isn't a release version: use x.y.z, with no suffix`);
    }
    const manifests = VERSIONED.map((p) => path.join(dir, p, "package.json"));
    const current = readJson(manifests[0]).version;
    const currentParts = parse(current);
    if (currentParts === undefined) {
        throw new Error(`${VERSIONED[0]} has the version ${current}, which isn't x.y.z`);
    }
    if (!isAbove(next, currentParts)) {
        throw new Error(`${version} isn't above the current version, ${current}`);
    }
    const changelogFile = path.join(dir, CHANGELOG);
    const changelog = fs.readFileSync(changelogFile, "utf8");
    const heading = `# Release: v${version}\n`;
    let released;
    if (changelog.startsWith(UNRELEASED)) {
        const rest = changelog.slice(UNRELEASED.length);
        // The section runs to the next top-level heading, an earlier release's.
        const notes = rest.split(/^# /m)[0];
        released =
            notes.trim() !== ""
                ? `${heading}${rest}`
                : draft(heading, titles, rest.slice(notes.length));
    } else {
        released = draft(heading, titles, changelog);
    }

    for (const file of manifests) {
        const manifest = readJson(file);
        manifest.version = version;
        fs.writeFileSync(file, `${JSON.stringify(manifest, null, 4)}\n`);
    }
    fs.writeFileSync(changelogFile, released);
}

function draft(heading, titles, earlier) {
    const items = draftItems(titles);
    const notes = `${heading}\n## packages/databricks-vscode\n\n${DRAFT_MARKER}\n${items ? `\n${items}` : ""}`;
    return earlier.trim() === "" ? notes : `${notes}\n${earlier}`;
}

/** The titles of the commits on `main` since the current release's tag, oldest first; none without the tag. */
function mergedTitles(dir) {
    const current = readJson(path.join(dir, VERSIONED[0], "package.json")).version;
    try {
        return execFileSync(
            "git",
            ["log", "--first-parent", "--reverse", "--format=%s", `release-v${current}..HEAD`],
            { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
        )
            .split("\n")
            .filter((line) => line !== "");
    } catch {
        return [];
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const [version] = process.argv.slice(2);
    try {
        releaseVersion(version, repoDir, mergedTitles(repoDir));
        const notes = hasDraftNotes(fs.readFileSync(path.join(repoDir, CHANGELOG), "utf8"))
            ? "wrote a draft of the release's notes: rewrite it before merging"
            : `released ${CHANGELOG}'s notes`;
        console.log(`Set ${VERSIONED.join(" and ")} to ${version}, and ${notes}.`);
    } catch (error) {
        console.error(error.message);
        process.exit(1);
    }
}

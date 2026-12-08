import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHANGELOG, DRAFT_MARKER, hasDraftNotes } from "./releaseVersion.mjs";

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// A release pull request with no `# Unreleased` notes gets a draft (`yarn release:version`). This fails its
// `yarn check` until someone rewrites the draft.
await test("the CHANGELOG's latest notes aren't the release workflow's draft", () => {
    const changelog = fs.readFileSync(path.join(repoDir, CHANGELOG), "utf8");
    assert.equal(
        hasDraftNotes(changelog),
        false,
        `${CHANGELOG} still has the draft notes ("${DRAFT_MARKER}"): rewrite them, and remove that line.`,
    );
});

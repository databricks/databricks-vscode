import { describe, expect, it } from "vitest";
import { GENIE_MODES, modeInfo, modeOf } from "./modes";

describe("Genie's permission modes", () => {
    it("keeps Genie's four modes, in the order of its own menu", () => {
        expect(GENIE_MODES.map((m) => m.label)).toEqual([
            "Read Only",
            "Default",
            "Approve for me",
            "Full Access",
        ]);
    });

    it("gives each mode a one-line summary for the picker, and keeps the full description", () => {
        expect(GENIE_MODES.map((m) => m.summary)).toEqual([
            "Asks before any edit",
            "Edits here; asks for the rest",
            "Genie's reviewer answers for you",
            "Edits anywhere, never asks",
        ]);
        for (const mode of GENIE_MODES) {
            expect(mode.summary).not.toContain("\n");
            expect(mode.description.length).toBeGreaterThan(mode.summary.length);
        }
    });

    it("reads each mode back from the settings it starts a thread with", () => {
        for (const mode of GENIE_MODES) {
            expect(modeOf(mode.start)).toBe(mode.id);
        }
    });

    it("reads the sandbox as a name or as a policy object with a type", () => {
        expect(
            modeOf({
                sandbox: { type: "workspaceWrite", networkAccess: false },
                approvalPolicy: "on-request",
                approvalsReviewer: "auto_review",
            }),
        ).toBe("approveForMe");
        expect(
            modeOf({
                sandbox: { type: "readOnly" },
                approvalPolicy: "on-request",
                approvalsReviewer: "user",
            }),
        ).toBe("readOnly");
    });

    it("says nothing when the settings are none of the four", () => {
        expect(
            modeOf({
                sandbox: "workspace-write",
                approvalPolicy: "untrusted",
                approvalsReviewer: "user",
            }),
        ).toBeUndefined();
    });

    it("sends a policy object for a running thread's update", () => {
        expect(modeInfo("fullAccess").update).toEqual({
            sandboxPolicy: { type: "dangerFullAccess" },
            approvalPolicy: "never",
            approvalsReviewer: "user",
        });
    });
});

import { describe, expect, it } from "vitest";
import { parseApprovalRequest, parseItem, parseNotification } from "./protocol";

describe("parseNotification", () => {
    it("reads the items of a turn, with their turn", () => {
        const event = parseNotification("item/started", {
            turnId: "t1",
            item: { type: "commandExecution", id: "c1", command: "ls" },
        });
        expect(event).toMatchObject({
            kind: "itemStarted",
            turnId: "t1",
            item: { type: "commandExecution", id: "c1" },
        });
    });

    it("reads the streamed text, the command output, the diff and the end of a turn", () => {
        expect(parseNotification("item/agentMessage/delta", { itemId: "m", delta: "Hi" })).toEqual({
            kind: "agentDelta",
            itemId: "m",
            delta: "Hi",
        });
        expect(
            parseNotification("item/commandExecution/outputDelta", { itemId: "c", delta: "1\n" }),
        ).toEqual({
            kind: "commandOutput",
            itemId: "c",
            delta: "1\n",
        });
        expect(parseNotification("turn/diff/updated", { turnId: "t", diff: "d" })).toEqual({
            kind: "turnDiff",
            turnId: "t",
            diff: "d",
        });
        expect(
            parseNotification("turn/completed", {
                turn: { id: "t", status: "failed", durationMs: 5, error: { message: "boom" } },
            }),
        ).toEqual({
            kind: "turnCompleted",
            turnId: "t",
            status: "failed",
            durationMs: 5,
            error: "boom",
        });
    });

    it("reads the reviewer's note on an approval", () => {
        expect(
            parseNotification("item/autoApprovalReview/completed", {
                reviewId: "r",
                targetItemId: "i",
                review: {
                    status: "approved",
                    riskLevel: "low",
                    userAuthorization: "high",
                    rationale: "in project",
                },
            }),
        ).toEqual({
            kind: "autoReview",
            reviewId: "r",
            targetItemId: "i",
            status: "approved",
            risk: "low",
            authorization: "high",
            rationale: "in project",
        });
    });

    it("leaves out what it doesn't use, and any method it doesn't know", () => {
        expect(parseNotification("thread/tokenUsage/updated", { threadId: "t" })).toBeUndefined();
        expect(
            parseNotification("item/started", { turnId: "t", item: { id: "no type" } }),
        ).toBeUndefined();
        expect(parseNotification("turn/diff/updated", { turnId: "t" })).toBeUndefined();
    });
});

describe("parseItem", () => {
    it("needs a type and an id, and keeps the rest", () => {
        expect(parseItem({ type: "fileChange", id: "f", changes: [] })?.raw).toMatchObject({
            changes: [],
        });
        expect(parseItem({ id: "f" })).toBeUndefined();
    });
});

describe("parseApprovalRequest", () => {
    it("reads a file and a command approval", () => {
        expect(
            parseApprovalRequest("item/fileChange/requestApproval", {
                threadId: "t",
                turnId: "u",
                itemId: "i",
                reason: "write",
            }),
        ).toEqual({ kind: "file", threadId: "t", turnId: "u", itemId: "i", reason: "write" });
        expect(
            parseApprovalRequest("item/commandExecution/requestApproval", {
                threadId: "t",
                turnId: "u",
                itemId: "i",
                command: "rm x",
            }),
        ).toMatchObject({ kind: "command", command: "rm x" });
    });

    it("ignores other requests, and ones without their ids", () => {
        expect(
            parseApprovalRequest("item/tool/requestUserInput", {
                threadId: "t",
                turnId: "u",
                itemId: "i",
            }),
        ).toBeUndefined();
        expect(
            parseApprovalRequest("item/fileChange/requestApproval", { threadId: "t" }),
        ).toBeUndefined();
    });

    it("reads the kind of a command approval and the host of a network one", () => {
        expect(
            parseApprovalRequest("item/commandExecution/requestApproval", {
                threadId: "t",
                turnId: "u",
                itemId: "i",
                kind: "humanCommand",
                command: "deploy",
            }),
        ).toMatchObject({ commandKind: "humanCommand" });
        expect(
            parseApprovalRequest("item/commandExecution/requestApproval", {
                threadId: "t",
                turnId: "u",
                itemId: "i",
                networkApprovalContext: { host: "example.com" },
            }),
        ).toMatchObject({ networkHost: "example.com" });
        expect(
            parseApprovalRequest("item/fileChange/requestApproval", {
                threadId: "t",
                turnId: "u",
                itemId: "i",
                kind: "x",
            }),
        ).not.toHaveProperty("commandKind");
    });
});

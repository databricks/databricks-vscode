import { describe, expect, it } from "vitest";
import { FakeProcessRunner, fakeCli } from "../../../test-support/fakeCli";
import { fakeLog } from "../../../test-support/fakes";
import { Cli, CliError } from "../Cli";
import { feedbackArgs, sendFeedback } from "./feedback";

const ctx = { env: {} };

/** CLI 1.28.0's `feedback --output json` once the workspace accepted it. */
const SENT = '{\n  "received": true,\n  "feedback_id": "b91cf3e5-7983-4e7e-8803-e9862c8ee7ca"\n}\n';

describe("feedbackArgs", () => {
    it("ends the flags before the message, so a leading dash isn't a flag", () => {
        expect(feedbackArgs({ message: "-v is ignored", canBeContacted: false })).toEqual([
            "feedback",
            "--output",
            "json",
            "--",
            "-v is ignored",
        ]);
    });

    it("passes --can-be-contacted only when the user agreed", () => {
        expect(feedbackArgs({ message: "hi", canBeContacted: true })).toContain(
            "--can-be-contacted",
        );
        expect(feedbackArgs({ message: "hi", canBeContacted: false })).not.toContain(
            "--can-be-contacted",
        );
    });
});

describe("sendFeedback", () => {
    it("returns the reference the CLI prints", async () => {
        const { cli, runner } = fakeCli();
        runner.on(["feedback"], { stdout: SENT });
        await expect(
            sendFeedback(cli, { message: "hi", canBeContacted: false }, ctx),
        ).resolves.toBe("b91cf3e5-7983-4e7e-8803-e9862c8ee7ca");
        expect(runner.argv).toEqual([["feedback", "--output", "json", "--", "hi"]]);
    });

    it("throws the CLI's error when the workspace didn't take it", async () => {
        const { cli, runner } = fakeCli();
        runner.on(["feedback"], {
            exitCode: 1,
            stderr: "Error: feedback c656c67c was not sent: only 0 of 1 logs were accepted\n",
        });
        const sent = sendFeedback(cli, { message: "hi", canBeContacted: false }, ctx);
        await expect(sent).rejects.toBeInstanceOf(CliError);
        await expect(sent).rejects.toThrow("only 0 of 1 logs were accepted");
    });

    it("throws on output it can't read", async () => {
        const { cli, runner } = fakeCli();
        runner.on(["feedback"], { stdout: "Thank you!" });
        await expect(
            sendFeedback(cli, { message: "hi", canBeContacted: false }, ctx),
        ).rejects.toThrow("Can't parse the output of databricks feedback");
    });
});

describe("sendFeedback's log line", () => {
    it("sends the message but logs only its length", async () => {
        const log = fakeLog();
        const runner = new FakeProcessRunner().on(["feedback"], { stdout: SENT });
        const cli = new Cli(runner, () => "/ext/bin/databricks", log);
        await sendFeedback(cli, { message: "my private text 😀", canBeContacted: true }, ctx);
        expect(runner.argv[0]!.at(-1)).toBe("my private text 😀");
        expect(log.entries.map((e) => e.message)).toContain(
            "Running databricks feedback --output json --can-be-contacted -- <message, 17 characters>",
        );
        expect(JSON.stringify(log.entries)).not.toContain("private text");
    });
});

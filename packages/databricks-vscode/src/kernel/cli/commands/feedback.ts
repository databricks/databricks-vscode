import { z } from "zod";
import type { Cli, CliCallContext } from "../Cli";

/**
 * The longest message the CLI sends (1.28.0): it refuses a longer one with
 * "feedback message must contain 1 to 10000 characters". It counts Unicode
 * code points, as `feedbackLength` does, not UTF-16 units.
 */
export const FEEDBACK_MAX_LENGTH = 10_000;

/** A message's length as the CLI counts it. */
export function feedbackLength(message: string): number {
    return Array.from(message).length;
}

export interface FeedbackOptions {
    /** What the user typed. */
    readonly message: string;
    /** The user agreed to be contacted about it. */
    readonly canBeContacted: boolean;
}

/**
 * The `databricks feedback` arguments. `--` ends the flags, so a message
 * that starts with a dash is sent as it is rather than read as a flag. The
 * CLI tells the extension's feedback from its own by the user agent, which
 * carries `DATABRICKS_CLI_UPSTREAM` from `childEnv`.
 */
export function feedbackArgs(options: FeedbackOptions): string[] {
    const args = ["feedback", "--output", "json"];
    if (options.canBeContacted) {
        args.push("--can-be-contacted");
    }
    args.push("--", options.message);
    return args;
}

const feedbackOutput = z.object({
    received: z.literal(true),
    feedback_id: z.string().min(1),
});

/**
 * `databricks feedback` (CLI 1.27.0 and later): sends the message to the
 * signed-in workspace. Resolves with the reference the CLI prints; throws
 * `CliError` when the workspace didn't take it. The message stays out of the
 * log, which shows its length instead. The CLI takes it only as an argument:
 * given `-`, it sends a "-" rather than reading stdin (1.28.0).
 */
export async function sendFeedback(
    cli: Cli,
    options: FeedbackOptions,
    ctx: CliCallContext,
): Promise<string> {
    const args = feedbackArgs(options);
    const logArgs = [
        ...args.slice(0, -1),
        `<message, ${feedbackLength(options.message)} characters>`,
    ];
    const { stdout } = await cli.exec(args, ctx, { logArgs });
    let raw: unknown;
    try {
        raw = JSON.parse(stdout);
    } catch {
        throw new Error("Can't parse the output of databricks feedback");
    }
    return feedbackOutput.parse(raw).feedback_id;
}

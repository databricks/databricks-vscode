import { commands, ProgressLocation, window } from "vscode";
import { CliError, FEEDBACK_MAX_LENGTH, feedbackLength, sendFeedback } from "../../kernel/cli";
import type { Connection } from "../../kernel/connection/ConnectionService";
import type { Feature, FeatureContext } from "../../kernel/feature";
import { CancelledError, UserFacingError } from "../../platform/errors";
import { afterChoice, claimPrompt, FEEDBACK_PROMPT, promptDue, type PromptChoice } from "./prompt";

export const SEND_FEEDBACK = "databricks.feedback.send";

export const PROMPT_MESSAGE =
    "How is the Databricks extension working for you? Tell us what works, what doesn't, and what you'd like to see.";
const PROMPT_ACTIONS: Record<string, PromptChoice> = {
    "Send feedback": "send",
    "Not now": "notNow",
    "Don't ask again": "never",
};

/**
 * "Send feedback" (`databricks feedback`): the message, whether Databricks may
 * contact the user about it, and the CLI's reference. It needs a connection:
 * the feedback goes to the signed-in workspace, as its user. A notification
 * asks for feedback once, a few days after the first sign-in (`prompt.ts`).
 */
export const feedback: Feature = {
    id: "feedback",
    session: {
        // The CLI on the compute sends it as the session's user, to its workspace.
        [SEND_FEEDBACK]: "same",
    },

    register(ctx) {
        ctx.commands.register(SEND_FEEDBACK, (connection) => askAndSend(ctx, connection), {
            scope: "connection",
        });
    },

    start(ctx) {
        // Session windows ask too, with no check of the host: the prompt's state is a
        // global Memento, which lives on the laptop and is shared with its session
        // windows (REVIEW.md, "Hosts"), so a user who answered in one window isn't
        // asked again in another. Onboarding's `start` says the same of its first-run
        // state, and skips session windows because its walkthrough sets up a local
        // window and its state holds the version that last ran, which a session on
        // another version would overwrite. This state holds only when the user was
        // asked, so sharing it is what keeps the prompt to once.
        let asked = false;
        ctx.whileConnected(() => {
            if (asked) {
                return;
            }
            const due = promptDue(ctx.kernel.state.get(FEEDBACK_PROMPT), Date.now());
            void ctx.kernel.state.set(FEEDBACK_PROMPT, due.state);
            if (due.show) {
                asked = true;
                whenFocused(ctx, () => promptForFeedback(ctx));
            }
        });
    },
};

async function askAndSend(ctx: FeatureContext, connection: Connection): Promise<void> {
    const message = await window.showInputBox({
        title: "Send feedback to Databricks",
        prompt: "What did you try, what happened, and what did you expect? Don't include credentials, customer data or personal information.",
        placeHolder: "Your feedback about the Databricks extension",
        ignoreFocusOut: true,
        validateInput: (value) => {
            const length = feedbackLength(value.trim());
            if (length === 0) {
                return "Type your feedback, or press Escape to cancel.";
            }
            if (length > FEEDBACK_MAX_LENGTH) {
                return `Feedback can be at most ${FEEDBACK_MAX_LENGTH.toLocaleString("en-US")} characters; this is ${length.toLocaleString("en-US")}.`;
            }
            return undefined;
        },
    });
    if (message === undefined) {
        throw new CancelledError();
    }
    const contact = await window.showQuickPick(
        [
            { label: "No", description: "Send it without asking to be contacted", value: false },
            {
                label: "Yes",
                description: `Databricks may contact you as ${connection.userName}`,
                value: true,
            },
        ],
        { title: "May Databricks contact you about this feedback?", ignoreFocusOut: true },
    );
    if (contact === undefined) {
        throw new CancelledError();
    }
    let reference: string;
    try {
        // Cancellable: against an unreachable workspace the CLI retries for minutes.
        // Cancelling kills it, and `Cli.exec` throws `CancelledError`, which isn't shown.
        reference = await window.withProgress(
            {
                location: ProgressLocation.Notification,
                title: "Sending feedback",
                cancellable: true,
            },
            (_progress, token) => {
                const abort = new AbortController();
                token.onCancellationRequested(() => abort.abort());
                return sendFeedback(
                    ctx.kernel.cli,
                    { message: message.trim(), canBeContacted: contact.value },
                    { env: ctx.kernel.childEnv({ connection, cli: true }), signal: abort.signal },
                );
            },
        );
    } catch (e) {
        if (e instanceof CliError) {
            throw new UserFacingError(
                "FEEDBACK_NOT_SENT",
                `Your feedback wasn't sent: ${e.message}`,
                { cause: e, actions: [{ title: "Show Logs", run: () => ctx.kernel.showLog() }] },
            );
        }
        throw e;
    }
    void window.showInformationMessage(
        `Thank you! Your feedback was sent. Reference: ${reference}`,
    );
}

async function promptForFeedback(ctx: FeatureContext): Promise<void> {
    // Read the state again: it was due when this window connected, but the window
    // may have waited for focus while another window asked, or the user answered there.
    const claimed = claimPrompt(ctx.kernel.state.get(FEEDBACK_PROMPT), Date.now());
    if (claimed === undefined) {
        return;
    }
    await ctx.kernel.state.set(FEEDBACK_PROMPT, claimed);
    const action = await window.showInformationMessage(
        PROMPT_MESSAGE,
        ...Object.keys(PROMPT_ACTIONS),
    );
    const choice = action === undefined ? undefined : PROMPT_ACTIONS[action];
    // Read once more: another window may have stored an answer while this one was open.
    const state = ctx.kernel.state.get(FEEDBACK_PROMPT) ?? claimed;
    await ctx.kernel.state.set(FEEDBACK_PROMPT, afterChoice(state, choice, Date.now()));
    if (choice === "send") {
        await commands.executeCommand(SEND_FEEDBACK);
    }
}

/** A notification in an unfocused window would go unnoticed; wait for focus. */
function whenFocused(ctx: FeatureContext, show: () => Promise<void>) {
    const run = () => show().catch((e: unknown) => ctx.log.error("Feedback prompt failed", e));
    if (window.state.focused) {
        void run();
        return;
    }
    const listener = window.onDidChangeWindowState((e) => {
        if (!e.focused) {
            return;
        }
        listener.dispose();
        void run();
    });
    ctx.subscriptions.push(listener);
}

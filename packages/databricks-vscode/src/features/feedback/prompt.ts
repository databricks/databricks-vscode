import { stateKey } from "../../platform/state";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long after the first sign-in the prompt first shows. */
export const FIRST_PROMPT_AFTER_MS = 3 * DAY_MS;
/** How long after "Not now" it shows once more. */
export const SNOOZE_MS = 7 * DAY_MS;

/**
 * The feedback prompt's progress, global so a user with many windows is
 * asked once:
 * - `firstSignedInAt`: when a window of this version line was first signed in;
 * - `snoozedAt`: when "Not now" was chosen, the one time it can be;
 * - `askedAt`: when a window last showed the prompt, so another window that
 *   was due at the same time doesn't show it too. A window closed without an
 *   answer leaves it set; the prompt is due again a snooze later;
 * - `done`: it was answered, or "Not now" was chosen a second time.
 */
export interface FeedbackPromptState {
    readonly firstSignedInAt?: number;
    readonly snoozedAt?: number;
    readonly askedAt?: number;
    readonly done?: boolean;
}

export const FEEDBACK_PROMPT = stateKey<FeedbackPromptState | undefined>(
    "databricks.feedback.prompt",
    "global",
    undefined,
);

export type PromptChoice = "send" | "notNow" | "never";

/** Whether to show the prompt now; `state` is what to store either way. */
export function promptDue(
    state: FeedbackPromptState | undefined,
    now: number,
): { show: boolean; state: FeedbackPromptState } {
    if (state?.firstSignedInAt === undefined) {
        return { show: false, state: { ...state, firstSignedInAt: now } };
    }
    if (state.done === true) {
        return { show: false, state };
    }
    if (state.askedAt !== undefined && now - state.askedAt < SNOOZE_MS) {
        return { show: false, state };
    }
    const since = state.snoozedAt ?? state.firstSignedInAt;
    const wait = state.snoozedAt === undefined ? FIRST_PROMPT_AFTER_MS : SNOOZE_MS;
    return { show: now - since >= wait, state };
}

/**
 * The state to store just before showing the prompt, or undefined when it
 * isn't due any more: since this window decided to ask, another window may
 * have asked, or the user answered there.
 */
export function claimPrompt(
    state: FeedbackPromptState | undefined,
    now: number,
): FeedbackPromptState | undefined {
    const due = promptDue(state, now);
    return due.show ? { ...due.state, askedAt: now } : undefined;
}

/** The state after the user's answer; dismissing the notification counts as "Not now". */
export function afterChoice(
    state: FeedbackPromptState,
    choice: PromptChoice | undefined,
    now: number,
): FeedbackPromptState {
    const answered = { ...state, askedAt: undefined };
    if (choice === "send" || choice === "never" || state.snoozedAt !== undefined) {
        return { ...answered, done: true };
    }
    return { ...answered, snoozedAt: now };
}

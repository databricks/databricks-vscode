import { describe, expect, it } from "vitest";
import { afterChoice, claimPrompt, FIRST_PROMPT_AFTER_MS, promptDue, SNOOZE_MS } from "./prompt";

const T0 = 1_800_000_000_000;

describe("promptDue", () => {
    it("records the first sign-in, without asking", () => {
        expect(promptDue(undefined, T0)).toEqual({ show: false, state: { firstSignedInAt: T0 } });
    });

    it("asks once three days have passed since the first sign-in", () => {
        const state = { firstSignedInAt: T0 };
        expect(promptDue(state, T0 + FIRST_PROMPT_AFTER_MS - 1).show).toBe(false);
        expect(promptDue(state, T0 + FIRST_PROMPT_AFTER_MS)).toEqual({ show: true, state });
    });

    it("asks again a week after Not now", () => {
        const snoozedAt = T0 + FIRST_PROMPT_AFTER_MS;
        const state = { firstSignedInAt: T0, snoozedAt };
        expect(promptDue(state, snoozedAt + SNOOZE_MS - 1).show).toBe(false);
        expect(promptDue(state, snoozedAt + SNOOZE_MS).show).toBe(true);
    });

    it("never asks once done", () => {
        expect(promptDue({ firstSignedInAt: T0, done: true }, T0 + 365 * SNOOZE_MS).show).toBe(
            false,
        );
    });
});

describe("claimPrompt", () => {
    const dueAt = T0 + FIRST_PROMPT_AFTER_MS;

    it("marks the prompt as asked when it's due", () => {
        expect(claimPrompt({ firstSignedInAt: T0 }, dueAt)).toEqual({
            firstSignedInAt: T0,
            askedAt: dueAt,
        });
    });

    it("refuses once another window asked, until a snooze has passed", () => {
        const asked = { firstSignedInAt: T0, askedAt: dueAt };
        expect(claimPrompt(asked, dueAt + SNOOZE_MS - 1)).toBeUndefined();
        // That window closed without an answer: ask again, a snooze later.
        expect(claimPrompt(asked, dueAt + SNOOZE_MS)).toEqual({
            firstSignedInAt: T0,
            askedAt: dueAt + SNOOZE_MS,
        });
    });

    it("refuses when it isn't due, or was answered", () => {
        expect(claimPrompt(undefined, dueAt)).toBeUndefined();
        expect(claimPrompt({ firstSignedInAt: T0 }, dueAt - 1)).toBeUndefined();
        expect(claimPrompt({ firstSignedInAt: T0, done: true }, dueAt)).toBeUndefined();
    });
});

describe("afterChoice", () => {
    it("clears the asked mark with any answer", () => {
        const asked = { firstSignedInAt: T0, askedAt: T0 + 1 };
        expect(afterChoice(asked, "notNow", T0 + 2).askedAt).toBeUndefined();
        expect(afterChoice(asked, "never", T0 + 2).askedAt).toBeUndefined();
    });

    it("stays done when another window ended it while this one was open", () => {
        expect(afterChoice({ firstSignedInAt: T0, done: true }, "notNow", T0).done).toBe(true);
    });

    const asked = { firstSignedInAt: T0 };

    it("is done after Send feedback or Don't ask again", () => {
        expect(afterChoice(asked, "send", T0)).toEqual({ ...asked, done: true });
        expect(afterChoice(asked, "never", T0)).toEqual({ ...asked, done: true });
    });

    it("snoozes the first Not now, or a dismissal, and is done after the second", () => {
        const snoozed = afterChoice(asked, "notNow", T0 + 1);
        expect(snoozed).toEqual({ ...asked, snoozedAt: T0 + 1 });
        expect(afterChoice(asked, undefined, T0 + 1)).toEqual(snoozed);
        expect(afterChoice(snoozed, "notNow", T0 + 2)).toEqual({ ...snoozed, done: true });
    });
});

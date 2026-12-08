import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerFeatures, startFeatures } from "../../kernel/feature";
import { detectHost } from "../../kernel/host";
import { when } from "../../platform/reactive";
import { fakeFeatureHost, fakeKernel } from "../../test-support/fakes";
import { FakeHttpClient, SCIM_ME } from "../../test-support/fakeHttp";
import {
    SERVERLESS_SESSION_ENV,
    SESSION_HOST,
    SESSION_REMOTE_NAME,
} from "../../test-support/sessionEnv";
import { useTempDirs } from "../../test-support/tempDir";
import { host as vscode } from "../../test-support/vscode";
import { feedback, PROMPT_MESSAGE, SEND_FEEDBACK } from "./index";
import { FEEDBACK_PROMPT, FIRST_PROMPT_AFTER_MS } from "./prompt";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const A = "https://a.cloud.databricks.com";
const SENT = '{"received": true, "feedback_id": "ref-123"}';
const tempDir = useTempDirs();

/**
 * The real kernel with the feedback feature, signed in as me@example.com: to
 * a profile in a local window, or as the session in a serverless session
 * window (`session`). `signedIn: false` leaves a local window signed out.
 */
async function setup(
    options: { signedIn?: boolean; promptState?: unknown; session?: boolean } = {},
) {
    const t = tempDir();
    const config = t.write(
        ".databrickscfg",
        options.signedIn === false || options.session === true
            ? ""
            : `[DEFAULT]\nhost = ${A}\ntoken = dapi-default\n`,
    );
    const http = new FakeHttpClient().on("GET", SCIM_ME, () => ({
        body: { userName: "me@example.com" },
    }));
    const env =
        options.session === true
            ? { ...SERVERLESS_SESSION_ENV, DATABRICKS_CONFIG_FILE: config }
            : { DATABRICKS_CONFIG_FILE: config };
    const kernel = fakeKernel({
        env,
        httpClient: http,
        ...(options.session === true
            ? { host: detectHost(env, { remoteName: SESSION_REMOTE_NAME }) }
            : {}),
    });
    kernel.runner.on(["feedback"], { stdout: SENT });
    if (options.promptState !== undefined) {
        await kernel.state.set(FEEDBACK_PROMPT, options.promptState as never);
    }
    const registered = registerFeatures([feedback], fakeFeatureHost(kernel).host);
    kernel.start();
    startFeatures(registered);
    if (options.signedIn !== false) {
        await when(kernel.connection.state, (s) => s.status === "connected");
    }
    const feedbackCalls = () => kernel.runner.calls.filter((c) => c.args[0] === "feedback");
    const pick = (label: string | undefined) =>
        (vscode.pickFrom = (items) => items.find((i) => i.label === label));
    return { kernel, feedbackCalls, pick, send: () => vscode.commands.get(SEND_FEEDBACK)!() };
}

describe("Send feedback", () => {
    beforeEach(() => vscode.reset());

    it("sends the message as the signed-in user, without contact, and shows the reference", async () => {
        const s = await setup();
        try {
            vscode.nextInput = "  The deploy button is great  ";
            s.pick("No");
            await s.send();
            const [call, ...more] = s.feedbackCalls();
            expect(more).toEqual([]);
            expect(call!.args).toEqual([
                "feedback",
                "--output",
                "json",
                "--",
                "The deploy button is great",
            ]);
            expect(call!.options.env?.DATABRICKS_CLI_UPSTREAM).toBe("databricks-vscode");
            expect(call!.options.env?.DATABRICKS_HOST).toBe(A);
            expect(vscode.infos.map((i) => i.message)).toContain(
                "Thank you! Your feedback was sent. Reference: ref-123",
            );
        } finally {
            s.kernel.dispose();
        }
    });

    it("passes --can-be-contacted when the user says Yes, naming the user", async () => {
        const s = await setup();
        try {
            vscode.nextInput = "Call me";
            let descriptions: (string | undefined)[] = [];
            vscode.pickFrom = (items) => {
                descriptions = items.map((i) => (i as { description?: string }).description);
                return items.find((i) => i.label === "Yes");
            };
            await s.send();
            expect(descriptions).toContain("Databricks may contact you as me@example.com");
            expect(s.feedbackCalls()[0]!.args).toContain("--can-be-contacted");
        } finally {
            s.kernel.dispose();
        }
    });

    it("refuses an empty message", async () => {
        const s = await setup();
        try {
            vscode.nextInput = undefined;
            await s.send();
            const validate = vscode.inputBoxes[0]!.validateInput!;
            expect(validate("   ")).toBe("Type your feedback, or press Escape to cancel.");
            expect(validate("ok")).toBeUndefined();
        } finally {
            s.kernel.dispose();
        }
    });

    it("sends nothing and shows no error when the user presses Escape", async () => {
        const s = await setup();
        try {
            vscode.nextInput = "Half a thought";
            s.pick(undefined);
            await s.send();
            expect(s.feedbackCalls()).toEqual([]);
            expect(vscode.errors).toEqual([]);
        } finally {
            s.kernel.dispose();
        }
    });

    it("says the feedback wasn't sent when the CLI fails", async () => {
        const s = await setup();
        try {
            s.kernel.runner.on(["feedback"], {
                exitCode: 1,
                stderr: "Error: feedback abc was not sent: only 0 of 1 logs were accepted",
            });
            vscode.nextInput = "hi";
            s.pick("No");
            await s.send();
            expect(vscode.errors).toEqual([
                {
                    message:
                        "Your feedback wasn't sent: Error: feedback abc was not sent: only 0 of 1 logs were accepted",
                    actions: ["Show Logs"],
                },
            ]);
        } finally {
            s.kernel.dispose();
        }
    });

    it("refuses a message over the CLI's 10,000 characters, counting as the CLI does", async () => {
        const s = await setup();
        try {
            vscode.nextInput = undefined;
            await s.send();
            const validate = vscode.inputBoxes[0]!.validateInput!;
            expect(validate("a".repeat(10_000))).toBeUndefined();
            expect(validate(`  ${"a".repeat(10_000)}  `)).toBeUndefined();
            // One code point, two UTF-16 units: the CLI counts it once.
            expect(validate("😀".repeat(10_000))).toBeUndefined();
            expect(validate("a".repeat(10_001))).toBe(
                "Feedback can be at most 10,000 characters; this is 10,001.",
            );
        } finally {
            s.kernel.dispose();
        }
    });

    it("stops the CLI, silently, when the user cancels the progress", async () => {
        const s = await setup();
        try {
            let aborted = false;
            s.kernel.runner.on(
                ["feedback"],
                (_args, options) =>
                    new Promise((resolve) =>
                        options.signal?.addEventListener("abort", () => {
                            aborted = true;
                            resolve({ cancelled: true, exitCode: null });
                        }),
                    ),
            );
            vscode.nextInput = "hi";
            s.pick("No");
            const sending = s.send();
            await vi.waitFor(() => expect(vscode.progressRunning).toBe(1));
            expect(vscode.progress).toEqual([{ title: "Sending feedback", cancellable: true }]);
            vscode.cancelProgress();
            await sending;
            expect(aborted).toBe(true);
            expect(vscode.errors).toEqual([]);
            expect(vscode.infos).toEqual([]);
        } finally {
            s.kernel.dispose();
        }
    });

    it("sends as the session's user in a session window", async () => {
        const s = await setup({ session: true });
        try {
            vscode.nextInput = "From the compute";
            s.pick("No");
            await s.send();
            const [call] = s.feedbackCalls();
            expect(call!.args).toEqual(["feedback", "--output", "json", "--", "From the compute"]);
            expect(call!.options.env?.DATABRICKS_HOST).toBe(SESSION_HOST);
            expect(vscode.infos.map((i) => i.message)).toContain(
                "Thank you! Your feedback was sent. Reference: ref-123",
            );
        } finally {
            s.kernel.dispose();
        }
    });

    it("asks to sign in first when signed out", async () => {
        const s = await setup({ signedIn: false });
        try {
            await s.send();
            expect(vscode.inputBoxes).toEqual([]);
            expect(vscode.errors.map((e) => e.message)).toEqual(["Sign in to Databricks first."]);
        } finally {
            s.kernel.dispose();
        }
    });
});

describe("the feedback prompt", () => {
    beforeEach(() => vscode.reset());

    const due = { firstSignedInAt: Date.now() - FIRST_PROMPT_AFTER_MS - 1000 };

    it("doesn't ask on the first sign-in, and records it", async () => {
        const s = await setup();
        try {
            await vi.waitFor(() => expect(s.kernel.state.get(FEEDBACK_PROMPT)).toBeDefined());
            expect(vscode.infos).toEqual([]);
        } finally {
            s.kernel.dispose();
        }
    });

    it("asks once it's due, and Don't ask again ends it", async () => {
        vscode.nextMessageChoice = "Don't ask again";
        const s = await setup({ promptState: due });
        try {
            await vi.waitFor(() => expect(s.kernel.state.get(FEEDBACK_PROMPT)?.done).toBe(true));
            expect(vscode.infos).toEqual([
                {
                    message: PROMPT_MESSAGE,
                    actions: ["Send feedback", "Not now", "Don't ask again"],
                },
            ]);
            expect(vscode.inputBoxes).toEqual([]);
        } finally {
            s.kernel.dispose();
        }
    });

    it("opens Send feedback from the prompt", async () => {
        vscode.nextMessageChoice = "Send feedback";
        vscode.nextInput = undefined;
        const s = await setup({ promptState: due });
        try {
            await vi.waitFor(() => expect(vscode.inputBoxes).toHaveLength(1));
            expect(s.kernel.state.get(FEEDBACK_PROMPT)?.done).toBe(true);
        } finally {
            s.kernel.dispose();
        }
    });

    it("snoozes on Not now", async () => {
        vscode.nextMessageChoice = "Not now";
        const s = await setup({ promptState: due });
        try {
            await vi.waitFor(() =>
                expect(s.kernel.state.get(FEEDBACK_PROMPT)?.snoozedAt).toBeDefined(),
            );
            expect(s.kernel.state.get(FEEDBACK_PROMPT)?.done).toBeUndefined();
        } finally {
            s.kernel.dispose();
        }
    });

    it("asks in a session window too, from the same shared state", async () => {
        vscode.nextMessageChoice = "Don't ask again";
        const s = await setup({ session: true, promptState: due });
        try {
            await vi.waitFor(() => expect(s.kernel.state.get(FEEDBACK_PROMPT)?.done).toBe(true));
            expect(vscode.infos.map((i) => i.message)).toEqual([PROMPT_MESSAGE]);
        } finally {
            s.kernel.dispose();
        }
    });

    it("waits for the window to be focused", async () => {
        vscode.windowFocused = false;
        const s = await setup({ promptState: due });
        try {
            await settle();
            expect(vscode.infos).toEqual([]);
            vscode.windowFocused = true;
            vscode.windowState.fire({ focused: true });
            await vi.waitFor(() =>
                expect(vscode.infos.map((i) => i.message)).toEqual([PROMPT_MESSAGE]),
            );
        } finally {
            s.kernel.dispose();
        }
    });

    // Another window shares the state: while this one waited for focus, the
    // user answered there, or that window is showing the prompt.
    for (const [what, other] of [
        ["answered", { ...due, done: true }],
        ["is asking", { ...due, askedAt: Date.now() }],
    ] as const) {
        it(`doesn't ask once another window ${what}`, async () => {
            vscode.windowFocused = false;
            const s = await setup({ promptState: due });
            try {
                await settle();
                await s.kernel.state.set(FEEDBACK_PROMPT, other);
                vscode.windowFocused = true;
                vscode.windowState.fire({ focused: true });
                await settle();
                await settle();
                expect(vscode.infos).toEqual([]);
                expect(s.kernel.state.get(FEEDBACK_PROMPT)).toEqual(other);
            } finally {
                s.kernel.dispose();
            }
        });
    }
});

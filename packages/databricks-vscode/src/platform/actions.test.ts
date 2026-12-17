import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fakeLog } from "../test-support/fakes";
import {
    ActionRegistry,
    TOOL_RESULT_LIMIT,
    type ActionSpec,
    type LanguageModelTool,
    type ToolInvocation,
} from "./actions";
import { CancelledError, UserFacingError } from "./errors";

declare module "./commands" {
    interface Scopes {
        actionTestScope: { readonly name: string };
    }
}

interface Context {
    readonly greeting: string;
}

const INPUT = z.object({ name: z.string().describe("Who to greet") });

/** An action whose `run` the test decides; it records the input and signal it got. */
function spec(
    run: ActionSpec<Context, typeof INPUT, string>["run"] = async (input, { greeting }) =>
        `${greeting}, ${input.name}`,
): ActionSpec<Context, typeof INPUT, string> & { calls: unknown[] } {
    const calls: unknown[] = [];
    return {
        calls,
        id: "test.greet",
        input: INPUT,
        run: (input, context) => {
            calls.push({ input, aborted: context.signal.aborted });
            return run(input, context);
        },
        tool: {
            name: "test_greet_person",
            displayName: "Greet",
            modelDescription: "Greets a person.",
            userDescription: "Greets a person.",
            toolReferenceName: "testGreet",
            invocationMessage: "Greeting",
            result: (text) => `Said: ${text}`,
        },
    };
}

function setup() {
    const tools = new Map<string, LanguageModelTool>();
    const invocations: ToolInvocation[] = [];
    const log = fakeLog();
    let clock = 0;
    /** The scope's value; undefined: the scope's error, with a remedy, as CommandRegistry's scopes have. */
    let scopeValue: { name: string } | undefined;
    const registry = new ActionRegistry<Context>(
        {
            registerTool: (name, tool) => {
                tools.set(name, tool);
                return { dispose: () => tools.delete(name) };
            },
        },
        {
            resolveScope: () => {
                if (scopeValue === undefined) {
                    throw new UserFacingError("NO_SCOPE", "Open the thing first.", {
                        actions: [{ title: "Open thing", run: () => {} }],
                    });
                }
                return scopeValue;
            },
        },
        (e) => invocations.push(e),
        log,
        () => (clock += 5),
    );
    const invoke = (input: unknown, signal = new AbortController().signal) =>
        tools.get("test_greet_person")!.invoke(input, signal);
    return {
        registry,
        tools,
        invocations,
        log,
        invoke,
        setScope: (value: { name: string } | undefined) => {
            scopeValue = value;
        },
    };
}

/** The greeting action, with an agent-only guard. */
function guarded(
    guard: NonNullable<ActionSpec<Context, typeof INPUT, string>["tool"]["guard"]>,
): ReturnType<typeof spec> {
    const action = spec();
    return { ...action, tool: { ...action.tool, guard } };
}

/** The greeting action, with its tool's answer replaced. */
function answered(
    result: (
        text: string,
        context: Context & { readonly signal: AbortSignal },
    ) => string | Promise<string>,
): ReturnType<typeof spec> {
    const action = spec();
    return { ...action, tool: { ...action.tool, result } };
}

/**
 * A scoped action that greets the scope's value. Its tool drops the window's
 * `guard` and `result` types: both are typed by the scope they run in.
 */
const scoped = (): ActionSpec<Context, typeof INPUT, string, "actionTestScope"> => {
    const { tool, ...action } = spec();
    return {
        ...action,
        tool: { ...tool, guard: undefined, result: (text: string) => `Said: ${text}` },
        scope: "actionTestScope",
        run: async (input, { greeting, scope }) => `${greeting}, ${input.name}, in ${scope.name}`,
    };
};

describe("ActionRegistry", () => {
    it("runs the action with its validated input and the context, and returns the tool's text", async () => {
        const t = setup();
        const action = spec();
        t.registry.register(action, { greeting: "Hello" });

        expect(t.tools.get("test_greet_person")!.prepare()).toEqual({
            invocationMessage: "Greeting",
        });
        await expect(t.invoke({ name: "Ada", extra: true })).resolves.toBe("Said: Hello, Ada");
        // Unknown keys are dropped, as zod's objects do.
        expect(action.calls).toEqual([{ input: { name: "Ada" }, aborted: false }]);
        expect(t.invocations).toEqual([{ tool: "test_greet_person", success: true, duration: 5 }]);
    });

    it("answers input that doesn't match with what is wrong, without running the action", async () => {
        const t = setup();
        const action = spec();
        t.registry.register(action, { greeting: "Hello" });

        await expect(t.invoke({ name: 3 })).rejects.toThrow(
            /^The input isn't valid: name: Invalid input: expected string, received number\.$/,
        );
        await expect(t.invoke(undefined)).rejects.toThrow(/^The input isn't valid: name: /);
        expect(action.calls).toEqual([]);
        expect(t.invocations.map((i) => [i.success, i.errorCode])).toEqual([
            [false, "INVALID_INPUT"],
            [false, "INVALID_INPUT"],
        ]);
    });

    it("answers with the refusal instead of running a refused action", async () => {
        const t = setup();
        const action = spec();
        t.registry.register(
            action,
            { greeting: "Hello" },
            () => new UserFacingError("UNAVAILABLE_HERE", "Not here. Do it there."),
        );

        await expect(t.invoke({ name: "Ada" })).rejects.toThrow(/^Not here\. Do it there\.$/);
        expect(action.calls).toEqual([]);
        expect(t.invocations[0]).toMatchObject({ success: false, errorCode: "UNAVAILABLE_HERE" });
    });

    it("answers a UserFacingError with its message, logs it, and shows nothing", async () => {
        const t = setup();
        t.registry.register(
            spec(async () => {
                throw new UserFacingError("NOT_CONNECTED", "Sign in to Databricks first.");
            }),
            { greeting: "Hello" },
        );

        await expect(t.invoke({ name: "Ada" })).rejects.toThrow(/^Sign in to Databricks first\.$/);
        expect(t.invocations[0]).toMatchObject({ success: false, errorCode: "NOT_CONNECTED" });
        expect(t.log.entries.map((e) => [e.level, e.message])).toEqual([
            ["error", "Tool test_greet_person failed"],
        ]);
    });

    it("keeps an unexpected error's message from the model, which only learns where the details are", async () => {
        const t = setup();
        t.registry.register(
            spec(async () => {
                throw new Error("ENOENT /home/someone/.databrickscfg");
            }),
            { greeting: "Hello" },
        );

        const failure = t.invoke({ name: "Ada" });
        await expect(failure).rejects.toThrow(/^The tool failed unexpectedly\./);
        await expect(failure).rejects.not.toThrow(/someone/);
        expect(t.invocations[0]).toMatchObject({ success: false, errorCode: "UNEXPECTED" });
        expect(t.log.entries).toHaveLength(1);
    });

    it("passes a cancellation on as it is, and counts it as cancelled", async () => {
        const t = setup();
        const cancelled = new CancelledError();
        const controller = new AbortController();
        const action = spec(async () => {
            controller.abort();
            throw cancelled;
        });
        t.registry.register(action, { greeting: "Hello" });

        await expect(t.invoke({ name: "Ada" }, controller.signal)).rejects.toBe(cancelled);
        expect(action.calls).toEqual([{ input: { name: "Ada" }, aborted: false }]);
        expect(t.invocations[0]).toMatchObject({ success: false, errorCode: "CANCELLED" });
        expect(t.log.entries).toEqual([]);
    });

    it("doesn't start an action whose call was cancelled already", async () => {
        const t = setup();
        const action = spec();
        t.registry.register(action, { greeting: "Hello" });
        const controller = new AbortController();
        controller.abort();

        await expect(t.invoke({ name: "Ada" }, controller.signal)).rejects.toBeInstanceOf(
            CancelledError,
        );
        expect(action.calls).toEqual([]);
        expect(t.invocations[0]).toMatchObject({ success: false, errorCode: "CANCELLED" });
    });

    it("cuts a long result, and says how long it was", async () => {
        const t = setup();
        const long = "x".repeat(TOOL_RESULT_LIMIT * 2);
        t.registry.register(
            spec(async () => long),
            { greeting: "Hello" },
        );

        const text = await t.invoke({ name: "Ada" });
        expect(text).toHaveLength(
            TOOL_RESULT_LIMIT + "\n[Cut: the full result has 16006 characters.]".length,
        );
        expect(text.endsWith("\n[Cut: the full result has 16006 characters.]")).toBe(true);
    });

    it("gives a scoped action the scope's value, and answers without it with the scope's error and remedy", async () => {
        const t = setup();
        t.registry.register(scoped(), { greeting: "Hello" });

        await expect(t.invoke({ name: "Ada" })).rejects.toThrow(
            /^Open the thing first\. The Databricks extension offers the user: "Open thing"\.$/,
        );
        expect(t.invocations[0]).toMatchObject({ success: false, errorCode: "NO_SCOPE" });
        t.setScope({ name: "the lab" });
        await expect(t.invoke({ name: "Ada" })).resolves.toBe("Said: Hello, Ada, in the lab");
    });

    it("runs an action for its command with the scope it was given, and rejects input that isn't valid", async () => {
        const t = setup();
        const action = scoped();
        t.registry.register(action, { greeting: "Hi" });

        await expect(
            t.registry.runForCommand(
                action,
                { name: "the lab" },
                { name: "Ada" },
                { greeting: "Hi" },
            ),
        ).resolves.toBe("Hi, Ada, in the lab");
        const invalid = t.registry.runForCommand(action, { name: "x" }, {}, { greeting: "Hi" });
        await expect(invalid).rejects.toBeInstanceOf(UserFacingError);
        await expect(invalid).rejects.toThrow(/^The input isn't valid: name: /);
        // A command's run is counted by CommandRegistry, as commandExecution.
        expect(t.invocations).toEqual([]);
    });

    it("refuses a second action with the same ID or tool name, and unregisters on dispose", () => {
        const t = setup();
        const action = spec();
        const registration = t.registry.register(action, { greeting: "Hello" });

        expect(() => t.registry.register(spec(), { greeting: "Hi" })).toThrow(
            "Action test.greet (test_greet_person) is already registered",
        );
        expect(() =>
            t.registry.register({ ...spec(), id: "test.other" }, { greeting: "Hi" }),
        ).toThrow("already registered");
        expect(t.registry.registered()).toEqual([action]);

        registration.dispose();
        expect(t.registry.registered()).toEqual([]);
        expect(t.tools.size).toBe(0);
        t.registry.register(spec(), { greeting: "Hi" });
        expect(t.tools.size).toBe(1);
    });

    it("leaves the other actions registered when an action is disposed twice", () => {
        const t = setup();
        const first = spec();
        const other = {
            ...spec(),
            id: "test.other",
            tool: { ...spec().tool, name: "test_other_person" },
        };
        const registration = t.registry.register(first, { greeting: "Hello" });
        t.registry.register(other, { greeting: "Hi" });

        registration.dispose();
        registration.dispose();
        expect(t.registry.registered()).toEqual([other]);
        expect([...t.tools.keys()]).toEqual(["test_other_person"]);
    });

    it("runs a tool's guard before run, with the input and context run gets, and a refusal keeps run from running", async () => {
        const t = setup();
        const seen: unknown[] = [];
        const action = guarded(async (input, context) => {
            seen.push({ input, greeting: context.greeting, aborted: context.signal.aborted });
            throw new UserFacingError("NOT_FOR_AGENTS", "The agent may not do that.");
        });
        t.registry.register(action, { greeting: "Hello" });

        await expect(t.invoke({ name: "Ada" })).rejects.toThrow(/^The agent may not do that\.$/);
        expect(seen).toEqual([{ input: { name: "Ada" }, greeting: "Hello", aborted: false }]);
        expect(action.calls).toEqual([]);
        expect(t.invocations[0]).toMatchObject({ success: false, errorCode: "NOT_FOR_AGENTS" });
    });

    it("runs the action after a guard that passes", async () => {
        const t = setup();
        const action = guarded(async () => {});
        t.registry.register(action, { greeting: "Hello" });

        await expect(t.invoke({ name: "Ada" })).resolves.toBe("Said: Hello, Ada");
        expect(action.calls).toEqual([{ input: { name: "Ada" }, aborted: false }]);
        expect(t.invocations[0]).toMatchObject({ success: true });
    });

    it("doesn't run the action when the call is cancelled during its guard, which may have waited", async () => {
        const t = setup();
        const controller = new AbortController();
        const action = guarded(async () => {
            controller.abort();
        });
        t.registry.register(action, { greeting: "Hello" });

        await expect(t.invoke({ name: "Ada" }, controller.signal)).rejects.toBeInstanceOf(
            CancelledError,
        );
        expect(action.calls).toEqual([]);
        expect(t.invocations[0]).toMatchObject({ success: false, errorCode: "CANCELLED" });
    });

    it("awaits a tool's async answer with the call's context, so the answer can wait for what it reports", async () => {
        const t = setup();
        const controller = new AbortController();
        const seen: { greeting: string; signal: AbortSignal }[] = [];
        const action = answered(async (text, { greeting, signal }) => {
            seen.push({ greeting, signal });
            await Promise.resolve();
            return `Answered ${text} as ${greeting}`;
        });
        t.registry.register(action, { greeting: "Hello" });

        await expect(t.invoke({ name: "Ada" }, controller.signal)).resolves.toBe(
            "Answered Hello, Ada as Hello",
        );
        expect(seen).toEqual([{ greeting: "Hello", signal: controller.signal }]);
        expect(t.invocations[0]).toMatchObject({ success: true });
    });

    it("records a cancellation during an async answer as CANCELLED, after the action ran", async () => {
        const t = setup();
        const action = answered(
            (_text, { signal }) =>
                new Promise<string>((_resolve, reject) => {
                    signal.addEventListener("abort", () => reject(new CancelledError()));
                }),
        );
        t.registry.register(action, { greeting: "Hello" });
        const controller = new AbortController();

        const call = t.invoke({ name: "Ada" }, controller.signal);
        // The action has run, and its answer is waiting.
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(action.calls).toHaveLength(1);
        controller.abort();

        await expect(call).rejects.toBeInstanceOf(CancelledError);
        expect(t.invocations[0]).toMatchObject({ success: false, errorCode: "CANCELLED" });
    });

    it("never runs a guard for a command, which runs the action as before", async () => {
        const t = setup();
        let guardRuns = 0;
        const action = guarded(async () => {
            guardRuns++;
            throw new UserFacingError("NOT_FOR_AGENTS", "The agent may not do that.");
        });
        t.registry.register(action, { greeting: "Hi" });

        await expect(
            t.registry.runForCommand(action, undefined, { name: "Ada" }, { greeting: "Hi" }),
        ).resolves.toBe("Hi, Ada");
        expect(guardRuns).toBe(0);
        expect(action.calls).toEqual([{ input: { name: "Ada" }, aborted: false }]);
    });
});

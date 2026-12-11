import type { z } from "zod";
import { CancelledError, isCancellation, UserFacingError } from "./errors";
import type { Disposable } from "./event";
import type { Logger } from "./log";

/**
 * An action: one thing the extension does, declared once, with the policy
 * that every way of running it shares. Its exposures are thin adapters over
 * it: a language model tool for agents, and later the command and an MCP
 * tool. `ActionRegistry` is the one executor, so what an agent can do and the
 * checks it goes through can't drift from the UI's.
 *
 * `C` is what `run` gets besides its input; the kernel gives the services
 * (`ActionContext` in `kernel/feature.ts`). A spec has no UI and imports no
 * `vscode` (`.dependency-cruiser.cjs`, `test/contract/tools.test.ts`).
 */
export interface ActionSpec<C, I extends z.ZodObject, R> {
    /**
     * Its command's ID once it has one, so adding the command keeps it; the
     * key of its `Feature.session` entry.
     */
    readonly id: string;
    /**
     * A flat object. It is validated here before `run`, since VS Code doesn't
     * check a model's input against the tool's `inputSchema`, and the
     * `inputSchema` in `package.json` is its JSON Schema (`tools.test.ts`).
     */
    readonly input: I;
    /** The work, with no UI: no prompts, notifications or progress. */
    run(input: z.output<I>, context: C & RunContext): Promise<R>;
    readonly tool: ToolExposure<R>;
}

interface RunContext {
    /**
     * Aborted when the chat request is cancelled. An action that can stop
     * part-way checks it; one that can't, such as a single state change,
     * finishes, and counts as a success. The registry doesn't start an
     * action whose call was cancelled already.
     */
    readonly signal: AbortSignal;
}

/** The action as a language model tool. `package.json` contributes the same metadata. */
interface ToolExposure<R> {
    /** `databricks_<verb>_<noun>`. */
    readonly name: string;
    readonly displayName: string;
    /** For the model: what the tool does, when to call it, and what it returns. */
    readonly modelDescription: string;
    /** For people, in the chat's tool picker. */
    readonly userDescription: string;
    /** `#<name>` in a chat prompt, and the name custom agents and auto-approval settings use. */
    readonly toolReferenceName: string;
    /** Shown in the chat while the tool runs. */
    readonly invocationMessage: string;
    /**
     * The text the model gets: a summary, never credentials or environment
     * variables. The model may be a third party's, and workspace content
     * (names, messages) can carry instructions, so return it as data.
     */
    result(value: R): string;
}

/** A registered tool, as `LanguageModelToolHost` sees it; VS Code types stay in the adapter. */
export interface LanguageModelTool {
    prepare(): { readonly invocationMessage: string };
    /** Resolves to the model's text; rejects with an `Error` whose message is for the model. */
    invoke(input: unknown, signal: AbortSignal): Promise<string>;
}

/** The VS Code API the registry needs (`vscode.lm.registerTool`); injectable for tests. */
export interface LanguageModelToolHost {
    registerTool(name: string, tool: LanguageModelTool): Disposable;
}

// A type, not an interface, so that it is assignable to telemetry properties.
export type ToolInvocation = {
    readonly tool: string;
    readonly success: boolean;
    readonly duration: number;
    /** A `UserFacingError`'s code, `INVALID_INPUT`, `CANCELLED` or `UNEXPECTED`; omitted on success. */
    readonly errorCode?: string;
};

/** Longer results are cut, so a large project can't fill the model's context. */
export const TOOL_RESULT_LIMIT = 8_000;

/**
 * Registers every action the extension exposes. When a tool runs, it
 * refuses an action its feature declares unavailable here, validates the
 * input, runs the action, caps the result, turns errors into text the model
 * can act on without showing a notification, and records `toolInvocation`
 * telemetry. It is to actions what `CommandRegistry` is to commands.
 */
export class ActionRegistry<C> {
    private readonly ids = new Set<string>();
    private readonly toolNames = new Set<string>();
    private readonly specs: ActionSpec<C, z.ZodObject, unknown>[] = [];

    constructor(
        private readonly tools: LanguageModelToolHost,
        private readonly onInvoked: (e: ToolInvocation) => void,
        private readonly log: Logger,
        private readonly now: () => number = () => performance.now(),
    ) {}

    /**
     * `refusal`, when set, is the error every call gets instead of running:
     * a session window's answer for an action unavailable there.
     */
    register<I extends z.ZodObject, R>(
        spec: ActionSpec<C, I, R>,
        context: C,
        refusal?: () => UserFacingError,
    ): Disposable {
        const { name } = spec.tool;
        if (this.ids.has(spec.id) || this.toolNames.has(name)) {
            throw new Error(`Action ${spec.id} (${name}) is already registered`);
        }
        // Stored without its own input and result types, which `invoke` keeps.
        const entry = spec as unknown as ActionSpec<C, z.ZodObject, unknown>;
        this.ids.add(spec.id);
        this.toolNames.add(name);
        this.specs.push(entry);
        const registration = this.tools.registerTool(name, {
            prepare: () => ({ invocationMessage: spec.tool.invocationMessage }),
            invoke: (input, signal) => this.invoke(spec, context, refusal, input, signal),
        });
        let disposed = false;
        return {
            dispose: () => {
                if (disposed) {
                    return;
                }
                disposed = true;
                this.ids.delete(spec.id);
                this.toolNames.delete(name);
                this.specs.splice(this.specs.indexOf(entry), 1);
                registration.dispose();
            },
        };
    }

    /** The specs registered so far; the tools contract test reads them. */
    registered(): readonly ActionSpec<C, z.ZodObject, unknown>[] {
        return [...this.specs];
    }

    private async invoke<I extends z.ZodObject, R>(
        spec: ActionSpec<C, I, R>,
        context: C,
        refusal: (() => UserFacingError) | undefined,
        input: unknown,
        signal: AbortSignal,
    ): Promise<string> {
        const start = this.now();
        let errorCode: string | undefined;
        try {
            if (refusal !== undefined) {
                throw refusal();
            }
            const parsed = spec.input.safeParse(input ?? {});
            if (!parsed.success) {
                throw new UserFacingError("INVALID_INPUT", invalidInput(parsed.error));
            }
            if (signal.aborted) {
                throw new CancelledError();
            }
            return capped(spec.tool.result(await spec.run(parsed.data, { ...context, signal })));
        } catch (e) {
            if (isCancellation(e)) {
                errorCode = "CANCELLED";
                throw e;
            }
            errorCode = e instanceof UserFacingError ? e.code : "UNEXPECTED";
            this.log.error(`Tool ${spec.tool.name} failed`, e);
            throw new Error(forModel(e), { cause: e });
        } finally {
            this.onInvoked({
                tool: spec.tool.name,
                success: errorCode === undefined,
                duration: this.now() - start,
                ...(errorCode !== undefined ? { errorCode } : {}),
            });
        }
    }
}

/** Each problem with the input, by field, so the model can call again with a fixed one. */
function invalidInput(error: z.ZodError): string {
    const problems = error.issues.map(
        (issue) => `${issue.path.length > 0 ? issue.path.join(".") : "input"}: ${issue.message}`,
    );
    return `The input isn't valid: ${problems.join("; ")}.`;
}

/**
 * A `UserFacingError` says what is wrong and what to do, for people and models
 * alike. Any other error's message isn't written for either and may hold
 * internals, so the model only learns where the details are.
 */
function forModel(error: unknown): string {
    return error instanceof UserFacingError
        ? error.userMessage
        : "The tool failed unexpectedly. The details are in the extension's log.";
}

function capped(text: string): string {
    return text.length <= TOOL_RESULT_LIMIT
        ? text
        : `${text.slice(0, TOOL_RESULT_LIMIT)}\n[Cut: the full result has ${text.length} characters.]`;
}

import type { z } from "zod";
import type { ScopeName, Scopes } from "./commands";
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
export interface ActionSpec<C, I extends z.ZodObject, R, S extends ScopeName = "window"> {
    /**
     * Its command's ID once it has one, so adding the command keeps it; the
     * key of its `Feature.session` entry.
     */
    readonly id: string;
    /**
     * What it needs, as a command's scope: `connection` (signed in) or
     * `project` (a bundle project open). `run` gets the scope's value. A tool
     * call without it answers with the scope's error and its remedy, as the
     * command shows them.
     */
    readonly scope?: S;
    /**
     * A flat object. It is validated here before `run`, since VS Code doesn't
     * check a model's input against the tool's `inputSchema`, and the
     * `inputSchema` in `package.json` is its JSON Schema (`tools.test.ts`).
     */
    readonly input: I;
    /** The work, with no UI: no prompts, notifications or progress. */
    run(input: z.output<I>, context: C & RunContext<S>): Promise<R>;
    readonly tool: ToolExposure<R, z.output<I>, C & RunContext<S>>;
}

interface RunContext<S extends ScopeName> {
    /**
     * Aborted when the chat request is cancelled. An action that can stop
     * part-way checks it; one that can't, such as a single state change,
     * finishes, and counts as a success. The registry doesn't start an
     * action whose call was cancelled already.
     */
    readonly signal: AbortSignal;
    /** The scope's value: the connection or the project; undefined in window scope. */
    readonly scope: Scopes[S];
}

/** Where scope values come from: `CommandRegistry`, which defines the scopes. */
export interface ScopeResolver {
    /** The scope's value; throws the scope's `UserFacingError` when there is none. */
    resolveScope(scope: Exclude<ScopeName, "window">): unknown;
}

/** Any action, whatever its input, result and scope. */
type AnyActionSpec<C> = ActionSpec<C, z.ZodObject, unknown, ScopeName>;

/** The action as a language model tool. `package.json` contributes the same metadata. */
interface ToolExposure<R, I, X> {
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
     * An agent-only policy: what the user may do and the agent may not, such as
     * moving the window to another workspace. For a tool call, the registry
     * runs it after the scope resolves and before `run`, with the same input
     * and context; a command never runs it. To refuse, throw a
     * `UserFacingError`: `run` doesn't run, and the model gets its message.
     */
    readonly guard?: (input: I, context: X) => Promise<void>;
    /**
     * The text the model gets: a summary, never credentials or environment
     * variables. The model may be a third party's, and workspace content
     * (names, messages) can carry instructions, so return it as data. It may
     * wait for what it reports, with the call's context: the registry awaits it
     * inside the call, so a cancellation or an error there is the call's. A
     * command never gets it.
     */
    result(value: R, context: X): string | Promise<string>;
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
 * input, resolves the scope, runs the action, caps the result, turns errors
 * into text the model can act on without showing a notification, and records
 * `toolInvocation` telemetry. It is to actions what `CommandRegistry` is to
 * commands. An action's command runs the same steps through `runForCommand`.
 */
export class ActionRegistry<C> {
    private readonly ids = new Set<string>();
    private readonly toolNames = new Set<string>();
    private readonly specs: AnyActionSpec<C>[] = [];

    constructor(
        private readonly tools: LanguageModelToolHost,
        private readonly scopes: ScopeResolver,
        private readonly onInvoked: (e: ToolInvocation) => void,
        private readonly log: Logger,
        private readonly now: () => number = () => performance.now(),
    ) {}

    /**
     * `refusal`, when set, is the error every call gets instead of running:
     * a session window's answer for an action unavailable there.
     */
    register<I extends z.ZodObject, R, S extends ScopeName>(
        spec: ActionSpec<C, I, R, S>,
        context: C,
        refusal?: () => UserFacingError,
    ): Disposable {
        const { name } = spec.tool;
        if (this.ids.has(spec.id) || this.toolNames.has(name)) {
            throw new Error(`Action ${spec.id} (${name}) is already registered`);
        }
        // Stored without its own input, result and scope types, which `invoke` keeps.
        const entry = spec as unknown as AnyActionSpec<C>;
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
    registered(): readonly AnyActionSpec<C>[] {
        return [...this.specs];
    }

    /**
     * Runs an action for its command: the same validation and `run` as a
     * tool call. `CommandRegistry` has resolved the scope already, and
     * renders what this throws: input that isn't valid is a `UserFacingError`.
     */
    async runForCommand<I extends z.ZodObject, R, S extends ScopeName>(
        spec: ActionSpec<C, I, R, S>,
        scope: Scopes[S],
        input: unknown,
        context: C,
    ): Promise<R> {
        // Nothing cancels a command once its prompts are answered.
        const signal = new AbortController().signal;
        return await spec.run(parse(spec, input), { ...context, signal, scope });
    }

    private async invoke<I extends z.ZodObject, R, S extends ScopeName>(
        spec: ActionSpec<C, I, R, S>,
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
            const parsed = parse(spec, input ?? {});
            // A scoped action gets its scope's value, or resolveScope throws;
            // a window action gets undefined, which is Scopes["window"].
            const scope = (
                spec.scope === undefined || spec.scope === "window"
                    ? undefined
                    : this.scopes.resolveScope(spec.scope)
            ) as Scopes[S];
            if (signal.aborted) {
                throw new CancelledError();
            }
            const runContext = { ...context, signal, scope };
            // The agent's policy comes first; a refusal is this call's error, as any other.
            await spec.tool.guard?.(parsed, runContext);
            // The guard may have waited: a call cancelled meanwhile doesn't run.
            if (signal.aborted) {
                throw new CancelledError();
            }
            const value = await spec.run(parsed, runContext);
            return capped(await spec.tool.result(value, runContext));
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

function parse<I extends z.ZodObject>(spec: { readonly input: I }, input: unknown): z.output<I> {
    const parsed = spec.input.safeParse(input);
    if (!parsed.success) {
        throw new UserFacingError("INVALID_INPUT", invalidInput(parsed.error));
    }
    return parsed.data;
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
 * alike; its actions are the buttons the user would get, such as "Sign in",
 * so the model can tell the user what to do. Any other error's message isn't
 * written for either and may hold internals, so the model only learns where
 * the details are.
 */
function forModel(error: unknown): string {
    if (!(error instanceof UserFacingError)) {
        return "The tool failed unexpectedly. The details are in the extension's log.";
    }
    const remedies = error.actions.map((a) => `"${a.title}"`);
    return remedies.length === 0
        ? error.userMessage
        : `${error.userMessage} The Databricks extension offers the user: ${remedies.join(", ")}.`;
}

function capped(text: string): string {
    return text.length <= TOOL_RESULT_LIMIT
        ? text
        : `${text.slice(0, TOOL_RESULT_LIMIT)}\n[Cut: the full result has ${text.length} characters.]`;
}

// The Genie Code panel's controller: setup, the conversation, approvals and
// review. It drives one `GenieSession` for the window and shows the same
// state in every page open on it (the side bar view, an editor tab). It has
// no VS Code import: what the editor does (diffs, files, the clipboard, the
// sign-in) comes in through `GenieEnvironment`, so it is unit-tested.
import path from "node:path";
import type { GenieDetection } from "../../kernel/genie/install";
import {
    GENIE_DOCS_URL,
    GENIE_INSTALL_COMMAND,
    GENIE_INSTALL_COMMAND_WINDOWS,
    isNewerThanTested,
    MINIMUM_GENIE_VERSION,
    TESTED_GENIE_VERSION,
} from "../../kernel/genie/install";
import { GENIE_MODES, type GenieMode } from "../../kernel/genie/modes";
import type { GenieEvent } from "../../kernel/genie/protocol";
import { RequestTimeout } from "../../kernel/genie/rpc";
import type { ServerExit } from "../../kernel/genie/server";
import {
    GenieSession,
    ProfileRefused,
    type GenieWorkspaces,
    type PendingApproval,
    type ThreadState,
    type ThreadSummary,
    type TurnRecord,
    type ApprovalDecision,
} from "../../kernel/genie/session";
import type { ProcessRunner } from "../../platform/process";
import { disposeAll, type Disposable } from "../../platform/event";
import type { PageSurface } from "../../platform/ui/WebviewHost";
import { Conversation, type ApprovalState, type TurnFileRow } from "./conversation";
import { contextLabel, promptWithContext } from "./context";
import { parseTurnDiff, type TurnFile, type UndoResult } from "./hunks";
import {
    MAX_MESSAGE_LENGTH,
    type EditorContext,
    type PageMessage,
    type PageOut,
    type PageView,
    type ProfileMismatch,
    type ProfileDiff,
    type ProfileRefusal,
    type ProfileSource,
    type SetupView,
} from "./pageProtocol";

/** What the editor and the process layer give the controller. */
export interface GenieEnvironment {
    /** The workspace folder: the threads' working directory, and what relative paths are against. */
    readonly cwd: string;
    readonly processes: ProcessRunner;
    readonly version: string;
    readonly platform: NodeJS.Platform;
    /** How long a request to Genie may take; the session's default (20 seconds) when unset. */
    readonly requestTimeoutMs?: number;
    /** Finds `genie`, and checks its version. */
    detect(): Promise<GenieDetection>;
    /** The child environment, as `kernel.childEnv()` gives it. */
    childEnv(): Readonly<Record<string, string>>;
    log(line: string): void;
    /** The Unity Gateway sign-in's profile, when it is signed in and offered here; undefined otherwise. */
    unityGatewayProfile(): string | undefined;
    /** The workspace connection's profile, or undefined when signed out. */
    workspaceProfile(): string | undefined;
    /**
     * Calls `listener` when either sign-in changes and has settled: a sign-in that is still connecting isn't a
     * change yet. Returns what stops the calls.
     */
    onProfilesChanged(listener: () => void): Disposable;
    /** Starts the Databricks sign-in, as the Connection view's. */
    signIn(): Promise<void>;
    /** Starts Unity Gateway's sign-in, as its Connection row's: the wizard for the profile it signs in with. */
    unityGatewaySignIn(): Promise<void>;
    /** Signs Unity Gateway out, as its Connection row does. */
    unityGatewaySignOut(): Promise<void>;
    /** Asks before Genie's profiles change; `action` is the confirming button. Resolves false when the user declines. */
    confirm(message: string, action: string): Promise<boolean>;
    /** The permission mode the user chose in this workspace. */
    readonly savedMode: {
        get(): GenieMode | undefined;
        set(mode: GenieMode | undefined): Promise<void>;
    };
    openFile(file: string, line?: number): Promise<void>;
    /** Opens the file with the edit not yet applied, against the file as it is. */
    reviewProposed(file: { readonly path: string; readonly diff: string }): Promise<void>;
    /** Opens the file before Genie's turn, against the file now. */
    reviewTurn(file: TurnFile): Promise<void>;
    /** Puts each file back as before the turn, as an editor edit. Reports what happened to each. */
    undo(files: readonly TurnFile[]): Promise<readonly UndoResult[]>;
    copy(text: string): Promise<void>;
    /** The user's pick from the conversations Genie kept here; undefined when dismissed. */
    pickThread(threads: readonly ThreadSummary[]): Promise<string | undefined>;
    /** Tells the user something the panel can't show, such as why a command has nothing to do yet. */
    notify(message: string): void;
    readonly telemetry: {
        turn(props: {
            status: string;
            durationMs?: number;
            commands: number;
            files: number;
            approvals: number;
            mode: string;
        }): void;
        approval(props: { kind: string; decision: string; mode: string }): void;
    };
}

type ChatEvent = Extract<GenieEvent, { kind: "turnCompleted" }>;

/** The note for a newer Genie, in `major.minor` each: the tested one, and the one running. */
type NewerGenie = NonNullable<PageView["newerGenie"]>;

/** The panel's state for every page: setup, the thread's header, the conversation, the turn in progress. */
export class GenieChat implements Disposable {
    private session: GenieSession | undefined;
    private setup: SetupView = { kind: "checking" };
    /** Genie's two profiles, as it last reported them; undefined until the first read. */
    private genie: GenieWorkspaces | undefined;
    /**
     * The profile the banner's change last had Genie refuse. It stays while the window expects that profile and
     * hasn't signed in again: the banner doesn't offer it then, and offers the others as usual. A sign-in change
     * or a setup (Retry) clears it, since Genie's message says to sign in again under that profile.
     */
    private refusal: RefusedProfile | undefined;
    private model: string | undefined;
    private mode: GenieMode | undefined;
    private threadId: string | undefined;
    private busy = false;
    /** The last diff Genie sent for the turn in progress, with the turn it is for. */
    private turnDiff: { readonly turnId: string; readonly diff: string } | undefined;
    private turnCounts = { commands: 0, approvals: 0 };
    /** A stop asked for before Genie has started the turn: it is sent once the turn starts. */
    private stopPending = false;
    private readonly turnFiles = new Map<string, TurnFile[]>();
    private context: EditorContext | null = null;
    private started = false;
    private settingUp = false;
    /** Counts the ends of the session: a setup that was under way when it ended starts no Genie. */
    private generation = 0;
    private readonly surfaces = new Set<PageSurface<PageMessage, PageOut>>();
    private readonly conversation: Conversation;
    private readonly disposables: Disposable[] = [];
    /** Counts Genie's profile reads and the writes to them: a read that ends after a later read or write is stale. */
    private profileReads = 0;
    /** The conversation is being read from Genie's history: a message sent meanwhile would be lost by the replay. */
    private loadingHistory = false;
    /** How the process last exited, which says what stopped Genie for a request that failed because of it. */
    private exit: ServerExit | undefined;
    /** Genie is newer than the one the panel was tested with, as the last check found: a quiet note under the header. */
    private newerGenie: NewerGenie | undefined;
    private disposed = false;

    constructor(private readonly env: GenieEnvironment) {
        this.conversation = new Conversation(
            (item) => this.publish({ type: "item", item }),
            env.cwd,
        );
        this.mode = env.savedMode.get();
        this.disposables.push(env.onProfilesChanged(() => this.profilesChanged()));
    }

    /**
     * Connects a page to the panel. Its messages are answered, and it is sent
     * the state when it says it's ready. A view that is closed and resolved
     * again is the same surface, so its messages keep arriving; the returned
     * disposable ends the connection for good.
     */
    attach(surface: PageSurface<PageMessage, PageOut>): Disposable {
        this.surfaces.add(surface);
        const message = surface.onMessage((m) => {
            void this.handle(m, surface);
        });
        const gone = surface.onDidDispose(() => {
            this.surfaces.delete(surface);
            if (this.surfaces.size === 0) {
                // Nobody is there to answer an approval, so it is declined rather than left waiting.
                for (const approval of this.session?.pendingApprovals ?? []) {
                    this.answer(approval, "decline");
                }
            }
        });
        return {
            dispose: () => {
                message.dispose();
                gone.dispose();
                this.surfaces.delete(surface);
            },
        };
    }

    /** What the editor's selection is now: offered as a chip above the input. */
    setContext(context: EditorContext | null): void {
        this.context = context;
        this.publish({ type: "context", context });
    }

    /**
     * Ends the session, as turning the panel off does: Genie's process stops with its reply, and the approvals it
     * waited for are cancelled. The conversation stays, and a page that opens again starts Genie afresh and
     * resumes it. A setup still under way starts nothing.
     */
    endSession(): void {
        this.generation++;
        this.settingUp = false;
        if (this.session === undefined) {
            return;
        }
        if (this.busy) {
            this.abandonTurn();
            this.conversation.addNote("Genie Code is off, so the reply was stopped.");
        }
        this.cancelWaitingApprovals();
        this.session.dispose();
        this.session = undefined;
        this.genie = undefined;
        this.refusal = undefined;
        this.newerGenie = undefined;
        this.started = false;
        this.setSetup({ kind: "checking" });
    }

    dispose(): void {
        this.disposed = true;
        for (const approval of this.session?.pendingApprovals ?? []) {
            this.answer(approval, "decline");
        }
        this.session?.dispose();
        this.session = undefined;
        this.surfaces.clear();
        disposeAll(this.disposables);
    }

    /** Checks the install and the sign-in, and starts Genie. Runs when a page first says it's ready, and on a retry. */
    async setUpGenie(): Promise<void> {
        if (this.settingUp || this.disposed) {
            return;
        }
        this.settingUp = true;
        this.refusal = undefined;
        this.setSetup({ kind: "checking" });
        try {
            await this.checkAndConnect();
        } finally {
            this.settingUp = false;
            this.publishView();
        }
    }

    private async checkAndConnect(): Promise<void> {
        if (this.env.cwd === "") {
            this.setup = { kind: "stopped", message: "Open a folder to use Genie Code in it." };
            return;
        }
        const generation = this.generation;
        const ended = () => this.disposed || generation !== this.generation;
        const detection = await this.env.detect();
        if (ended()) {
            return;
        }
        this.newerGenie =
            detection.status === "ready" &&
            isNewerThanTested(detection.version, TESTED_GENIE_VERSION)
                ? {
                      tested: majorMinor(TESTED_GENIE_VERSION),
                      version: majorMinor(detection.version),
                  }
                : undefined;
        if (detection.status === "notInstalled") {
            this.setup = {
                kind: "notInstalled",
                command: GENIE_INSTALL_COMMAND,
                powershell: GENIE_INSTALL_COMMAND_WINDOWS,
                windows: this.env.platform === "win32",
                docsUrl: GENIE_DOCS_URL,
            };
            return;
        }
        if (detection.status === "tooOld") {
            this.setup = {
                kind: "tooOld",
                version: detection.version,
                minimum: MINIMUM_GENIE_VERSION,
            };
            return;
        }
        if (detection.status === "unreadable") {
            this.setup = { kind: "unreadable", path: detection.path, output: detection.output };
            return;
        }
        this.session?.dispose();
        const session = this.createSession(detection.path);
        this.session = session;
        let workspaces: GenieWorkspaces;
        try {
            workspaces = await session.workspaces();
        } catch (error) {
            if (!ended()) {
                this.setup = this.stoppedBy(error);
            }
            return;
        }
        if (ended()) {
            return;
        }
        this.genie = workspaces;
        this.setup = this.setupFor(workspaces);
    }

    private createSession(binary: string): GenieSession {
        this.exit = undefined;
        const session = new GenieSession({
            processes: this.env.processes,
            binary,
            cwd: this.env.cwd,
            env: this.env.childEnv(),
            version: this.env.version,
            ...(this.env.requestTimeoutMs !== undefined
                ? { requestTimeoutMs: this.env.requestTimeoutMs }
                : {}),
        });
        // A session replaced by a retry may still report; only the current one is the panel's.
        session.onEvent((event) => session === this.session && this.onEvent(event));
        session.onApproval((approval) => session === this.session && this.onApproval(approval));
        session.onExit((exit) => session === this.session && this.onExit(exit));
        return session;
    }

    private onExit(exit: ServerExit): void {
        this.env.log(`Genie stopped: ${exit.error ?? `exit code ${exit.code}`}`);
        this.exit = exit;
        if (this.busy) {
            this.abandonTurn();
            this.conversation.addError("Genie Code stopped before the reply was finished.");
        }
        this.cancelWaitingApprovals();
        this.setSetup(exitedView(exit));
    }

    private onEvent(event: GenieEvent): void {
        if (event.kind === "turnDiff" && this.busy) {
            this.turnDiff = { turnId: event.turnId, diff: event.diff };
            return;
        }
        if (event.kind === "turnCompleted") {
            if (this.busy) {
                this.finishTurn(event);
            }
            return;
        }
        if (event.kind === "itemStarted" && event.item.type === "commandExecution" && this.busy) {
            this.turnCounts = { ...this.turnCounts, commands: this.turnCounts.commands + 1 };
        }
        this.conversation.apply(event);
    }

    private onApproval(approval: PendingApproval): void {
        if (this.surfaces.size === 0) {
            this.answer(approval, "decline");
            return;
        }
        const target = this.conversation.find(approval.itemId);
        // The files an edit approval is for, and a command's text: the page shows each file by its name.
        const summary =
            approval.kind === "file" && target?.kind === "edit"
                ? target.files.map((f) => ({ name: f.name, path: f.path }))
                : [];
        const command =
            approval.kind === "command"
                ? (approval.command ??
                  (target?.kind === "steps" ? (target.commands.at(-1)?.command ?? "") : ""))
                : undefined;
        this.turnCounts = { ...this.turnCounts, approvals: this.turnCounts.approvals + 1 };
        this.conversation.add({
            id: `approval-${approval.approvalId}`,
            kind: "approval",
            approvalId: String(approval.approvalId),
            targetId: approval.itemId,
            request: approval.kind,
            allowSession: allowsSession(approval),
            ...(approval.commandKind !== undefined ? { commandKind: approval.commandKind } : {}),
            ...(approval.networkHost !== undefined ? { networkHost: approval.networkHost } : {}),
            summary,
            ...(approval.reason !== undefined ? { reason: approval.reason } : {}),
            ...(command !== undefined ? { command } : {}),
            state: "waiting",
        });
    }

    private finishTurn(event: ChatEvent): void {
        const files = this.addChangesCard(event.turnId, this.turnDiff?.diff, event.status);
        this.cancelWaitingApprovals();
        if (event.status === "interrupted") {
            this.conversation.addNote("Stopped.");
        } else if (event.status === "failed") {
            this.conversation.addError(event.error ?? "Genie couldn't finish the reply.");
        }
        this.env.telemetry.turn({
            status: event.status,
            ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
            commands: this.turnCounts.commands,
            files: files.length,
            approvals: this.turnCounts.approvals,
            mode: this.mode ?? "genieDefault",
        });
        this.busy = false;
        this.turnDiff = undefined;
        this.publishView();
    }

    /** The turn's changes card, from its last diff, with each file's Undo. The files it lists are returned. */
    private addChangesCard(turnId: string, diff: string | undefined, status: string): TurnFile[] {
        const files = diff === undefined ? [] : parseTurnDiff(diff, this.env.cwd);
        if (files.length > 0) {
            this.turnFiles.set(turnId, files);
            this.conversation.add({
                id: `changes-${turnId}`,
                kind: "changes",
                turnId,
                files: rows(files),
                status,
            });
        }
        return files;
    }

    /**
     * Ends the reply without Genie's end of it: a stop Genie didn't confirm, or a process that exited. The
     * changes it made so far stay, with their Undo, and its approvals are cancelled.
     */
    private abandonTurn(): void {
        if (this.turnDiff !== undefined) {
            this.addChangesCard(this.turnDiff.turnId, this.turnDiff.diff, "stopped");
        }
        this.cancelWaitingApprovals();
        this.busy = false;
        this.turnDiff = undefined;
    }

    /**
     * Cancels the approvals still waiting: Genie no longer waits for them, so their buttons go. Each one is
     * recorded as cancelled. Idempotent.
     */
    private cancelWaitingApprovals(): void {
        for (const item of this.conversation.all) {
            if (item.kind === "approval" && item.state === "waiting") {
                this.conversation.add({ ...item, state: "cancelled" });
                this.env.telemetry.approval({
                    kind: item.request,
                    decision: "cancel",
                    mode: this.mode ?? "genieDefault",
                });
            }
        }
    }

    private async handle(
        message: PageMessage,
        surface: PageSurface<PageMessage, PageOut>,
    ): Promise<void> {
        try {
            switch (message.type) {
                case "ready":
                    this.surfaces.add(surface);
                    if (!this.started) {
                        this.started = true;
                        void this.setUpGenie();
                    }
                    surface.post({ type: "view", view: this.view() });
                    return;
                case "send":
                    // The page keeps its text until this says it was sent.
                    surface.post({
                        type: "sendResult",
                        accepted: this.send(message.text, message.withContext),
                    });
                    return;
                case "stop":
                    await this.stop();
                    return;
                case "newConversation":
                    this.newConversation();
                    return;
                case "history":
                    await this.openHistory();
                    return;
                case "setMode":
                    await this.setMode(message.mode);
                    return;
                case "setUp":
                    await this.setUpFromCard();
                    return;
                case "useWindowProfiles":
                    await this.useWindowProfiles();
                    return;
                case "signIn":
                    await this.env.signIn();
                    return;
                case "unityGatewaySignIn":
                    await this.env.unityGatewaySignIn();
                    return;
                case "unityGatewaySignOut":
                    await this.env.unityGatewaySignOut();
                    return;
                case "retry":
                    void this.setUpGenie();
                    return;
                case "copy":
                    await this.env.copy(message.text);
                    return;
                case "decide":
                    this.decide(message.approvalId, message.decision);
                    return;
                case "reviewProposed":
                    await this.reviewProposed(message.itemId, message.index);
                    return;
                case "reviewTurn":
                    await this.reviewTurn(message.turnId, message.index);
                    return;
                case "undo":
                    await this.undo(message.turnId, message.index);
                    return;
                case "openFile":
                    await this.env.openFile(path.resolve(this.env.cwd, message.file), message.line);
                    return;
            }
        } catch (error) {
            this.conversation.addError(messageOf(error));
            this.publishView();
        }
    }

    /**
     * Sends a message as a new turn: false when it isn't sent (a reply is running, the conversation is loading,
     * or Genie isn't ready), and the page keeps the text. The reply arrives through events.
     */
    send(text: string, withContext: boolean): boolean {
        const session = this.session;
        if (this.loadingHistory) {
            this.conversation.addNote(
                "Genie Code is opening a conversation: send the message once it has opened.",
            );
            this.publishView();
            return false;
        }
        if (this.busy || session === undefined || this.setup.kind !== "ready") {
            return false;
        }
        const context = withContext ? this.context : null;
        const prompt = context === null ? text : promptWithContext(text, context);
        this.conversation.addUser(text, context === null ? undefined : contextLabel(context));
        this.busy = true;
        this.turnDiff = undefined;
        this.turnCounts = { commands: 0, approvals: 0 };
        this.publishView();
        void this.startReply(session, prompt);
        return true;
    }

    private async startReply(session: GenieSession, prompt: string): Promise<void> {
        try {
            await this.ensureThread(session);
            await session.startTurn(prompt);
            if (this.stopPending) {
                this.stopPending = false;
                await this.interruptTurn();
            }
        } catch (error) {
            this.stopPending = false;
            if (error instanceof RequestTimeout && session.currentTurnId !== undefined) {
                // Genie has started the reply (its events came in): the panel stays busy, so Stop still ends it.
                this.conversation.addError(
                    `${error.message}. Genie has started the reply, so Stop ends it.`,
                );
            } else {
                this.busy = false;
                this.noteFailure(error);
            }
            this.publishView();
        }
    }

    /**
     * Shows a failed request as a note. A request Genie didn't answer in time is said so, and the panel
     * is usable again: the message can be sent again, or the conversation picked from the list.
     */
    private noteFailure(error: unknown): void {
        if (error instanceof RequestTimeout) {
            this.conversation.addError(
                `${error.message}. The panel is free again: send the message again, or open another conversation.`,
            );
            return;
        }
        this.conversation.addError(messageOf(error));
    }

    private async ensureThread(session: GenieSession): Promise<void> {
        if (session.currentThreadId !== undefined) {
            return;
        }
        if (this.threadId !== undefined) {
            const state = await session.resumeThread(this.threadId);
            this.adoptThread(state.id, state.mode, state.model);
            return;
        }
        // No mode chosen: the thread starts in Approve for me, the mode the panel shows. Genie's own default
        // for a new thread (no fields) is a read-only sandbox with the auto reviewer, which isn't one of the four.
        // Genie's answer names the thread's settings; an answer that names none keeps the mode the thread asked for.
        const requested = this.mode ?? DEFAULT_NEW_THREAD_MODE;
        const state = await session.startThread(requested);
        this.adoptThread(state.id, state.mode ?? requested, state.model);
    }

    /** A thread's settings are its mode now: one of the four, or undefined (Genie's default) for any other. */
    private adoptThread(id: string, mode: GenieMode | undefined, model: string | undefined): void {
        this.threadId = id;
        this.model = model ?? this.model;
        this.mode = mode;
    }

    /**
     * Stops the reply. Before Genie has started the turn there is no turn to
     * stop yet: the stop waits for it, rather than doing nothing.
     */
    async stop(): Promise<void> {
        if (!this.busy || this.session === undefined) {
            return;
        }
        if (this.session.currentTurnId === undefined) {
            this.stopPending = true;
            this.conversation.addNote("Stopping as soon as Genie starts the reply.");
            this.publishView();
            return;
        }
        await this.interruptTurn();
    }

    /** Asks Genie to stop the turn. A stop Genie doesn't confirm in time frees the panel, with a note. */
    private async interruptTurn(): Promise<void> {
        try {
            await this.session?.interrupt();
        } catch (error) {
            if (error instanceof RequestTimeout) {
                this.abandonTurn();
                this.conversation.addNote(
                    "Genie didn't confirm the stop, so the panel is free again. The reply may still be running in Genie.",
                    "error",
                );
            } else {
                this.conversation.addError(messageOf(error));
            }
        }
        this.publishView();
    }

    newConversation(): void {
        if (this.loadingHistory) {
            // The load would replace a new conversation with the one it opens, so the click is refused, as a send is.
            this.conversation.addNote(
                "Genie Code is opening a conversation: start a new one once it has opened.",
            );
            this.publishView();
            return;
        }
        if (this.busy) {
            this.conversation.addNote("Stop the reply first, to start a new conversation.");
            this.publishView();
            return;
        }
        this.session?.leaveThread();
        this.threadId = undefined;
        this.turnFiles.clear();
        this.conversation.reset();
        this.publishView();
    }

    /** Shows a conversation Genie kept in this folder, chosen from a list, and resumes it. */
    async openHistory(): Promise<void> {
        const session = this.session;
        if (session === undefined || this.setup.kind !== "ready") {
            this.env.notify(
                "Genie Code isn't ready yet, so there are no conversations to show. Its panel says what it needs.",
            );
            return;
        }
        if (this.busy) {
            this.conversation.addNote("Stop the reply first, to open another conversation.");
            this.publishView();
            return;
        }
        this.loadingHistory = true;
        this.publishView();
        try {
            await this.loadConversation(session);
        } finally {
            this.loadingHistory = false;
            this.publishView();
        }
    }

    private async loadConversation(session: GenieSession): Promise<void> {
        let threads: ThreadSummary[];
        try {
            threads = (await session.listThreads()).filter(
                (t) => t.cwd === undefined || t.cwd === this.env.cwd,
            );
        } catch (error) {
            this.noteFailure(error);
            this.publishView();
            return;
        }
        const picked = await this.env.pickThread(threads);
        if (picked === undefined) {
            return;
        }
        let state: ThreadState;
        let turns: TurnRecord[];
        try {
            state = await session.resumeThread(picked);
            turns = await session.readTurns(picked);
        } catch (error) {
            this.noteFailure(error);
            this.publishView();
            return;
        }
        this.turnFiles.clear();
        this.conversation.replay(turns);
        this.adoptThread(state.id, state.mode, state.model);
        this.publishView();
    }

    /**
     * Changes the thread's mode, and the mode new threads start with, once Genie accepts the change. Genie
     * refusing it is a note, and the mode stays as it was.
     */
    async setMode(mode: GenieMode): Promise<void> {
        if (this.session === undefined || this.session.currentThreadId === undefined) {
            // No thread yet: the next one starts with the mode. Set before the save is awaited, so a message sent
            // right after the choice starts its thread with it.
            this.mode = mode;
            await this.env.savedMode.set(mode);
            this.publishView();
            return;
        }
        try {
            await this.session.setMode(mode);
        } catch (error) {
            this.conversation.addNote(
                `Genie didn't change the permissions, so they are as they were: ${messageOf(error)}`,
                "error",
            );
            this.publishView();
            return;
        }
        this.mode = mode;
        await this.env.savedMode.set(mode);
        this.publishView();
    }

    /**
     * The card's button: writes the profiles it offers, the access profile first and then the default workspace,
     * and reads Genie's profiles again. A refusal is shown with Genie's message.
     */
    async setUpFromCard(): Promise<void> {
        const card = this.setup;
        const session = this.session;
        if (card.kind !== "confirmSetUp" || session === undefined || this.settingUp) {
            return;
        }
        this.settingUp = true;
        this.profileReads++;
        this.setSetup({ kind: "checking" });
        try {
            this.setup = await this.writeProfiles(session, card);
        } finally {
            this.settingUp = false;
            this.publishView();
        }
    }

    /**
     * The banner's button: changes the profiles that differ from the window's, after the user confirms. Nothing
     * is changed while a reply runs, or for a profile Genie refused.
     */
    async useWindowProfiles(): Promise<void> {
        const session = this.session;
        const change = this.banner()?.change;
        if (session === undefined || this.busy || change === undefined) {
            return;
        }
        if (
            !(await this.env.confirm(
                changeMessage(change, this.configFile()),
                changeAction(change),
            ))
        ) {
            return;
        }
        this.profileReads++;
        let failure: string | undefined;
        let refused = false;
        // The write that is running: a refusal names the sign-in its profile came from.
        let step: "access" | "default" = "access";
        try {
            if (change.access !== undefined) {
                await session.useProfile(change.access);
            }
            step = "default";
            if (change.default !== undefined) {
                await session.selectDefaultWorkspace(change.default);
            }
        } catch (error) {
            // Nothing after a refusal is written.
            failure = messageOf(error);
            if (error instanceof ProfileRefused) {
                refused = true;
                this.refusal = {
                    profile: error.profile,
                    message: failure,
                    source: step === "access" ? this.sourceOf(error.profile) : "workspace",
                };
            }
        }
        const workspaces = await session.workspaces();
        this.genie = workspaces;
        this.setup = this.setupFor(workspaces);
        if (failure !== undefined) {
            // A refusal is shown once, in the banner. Any other failure, or a refusal the banner doesn't show, is a note.
            if (!refused || this.mismatch()?.refused === undefined) {
                this.conversation.addNote(failure, "error");
            }
        } else if (change.access !== undefined && workspaces.access.profile !== change.access) {
            this.conversation.addNote(acceptedButNotShown(change.access), "error");
        } else if (change.default !== undefined && workspaces.default.profile !== change.default) {
            this.conversation.addNote(acceptedButNotShown(change.default), "error");
        }
        this.publishView();
    }

    /**
     * Writes the profiles a card offers, and reads Genie's profiles back. Returns the state to show. A refusal is
     * named for the sign-in it came from, and what the card offered is never offered again after a click that
     * Genie didn't confirm: the state says why instead.
     */
    private async writeProfiles(session: GenieSession, card: ProfileChange): Promise<SetupView> {
        if (card.access !== undefined) {
            try {
                await session.useProfile(card.access);
            } catch (error) {
                return error instanceof ProfileRefused
                    ? this.signInRefused(card.access, error.message)
                    : this.stoppedBy(error);
            }
        }
        if (card.default !== undefined) {
            try {
                await session.selectDefaultWorkspace(card.default);
            } catch (error) {
                return error instanceof ProfileRefused
                    ? { kind: "defaultRefused", profile: card.default, message: error.message }
                    : this.stoppedBy(error);
            }
        }
        let workspaces: GenieWorkspaces;
        try {
            workspaces = await session.workspaces();
        } catch (error) {
            return this.stoppedBy(error);
        }
        this.genie = workspaces;
        // Genie confirmed what the card set, but its next read doesn't show it: a refusal, not the card again.
        if (card.access !== undefined && workspaces.access.profile !== card.access) {
            return this.signInRefused(card.access, acceptedButNotShown(card.access), true);
        }
        if (card.default !== undefined && workspaces.default.profile !== card.default) {
            return {
                kind: "defaultRefused",
                profile: card.default,
                message: acceptedButNotShown(card.default),
            };
        }
        return this.setupFor(workspaces);
    }

    /**
     * The state for a refused access profile, named for the sign-in it came from (see `sourceOf`). `accepted` is for a
     * profile Genie confirmed whose settings don't show it: the state says it wasn't saved.
     */
    private signInRefused(profile: string, message: string, accepted = false): SetupView {
        const source = this.sourceOf(profile);
        return {
            kind: "signInRefused",
            profile,
            source,
            message,
            ...(this.signOutOffered(profile, source) ? { signOut: true } : {}),
            ...(accepted ? { accepted: true as const } : {}),
        };
    }

    /** The sign-in a profile came from: Unity Gateway's when Unity Gateway signs in with it, else the workspace connection's. */
    private sourceOf(profile: string): ProfileSource {
        return this.env.unityGatewayProfile() === profile ? "unityGateway" : "workspace";
    }

    /** Signing out of Unity Gateway is offered only for its profile, and only when the workspace connection has another one: the models would use that. */
    private signOutOffered(profile: string, source: ProfileSource): boolean {
        const workspace = this.env.workspaceProfile();
        return source === "unityGateway" && workspace !== undefined && workspace !== profile;
    }

    /** A refusal the banner shows, with the actions for its sign-in. */
    private refusalView(refusal: RefusedProfile): ProfileRefusal {
        const signOut = this.signOutOffered(refusal.profile, refusal.source);
        return {
            profile: refusal.profile,
            source: refusal.source,
            message: refusal.message,
            ...(signOut ? { signOut: true } : {}),
        };
    }

    /**
     * The setup state for Genie's profiles against the window's. Nothing is written here. Without an access
     * profile Genie can't run: the card offers the window's (Unity Gateway's for models when signed in), and the
     * default too when Genie has none. Otherwise the card offers the default workspace when Genie lacks one.
     */
    private setupFor(genie: GenieWorkspaces): SetupView {
        const expected = this.expected();
        if (genie.access.profile === undefined) {
            if (expected.access === undefined) {
                return { kind: "needsSignIn" };
            }
            // Genie's own default is left as it is when it has one.
            return this.offer({
                access: expected.access,
                ...(genie.default.profile === undefined && expected.default !== undefined
                    ? { default: expected.default }
                    : {}),
            });
        }
        if (genie.default.profile === undefined && expected.default !== undefined) {
            return this.offer({ default: expected.default });
        }
        return { kind: "ready" };
    }

    private offer(change: ProfileChange): SetupView {
        return {
            kind: "confirmSetUp",
            ...change,
            summary: setUpSummary(change),
            configFile: this.configFile(),
        };
    }

    /** The profiles the window expects Genie to use: Unity Gateway's for models when signed in, else the workspace's. The default is the workspace's. */
    private expected(): ProfileChange {
        const workspace = this.env.workspaceProfile();
        const access = this.env.unityGatewayProfile() ?? workspace;
        return {
            ...(access === undefined ? {} : { access }),
            ...(workspace === undefined ? {} : { default: workspace }),
        };
    }

    /** Where a change is written: Genie's config in `GENIE_HOME` when Genie's environment sets it, else in `~/.genie`. */
    private configFile(): string {
        const home = this.env.childEnv().GENIE_HOME;
        return home === undefined || home === ""
            ? "~/.genie/config.toml"
            : path.join(home, "config.toml");
    }

    /** The banner, as the view shows it. Undefined when Genie's profiles are the window's, or Genie hasn't said. */
    private mismatch(): ProfileMismatch | undefined {
        return this.banner()?.mismatch;
    }

    /**
     * The banner: Genie's profiles that differ from the window's, or that Genie lacks, and what its button sets.
     * The button leaves out a profile Genie refused, which is shown with Genie's message instead. `change` is
     * undefined when every difference was refused.
     */
    private banner():
        | { readonly mismatch: ProfileMismatch; readonly change: ProfileChange | undefined }
        | undefined {
        const genie = this.genie;
        if (genie === undefined) {
            return undefined;
        }
        const expected = this.expected();
        const access = differing(genie.access.profile, expected.access);
        const workspace = differing(genie.default.profile, expected.default);
        if (access === undefined && workspace === undefined) {
            return undefined;
        }
        const refusal = this.refusal;
        const refused = (diff: ProfileDiff | undefined): boolean =>
            refusal !== undefined && diff?.expected === refusal.profile;
        const offered = changeOf({
            ...(access === undefined || refused(access) ? {} : { access }),
            ...(workspace === undefined || refused(workspace) ? {} : { default: workspace }),
        });
        const change =
            offered.access === undefined && offered.default === undefined ? undefined : offered;
        const shown =
            refusal !== undefined && (refused(access) || refused(workspace)) ? refusal : undefined;
        return {
            mismatch: {
                ...(access === undefined ? {} : { access }),
                ...(workspace === undefined ? {} : { default: workspace }),
                ...(change === undefined ? {} : { action: changeAction(change) }),
                ...(shown === undefined ? {} : { refused: this.refusalView(shown) }),
            },
            change,
        };
    }

    /**
     * The setup state for a request that failed. A process that exited said what stopped it, with its last
     * lines, and a request that failed because of that keeps it; otherwise, the request's message.
     */
    private stoppedBy(error: unknown): SetupView {
        if (this.exit !== undefined) {
            return exitedView(this.exit);
        }
        const tail = this.session?.stderrTail() ?? "";
        return {
            kind: "stopped",
            message: messageOf(error),
            ...(tail === "" ? {} : { detail: tail }),
        };
    }

    /**
     * A sign-in changed: Genie's profiles are read again, so a profile it lacks shows as missing. A card or a
     * sign-in prompt that is showing follows what Genie has. A ready page stays ready: what differs, or is
     * missing, is its banner.
     */
    private profilesChanged(): void {
        // Genie's message for a refused profile says to sign in again under it: a sign-in change ends the refusal.
        this.refusal = undefined;
        const session = this.session;
        const kind = this.setup.kind;
        if (
            session === undefined ||
            this.settingUp ||
            (kind !== "ready" && kind !== "confirmSetUp" && kind !== "needsSignIn")
        ) {
            this.publishView();
            return;
        }
        const read = ++this.profileReads;
        void session.workspaces().then(
            (workspaces) => {
                if (read !== this.profileReads || session !== this.session) {
                    return;
                }
                this.genie = workspaces;
                this.setup = this.afterProfileChange(workspaces);
                this.publishView();
            },
            (error: unknown) => {
                this.env.log(
                    `Genie's profiles weren't read after a sign-in changed: ${messageOf(error)}`,
                );
            },
        );
    }

    /**
     * The setup once Genie's profiles are read again. A card or a sign-in prompt follows the table. A ready page
     * stays ready, unless Genie has no access profile and the window has none to offer: then it's the prompt.
     */
    private afterProfileChange(workspaces: GenieWorkspaces): SetupView {
        if (this.setup.kind !== "ready") {
            return this.setupFor(workspaces);
        }
        return workspaces.access.profile === undefined && this.expected().access === undefined
            ? { kind: "needsSignIn" }
            : { kind: "ready" };
    }

    decide(approvalId: string | number, decision: "accept" | "acceptForSession" | "decline"): void {
        const pending = this.session?.pendingApprovals.find(
            (a) => String(a.approvalId) === String(approvalId),
        );
        if (pending === undefined) {
            // A card still on the page for an approval Genie no longer waits for: its answer is refused, with a note.
            if (this.conversation.find(`approval-${approvalId}`)?.kind === "approval") {
                this.conversation.addNote(
                    "This approval is no longer waiting for an answer, so it wasn't sent.",
                    "error",
                );
                this.publishView();
            }
            return;
        }
        // The page doesn't offer "for this session" for a kind that is answered each time; the check is here too.
        if (decision === "acceptForSession" && !allowsSession(pending)) {
            this.conversation.addNote(
                "This approval is answered each time: Approve or Decline.",
                "error",
            );
            this.publishView();
            return;
        }
        this.answer(pending, decision);
    }

    private answer(approval: PendingApproval, decision: ApprovalDecision): void {
        const state: ApprovalState =
            decision === "accept"
                ? "approved"
                : decision === "acceptForSession"
                  ? "approvedForSession"
                  : decision === "cancel"
                    ? "cancelled"
                    : "declined";
        this.session?.decide(approval.approvalId, decision);
        const item = this.conversation.find(`approval-${approval.approvalId}`);
        if (item?.kind === "approval") {
            this.conversation.add({ ...item, state });
        }
        this.env.telemetry.approval({
            kind: approval.kind,
            decision,
            mode: this.mode ?? "genieDefault",
        });
    }

    async reviewProposed(targetId: string, index: number): Promise<void> {
        const target = this.conversation.find(targetId);
        const file = target?.kind === "edit" ? target.files[index] : undefined;
        if (file !== undefined) {
            await this.env.reviewProposed({
                path: path.resolve(this.env.cwd, file.path),
                diff: file.diff,
            });
        }
    }

    async reviewTurn(turnId: string, index: number): Promise<void> {
        const file = this.turnFiles.get(turnId)?.[index];
        if (file !== undefined) {
            await this.env.reviewTurn(file);
        }
    }

    /** Undoes one file of a turn, or all of its files still as Genie left them, or left for unsaved edits. Not while a reply runs. */
    async undo(turnId: string, index?: number): Promise<void> {
        const files = this.turnFiles.get(turnId);
        const item = this.conversation.find(`changes-${turnId}`);
        if (files === undefined || item?.kind !== "changes") {
            return;
        }
        if (this.busy) {
            this.conversation.addNote("Stop the reply first, to undo its changes.");
            this.publishView();
            return;
        }
        const chosen =
            index === undefined
                ? files.map((_, i) => i).filter((i) => canUndo(item.files[i]?.undo))
                : [index];
        const targets = chosen.flatMap((i) =>
            files[i] === undefined ? [] : [{ i, file: files[i] }],
        );
        if (targets.length === 0) {
            return;
        }
        const results = await this.env.undo(targets.map((t) => t.file));
        const next = item.files.map((row, i) => {
            const at = targets.findIndex((t) => t.i === i);
            const outcome = at === -1 ? undefined : results[at];
            // A file VS Code didn't change keeps its Undo: the note's "Try again" is that button.
            return outcome === undefined || outcome === "failed" ? row : { ...row, undo: outcome };
        });
        this.conversation.add({ ...item, files: next });
        if (results.includes("changed")) {
            this.conversation.addNote(
                "Some files changed since Genie's edit, so they were left as they are. Undo those in the editor.",
                "error",
            );
        }
        if (results.includes("unsaved")) {
            this.conversation.addNote(
                "Some files have unsaved edits in the editor, so they were left as they are. Save or discard those edits, then undo again.",
                "error",
            );
        }
        if (results.includes("failed")) {
            this.conversation.addNote(
                "VS Code didn't apply the undo, so the files were left as they are. Try again.",
                "error",
            );
        }
    }

    private setSetup(setup: SetupView): void {
        this.setup = setup;
        this.publishView();
    }

    /** The whole state, for a page that has just said it's ready. */
    view(): PageView {
        const mode =
            this.mode ?? (this.threadId === undefined ? DEFAULT_NEW_THREAD_MODE : undefined);
        const genie = this.genie;
        const mismatch = this.mismatch();
        return {
            setup: this.setup,
            ...(genie?.access.profile !== undefined ? { profile: genie.access.profile } : {}),
            ...(genie?.access.host !== undefined ? { host: genie.access.host } : {}),
            ...(genie?.default.profile !== undefined
                ? { defaultProfile: genie.default.profile }
                : {}),
            ...(genie?.default.host !== undefined ? { defaultHost: genie.default.host } : {}),
            ...(this.model !== undefined ? { model: this.model } : {}),
            // Before a thread exists, the mode in effect is the one Genie gives a new thread: "Approve for me" in 0.6.0.
            ...(mode !== undefined ? { mode } : {}),
            modes: GENIE_MODES.map(({ id, label, summary, description }) => ({
                id,
                label,
                summary,
                description,
            })),
            messageLimit: MAX_MESSAGE_LENGTH,
            ...(mismatch !== undefined ? { mismatch } : {}),
            ...(this.newerGenie !== undefined ? { newerGenie: this.newerGenie } : {}),
            busy: this.busy,
            context: this.context,
            items: this.conversation.all,
            empty:
                this.setup.kind === "ready" &&
                this.conversation.all.length === 0 &&
                !this.loadingHistory,
        };
    }

    private publishView(): void {
        this.publish({ type: "view", view: this.view() });
    }

    private publish(message: PageOut): void {
        for (const surface of this.surfaces) {
            surface.post(message);
        }
    }
}

/** The mode a new thread starts with when none was chosen: the one the panel shows (see `view`). */
const DEFAULT_NEW_THREAD_MODE: GenieMode = "approveForMe";

/** The rows of a turn's changes card. A binary change can't be undone or reviewed here. */
function rows(files: readonly TurnFile[]): TurnFileRow[] {
    return files.map((f) => ({
        name: f.name,
        added: f.added,
        removed: f.removed,
        change: f.change,
        undo: f.change === "binary" ? "unsupported" : "available",
    }));
}

/** Whether "Allow for this session" is offered: Genie's command kinds that must be answered each time aren't. */
function allowsSession(approval: PendingApproval): boolean {
    return approval.commandKind !== "humanCommand" && approval.commandKind !== "writeStdin";
}

/** A change of Genie's profiles: the access profile and the default workspace, each only when it is to be set. */
interface ProfileChange {
    readonly access?: string;
    readonly default?: string;
}

/** A profile Genie refused in a banner's change, and the sign-in it came from. */
interface RefusedProfile {
    readonly profile: string;
    readonly source: ProfileSource;
    readonly message: string;
}

/** The diff, when the window expects a profile and Genie's is another one, or none. */
function differing(
    current: string | undefined,
    expected: string | undefined,
): ProfileDiff | undefined {
    if (expected === undefined || current === expected) {
        return undefined;
    }
    return current === undefined ? { expected } : { current, expected };
}

/** What a banner's change sets: the window's profile wherever Genie's differs. */
function changeOf(pairs: Pick<ProfileMismatch, "access" | "default">): ProfileChange {
    return {
        ...(pairs.access === undefined ? {} : { access: pairs.access.expected }),
        ...(pairs.default === undefined ? {} : { default: pairs.default.expected }),
    };
}

/** The banner's button, and the confirmation's: the one profile it sets, or both. */
function changeAction(change: ProfileChange): string {
    if (change.access !== undefined && change.default !== undefined) {
        return "Use these profiles";
    }
    return `Use ${change.access ?? change.default ?? ""}`;
}

/** What a change does, in words: the card's summary, and the start of the confirmation. */
function setUpSummary({ access, default: workspace }: ProfileChange): string {
    const jobs = "for workspace work (jobs, bundle deploys and MCP servers)";
    if (workspace === undefined) {
        return `Genie Code will use ${access ?? ""} for its models.`;
    }
    if (access === undefined) {
        return `Genie Code will use ${workspace} ${jobs}.`;
    }
    return access === workspace
        ? `Genie Code will use ${access} for its models and for workspace work (jobs, bundle deploys and MCP servers).`
        : `Genie Code will use ${access} for its models and ${workspace} ${jobs}.`;
}

/** The confirmation before a banner's change: what it sets, and where Genie keeps it. */
function changeMessage(change: ProfileChange, configFile: string): string {
    return `${setUpSummary(change)} Genie saves this in its config (${configFile}), which its terminal app uses too.`;
}

/** The `major.minor` of a version: the note says what the panel was tested with at that level. */
function majorMinor(version: string): string {
    return version.split(".").slice(0, 2).join(".");
}

/** The setup state for a process that stopped: its exit's message, and the last lines it printed. */
function exitedView(exit: ServerExit): SetupView {
    return {
        kind: "stopped",
        message: exit.error ?? `Genie Code stopped (exit code ${exit.code ?? "unknown"}).`,
        ...(exit.stderr === "" ? {} : { detail: exit.stderr }),
    };
}

/** What a profile Genie confirmed, but whose next read doesn't show, is: a refusal the panel reports. */
function acceptedButNotShown(profile: string): string {
    return `Genie Code accepted ${profile}, but its settings don't show it.`;
}

/** An error's message: Genie's own, for a failed request. */
function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** A file Undo can act on: as Genie left it, or left as it was because the editor had unsaved edits (the note says to undo again). */
function canUndo(state: string | undefined): boolean {
    return state === "available" || state === "unsaved";
}

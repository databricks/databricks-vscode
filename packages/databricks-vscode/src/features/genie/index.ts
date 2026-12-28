import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { env as editorEnv, Position, Range, Uri, window, workspace, type TextEditor } from "vscode";
import { SIGN_IN } from "../../kernel/connection/commands";
import { EXPERIMENTS, optedInto } from "../../kernel/experiments";
import { UNITY_GATEWAY_SIGN_IN, UNITY_GATEWAY_SIGN_OUT } from "../../kernel/unity-gateway/commands";
import type { Feature, FeatureContext, SessionSupport } from "../../kernel/feature";
import { detectGenie, GENIE_DOCS_URL } from "../../kernel/genie/install";
import { genieEnv } from "../../kernel/genie/env";
import { genieLocations } from "../../kernel/genie/locate";
import type { ThreadSummary } from "../../kernel/genie/session";
import { contextKey } from "../../platform/contextKeys";
import { disposeAll, type Disposable } from "../../platform/event";
import { WebviewHost, WebviewViewHost } from "../../platform/ui/WebviewHost";
import { GenieChat, type GenieEnvironment } from "./chat";
import { threadLabel } from "./context";
import { GenieSection } from "./GenieSection";
import { ReviewContent, REVIEW_SCHEME, reviewProposed, reviewTurn, undoFiles } from "./review";
import { geniePage, geniePageRoots, loadGeniePage, type GeniePageAssets } from "./page";
import { PageMessage, type EditorContext, type PageOut } from "./pageProtocol";
import { GENIE_MODE, savedMode } from "./state";
import { GENIE_APPROVAL, GENIE_TURN } from "./telemetry";
import { openGenieTerminal, type GenieTerminalEnvironment } from "./terminal";

/** The side bar view, and the editor tab's panel type. */
const GENIE_VIEW = "genieChatView";
const NEW_CONVERSATION = "databricks.genie.newConversation";
const CONVERSATIONS = "databricks.genie.conversations";
const OPEN_IN_EDITOR = "databricks.genie.openInEditor";
const OPEN_IN_TERMINAL = "databricks.genie.openInTerminal";

/** The experiment that shows the panel: off by default, so Genie isn't found, set up or started until it is on. */
const OPT_IN = "views.genie";

/** The panel shows: `views.genie` is in `databricks.experiments.optInto`. Its views and commands are hidden without it. */
export const SHOW_GENIE_VIEW = contextKey<boolean>("databricks.feature.views.genie");

const OFF_MESSAGE =
    "Genie Code is off. To use it, add views.genie to the databricks.experiments.optInto setting.";

/** A session window's compute has no `genie` with the user's sign-in, so the panel isn't there. */
const UNAVAILABLE_HERE: SessionSupport = {
    unavailable:
        "Genie Code runs genie on this computer, with its own sign-in, and a session window has neither.",
    instead: "Open the folder in a local window to use Genie Code.",
};

/**
 * Genie Code in VS Code: a panel in the secondary side bar, or in an editor
 * tab, that drives `genie app-server` (`kernel/genie`). The process starts
 * when the panel is first shown, and stops with the window.
 */
export const genie: Feature = {
    id: "genie",
    contextKeys: [SHOW_GENIE_VIEW],
    telemetryEvents: [GENIE_TURN, GENIE_APPROVAL],
    session: {
        [GENIE_VIEW]: UNAVAILABLE_HERE,
        [NEW_CONVERSATION]: UNAVAILABLE_HERE,
        [CONVERSATIONS]: UNAVAILABLE_HERE,
        [OPEN_IN_EDITOR]: UNAVAILABLE_HERE,
        [OPEN_IN_TERMINAL]: UNAVAILABLE_HERE,
    },

    register(ctx) {
        const { kernel } = ctx;
        const folder = workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
        const extensionPath = path.dirname(kernel.extension.asAbsolutePath("package.json"));
        const review = new ReviewContent();
        const chat = new GenieChat(environment(ctx, folder, review));
        ctx.subscriptions.push(chat);
        const on = () => optedInto(kernel.settings, OPT_IN);
        ctx.subscriptions.push(
            workspace.registerTextDocumentContentProvider(REVIEW_SCHEME, review),
        );

        let assetsLoad: Promise<GeniePageAssets> | undefined;
        const assets = () => (assetsLoad ??= loadGeniePage(extensionPath));
        const pageFailed = (error: unknown) =>
            ctx.log.warn("Genie Code's page couldn't be loaded", error);

        // The side bar view: VS Code resolves it when it is first shown, and renders the page into it.
        const view = new WebviewViewHost<PageMessage, PageOut>({
            viewType: GENIE_VIEW,
            localResourceRoots: () => geniePageRoots(extensionPath),
            messages: PageMessage,
            log: ctx.log,
        });
        chat.attach(view);
        ctx.subscriptions.push(
            view,
            window.registerWebviewViewProvider(
                GENIE_VIEW,
                {
                    resolveWebviewView: (webviewView) => {
                        view.resolveWebviewView(webviewView);
                        assets()
                            .then((loaded) => {
                                const page = geniePage(loaded, "view", (uri) =>
                                    view.asWebviewUri(uri),
                                );
                                if (page !== undefined) {
                                    view.render(page);
                                }
                            })
                            .catch(pageFailed);
                    },
                },
                { webviewOptions: { retainContextWhenHidden: true } },
            ),
        );

        // The same page in an editor tab, with the same conversation.
        let panel: WebviewHost<PageMessage, PageOut> | undefined;
        const openInEditor = () => {
            if (panel !== undefined) {
                panel.reveal();
                return;
            }
            const host = new WebviewHost<PageMessage, PageOut>({
                viewType: `${GENIE_VIEW}.editor`,
                title: "Genie Code",
                localResourceRoots: geniePageRoots(extensionPath),
                messages: PageMessage,
                log: ctx.log,
            });
            panel = host;
            const detach = chat.attach(host);
            host.onDidDispose(() => {
                detach.dispose();
                panel = undefined;
            });
            assets()
                .then((loaded) => {
                    const page = geniePage(loaded, "editor", (uri) => host.asWebviewUri(uri));
                    if (page !== undefined) {
                        host.render(page);
                    }
                })
                .catch(pageFailed);
        };
        ctx.subscriptions.push({ dispose: () => panel?.dispose() });

        // Turning the panel off (or on) takes effect at once: its context key shows or hides the views and
        // commands, and turning it off ends the session. Where the editor's side bar can't hold the panel, its row
        // in Models & AI tools reveals it, while the panel is on.
        let row: Disposable | undefined;
        const showPanel = () => {
            const shown = on();
            void kernel.contextKeys.set(SHOW_GENIE_VIEW, shown);
            if (shown) {
                if (
                    row === undefined &&
                    kernel.capabilities.genie &&
                    !kernel.capabilities.secondarySideBar
                ) {
                    row = ctx.sections.add(new GenieSection());
                }
                return;
            }
            row?.dispose();
            row = undefined;
            chat.endSession();
            panel?.dispose();
        };
        ctx.subscriptions.push(kernel.settings.onDidChange(EXPERIMENTS, showPanel), {
            dispose: () => row?.dispose(),
        });
        showPanel();

        // A command runs only while the panel is on: it is hidden from the palette otherwise, but can still be run.
        const whenOn = (run: () => void | Promise<void>) => () => {
            if (!on()) {
                void window.showInformationMessage(OFF_MESSAGE);
                return undefined;
            }
            return run();
        };
        ctx.commands.register(
            NEW_CONVERSATION,
            whenOn(() => chat.newConversation()),
        );
        ctx.commands.register(
            CONVERSATIONS,
            whenOn(() => chat.openHistory()),
        );
        ctx.commands.register(
            OPEN_IN_EDITOR,
            whenOn(() => openInEditor()),
        );
        // Genie's own terminal app, with the window's profiles: separate from the panel's session.
        ctx.commands.register(
            OPEN_IN_TERMINAL,
            whenOn(() => openGenieTerminal(terminalEnvironment(ctx, folder))),
        );

        // The editor's selection, offered as context in the panel.
        const sendContext = () => chat.setContext(editorContext(folder));
        ctx.subscriptions.push(
            window.onDidChangeActiveTextEditor(sendContext),
            window.onDidChangeTextEditorSelection(sendContext),
        );
        sendContext();
    },
};

/** Where `genie` is looked for on this machine, for the environment Genie runs in. */
function genericLocations(
    processes: FeatureContext["kernel"]["processes"],
    env: Readonly<Record<string, string>>,
) {
    return genieLocations(processes, env, {
        home: os.homedir(),
        ...(env.GENIE_INSTALL_DIR !== undefined ? { installDir: env.GENIE_INSTALL_DIR } : {}),
        ...(env.GENIE_HOME !== undefined && env.GENIE_HOME !== ""
            ? { genieHome: env.GENIE_HOME }
            : {}),
        platform: process.platform,
        exists: existsSync,
        join: (dir, name) => path.join(dir, name),
    });
}

/** Looks for `genie` and checks its version, in Genie's environment. */
function detect(kernel: FeatureContext["kernel"]) {
    const env = genieEnv(kernel.childEnv());
    return detectGenie(genericLocations(kernel.processes, env));
}

/** What "Open Genie Code in terminal" needs: the window's sign-ins, as the panel reads them. */
function terminalEnvironment(ctx: FeatureContext, folder: string): GenieTerminalEnvironment {
    const kernel = ctx.kernel;
    return {
        folder,
        platform: process.platform,
        home: os.homedir(),
        iconPath: {
            light: Uri.file(kernel.extension.asAbsolutePath("resources/light/logo.svg")),
            dark: Uri.file(kernel.extension.asAbsolutePath("resources/dark/logo.svg")),
        },
        detect: () => detect(kernel),
        childEnv: () => kernel.childEnv(),
        unityGateway: () =>
            kernel.unityGateway.available ? kernel.unityGateway.connection : undefined,
        workspace: () => kernel.connection.connection,
        signIn: async () => {
            await ctx.commands.execute(SIGN_IN, undefined);
        },
        copy: async (text) => {
            await editorEnv.clipboard.writeText(text);
        },
        openDocs: async () => {
            await editorEnv.openExternal(Uri.parse(GENIE_DOCS_URL));
        },
        log: ctx.log,
    };
}

function environment(ctx: FeatureContext, cwd: string, review: ReviewContent): GenieEnvironment {
    const kernel = ctx.kernel;
    return {
        cwd,
        processes: kernel.processes,
        version: kernel.extension.version,
        platform: process.platform,
        detect: () => detect(kernel),
        childEnv: () => genieEnv(kernel.childEnv()),
        log: (line) => ctx.log.debug(line),
        unityGatewayProfile: () =>
            kernel.unityGateway.available ? kernel.unityGateway.connection?.profile : undefined,
        workspaceProfile: () => kernel.connection.connection?.profile,
        onProfilesChanged: (listener) => {
            // A sign-in that is still connecting isn't a change yet: the listener runs once it has settled.
            const settled = (state: { readonly status: string }) => {
                if (state.status !== "connecting") {
                    listener();
                }
            };
            const subscriptions = [
                kernel.connection.state.onDidChange(settled),
                kernel.unityGateway.state.onDidChange(settled),
            ];
            return { dispose: () => disposeAll(subscriptions) };
        },
        signIn: async () => {
            await ctx.commands.execute(SIGN_IN, undefined);
        },
        unityGatewaySignIn: async () => {
            await ctx.commands.execute(UNITY_GATEWAY_SIGN_IN, undefined);
        },
        unityGatewaySignOut: async () => {
            await ctx.commands.execute(UNITY_GATEWAY_SIGN_OUT, undefined);
        },
        confirm: async (message, action) =>
            (await window.showWarningMessage(message, { modal: true }, action)) === action,
        savedMode: {
            get: () => savedMode(kernel.state.get(GENIE_MODE)),
            set: (mode) => kernel.state.set(GENIE_MODE, mode),
        },
        openFile: async (file, line) => {
            const at = new Position(Math.max(0, (line ?? 1) - 1), 0);
            await window.showTextDocument(Uri.file(file), {
                selection: new Range(at, at),
                preview: true,
            });
        },
        reviewProposed: (file) => reviewProposed(review, file),
        reviewTurn: (file) => reviewTurn(review, file),
        undo: undoFiles,
        copy: async (text) => {
            await editorEnv.clipboard.writeText(text);
        },
        notify: (message) => {
            void window.showInformationMessage(message);
        },
        pickThread: async (threads) => {
            if (threads.length === 0) {
                void window.showInformationMessage(
                    "Genie Code has no conversations in this folder yet.",
                );
                return undefined;
            }
            const picked = await window.showQuickPick(
                threads.map((thread: ThreadSummary) => ({
                    label: threadLabel(thread.preview),
                    ...(thread.updatedAt !== undefined
                        ? { description: new Date(thread.updatedAt * 1000).toLocaleString() }
                        : {}),
                    threadId: thread.id,
                })),
                { placeHolder: "Resume a Genie Code conversation" },
            );
            return picked?.threadId;
        },
        telemetry: {
            turn: (props) => ctx.telemetry.record(GENIE_TURN, props),
            approval: (props) => ctx.telemetry.record(GENIE_APPROVAL, props),
        },
    };
}

/** The active editor's file and selection, relative to the folder, or null when it isn't a file in the folder. */
function editorContext(folder: string): EditorContext | null {
    const editor: TextEditor | undefined = window.activeTextEditor;
    if (folder === "" || editor === undefined || editor.document.uri.scheme !== "file") {
        return null;
    }
    const relative = path.relative(folder, editor.document.uri.fsPath);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
        return null;
    }
    const selection = editor.selection;
    return {
        file: relative.split(path.sep).join("/"),
        startLine: selection.start.line + 1,
        endLine: selection.end.line + 1,
        hasSelection: !selection.isEmpty,
    };
}

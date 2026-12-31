import { randomBytes } from "node:crypto";
import {
    Uri,
    ViewColumn,
    window,
    type Disposable,
    type Event,
    type WebviewPanel,
    type WebviewView,
} from "vscode";
import type { ZodType } from "zod";
import { Emitter } from "../event";
import type { Logger } from "../log";

/**
 * Two hosts for our own pages, sharing one security policy: `WebviewHost`
 * owns a panel it creates (an editor tab, or the job and Unity Catalog
 * panels), and `WebviewViewHost` shows a page in a view VS Code creates and
 * resolves for us, such as a side bar view. Both check the page's messages
 * the same way and render the same `WebviewPage` (`renderPage`).
 */

export interface WebviewHostOptions<In> {
    readonly viewType: string;
    readonly title: string;
    /** Folders the page may load files from: images, through `asWebviewUri`. */
    readonly localResourceRoots: readonly Uri[];
    /** Every message from the page is parsed with it; a message that doesn't parse is logged and dropped. */
    readonly messages: ZodType<In>;
    readonly log: Logger;
}

/**
 * What a view needs: no title, which VS Code gives the view from its contribution. Its folders are
 * a function when they are found only once the view is resolved (a module's files, which a test's
 * extension path lacks), and are called then.
 */
export type WebviewViewHostOptions<In> = Omit<
    WebviewHostOptions<In>,
    "title" | "localResourceRoots"
> & {
    readonly localResourceRoots: readonly Uri[] | (() => readonly Uri[]);
};

/** What `render` puts into the page's template. */
export interface WebviewPage {
    /**
     * The HTML, with `<!--CSP-->` in its head, and `<!--STYLES-->` and
     * `<!--SCRIPTS-->` where the styles and scripts go.
     */
    readonly template: string;
    /** Stylesheets, as URIs from `asWebviewUri`, linked before the inline styles. */
    readonly links?: readonly string[];
    readonly styles?: readonly string[];
    /** Inline scripts, run in order. Each gets the page's nonce. */
    readonly scripts?: readonly string[];
    /** Globals set before the scripts run, as `window[name] = value`. */
    readonly globals?: Readonly<Record<string, unknown>>;
    /**
     * Sources added to the policy, by directive, for a page that embeds
     * content it doesn't control (the job page's exported notebook).
     */
    readonly csp?: Readonly<Record<string, readonly string[]>>;
}

/** What a page controller needs from a surface that shows its page: a panel or a view. */
export interface PageSurface<In, Out> {
    readonly onMessage: Event<In>;
    readonly onDidDispose: Event<void>;
    readonly visible: boolean;
    render(page: WebviewPage): void;
    post(message: Out): void;
}

/**
 * A webview panel with a content security policy:
 * scripts run only with the page's nonce, nothing loads from outside the
 * local resource roots, and the page can't reach the network. Messages from
 * the page are untrusted, so each one is validated before `onMessage` sees it.
 */
export class WebviewHost<In, Out> implements PageSurface<In, Out>, Disposable {
    private readonly panel: WebviewPanel;
    private readonly received = new Emitter<In>();
    private readonly disposed = new Emitter<void>();
    private readonly subscriptions: Disposable[] = [];
    private isDisposed = false;
    readonly onMessage: Event<In> = this.received.event;
    readonly onDidDispose: Event<void> = this.disposed.event;

    constructor(private readonly options: WebviewHostOptions<In>) {
        this.panel = window.createWebviewPanel(
            options.viewType,
            options.title,
            { viewColumn: ViewColumn.Beside, preserveFocus: true },
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [...options.localResourceRoots],
            },
        );
        this.subscriptions.push(
            this.panel.webview.onDidReceiveMessage((message: unknown) => this.receive(message)),
            this.panel.onDidDispose(() => {
                this.isDisposed = true;
                this.disposed.fire();
                this.release();
            }),
        );
    }

    get title(): string {
        return this.panel.title;
    }

    set title(value: string) {
        this.panel.title = value;
    }

    get visible(): boolean {
        return !this.isDisposed;
    }

    /** The page's URI for a file under one of the local resource roots. */
    asWebviewUri(uri: Uri): string {
        return this.panel.webview.asWebviewUri(uri).toString();
    }

    /** Sets the page's HTML, with a fresh nonce. */
    render(page: WebviewPage): void {
        this.panel.webview.html = renderPage(page, this.panel.webview.cspSource);
    }

    post(message: Out): void {
        if (!this.isDisposed) {
            void this.panel.webview.postMessage(message);
        }
    }

    reveal(): void {
        this.panel.reveal(undefined, true);
    }

    dispose(): void {
        if (!this.isDisposed) {
            this.panel.dispose();
        }
        this.release();
    }

    private receive(message: unknown) {
        const parsed = parsePageMessage(this.options, message);
        if (parsed !== undefined) {
            this.received.fire(parsed);
        }
    }

    private release() {
        this.subscriptions.splice(0).forEach((s) => s.dispose());
        this.received.dispose();
        this.disposed.dispose();
    }
}

/**
 * A page in a view of the side bar or the panel area. VS Code resolves the
 * view when it is first shown, and again when the view is moved; the page
 * is rendered into each resolution. Pass the host as the view's provider:
 * `window.registerWebviewViewProvider(viewType, host, {webviewOptions: {retainContextWhenHidden: true}})`.
 */
export class WebviewViewHost<In, Out> implements PageSurface<In, Out>, Disposable {
    private view: WebviewView | undefined;
    private page: WebviewPage | undefined;
    private viewSubscriptions: Disposable[] = [];
    private readonly received = new Emitter<In>();
    private readonly disposed = new Emitter<void>();
    readonly onMessage: Event<In> = this.received.event;
    readonly onDidDispose: Event<void> = this.disposed.event;

    constructor(private readonly options: WebviewViewHostOptions<In>) {}

    /** The page, shown while the view is. Called by VS Code. */
    resolveWebviewView(view: WebviewView): void {
        // A view resolved again is the same surface: the previous view's listeners go, without reporting the
        // surface gone (that is for a view that was disposed, which `detach` handles).
        this.viewSubscriptions.splice(0).forEach((s) => s.dispose());
        this.view = view;
        const roots = this.options.localResourceRoots;
        view.webview.options = {
            enableScripts: true,
            localResourceRoots: [...(typeof roots === "function" ? roots() : roots)],
        };
        this.viewSubscriptions.push(
            view.webview.onDidReceiveMessage((message: unknown) => this.receive(message)),
            view.onDidDispose(() => this.detach()),
        );
        if (this.page !== undefined) {
            view.webview.html = renderPage(this.page, view.webview.cspSource);
        }
    }

    get visible(): boolean {
        return this.view !== undefined;
    }

    /** The page's URI for a file under one of the local resource roots. */
    asWebviewUri(uri: Uri): string | undefined {
        return this.view?.webview.asWebviewUri(uri).toString();
    }

    /** Sets the page's HTML now, and in every later resolution of the view. */
    render(page: WebviewPage): void {
        this.page = page;
        if (this.view !== undefined) {
            this.view.webview.html = renderPage(page, this.view.webview.cspSource);
        }
    }

    post(message: Out): void {
        void this.view?.webview.postMessage(message);
    }

    reveal(): void {
        this.view?.show(true);
    }

    dispose(): void {
        this.detach();
        this.received.dispose();
        this.disposed.dispose();
    }

    private detach(): void {
        const wasShown = this.view !== undefined;
        this.viewSubscriptions.splice(0).forEach((s) => s.dispose());
        this.view = undefined;
        if (wasShown) {
            this.disposed.fire();
        }
    }

    private receive(message: unknown) {
        const parsed = parsePageMessage(this.options, message);
        if (parsed !== undefined) {
            this.received.fire(parsed);
        }
    }
}

/** Parses a message from a page; one that doesn't parse is logged and dropped. */
function parsePageMessage<In>(
    options: Pick<WebviewHostOptions<In>, "messages" | "log" | "viewType">,
    message: unknown,
): In | undefined {
    const parsed = options.messages.safeParse(message);
    if (!parsed.success) {
        options.log.warn(
            `Dropped an invalid message from the ${options.viewType} webview`,
            parsed.error.message,
        );
        return undefined;
    }
    return parsed.data;
}

/** The page's HTML for a webview with `cspSource`, with a fresh nonce. */
export function renderPage(page: WebviewPage, cspSource: string): string {
    const nonce = randomBytes(16).toString("base64");
    const scripts = [
        ...Object.entries(page.globals ?? {}).map(
            ([name, value]) => `window[${JSON.stringify(name)}] = ${scriptJson(value)};`,
        ),
        ...(page.scripts ?? []),
    ];
    return page.template
        .replace(
            "<!--CSP-->",
            () =>
                `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(cspSource, nonce, page.csp)}" />`,
        )
        .replace("<!--STYLES-->", () =>
            [
                ...(page.links ?? []).map(
                    (href) => `<link rel="stylesheet" href="${attribute(href)}" />`,
                ),
                ...(page.styles ?? []).map((css) => `<style>\n${css}\n</style>`),
            ].join("\n"),
        )
        .replace("<!--SCRIPTS-->", () =>
            scripts
                .map((js) => `<script nonce="${nonce}">\n${inlineScript(js)}\n</script>`)
                .join("\n"),
        );
}

/**
 * Scripts need the nonce; styles may be inline, because the pages set
 * `style` attributes. Images come from the extension, or as data URIs. A page
 * has no base URL to resolve against, and submits no form. `extra` adds sources
 * to a directive, or adds a directive.
 */
export function contentSecurityPolicy(
    cspSource: string,
    nonce: string,
    extra: Readonly<Record<string, readonly string[]>> = {},
): string {
    const directives = new Map<string, string[]>([
        ["default-src", ["'none'"]],
        ["img-src", [cspSource, "data:"]],
        ["style-src", [cspSource, "'unsafe-inline'"]],
        ["font-src", [cspSource]],
        ["base-uri", ["'none'"]],
        ["form-action", ["'none'"]],
        ["script-src", [`'nonce-${nonce}'`]],
    ]);
    for (const [directive, sources] of Object.entries(extra)) {
        directives.set(directive, [...(directives.get(directive) ?? []), ...sources]);
    }
    return [...directives]
        .map(([directive, sources]) => `${directive} ${sources.join(" ")}`)
        .join("; ");
}

/** A script that can't end its `<script>` element early. `<\/` means `</` in strings and regexes. */
function inlineScript(js: string): string {
    return js.replace(/<\/(script)/gi, "<\\/$1");
}

/** A value in a double-quoted attribute. */
function attribute(value: string): string {
    return value.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** JSON that is safe inside a `<script>` element: no `</script>`, no `<!--`. */
export function scriptJson(value: unknown): string {
    return JSON.stringify(value ?? null)
        .replace(/</g, "\\u003c")
        .replaceAll(String.fromCharCode(0x2028), "\\u2028")
        .replaceAll(String.fromCharCode(0x2029), "\\u2029");
}

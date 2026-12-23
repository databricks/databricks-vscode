import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { fakeLog } from "../../test-support/fakes";
import { Uri } from "vscode";
import { host as vscode } from "../../test-support/vscode";
import { EventEmitter } from "vscode";
import {
    contentSecurityPolicy,
    renderPage,
    scriptJson,
    WebviewHost,
    WebviewViewHost,
} from "./WebviewHost";

const Message = z.object({ command: z.literal("copy"), text: z.string() });

function open() {
    const host = new WebviewHost<z.infer<typeof Message>, { fn: string }>({
        viewType: "test.view",
        title: "Test",
        localResourceRoots: [Uri.file("/ext/resources")],
        messages: Message,
        log: fakeLog(),
    });
    return { host, panel: vscode.webviewPanels.at(-1)! };
}

describe("WebviewHost", () => {
    beforeEach(() => vscode.reset());

    it("opens beside the editor with scripts on and only the given resource roots", () => {
        const { panel } = open();
        expect(panel.viewType).toBe("test.view");
        expect(panel.options.enableScripts).toBe(true);
        expect(panel.options.localResourceRoots?.map((u) => u.fsPath)).toEqual(["/ext/resources"]);
    });

    it("renders a CSP, the styles, the globals and the scripts, each script with the nonce", () => {
        const { host, panel } = open();
        host.render({
            template: "<head><!--CSP--><!--STYLES--></head><body><!--SCRIPTS--></body>",
            styles: ["a{}"],
            scripts: ["run()", "x = '</script>'"],
            globals: { DATA: { html: "</script><script>alert(1)</script>" } },
        });
        const nonce = /'nonce-([^']+)'/.exec(panel.html)![1];
        expect(panel.html).toContain(
            `content="${contentSecurityPolicy("vscode-webview://fake", nonce)}"`,
        );
        expect(panel.html).toContain("<style>\na{}\n</style>");
        expect(panel.html.match(/<script nonce="[^"]+">/g)).toEqual(
            Array(3).fill(`<script nonce="${nonce}">`),
        );
        expect(panel.html).not.toContain("<script>alert");
        expect(panel.html).toContain(`x = '<\\/script>'`);
        expect(panel.html.match(/<\/script>/g)).toHaveLength(3);
    });

    it("uses a fresh nonce for each render", () => {
        const { host, panel } = open();
        const page = { template: "<!--CSP-->" };
        host.render(page);
        const first = panel.html;
        host.render(page);
        expect(panel.html).not.toBe(first);
    });

    it("passes on valid messages and drops the rest", () => {
        const { host, panel } = open();
        const received: unknown[] = [];
        host.onMessage((m) => received.push(m));
        panel.receive({ command: "copy", text: "a" });
        panel.receive({ command: "copy", text: 1 });
        panel.receive({ command: "navigate" });
        panel.receive(null);
        expect(received).toEqual([{ command: "copy", text: "a" }]);
    });

    it("posts until the panel closes, then reports it", () => {
        const { host, panel } = open();
        let closed = 0;
        host.onDidDispose(() => closed++);
        host.post({ fn: "a" });
        panel.dispose();
        host.post({ fn: "b" });
        expect(panel.posted).toEqual([{ fn: "a" }]);
        expect([closed, host.visible]).toEqual([1, false]);
    });
});

describe("contentSecurityPolicy", () => {
    it("allows nothing by default, and scripts only with the nonce", () => {
        expect(contentSecurityPolicy("src", "n")).toBe(
            "default-src 'none'; img-src src data:; style-src src 'unsafe-inline'; font-src src; base-uri 'none'; form-action 'none'; script-src 'nonce-n'",
        );
    });

    it("adds a page's sources to a directive, or adds the directive", () => {
        expect(
            contentSecurityPolicy("src", "n", {
                "script-src": ["'strict-dynamic'"],
                "connect-src": ["https:"],
            }),
        ).toBe(
            "default-src 'none'; img-src src data:; style-src src 'unsafe-inline'; font-src src; base-uri 'none'; form-action 'none'; script-src 'nonce-n' 'strict-dynamic'; connect-src https:",
        );
    });
});

describe("scriptJson", () => {
    it("can't close the script element", () => {
        expect(scriptJson({ a: "</script><!--" })).toBe('{"a":"\\u003c/script>\\u003c!--"}');
        expect(JSON.parse(scriptJson({ a: "</script>\u2028" }))).toEqual({ a: "</script>\u2028" });
    });
});

/** A view as VS Code resolves it: a webview that takes messages, and a view that can be disposed. */
function fakeView() {
    const received = new EventEmitter<unknown>();
    const disposed = new EventEmitter<void>();
    const posted: unknown[] = [];
    const view = {
        visible: true,
        show: () => undefined,
        onDidDispose: disposed.event,
        webview: {
            cspSource: "vscode-webview://view",
            html: "",
            options: {} as Record<string, unknown>,
            asWebviewUri: (uri: Uri) => Uri.parse(`vscode-webview://view${uri.fsPath}`),
            postMessage: async (message: unknown) => {
                posted.push(message);
                return true;
            },
            onDidReceiveMessage: received.event,
        },
    };
    return {
        view: view as unknown as import("vscode").WebviewView,
        posted,
        receive: (message: unknown) => received.fire(message),
        close: () => disposed.fire(),
    };
}

describe("WebviewViewHost", () => {
    beforeEach(() => vscode.reset());

    it("renders the page into each resolution of the view, and validates its messages", () => {
        const host = new WebviewViewHost<z.infer<typeof Message>, { fn: string }>({
            viewType: "test.side",
            localResourceRoots: [Uri.file("/ext/resources")],
            messages: Message,
            log: fakeLog(),
        });
        const received: unknown[] = [];
        host.onMessage((m) => received.push(m));
        host.render({ template: "<!--CSP--><!--SCRIPTS-->", scripts: ["run()"] });
        const first = fakeView();
        host.resolveWebviewView(first.view);
        expect(first.view.webview.options).toMatchObject({ enableScripts: true });
        expect(first.view.webview.html).toContain("<script nonce=");
        first.receive({ command: "copy", text: "a" });
        first.receive({ command: "copy", text: 2 });
        expect(received).toEqual([{ command: "copy", text: "a" }]);
        expect(host.visible).toBe(true);
    });

    it("posts to the shown view only, and reports when the view goes away", () => {
        const host = new WebviewViewHost<z.infer<typeof Message>, { fn: string }>({
            viewType: "test.side",
            localResourceRoots: [],
            messages: Message,
            log: fakeLog(),
        });
        let gone = 0;
        host.onDidDispose(() => gone++);
        host.post({ fn: "lost" });
        const shown = fakeView();
        host.resolveWebviewView(shown.view);
        host.post({ fn: "a" });
        shown.close();
        host.post({ fn: "b" });
        expect(shown.posted).toEqual([{ fn: "a" }]);
        expect([gone, host.visible]).toEqual([1, false]);
    });

    it("keeps a page rendered before the view was shown", () => {
        const host = new WebviewViewHost<z.infer<typeof Message>, { fn: string }>({
            viewType: "test.side",
            localResourceRoots: [],
            messages: Message,
            log: fakeLog(),
        });
        host.render({ template: "<!--CSP-->" });
        const shown = fakeView();
        host.resolveWebviewView(shown.view);
        expect(shown.view.webview.html).toContain("Content-Security-Policy");
    });
});

describe("renderPage", () => {
    it("links the stylesheets, escaping their URIs, before the inline styles", () => {
        const html = renderPage(
            {
                template: "<!--CSP--><!--STYLES-->",
                links: ['vscode-webview://x/a.css?"q"'],
                styles: ["b{}"],
            },
            "vscode-webview://x",
        );
        expect(html).toContain(
            '<link rel="stylesheet" href="vscode-webview://x/a.css?&#34;q&#34;" />',
        );
        expect(html.indexOf("<link")).toBeLessThan(html.indexOf("<style>"));
    });
});

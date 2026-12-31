import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { Uri } from "vscode";
import type { WebviewPage } from "../../platform/ui/WebviewHost";

/** The page's files: `resources/webview-ui/genie.*`, and the codicon font and style from `@vscode/codicons`. */
export interface GeniePageAssets {
    readonly template: string;
    readonly css: string;
    /** `fileLinks.js`: the function that says which code is a file link. The page's script uses it, so it runs first. */
    readonly fileLinks: string;
    /** `profileBanner.js`: the banner's sentences about Genie's profiles. The page's script uses it, so it runs first. */
    readonly profileBanner: string;
    readonly script: string;
    readonly codiconCss: string;
    /** The Databricks mark the view container shows, for a light theme (black) and a dark one (white). */
    readonly markLight: string;
    readonly markDark: string;
}

/**
 * The folders a Genie page may load files from: its own, the codicons, and the `light` and `dark` folders of
 * `resources`, which hold the Databricks marks of the view's icon.
 */
export function geniePageRoots(extensionPath: string): Uri[] {
    return [
        Uri.file(path.join(extensionPath, "resources", "webview-ui")),
        Uri.file(codiconDirectory(extensionPath)),
        Uri.file(path.join(extensionPath, "resources", "light")),
        Uri.file(path.join(extensionPath, "resources", "dark")),
    ];
}

/**
 * The codicons' `dist` folder, found through the module resolution the packaged
 * extension and the repo's hoisted `node_modules` both use. The package is read
 * by path, so knip can't see it (knip.jsonc `ignoreDependencies`), as the Unity
 * Catalog panel's libraries aren't.
 */
function codiconDirectory(extensionPath: string): string {
    const resolve = createRequire(path.join(extensionPath, "package.json"));
    return path.join(path.dirname(resolve.resolve("@vscode/codicons/package.json")), "dist");
}

export async function loadGeniePage(extensionPath: string): Promise<GeniePageAssets> {
    const dir = path.join(extensionPath, "resources", "webview-ui");
    const [template, css, fileLinks, profileBanner, script] = await Promise.all([
        readFile(path.join(dir, "genie.html"), "utf-8"),
        readFile(path.join(dir, "genie.css"), "utf-8"),
        readFile(path.join(dir, "fileLinks.js"), "utf-8"),
        readFile(path.join(dir, "profileBanner.js"), "utf-8"),
        readFile(path.join(dir, "genie.js"), "utf-8"),
    ]);
    return {
        template,
        css,
        fileLinks,
        profileBanner,
        script,
        codiconCss: path.join(codiconDirectory(extensionPath), "codicon.css"),
        markLight: path.join(extensionPath, "resources", "light", "logo.svg"),
        markDark: path.join(extensionPath, "resources", "dark", "logo.svg"),
    };
}

/**
 * The page for a surface: its stylesheets and marks are the surface's URIs, so this
 * waits until the surface can make them (a view, once it's resolved).
 */
export function geniePage(
    assets: GeniePageAssets,
    surface: "view" | "editor",
    uriOf: (uri: Uri) => string | undefined,
): WebviewPage | undefined {
    const codicons = uriOf(Uri.file(assets.codiconCss));
    const markLight = uriOf(Uri.file(assets.markLight));
    const markDark = uriOf(Uri.file(assets.markDark));
    if (codicons === undefined || markLight === undefined || markDark === undefined) {
        return undefined;
    }
    return {
        template: assets.template,
        links: [codicons],
        styles: [assets.css],
        scripts: [assets.fileLinks, assets.profileBanner, assets.script],
        globals: {
            GENIE_SURFACE: surface,
            GENIE_MARKS: { light: markLight, dark: markDark },
        },
    };
}

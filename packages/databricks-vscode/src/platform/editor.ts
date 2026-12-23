/**
 * Which editor the extension runs in, from `vscode.env.uriScheme`. Pure: the
 * caller reads the scheme, as `features/ssh/host.ts` and `shell.ts` do.
 */

/** The VS Code family, whose secondary side bar holds extension views. */
const SECONDARY_SIDE_BAR_SCHEMES = new Set([
    "vscode",
    "vscode-insiders",
    "vscode-exploration",
    "code-oss",
    "vscodium",
]);

/**
 * Whether the editor's secondary side bar shows the views extensions
 * contribute. Cursor's holds only its own Agent pane, so an extension's view
 * there lands in the Explorer. An editor not known here is taken to be one
 * of those.
 */
export function secondarySideBarHoldsViews(uriScheme: string): boolean {
    return SECONDARY_SIDE_BAR_SCHEMES.has(uriScheme);
}

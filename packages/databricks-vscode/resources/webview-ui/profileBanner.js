/**
 * What the profile banner shows: the sentences about how Genie's profiles differ from the window's, and the buttons
 * for a profile Genie refused. Plain functions with no DOM, loaded by the page before genie.js. The extension's tests
 * load them too (features/genie/profileBanner.test.ts).
 *
 * One sentence says each difference. When Genie's profile is the same for models and workspace work, and the window's
 * is the same for both, one sentence says both. A profile Genie lacks has no name to say.
 *
 * @param {{ access?: { current?: string, expected: string }, default?: { current?: string, expected: string } }} mismatch
 * @returns {string}
 */
function profileBannerText(mismatch) {
    const access = mismatch.access;
    const workspace = mismatch.default;
    if (
        access !== undefined &&
        workspace !== undefined &&
        access.current !== undefined &&
        access.current === workspace.current &&
        access.expected === workspace.expected
    ) {
        return `Genie Code uses ${access.current} for its models and workspace work, and this window uses ${access.expected}.`;
    }
    const lines = [];
    if (access !== undefined) {
        lines.push(
            access.current === undefined
                ? `Genie has no profile for its models, and this window uses ${access.expected}.`
                : `Genie Code uses ${access.current} for its models, and this window uses ${access.expected}.`,
        );
    }
    if (workspace !== undefined) {
        lines.push(
            workspace.current === undefined
                ? `Genie has no default workspace, and this window uses ${workspace.expected} for workspace work.`
                : `Genie Code uses ${workspace.current} for workspace work, and this window uses ${workspace.expected}.`,
        );
    }
    return lines.join(" ");
}

/**
 * The buttons a refused profile offers, as descriptors: the sign-in it came from, and signing out of Unity Gateway
 * when that is offered too. genie.js builds one button for each, so an action that isn't offered is left out, not
 * passed as null (a null becomes the text "null" in the page).
 *
 * @param {{ source: "unityGateway" | "workspace", signOut?: boolean }} refusal
 * @returns {{ label: string, message: string, secondary?: boolean }[]} `message` is the page's message for the button
 */
function refusalActionList(refusal) {
    if (refusal.source !== "unityGateway") {
        return [{ label: "Switch profile", message: "signIn" }];
    }
    const actions = [{ label: "Switch Unity Gateway profile", message: "unityGatewaySignIn" }];
    if (refusal.signOut) {
        actions.push({
            label: "Sign out of Unity Gateway",
            message: "unityGatewaySignOut",
            secondary: true,
        });
    }
    return actions;
}

// genie.js calls them: the page's scripts share one global scope, and these are set on it.
globalThis.profileBannerText = profileBannerText;
globalThis.refusalActionList = refusalActionList;

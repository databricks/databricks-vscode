import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerFeatures } from "../../kernel/feature";
import { fakeFeatureHost, fakeKernel } from "../../test-support/fakes";
import { SERVERLESS_SESSION } from "../../test-support/sessionEnv";
import { host as vscode } from "../../test-support/vscode";
import { CONFIGURATION_VIEW, MODELS_VIEW } from "./ConfigurationTreeDataProvider";
import { configurationView } from "./index";

describe("the configuration view's remote state checks", () => {
    beforeEach(() => vscode.reset());

    function setup(host?: typeof SERVERLESS_SESSION) {
        const kernel = fakeKernel(host === undefined ? {} : { host });
        const check = vi.spyOn(kernel.bundle, "checkRemoteState").mockResolvedValue();
        registerFeatures([configurationView], fakeFeatureHost(kernel).host);
        return { check };
    }

    it("checks when the window regains focus, and not when it loses it", () => {
        const { check } = setup();
        vscode.windowState.fire({ focused: false });
        expect(check).not.toHaveBeenCalled();
        vscode.windowState.fire({ focused: true });
        expect(check).toHaveBeenCalledTimes(1);
    });

    it("checks nothing for a change of activity alone, while the window stays focused", () => {
        const { check } = setup();
        vscode.windowState.fire({ focused: true, active: false });
        vscode.windowState.fire({ focused: true, active: true });
        vscode.windowState.fire({ focused: true, active: false });
        expect(check).not.toHaveBeenCalled();
    });

    it("checks once when focus is regained, whatever the activity meanwhile", () => {
        const { check } = setup();
        vscode.windowState.fire({ focused: false, active: false });
        vscode.windowState.fire({ focused: false, active: true });
        expect(check).not.toHaveBeenCalled();
        vscode.windowState.fire({ focused: true, active: true });
        vscode.windowState.fire({ focused: true, active: false });
        expect(check).toHaveBeenCalledTimes(1);
    });

    it("starts from the window's focus, so a window that starts unfocused checks when it gains focus", () => {
        vscode.windowFocused = false;
        const { check } = setup();
        vscode.windowState.fire({ focused: true, active: true });
        expect(check).toHaveBeenCalledTimes(1);
    });

    it("checks when the Project view shows, and not for the other views", () => {
        const { check } = setup();
        vscode.treeViews.get(MODELS_VIEW)!.setVisible(true);
        expect(check).not.toHaveBeenCalled();
        vscode.treeViews.get(CONFIGURATION_VIEW)!.setVisible(false);
        expect(check).not.toHaveBeenCalled();
        vscode.treeViews.get(CONFIGURATION_VIEW)!.setVisible(true);
        expect(check).toHaveBeenCalledTimes(1);
    });

    it("checks in a session window too", () => {
        const { check } = setup(SERVERLESS_SESSION);
        vscode.windowState.fire({ focused: false });
        vscode.windowState.fire({ focused: true });
        expect(check).toHaveBeenCalledTimes(1);
    });
});

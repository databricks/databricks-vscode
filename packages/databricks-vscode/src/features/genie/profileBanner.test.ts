import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

type Diff = { current?: string; expected: string };
type Mismatch = { access?: Diff; default?: Diff };

type Refusal = { source: "unityGateway" | "workspace"; signOut?: boolean };
type RefusalAction = { label: string; message: string; secondary?: boolean };
type ProfileBannerPage = {
    profileBannerText?: (mismatch: Mismatch) => string;
    refusalActionList?: (refusal: Refusal) => RefusalAction[];
};

/**
 * The page's functions, loaded the way the page loads them: as a plain script, in a context of its own, so there is
 * no DOM and nothing from this test is visible to it.
 */
function loadProfileBanner(): ProfileBannerPage {
    const source = readFileSync(
        path.join(__dirname, "..", "..", "..", "resources", "webview-ui", "profileBanner.js"),
        "utf8",
    );
    const page: ProfileBannerPage = {};
    vm.runInNewContext(source, page);
    return page;
}

const page = loadProfileBanner();
if (page.profileBannerText === undefined) {
    throw new Error("profileBanner.js doesn't define profileBannerText");
}
const profileBannerText = page.profileBannerText;
const refusalActionList = (refusal: Refusal): RefusalAction[] => {
    if (page.refusalActionList === undefined) {
        throw new Error("profileBanner.js doesn't define refusalActionList");
    }
    return page.refusalActionList(refusal);
};

describe("profileBannerText", () => {
    it("says once what Genie's profile is for both models and workspace work, when it is the same for both", () => {
        expect(
            profileBannerText({
                access: { current: "other", expected: "dev" },
                default: { current: "other", expected: "dev" },
            }),
        ).toBe(
            "Genie Code uses other for its models and workspace work, and this window uses dev.",
        );
    });

    it("keeps one sentence for each difference when the profiles differ", () => {
        expect(
            profileBannerText({
                access: { current: "old", expected: "ug" },
                default: { current: "other", expected: "dev" },
            }),
        ).toBe(
            "Genie Code uses old for its models, and this window uses ug. Genie Code uses other for workspace work, and this window uses dev.",
        );
        // Genie's profile is the same for both, but the window's differ: two sentences.
        expect(
            profileBannerText({
                access: { current: "other", expected: "ug" },
                default: { current: "other", expected: "dev" },
            }),
        ).toBe(
            "Genie Code uses other for its models, and this window uses ug. Genie Code uses other for workspace work, and this window uses dev.",
        );
    });

    it("says a single difference alone, and says what Genie lacks", () => {
        expect(profileBannerText({ default: { current: "other", expected: "dev" } })).toBe(
            "Genie Code uses other for workspace work, and this window uses dev.",
        );
        expect(
            profileBannerText({ access: { expected: "dev" }, default: { expected: "dev" } }),
        ).toBe(
            "Genie has no profile for its models, and this window uses dev. Genie has no default workspace, and this window uses dev for workspace work.",
        );
    });
});

describe("refusalActionList", () => {
    it("gives a refusal from the workspace connection one action, to switch its profile, and no null", () => {
        expect(refusalActionList({ source: "workspace" })).toEqual([
            { label: "Switch profile", message: "signIn" },
        ]);
    });

    it("gives a refusal from Unity Gateway its switch action, and signing out only when it's offered", () => {
        expect(refusalActionList({ source: "unityGateway", signOut: false })).toEqual([
            { label: "Switch Unity Gateway profile", message: "unityGatewaySignIn" },
        ]);
        expect(refusalActionList({ source: "unityGateway", signOut: true })).toEqual([
            { label: "Switch Unity Gateway profile", message: "unityGatewaySignIn" },
            { label: "Sign out of Unity Gateway", message: "unityGatewaySignOut", secondary: true },
        ]);
    });
});

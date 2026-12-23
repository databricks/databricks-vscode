import assert from "node:assert";
import fs from "node:fs/promises";
import { waitForLogin } from "./utils/configuration.ts";
import { dismissNotifications } from "./utils/dismiss-notifications.ts";
import { inPage, openGenieView, sent, waitForPageElement, waitForPageText } from "./utils/genie.ts";
import { waitUntilSeen } from "./utils/wait.ts";

/*
 * The Genie Code panel when Genie refuses the window's profile, against the mock's fake `genie` (mock/genie). This window
 * has the fake first on its PATH, as genie.e2e.ts does, and no Genie profile yet. The fake refuses each profile listed in
 * the file FAKE_GENIE_REFUSE_FILE, the way Genie refuses one it can't use: a result whose outcome is "rejected", with
 * Genie's message. The window's profile, DEFAULT, is listed at the start, and the first scenario empties the file to
 * accept it, so the second scenario's retry goes through. The fake is a POSIX shell script, as the mock suite is, so
 * this spec runs where that suite does.
 *
 * The scenarios depend on each other in order. Only the page is driven: its text is asserted, and the log the fake
 * keeps (FAKE_GENIE_LOG) is what the extension sent.
 */

const PROFILE = "DEFAULT";

function refuseFile(): string {
    const file = process.env.FAKE_GENIE_REFUSE_FILE;
    assert(file, "FAKE_GENIE_REFUSE_FILE isn't set: run this spec through wdio.mock.conf.ts");
    return file;
}

describe("Genie Code panel when Genie refuses the window's profile", function () {
    this.timeout(4 * 60 * 1000);

    before(async () => {
        assert(
            process.env.FAKE_GENIE_LOG,
            "FAKE_GENIE_LOG isn't set: run this spec through wdio.mock.conf.ts",
        );
        refuseFile();
        await waitForLogin(PROFILE);
        await dismissNotifications();
    });

    it("shows Genie's refusal with the action for its sign-in, and writes nothing else to Genie", async () => {
        await openGenieView();
        await inPage(async () => {
            await waitForPageText(
                "Genie Code will use DEFAULT for its models and for workspace work",
            );
            await $("button=Set up Genie Code").click();
            await waitForPageText(`Genie Code didn't accept ${PROFILE}`);
            // Genie's own words, as its answer gives them.
            await waitForPageText("Could not configure profile `DEFAULT`");
            await waitForPageText("Choose a profile and retry.");
            // The profile is the Unity Gateway sign-in's, when that has connected with it, else the workspace connection's:
            // each has its own action.
            if (await $("button=Switch Unity Gateway profile").isExisting()) {
                await waitForPageText("The profile is from the Unity Gateway sign-in");
            } else {
                await waitForPageElement("button=Switch profile");
                await waitForPageText("The profile is from the workspace connection");
            }
            await waitForPageElement("button=Retry");
        });
        const log = await sent();
        assert(
            log.some(
                (m) => m.method === "account/databricks/setup" && m.params?.profile === PROFILE,
            ),
            "Genie wasn't asked to set up the profile",
        );
        assert(
            !log.some((m) => m.method === "databricks/workspace/select"),
            `Genie's default workspace was written after its refusal: ${log.map((m) => m.method).join(", ")}`,
        );
    });

    it("is retried once Genie accepts the profile, and the card's button then sets it up", async () => {
        // From now on the fake accepts the profile.
        await fs.writeFile(refuseFile(), "");
        await openGenieView();
        await inPage(async () => {
            await waitForPageElement("button=Retry");
            await $("button=Retry").click();
            // Retry reads Genie again: it has no access profile yet, so the card is offered, and nothing is written before its button.
            await waitForPageText(
                "Genie Code will use DEFAULT for its models and for workspace work",
            );
            await $("button=Set up Genie Code").click();
            await waitUntilSeen(
                async () => (await $("#profile").getText()) === PROFILE,
                {
                    timeout: 60_000,
                    interval: 300,
                    timeoutMsg: "The header doesn't show the profile after the setup",
                },
                () => "the header shows no profile",
            );
        });
        const log = await sent();
        assert.equal(
            log.filter((m) => m.method === "account/databricks/setup").length,
            2,
            "Genie wasn't asked for the profile once more",
        );
        assert.equal(
            log.filter(
                (m) => m.method === "databricks/workspace/select" && m.params?.profile === PROFILE,
            ).length,
            1,
        );
    });
});

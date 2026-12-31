import { describe, expect, it } from "vitest";
import {
    DEDICATED_INTERPRETER,
    DEDICATED_SESSION,
    SERVERLESS_INTERPRETER,
    SERVERLESS_SESSION,
    SERVERLESS_SESSION_ENV,
    SESSION_REMOTE_NAME,
} from "../../test-support/sessionEnv";
import { capabilitiesOf, type HostCapabilities } from "./capabilities";
import { capabilityContextValues, HOST_CONTEXT_KEYS } from "./contextKeys";
import { detectHost } from "./Host";

const LOCAL: HostCapabilities = {
    identity: "profiles",
    projects: "anyFolder",
    python: { kind: "managed" },
    workspaceFiles: { kind: "api" },
    compute: "perTarget",
    newProjects: true,
    tunnel: true,
    aiTools: true,
    unityGateway: true,
    genie: true,
    secondarySideBar: true,
};

const SESSION = (interpreter: string): HostCapabilities => ({
    identity: "session",
    projects: "sessionWorkspace",
    python: { kind: "session", interpreter },
    workspaceFiles: { kind: "mounted", root: "/Workspace" },
    compute: "session",
    newProjects: false,
    tunnel: false,
    aiTools: false,
    unityGateway: false,
    genie: false,
    secondarySideBar: true,
});

describe("capabilitiesOf", () => {
    const VS_CODE = { isCursor: false, secondarySideBar: true };
    const CURSOR = { isCursor: true, secondarySideBar: false };
    it.each([
        ["a local window", { kind: "local" } as const, VS_CODE, LOCAL],
        [
            "a local window in Cursor",
            { kind: "local" } as const,
            CURSOR,
            {
                ...LOCAL,
                unityGateway: false,
                secondarySideBar: false,
            },
        ],
        [
            "compute without a session, by local rules",
            { kind: "compute", runtimeVersion: "17.3" } as const,
            VS_CODE,
            LOCAL,
        ],
        ["a serverless session", SERVERLESS_SESSION, VS_CODE, SESSION(SERVERLESS_INTERPRETER)],
        [
            "a dedicated cluster's session",
            DEDICATED_SESSION,
            VS_CODE,
            SESSION(DEDICATED_INTERPRETER),
        ],
        [
            "a session from Cursor",
            SERVERLESS_SESSION,
            CURSOR,
            { ...SESSION(SERVERLESS_INTERPRETER), secondarySideBar: false },
        ],
    ])("%s", (_name, host, platform, expected) => {
        expect(capabilitiesOf(host, platform)).toEqual(expected);
    });

    it.each([
        [true, false],
        [false, true],
    ])(
        "says whether the editor's secondary side bar holds the panel: %s",
        (secondarySideBar, noSecondarySideBar) => {
            const key = HOST_CONTEXT_KEYS.find(
                (k) => k.name === "databricks.context.host.noSecondarySideBar",
            );
            expect(key).toBeDefined();
            const capabilities = capabilitiesOf(
                { kind: "local" },
                { isCursor: false, secondarySideBar },
            );
            expect(capabilityContextValues(capabilities).find(([k]) => k === key)).toEqual([
                key,
                noSecondarySideBar,
            ]);
        },
    );

    it("gives a session without an interpreter none to select", () => {
        const env = { ...SERVERLESS_SESSION_ENV, DATABRICKS_VIRTUAL_ENV: "" };
        const host = detectHost(env, { remoteName: SESSION_REMOTE_NAME });
        const platform = { isCursor: false, secondarySideBar: true };
        expect(capabilitiesOf(host, platform).python).toEqual({ kind: "session" });
    });
});

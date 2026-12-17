/**
 * Genie's four permission modes, with its own names and descriptions (its
 * terminal app's `/permissions` presets and "Approve for me"), as the
 * sandbox, approval policy and approval reviewer a thread takes.
 */

export type GenieMode = "readOnly" | "default" | "approveForMe" | "fullAccess";

/** The thread's sandbox, as `thread/start` sends it. */
interface ThreadPermissions {
    readonly sandbox: "read-only" | "workspace-write" | "danger-full-access";
    readonly approvalPolicy: "on-request" | "never";
    readonly approvalsReviewer: "user" | "auto_review";
}

/** The same, as `thread/settings/update` takes it, where the sandbox is a policy object. */
interface SettingsPermissions {
    readonly sandboxPolicy: Record<string, unknown>;
    readonly approvalPolicy: "on-request" | "never";
    readonly approvalsReviewer: "user" | "auto_review";
}

export interface ModeInfo {
    readonly id: GenieMode;
    readonly label: string;
    /** The one line the picker shows under the label. */
    readonly summary: string;
    /** What the mode allows, in full: the picker shows it as the option's tooltip. */
    readonly description: string;
    readonly start: ThreadPermissions;
    readonly update: SettingsPermissions;
}

const WORKSPACE_WRITE_POLICY = {
    type: "workspaceWrite",
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
};

export const GENIE_MODES: readonly ModeInfo[] = [
    {
        id: "readOnly",
        label: "Read Only",
        summary: "Asks before any edit",
        description:
            "Genie can read files in the current workspace. Approval is required to edit files or access the internet.",
        start: { sandbox: "read-only", approvalPolicy: "on-request", approvalsReviewer: "user" },
        update: {
            sandboxPolicy: { type: "readOnly", networkAccess: false },
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
        },
    },
    {
        id: "default",
        label: "Default",
        summary: "Edits here; asks for the rest",
        description:
            "Genie can read and edit files in the current workspace, and run commands. Approval is required to access the internet or edit other files.",
        start: {
            sandbox: "workspace-write",
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
        },
        update: {
            sandboxPolicy: WORKSPACE_WRITE_POLICY,
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
        },
    },
    {
        id: "approveForMe",
        label: "Approve for me",
        summary: "Genie's reviewer answers for you",
        description:
            "Like Default, but Genie's reviewer answers approval requests instead of you. Genie's own default for a new thread since 0.6.0.",
        start: {
            sandbox: "workspace-write",
            approvalPolicy: "on-request",
            approvalsReviewer: "auto_review",
        },
        update: {
            sandboxPolicy: WORKSPACE_WRITE_POLICY,
            approvalPolicy: "on-request",
            approvalsReviewer: "auto_review",
        },
    },
    {
        id: "fullAccess",
        label: "Full Access",
        summary: "Edits anywhere, never asks",
        description:
            "Genie can edit files outside this workspace and access the internet without asking for approval.",
        start: {
            sandbox: "danger-full-access",
            approvalPolicy: "never",
            approvalsReviewer: "user",
        },
        update: {
            sandboxPolicy: { type: "dangerFullAccess" },
            approvalPolicy: "never",
            approvalsReviewer: "user",
        },
    },
];

export function modeInfo(mode: GenieMode): ModeInfo {
    const info = GENIE_MODES.find((m) => m.id === mode);
    if (info === undefined) {
        throw new Error(`Unknown Genie mode ${mode}`);
    }
    return info;
}

/**
 * The mode a thread's settings are, from what `thread/start`, `thread/resume`
 * or `thread/settings/update` reports: the sandbox as a name or as an object
 * with a `type`, the approval policy and the reviewer. Undefined when they
 * match none of the four, which the panel shows as the settings Genie reported.
 */
export function modeOf(settings: {
    sandbox?: unknown;
    approvalPolicy?: unknown;
    approvalsReviewer?: unknown;
}): GenieMode | undefined {
    const sandbox = sandboxKind(settings.sandbox);
    const reviewer = settings.approvalsReviewer;
    const policy = settings.approvalPolicy;
    if (sandbox === "read-only" && policy === "on-request" && reviewer === "user") {
        return "readOnly";
    }
    if (sandbox === "workspace-write" && policy === "on-request") {
        return reviewer === "auto_review"
            ? "approveForMe"
            : reviewer === "user"
              ? "default"
              : undefined;
    }
    if (sandbox === "danger-full-access" && policy === "never") {
        return "fullAccess";
    }
    return undefined;
}

/** A sandbox as the protocol names it: `read-only`, `workspace-write` or `danger-full-access`. */
function sandboxKind(sandbox: unknown): string | undefined {
    const name =
        typeof sandbox === "object" && sandbox !== null
            ? (sandbox as { type?: unknown }).type
            : sandbox;
    switch (name) {
        case "read-only":
        case "readOnly":
            return "read-only";
        case "workspace-write":
        case "workspaceWrite":
            return "workspace-write";
        case "danger-full-access":
        case "dangerFullAccess":
            return "danger-full-access";
        default:
            return undefined;
    }
}

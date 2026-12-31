// No VS Code imports here: the telemetry generator loads this file under plain Node.
import { telemetryEvent } from "../../kernel/telemetry/definitions";

/** One turn of a Genie Code conversation: from the message to the end of Genie's turn. Carries no content. */
export const GENIE_TURN = telemetryEvent<{
    status: string;
    durationMs?: number;
    commands: number;
    files: number;
    approvals: number;
    mode: string;
}>(
    "genieTurn",
    "A turn of a Genie Code conversation in the panel, from the message to the end of the turn",
    {
        status: {
            comment:
                "How the turn ended, as Genie reports it: 'completed', 'interrupted' (the user stopped it), 'failed', or another status",
        },
        durationMs: { comment: "How long Genie took, in milliseconds, when Genie reports it" },
        commands: { comment: "The number of commands Genie ran in the turn" },
        files: { comment: "The number of files Genie changed in the turn" },
        approvals: { comment: "The number of approval requests the turn raised" },
        mode: {
            comment:
                "The permission mode of the thread: readOnly, default, approveForMe, fullAccess, or genieDefault when Genie's default isn't one of the four",
        },
    },
);

/** An approval request answered in the panel. Carries no content. */
export const GENIE_APPROVAL = telemetryEvent<{
    kind: string;
    decision: string;
    mode: string;
}>(
    "genieApproval",
    "An approval Genie asked for in the Genie Code panel, and how the user answered",
    {
        kind: { comment: "What was asked: 'file' (an edit) or 'command'" },
        decision: {
            comment:
                "The answer: 'accept', 'acceptForSession', 'decline', or 'cancel' when the turn was stopped",
        },
        mode: {
            comment:
                "The permission mode of the thread: readOnly, default, approveForMe, fullAccess, or genieDefault",
        },
    },
);

import { durationComment, telemetryEvent, type DurationMeasurement } from "./definitions";

/** Events the bootstrap and the command and action registries send, rather than a feature. */
export const COMMAND_EXECUTION = telemetryEvent<
    { command: string; success: boolean } & DurationMeasurement
>("commandExecution", "Execution of a command", {
    command: { comment: "The command that was executed" },
    success: { comment: "true if the command succeeded, false otherwise" },
    ...durationComment,
});

export const EXTENSION_ACTIVATION = telemetryEvent(
    "extensionActivation",
    "Extension was activated",
);

/** New in version 3: the language model tools that agents run (`platform/actions.ts`). */
export const TOOL_INVOCATION = telemetryEvent<
    { tool: string; success: boolean; errorCode?: string } & DurationMeasurement
>("toolInvocation", "An AI agent ran one of the extension's language model tools", {
    tool: { comment: "The tool's name, e.g. databricks_get_project_state" },
    success: {
        comment:
            "true if the tool returned its result, false if it failed or was cancelled before it finished",
    },
    errorCode: {
        comment:
            "Why it didn't: the error's code (e.g. NOT_CONNECTED, UNAVAILABLE_IN_SESSION), INVALID_INPUT for input the tool rejected, CANCELLED, or UNEXPECTED. Omitted on success",
    },
    ...durationComment,
});

export const CORE_EVENTS = [COMMAND_EXECUTION, EXTENSION_ACTIVATION, TOOL_INVOCATION];

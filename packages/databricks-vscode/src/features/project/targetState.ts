import type { LocalTarget } from "../../kernel/bundle/LocalBundleConfig";
import type { ProjectSession } from "../../kernel/feature";
import type { TargetAccess } from "../../kernel/project/targetAccess";
import type { TargetAccessState } from "../../kernel/project/TargetGuard";

/**
 * What the Target row and the project-state tool both read, so they can't
 * disagree: the session's target as its YAML declares it, and whether the
 * target guard pauses its bundle commands.
 */

/** Undefined while the bundle has several targets and none is chosen. */
export function selectedTarget(session: ProjectSession): LocalTarget | undefined {
    return session.project.config.targets.find((t) => t.name === session.target);
}

/** Why the target guard pauses this session's target, if it does. */
export function pausedAccess(
    state: TargetAccessState,
    session: ProjectSession,
): Extract<TargetAccess, { usable: false }> | undefined {
    return state.status === "decided" &&
        state.root === session.project.root &&
        state.target === session.target &&
        !state.access.usable
        ? state.access
        : undefined;
}

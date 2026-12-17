import type { LocalTarget } from "../bundle/LocalBundleConfig";
import { select } from "../../platform/reactive";
import type { ProjectConnectionSource } from "../connection/ConnectionService";
import type { ProjectInputs } from "../connection/resolveConnection";
import type { Project, ProjectService } from "./ProjectService";
import type { Overrides } from "./TargetFiles";

export * from "./ProjectService";
export * from "./TargetFiles";

declare module "../../platform/commands" {
    interface Scopes {
        /** An active bundle project. */
        project: Project;
    }
}

/**
 * A target's connection inputs: its workspace, and the profile and sign-out
 * saved for it. The one mapping, for the active target (`projectConnectionSource`)
 * and for a target the select-target guard checks before selecting it.
 */
export function connectionInputsOf(
    target: LocalTarget | undefined,
    overrides: Overrides | undefined,
): ProjectInputs {
    return {
        target: target?.name,
        host: target?.host,
        workspaceProfile: target?.profile,
        savedProfile: overrides?.authProfile,
        signedOut: overrides?.signedOut === true,
    };
}

/** What the connection needs from the project: the target's host, profile and saved choice. */
export function projectConnectionSource(
    project: ProjectService,
): ProjectConnectionSource & { dispose(): void } {
    const scope = select(project.snapshot, (s) => {
        if (s.project === undefined) {
            return { initialized: s.initialized };
        }
        const target = s.project.config.targets.find((t) => t.name === s.target);
        return {
            initialized: s.initialized,
            project: {
                root: s.project.root,
                ...connectionInputsOf(target, s.overrides),
            },
        };
    });
    return {
        scope,
        saveProfile: (profile) => project.saveOverride("authProfile", profile),
        saveSignedOut: (signedOut) =>
            project.saveOverride("signedOut", signedOut ? true : undefined),
        dispose: () => scope.dispose(),
    };
}

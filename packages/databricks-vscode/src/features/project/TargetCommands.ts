import { window, type QuickPickItem } from "vscode";
import type { Project, ProjectService } from "../../kernel/project/ProjectService";
import { CancelledError } from "../../platform/errors";

/**
 * The target picker (SHELL-06): every target of the bundle, the current one
 * first, with its mode and host. Ported from the old
 * `ConnectionCommands.selectTarget`. It is the command binding of
 * `SELECT_BUNDLE_TARGET` (`actions.ts`), which selects the target and saves
 * the choice per project.
 */
export async function pickTarget(
    project: Project,
    service: Pick<ProjectService, "target">,
): Promise<{ target: string }> {
    const current = service.target.value;
    const items: QuickPickItem[] = project.config.targets
        // As 2.x labelled them: the mode as written, "dev" without one.
        .map((t) => ({ label: t.name, description: t.declaredMode ?? "dev", detail: t.host }))
        .sort((a, b) => Number(b.label === current) - Number(a.label === current));
    const picked = await window.showQuickPick(items, { title: "Select bundle target" });
    if (picked === undefined) {
        throw new CancelledError();
    }
    return { target: picked.label };
}

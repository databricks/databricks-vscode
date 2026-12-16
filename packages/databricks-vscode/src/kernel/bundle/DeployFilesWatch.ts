import path from "node:path";
import type { Disposable } from "../../platform/event";
import type { FileEvents } from "../../platform/fileEvents";
import type { Logger } from "../../platform/log";
import { samePath } from "../../platform/paths";

/**
 * The files a deploy or destroy writes under each target's folder: a deploy
 * writes `deployment.json` first, and `resources.json` about 1.5 s later; a
 * destroy deletes `resources.json`. A deploy that changes nothing rewrites
 * `deployment.json` alone (checked on a real workspace, CLI v1.28), so it is seen
 * too. The glob covers every target, as `ProjectService` does; `follow` keeps only
 * the active target's files. The bundled CLI has no Terraform engine (removed in
 * v1.20), so a deploy here writes no `terraform.tfstate`, and none is watched.
 */
const DEPLOY_FILES_GLOB = ".databricks/bundle/*/{deployment,resources}.json";
const DEPLOY_FILE_NAMES = ["deployment.json", "resources.json"] as const;

/**
 * The check waits this long after the last event, so a whole deploy is one check.
 * A no-op deploy writes only the local `deployment.json`, and its last remote write
 * comes about 1.7 s after it (checked on a real workspace, CLI v1.28): the margin is 3 s.
 * A deploy may also write these files at its start, when it pulls a newer remote state:
 * that check finds the deploy lock, and `RemoteStateWatch` checks again at the interval until it goes.
 */
export const DEPLOY_SETTLE_MS = 3_000;

export interface DeployFilesWatchDeps {
    readonly files: FileEvents;
    readonly log: Logger;
    /** Runs once the active target's files have been quiet for the settle time. */
    readonly changed: () => void;
    /** Defaults to `DEPLOY_SETTLE_MS`. */
    readonly settleMs?: number;
}

/**
 * Sees a deploy or destroy on this machine whoever runs it: a shell, an AI
 * agent's tool, another editor, a terminal inside VS Code. It only triggers the
 * state check (`RemoteStateWatch.checkNow`), and never reads these files, so the
 * workspace stays the source of truth: if the CLI changed the files, only this
 * trigger would be lost, and focus and view changes would still check.
 *
 * On Linux, VS Code's recursive watcher can miss a folder created while the
 * session runs (parcel-bundler/watcher#97), as `ProjectService.watch` notes. So
 * the first deploy of a target that has no folder yet may go unseen; focus and
 * view changes still cover it.
 */
export class DeployFilesWatch implements Disposable {
    private root?: string;
    private target?: string;
    private watcher?: Disposable;
    private timer?: ReturnType<typeof setTimeout>;

    constructor(private readonly deps: DeployFilesWatchDeps) {}

    /** Watches `target`'s deploy files under `root`. Another root or target moves the watch. */
    follow(root: string | undefined, target: string | undefined): void {
        if (this.root === root && this.target === target) {
            return;
        }
        this.stop();
        this.root = root;
        this.target = target;
        if (root === undefined || target === undefined) {
            return;
        }
        const folder = path.join(root, ".databricks", "bundle", target);
        const deployFiles = DEPLOY_FILE_NAMES.map((name) => path.join(folder, name));
        this.deps.log.debug(`Watching the deploy files of ${folder}.`);
        this.watcher = this.deps.files.watch(root, DEPLOY_FILES_GLOB, (file) => {
            // The platform's comparison: on Windows the watcher's drive letter may differ in case from the root's.
            if (deployFiles.some((deployFile) => samePath(file, deployFile))) {
                this.deps.log.info(
                    `A deploy wrote ${path.normalize(file)}; checking after it settles.`,
                );
                this.schedule();
            }
        });
    }

    dispose(): void {
        this.follow(undefined, undefined);
    }

    private schedule(): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.deps.changed();
        }, this.deps.settleMs ?? DEPLOY_SETTLE_MS);
    }

    private stop(): void {
        this.watcher?.dispose();
        this.watcher = undefined;
        clearTimeout(this.timer);
        this.timer = undefined;
    }
}

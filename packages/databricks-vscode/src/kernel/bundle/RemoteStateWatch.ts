import { WorkspaceFilesClient } from "@databricks/sdk-workspacefiles/v1";
import type { Logger } from "../../platform/log";
import { calls } from "../connection/ApiClients";
import type { Connection } from "../connection/ConnectionService";
import { isNotFound } from "../connection/notFound";

/**
 * The newest `modified_at` of the state folder's entries, in epoch
 * milliseconds; `absent` when the folder doesn't exist, as before the first
 * deploy or after a destroy.
 */
export type RemoteStamp = "absent" | number;

/** The state folder of the selected target, in one workspace. */
export interface RemoteStateTarget {
    /** Names the workspace and the folder, so each target keeps its own stamp. */
    readonly key: string;
    readonly statePath: string;
    readonly connection: Connection;
}

/**
 * Checks run at most this often. A check asked for sooner waits for the
 * interval and then runs once (`check`).
 */
export const REMOTE_STATE_INTERVAL_MS = 30_000;

/** One listing takes at most this long; the SDK gives up after it. */
const LISTING_TIMEOUT_MS = 10_000;

/**
 * How long a summary waits for its listing once the CLI has finished. A slower
 * listing doesn't hold the summary up: it is recorded when it lands, if no newer
 * summary has started by then (BundleService).
 */
const LISTING_GRACE_MS = 1_000;

/** `listing`'s answer if it comes within the grace time; otherwise undefined. The listing goes on. */
export async function answeredWithin(
    listing: Promise<RemoteStamp | undefined>,
): Promise<RemoteStamp | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), LISTING_GRACE_MS);
    });
    try {
        return await Promise.race([listing, late]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * One workspace call: the state folder's listing, through the same client the
 * explorer uses. A deploy moves the newest entry's `modified_at`, even one
 * that changes nothing. Any failure but a missing folder throws.
 */
export async function remoteStateStamp(
    target: RemoteStateTarget,
    signal?: AbortSignal,
): Promise<RemoteStamp> {
    try {
        // A background check: a failure waits for the next check, not for a retry.
        const { objects = [] } = await target.connection.api
            .get(WorkspaceFilesClient)
            .list(
                { path: target.statePath },
                calls.read({ signal, timeout: LISTING_TIMEOUT_MS, maxRetries: 0 }),
            );
        // The API leaves `objects` out for an empty folder.
        return objects.reduce(
            (newest, o) => Math.max(newest, o.modifiedAt === undefined ? 0 : Number(o.modifiedAt)),
            0,
        );
    } catch (e) {
        if (isNotFound(e)) {
            return "absent";
        }
        throw e;
    }
}

export interface RemoteStateWatchDeps {
    /** The target to check; undefined when there is nothing to check: signed out, no target, or no loaded configuration. */
    readonly target: () => RemoteStateTarget | undefined;
    /** Whether a deploy or destroy, or a summary, runs. Its end records the stamp, so a check waits for it. */
    readonly busy: () => boolean;
    /** Reloads the target's configuration and deployed state, pulling the remote state. */
    readonly refresh: () => Promise<void>;
    readonly log: Logger;
    /** Defaults to `remoteStateStamp`. */
    readonly stamp?: (target: RemoteStateTarget, signal?: AbortSignal) => Promise<RemoteStamp>;
}

/**
 * Notices a deploy, destroy or other state change made outside the extension: in a terminal,
 * by an AI agent, in CI or by a colleague. A check lists the target's state folder and
 * refreshes the deployed state when the newest stamp differs from the one recorded for that
 * target.
 *
 * A summary records the stamp it listed first, but only one that shows the remote state: a
 * `--force-pull` summary (a refresh pulls), or the one after this machine's own deploy or
 * destroy. A plain summary may show the CLI's cache, which can be older than the remote state,
 * so it records nothing and the stamp recorded before it still stands. A target with no
 * recorded stamp, as at a session's start or after a failed listing, is refreshed once with
 * `--force-pull`: nothing says what is loaded.
 *
 * A check asked for within the interval of the last one schedules a single trailing check at
 * the interval's end, so a change seen just after a check still refreshes. It never runs while
 * a deploy, destroy or summary runs, and never alongside another check. A request refused for
 * any of these reasons is kept and checked once the refusal ends (`busyEnded`). It never
 * throws: a failed check is logged at debug level, with no notification and no retry.
 */
export class RemoteStateWatch {
    private readonly seen = new Map<string, RemoteStamp>();
    private readonly stamp: (
        target: RemoteStateTarget,
        signal?: AbortSignal,
    ) => Promise<RemoteStamp>;
    private lastCheck?: number;
    private checking = false;
    /** A change was reported while a listing was in flight. */
    private again = false;
    private trailing?: ReturnType<typeof setTimeout>;
    private disposed = false;

    constructor(private readonly deps: RemoteStateWatchDeps) {
        this.stamp = deps.stamp ?? remoteStateStamp;
    }

    /** Runs on a focus or a view change: at most once per interval, the rest at its end. */
    check(): Promise<void> {
        return this.request(false);
    }

    /**
     * Runs when a deploy or destroy on this machine has written the target's
     * files (`DeployFilesWatch`): not throttled, since such writes are rare.
     */
    checkNow(): Promise<void> {
        return this.request(true);
    }

    private async request(immediate: boolean): Promise<void> {
        if (this.disposed) {
            return;
        }
        const target = this.deps.target();
        if (target === undefined || this.deps.busy() || this.checking) {
            // Refused for now, whatever asked: kept, and checked once the refusal ends.
            this.again = true;
            return;
        }
        const now = Date.now();
        if (
            !immediate &&
            this.lastCheck !== undefined &&
            now - this.lastCheck < REMOTE_STATE_INTERVAL_MS
        ) {
            this.scheduleTrailing();
            return;
        }
        this.lastCheck = now;
        this.checking = true;
        // This listing covers the reports kept so far.
        this.again = false;
        const stamp = await this.observe(target);
        this.checking = false;
        // Reports that came while the listing was in flight: it may predate them.
        const rerun = this.again;
        this.again = false;
        if (stamp !== undefined) {
            // The target may have changed, or a deploy started, while the call was in flight. The change still
            // counts: it is checked again once the refusal ends (`busyEnded`, or a summary of the new target).
            const valid =
                !this.disposed && this.deps.target()?.key === target.key && !this.deps.busy();
            if (!valid) {
                this.again = true;
            } else if (this.seen.get(target.key) !== stamp) {
                this.deps.log.debug(
                    `The deployed state of ${target.statePath} changed outside the extension; refreshing it.`,
                );
                try {
                    // Not recorded here: the refresh's summary records the stamp once it has loaded.
                    await this.deps.refresh();
                } catch (e) {
                    this.deps.log.debug("Refreshing the deployed state after a change failed.", e);
                }
            }
        }
        // Only a report sets `again`, so this can't loop: a failed listing is looked at once more if one came meanwhile.
        if (rerun) {
            void this.checkNow();
        }
    }

    /**
     * Runs when a deploy, a destroy or a summary ends (`BundleService`). A report
     * kept while it ran is checked once now, against the stamp the summary recorded.
     * Nothing runs when no report was kept.
     */
    busyEnded(): Promise<void> {
        if (!this.again || this.deps.busy()) {
            return Promise.resolve();
        }
        return this.checkNow();
    }

    /** Records `stamp` as seen for `target`: the deployed state loaded now reflects it. */
    record(target: RemoteStateTarget, stamp: RemoteStamp): void {
        this.seen.set(target.key, stamp);
    }

    /** The target's stamp, or undefined when the call failed, which is logged at debug level. */
    async observe(
        target: RemoteStateTarget,
        signal?: AbortSignal,
    ): Promise<RemoteStamp | undefined> {
        try {
            return await this.stamp(target, signal);
        } catch (e) {
            this.deps.log.debug(`Can't read the deployed state of ${target.statePath}.`, e);
            return undefined;
        }
    }

    dispose(): void {
        this.disposed = true;
        clearTimeout(this.trailing);
        this.trailing = undefined;
    }

    /** One check at the interval's end, however many were asked for meanwhile. */
    private scheduleTrailing(): void {
        if (this.trailing !== undefined || this.lastCheck === undefined) {
            return;
        }
        const delay = Math.max(0, this.lastCheck + REMOTE_STATE_INTERVAL_MS - Date.now());
        this.trailing = setTimeout(() => {
            this.trailing = undefined;
            void this.check();
        }, delay);
    }
}

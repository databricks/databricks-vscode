import path from "node:path";
import { WorkspaceFilesClient } from "@databricks/sdk-workspacefiles/v1";
import { isCancellation } from "../../platform/errors";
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

/** A listing's answer: a stamp, or `locked` while a deploy holds the folder. */
export type RemoteListing = RemoteStamp | "locked";

/** The state folder of the selected target, in one workspace. */
export interface RemoteStateTarget {
    /** Names the project, the workspace, the target and the folder: a clone of the bundle has its own local cache. */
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

/** A failed refresh is tried again by a focus or view check after this long. */
const FAILED_RETRY_MS = 5 * 60_000;

/** The lock a deploy writes in the state folder before it applies changes (CLI 1.28.0). */
const DEPLOY_LOCK = "deploy.lock";

/** A lock older than this is a deploy that died: it doesn't hold the folder. */
const STALE_LOCK_MS = 60 * 60_000;

/** A follow-up looks again after these waits, one after another; the last one repeats. */
const FOLLOW_UP_MS = [30_000, 60_000, 120_000, 300_000];

/** A follow-up stops after this many failed listings in a row. */
const FOLLOW_UP_FAILURES = 3;

/**
 * One workspace call: the state folder's listing, through the same client the
 * explorer uses. A deploy moves the newest entry's `modified_at`, even one
 * that changes nothing. Any failure but a missing folder throws.
 */
export async function remoteStateStamp(
    target: RemoteStateTarget,
    signal?: AbortSignal,
): Promise<RemoteListing> {
    try {
        // A background check: a failure waits for the next check, not for a retry.
        const { objects = [] } = await target.connection.api
            .get(WorkspaceFilesClient)
            .list(
                { path: target.statePath },
                calls.read({ signal, timeout: LISTING_TIMEOUT_MS, maxRetries: 0 }),
            );
        // The lock's age is the server's `modified_at` against this machine's clock. A lock without one can't be aged.
        const lock = objects.find((o) => path.posix.basename(o.path ?? "") === DEPLOY_LOCK);
        const stale =
            lock?.modifiedAt === undefined || Date.now() - Number(lock.modifiedAt) > STALE_LOCK_MS;
        if (lock !== undefined && !stale) {
            return "locked";
        }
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
    /** Whether a deploy or destroy, or a summary, runs: a check waits for it. */
    readonly busy: () => boolean;
    /**
     * Reloads the target's deployed state with `--force-pull`. Resolves only once
     * the reload has loaded, and throws otherwise.
     */
    readonly refresh: () => Promise<void>;
    readonly log: Logger;
    /** Defaults to `remoteStateStamp`. */
    readonly stamp?: (target: RemoteStateTarget, signal?: AbortSignal) => Promise<RemoteListing>;
}

/**
 * Notices a deploy, destroy or other state change made outside the extension, in a terminal, by an AI agent, in CI
 * or by a colleague. A check lists the target's state folder; when the newest stamp differs from the one recorded for
 * that target, it refreshes the deployed state with `--force-pull`. The recorded stamp is the listing's, taken before
 * the refresh read the state, so a change made during the read is seen by the next check. A target with no recorded
 * stamp is refreshed once.
 *
 * A deploy elsewhere writes no local file at its end, so a folder that is locked, or a failed listing after a deploy's
 * trigger, is followed up with backoff: 30 s, 1 min, 2 min, then every 5 min. The follow-up stops once a listing finds
 * the folder unlocked, or after three failed listings in a row. A lock older than an hour, or without a `modified_at`,
 * doesn't hold the folder.
 *
 * Checks run at most once per interval (the rest trail it), never during a deploy, destroy or summary, and never
 * alongside another check. A refresh that failed isn't repeated by a focus or view check for the same stamp until
 * five minutes have passed; a deploy's files, the Refresh, or a target switch repeat it at once. It never throws.
 */
export class RemoteStateWatch {
    private readonly seen = new Map<string, RemoteStamp>();
    /** The refresh that failed last: its target, its listing, and when it failed. */
    private failed?: { readonly key: string; readonly stamp: RemoteStamp; readonly at: number };
    private readonly stamp: (
        target: RemoteStateTarget,
        signal?: AbortSignal,
    ) => Promise<RemoteListing>;
    private lastCheck?: number;
    private checking = false;
    /** Refused for a deploy, a summary or no target, or the target changed: kept for `busyEnded`. */
    private again = false;
    /** Asked for while a check ran: checked once it ends. */
    private rerun = false;
    /** One of those asks was immediate (a deploy's): that one runs at once. */
    private rerunNow = false;
    private trailing?: ReturnType<typeof setTimeout>;
    /** The follow-up's backoff position, the failed listings in a row, and its pending look. */
    private followStep = 0;
    private followFailures = 0;
    private followTimer?: ReturnType<typeof setTimeout>;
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

    /** Lifts the hold on a failed refresh: a deploy's files, the user's Refresh, or a target switch call this. */
    retry(): void {
        this.failed = undefined;
    }

    private async request(immediate: boolean): Promise<void> {
        if (this.disposed) {
            return;
        }
        if (this.checking) {
            this.rerun = true;
            this.rerunNow ||= immediate;
            return;
        }
        const target = this.deps.target();
        if (target === undefined) {
            // Nothing to follow without a target: signed out, or no loaded configuration.
            this.stopFollowUp();
            this.again = true;
            return;
        }
        if (this.deps.busy()) {
            this.again = true;
            return;
        }
        // Monotonic, so a wall clock set back doesn't hold checks up.
        const now = performance.now();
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
        // This check covers the reports kept so far.
        this.again = false;
        this.rerun = false;
        this.rerunNow = false;
        try {
            await this.checkTarget(target, immediate);
        } finally {
            this.checking = false;
        }
        if (this.rerun) {
            const now = this.rerunNow;
            this.rerun = false;
            this.rerunNow = false;
            void this.request(now);
        }
    }

    /** One listing, and a refresh if the folder changed. */
    private async checkTarget(target: RemoteStateTarget, immediate: boolean): Promise<void> {
        let listing: RemoteListing;
        try {
            listing = await this.stamp(target);
        } catch (e) {
            this.deps.log.debug(`Can't read the deployed state of ${target.statePath}.`, e);
            // A failed listing of an immediate check (a deploy's, or a follow-up's own look) is looked at again.
            if (immediate) {
                if (++this.followFailures >= FOLLOW_UP_FAILURES) {
                    this.stopFollowUp();
                } else {
                    this.followUp();
                }
            }
            return;
        }
        if (listing === "locked") {
            this.followFailures = 0;
            this.deps.log.debug(`A deploy holds ${target.statePath}; checking again with backoff.`);
            this.followUp();
            return;
        }
        // Unlocked: a follow-up is over, whatever the rest of the check finds.
        this.stopFollowUp();
        // The target changed, or a deploy started, during the listing: checked once that ends.
        if (this.disposed || this.deps.target()?.key !== target.key || this.deps.busy()) {
            this.again = true;
            return;
        }
        if (this.seen.get(target.key) === listing) {
            return;
        }
        if (
            this.failed?.key === target.key &&
            this.failed.stamp === listing &&
            performance.now() - this.failed.at < FAILED_RETRY_MS
        ) {
            return;
        }
        this.deps.log.debug(
            `The deployed state of ${target.statePath} changed outside the extension; refreshing it.`,
        );
        try {
            await this.deps.refresh();
        } catch (e) {
            // A refresh cut short by a target change isn't a failure: the next check runs it.
            if (!isCancellation(e)) {
                this.failed = { key: target.key, stamp: listing, at: performance.now() };
            }
            this.deps.log.debug("Refreshing the deployed state after a change failed.", e);
            return;
        }
        this.failed = undefined;
        // The listing, not a later one: it came before the refresh read the state.
        this.seen.set(target.key, listing);
    }

    /**
     * Runs when a deploy, a destroy or a summary ends (`BundleService`). A report
     * kept while it ran is checked once now. Nothing runs when no report was kept.
     */
    busyEnded(): Promise<void> {
        if (!this.again || this.deps.busy()) {
            return Promise.resolve();
        }
        return this.checkNow();
    }

    dispose(): void {
        this.disposed = true;
        clearTimeout(this.trailing);
        this.trailing = undefined;
        this.stopFollowUp();
    }

    /** One check at the interval's end, however many were asked for meanwhile. */
    private scheduleTrailing(): void {
        if (this.trailing !== undefined || this.lastCheck === undefined) {
            return;
        }
        const delay = Math.max(0, this.lastCheck + REMOTE_STATE_INTERVAL_MS - performance.now());
        this.trailing = setTimeout(() => {
            this.trailing = undefined;
            void this.check();
        }, delay);
    }

    /** Schedules the next look at the folder, after the backoff's next wait; never two at once, and none after dispose. */
    private followUp(): void {
        if (this.disposed || this.followTimer !== undefined) {
            return;
        }
        const delay = FOLLOW_UP_MS[Math.min(this.followStep, FOLLOW_UP_MS.length - 1)];
        this.followStep++;
        this.followTimer = setTimeout(() => {
            this.followTimer = undefined;
            void this.request(true);
        }, delay);
    }

    /** Ends the follow-up: the folder is unlocked, the target is gone, or its listings failed too often. */
    private stopFollowUp(): void {
        this.followStep = 0;
        this.followFailures = 0;
        clearTimeout(this.followTimer);
        this.followTimer = undefined;
    }
}

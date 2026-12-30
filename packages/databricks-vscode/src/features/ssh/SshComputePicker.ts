import { QuickPickItemKind, type QuickPick, type QuickPickItem } from "vscode";
import type { WorkspaceBaseEnvironment } from "../../kernel/cli/commands/environments";
import { isBaseEnvironmentName, type SshConnectCompute } from "../../kernel/cli/commands/ssh";
import {
    formatClusterState,
    formatQuickPickClusterDetails,
    isSingleUserOf,
    sortClusters,
    type ClusterDetails,
} from "../../kernel/compute/clusters";
import type { ComputeService } from "../../kernel/compute/ComputeService";
import type { Compute } from "../../kernel/compute/effectiveCompute";
import { CancelledError } from "../../platform/errors";
import type { Logger } from "../../platform/log";

/** Verbatim: `ssh_connection.ucws` types "Serverless" and picks this item. */
export const SERVERLESS_LABEL = "$(cloud) Serverless";

/** The base environment step's first item: no `--base-environment`, as before the step. */
export const DEFAULT_BASE_ENVIRONMENT_LABEL = "Default";

interface ServerlessItem extends QuickPickItem {
    readonly accelerator?: string;
}

interface ClusterItem extends QuickPickItem {
    readonly cluster: ClusterDetails;
}

type Item = ServerlessItem | ClusterItem;

type ServerlessCompute = Extract<SshConnectCompute, { kind: "serverless" }>;

interface BaseEnvironmentItem extends QuickPickItem {
    /** Absent for the Default item. */
    readonly baseEnvironment?: string;
}

function isClusterItem(item: QuickPickItem): item is ClusterItem {
    return (item as Partial<ClusterItem>).cluster !== undefined;
}

/** Plain serverless, then the serverless GPU accelerators the CLI supports. Always shown, whatever is typed. */
const SERVERLESS_ITEMS: readonly ServerlessItem[] = [
    { label: SERVERLESS_LABEL, alwaysShow: true },
    { label: "$(cloud) Serverless GPU 1xA10", alwaysShow: true, accelerator: "GPU_1xA10" },
    { label: "$(cloud) Serverless GPU 8xH100", alwaysShow: true, accelerator: "GPU_8xH100" },
];

export interface SshComputePickerDeps {
    readonly compute: Pick<ComputeService, "clusters" | "refreshClusters" | "effective">;
    /** The signed-in user: only their single-user clusters can host a tunnel. */
    readonly userName: string;
    readonly createQuickPick: <T extends QuickPickItem>() => QuickPick<T>;
    readonly log: Logger;
    /** When the list stops counting as loading, if it hasn't finished. */
    readonly loadingTimeoutMs?: number;
    /** The workspace's base environments, for serverless. Without it, there is no base environment step. */
    readonly listBaseEnvironments?: (
        signal: AbortSignal,
    ) => Promise<readonly WorkspaceBaseEnvironment[]>;
}

/**
 * The tunnel's compute picker (SSH-01), ported from the old
 * `SshCommands.pickCompute`: the serverless items at once, then a separator
 * that reads "Loading clusters…" until the list is complete (or for 10
 * seconds at most), then the user's single-user clusters from the
 * workspace's whole list, running ones first. A stopped cluster is
 * offered too: `ssh connect` starts it. The current compute is
 * preselected once, when its item first shows.
 *
 * For serverless (plain or GPU), an optional second step offers the
 * workspace's base environments for that compute, CPU or GPU, after
 * "Default", which passes none. They are listed as the picker opens, so the
 * step is usually ready when it is reached; otherwise the first picker
 * shows a spinner until they are, for the loading timeout at most. The step
 * is skipped when the listing fails, times out, or has nothing for the
 * compute.
 *
 * Resolves to the chosen compute, or undefined when dismissed. Nothing is
 * saved: the tunnel's compute isn't the project's.
 */
export async function pickSshCompute(
    deps: SshComputePickerDeps,
): Promise<SshConnectCompute | undefined> {
    const timeoutMs = deps.loadingTimeoutMs ?? 10_000;
    // Started at once: the CLI takes a few seconds, which the user would
    // otherwise wait after choosing serverless. Aborted when not needed.
    const controller = new AbortController();
    const listing = listBaseEnvironments(deps, controller.signal);
    try {
        const choice = await pickCompute(deps, timeoutMs);
        if (choice === undefined) {
            return undefined;
        }
        const { item, quickPick } = choice;
        if (isClusterItem(item)) {
            quickPick.dispose();
            return { kind: "cluster", clusterId: item.cluster.id };
        }
        const serverless: ServerlessCompute = {
            kind: "serverless",
            ...(item.accelerator !== undefined ? { accelerator: item.accelerator } : {}),
        };
        const environments = await waitForListing(quickPick, listing, timeoutMs);
        quickPick.dispose();
        if (environments === DISMISSED) {
            return undefined;
        }
        const offered = offeredBaseEnvironments(environments ?? [], item.accelerator);
        return offered.length === 0
            ? serverless
            : await pickBaseEnvironment(deps, serverless, offered);
    } finally {
        controller.abort();
    }
}

/** The listing, or undefined when there is none or it failed. Never rejects. */
function listBaseEnvironments(deps: SshComputePickerDeps, signal: AbortSignal): Listing {
    const list = deps.listBaseEnvironments;
    if (list === undefined) {
        return { done: true, result: Promise.resolve(undefined) };
    }
    const listing: Listing = {
        done: false,
        result: (async () => list(signal))()
            .catch((e: unknown) => {
                if (!(e instanceof CancelledError)) {
                    deps.log.warn("Can't list base environments for the SSH tunnel", e);
                }
                return undefined;
            })
            .finally(() => {
                listing.done = true;
            }),
    };
    return listing;
}

interface Listing {
    done: boolean;
    readonly result: Promise<readonly WorkspaceBaseEnvironment[] | undefined>;
}

const DISMISSED = Symbol("dismissed");

/**
 * The listing's result, once it has settled. Until then the compute picker
 * stays open with a spinner, so no empty second picker flashes; Esc there
 * dismisses, and a listing that hangs is given up after the timeout.
 */
async function waitForListing(
    quickPick: QuickPick<Item>,
    listing: Listing,
    timeoutMs: number,
): Promise<readonly WorkspaceBaseEnvironment[] | undefined | typeof DISMISSED> {
    if (listing.done) {
        return listing.result;
    }
    quickPick.busy = true;
    quickPick.placeholder = "Loading base environments…";
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let hidden: { dispose(): unknown } | undefined;
    try {
        return await Promise.race([
            listing.result,
            new Promise<undefined>((resolve) => {
                timeout = setTimeout(() => resolve(undefined), timeoutMs);
            }),
            new Promise<typeof DISMISSED>((resolve) => {
                hidden = quickPick.onDidHide(() => resolve(DISMISSED));
            }),
        ]);
    } finally {
        clearTimeout(timeout);
        hidden?.dispose();
    }
}

/**
 * The environments offered for the compute, in the CLI's order: GPU ones
 * with an accelerator, CPU ones (a type that is absent, empty or "CPU")
 * without. A name that isn't a resource name is never offered.
 */
function offeredBaseEnvironments(
    environments: readonly WorkspaceBaseEnvironment[],
    accelerator: string | undefined,
): WorkspaceBaseEnvironment[] {
    return environments.filter((e) => {
        if (!isBaseEnvironmentName(e.name)) {
            return false;
        }
        const type = (e.type ?? "").toUpperCase();
        return accelerator !== undefined ? type === "GPU" : type === "" || type === "CPU";
    });
}

/** The second step. Default first and active, so Enter keeps the environment as it is. */
async function pickBaseEnvironment(
    deps: SshComputePickerDeps,
    serverless: ServerlessCompute,
    environments: readonly WorkspaceBaseEnvironment[],
): Promise<SshConnectCompute | undefined> {
    const quickPick = deps.createQuickPick<BaseEnvironmentItem>();
    quickPick.title = "Select base environment for SSH tunnel";
    quickPick.placeholder = "Default keeps the serverless environment as it is";
    quickPick.canSelectMany = false;
    const defaultItem: BaseEnvironmentItem = {
        label: DEFAULT_BASE_ENVIRONMENT_LABEL,
        description: "No base environment",
    };
    quickPick.items = [
        defaultItem,
        ...environments.map((e): BaseEnvironmentItem => ({
            label: e.displayName || e.name.slice(e.name.indexOf("/") + 1),
            ...(e.name.startsWith("workspace-base-environments/databricks_")
                ? { description: "Databricks-provided" }
                : {}),
            detail: e.name,
            baseEnvironment: e.name,
        })),
    ];
    quickPick.activeItems = [defaultItem];
    const choice = await pickOne(quickPick);
    quickPick.dispose();
    if (choice === undefined) {
        return undefined;
    }
    return choice.baseEnvironment === undefined
        ? serverless
        : { ...serverless, baseEnvironment: choice.baseEnvironment };
}

/** Shows the quick pick. Resolves to the first item selected (a repeated Enter is ignored), or undefined when it is hidden first. */
function pickOne<T extends QuickPickItem>(quickPick: QuickPick<T>): Promise<T | undefined> {
    return new Promise<T | undefined>((resolve) => {
        let settled = false;
        quickPick.onDidChangeSelection((selected) => {
            if (!settled && selected[0] !== undefined) {
                settled = true;
                resolve(selected[0]);
            }
        });
        quickPick.onDidHide(() => {
            if (!settled) {
                settled = true;
                resolve(undefined);
            }
        });
        quickPick.show();
    });
}

/**
 * The compute picker. Resolves to the chosen item with the quick pick, still
 * open, for the caller to dispose; or undefined, disposed, when dismissed.
 */
async function pickCompute(
    deps: SshComputePickerDeps,
    timeoutMs: number,
): Promise<{ item: Item; quickPick: QuickPick<Item> } | undefined> {
    const { compute } = deps;
    const quickPick = deps.createQuickPick<Item>();
    quickPick.title = "Select compute for SSH tunnel";
    quickPick.placeholder = "Loading dedicated clusters…";
    quickPick.keepScrollPosition = true;
    quickPick.canSelectMany = false;
    quickPick.busy = true;

    let loading = true;
    let preselected = false;
    const current = compute.effective.value;
    const render = () => {
        const clusters = sortClusters(
            compute.clusters.value.clusters.filter((c) => isSingleUserOf(c, deps.userName)),
        );
        const items: Item[] = [
            ...SERVERLESS_ITEMS,
            {
                label: loading
                    ? "Loading clusters…"
                    : clusters.length > 0
                      ? "Dedicated clusters"
                      : "No dedicated clusters found",
                kind: QuickPickItemKind.Separator,
            },
            ...clusters.map((cluster): ClusterItem => ({
                label: `$(server) ${cluster.name} (${cluster.id})`,
                detail: `${formatClusterState(cluster.state)} | ${formatQuickPickClusterDetails(cluster)}`,
                cluster,
            })),
        ];
        quickPick.items = items;
        // Once: re-applying it on every repaint would pull the highlight
        // back while the user moves through the list.
        if (!preselected) {
            const match = preselection(items, current);
            if (match !== undefined) {
                preselected = true;
                quickPick.activeItems = [match];
            }
        }
    };
    const stopLoading = () => {
        if (loading) {
            loading = false;
            quickPick.busy = false;
            quickPick.placeholder = undefined;
            render();
        }
    };

    const subscription = compute.clusters.onDidChange(render);
    // The previous list, if any, shows until the new one arrives.
    render();
    let open = true;
    void compute
        .refreshClusters()
        .catch((e: unknown) => deps.log.warn("Can't list clusters for the SSH tunnel", e))
        .finally(() => {
            if (open) {
                stopLoading();
            }
        });
    // A listing that hangs mustn't keep the spinner going.
    const timeout = setTimeout(stopLoading, timeoutMs);

    const item = await pickOne(quickPick);
    open = false;
    clearTimeout(timeout);
    subscription.dispose();

    if (item === undefined) {
        quickPick.dispose();
        return undefined;
    }
    return { item, quickPick };
}

/**
 * The attached cluster if it is listed, else Serverless when that is the current compute. The
 * serverless default is not a choice, so it isn't pre-selected: Enter must not start a session.
 */
function preselection(items: readonly Item[], current: Compute | undefined): Item | undefined {
    switch (current?.kind) {
        case "cluster":
            return items.find((i) => isClusterItem(i) && i.cluster.id === current.clusterId);
        case "serverless":
            return current.source === "default"
                ? undefined
                : items.find((i) => i.label === SERVERLESS_LABEL);
        default:
            return undefined;
    }
}

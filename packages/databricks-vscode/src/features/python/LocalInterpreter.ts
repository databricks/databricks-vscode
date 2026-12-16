import { Emitter, type Disposable } from "../../platform/event";
import type { Logger } from "../../platform/log";
import type { InterpreterSource } from "../../kernel/feature";
import type { MsPython } from "./MsPython";

/**
 * Bundle calls' interpreter in a local window: ms-python's selection, read
 * without waiting for ms-python to be ready (`startedExecutable`). In a
 * folder it has stored no selection for, those first reads can give another
 * interpreter than the `.venv` it selects by the time it's ready. So once
 * it's ready, `onDidChange` fires for each root read before then whose
 * executable is now another.
 */
export class LocalInterpreter implements InterpreterSource, Disposable {
    /** The first executable read for each root before ms-python was ready. */
    private readonly early = new Map<string, string | undefined>();
    private ready = false;
    private readonly changed = new Emitter<string>();
    readonly onDidChange = this.changed.event;

    constructor(
        private readonly msPython: Pick<MsPython, "startedExecutable" | "load">,
        private readonly log: Logger,
    ) {}

    async executable(root: string): Promise<string | undefined> {
        const executable = await this.msPython.startedExecutable(root);
        if (!this.ready && !this.early.has(root)) {
            this.early.set(root, executable);
            if (this.early.size === 1) {
                void this.compareWhenReady();
            }
        }
        return executable;
    }

    private async compareWhenReady(): Promise<void> {
        try {
            await this.msPython.load();
            this.ready = true;
            for (const [root, before] of this.early) {
                const now = await this.msPython.startedExecutable(root);
                if (now !== before) {
                    this.log.info(
                        `The Python interpreter changed once ms-python was ready, from ${before ?? "none"} to ${now ?? "none"}: validating the bundle again`,
                    );
                    this.changed.fire(root);
                }
            }
        } catch (e) {
            this.log.warn("Failed to read the Python interpreter once ms-python was ready", e);
        } finally {
            this.ready = true;
            this.early.clear();
        }
    }

    dispose(): void {
        this.changed.dispose();
    }
}

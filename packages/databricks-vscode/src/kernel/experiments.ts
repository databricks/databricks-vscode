import { setting, type Settings } from "../platform/settings";

/**
 * The experiments a user opted into. Declared in `kernel/` so that features read the same
 * setting: each one reads only the values it owns (`views.cluster`, `views.genie`).
 */
export const EXPERIMENTS = setting<string[]>("databricks", "experiments.optInto", []);

/** Whether the user opted into `experiment` in `databricks.experiments.optInto`. */
export function optedInto(settings: Settings, experiment: string): boolean {
    return settings.get(EXPERIMENTS).includes(experiment);
}

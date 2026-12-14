/**
 * The entries of `databricks environments list-workspace-base-environments
 * --output json` (CLI 1.31.0), without `spec.dependencies`: GPU ones first,
 * then CPU ones, in the CLI's order.
 */
export const BASE_ENVIRONMENTS = [
    baseEnvironment("GPU", "AI Latest", "databricks_ai", "6", true),
    baseEnvironment("GPU", "AI v6", "databricks_ai_v6", "6"),
    baseEnvironment("GPU", "AI v5", "databricks_ai_v5", "5"),
    baseEnvironment("GPU", "AI v4", "databricks_ai_v4", "4"),
    baseEnvironment("CPU", "ML Latest", "databricks_ml", "6"),
    baseEnvironment("CPU", "ML v6", "databricks_ml_v6", "6"),
    baseEnvironment("CPU", "ML v5", "databricks_ml_v5", "5"),
];

function baseEnvironment(
    type: string,
    displayName: string,
    id: string,
    version: string,
    isDefault = false,
) {
    return {
        base_environment_type: type,
        display_name: displayName,
        is_default: isDefault,
        name: `workspace-base-environments/${id}`,
        spec: { environment_version: version },
        status: "CREATED",
    };
}

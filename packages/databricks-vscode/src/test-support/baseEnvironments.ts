/**
 * A made-up listing of workspace base environments, in the shape of the JSON
 * array the CLI's base-environment listing returns (without
 * `spec.dependencies`): GPU ones first, then CPU ones. The names and versions
 * are placeholders.
 */
export const BASE_ENVIRONMENTS = [
    baseEnvironment("GPU", "Example GPU Latest", "databricks_example_gpu", "3", true),
    baseEnvironment("GPU", "Example GPU 3", "databricks_example_gpu_3", "3"),
    baseEnvironment("GPU", "Example GPU 2", "databricks_example_gpu_2", "2"),
    baseEnvironment("GPU", "Example GPU 1", "databricks_example_gpu_1", "1"),
    baseEnvironment("CPU", "Example CPU Latest", "databricks_example_cpu", "3"),
    baseEnvironment("CPU", "Example CPU 3", "databricks_example_cpu_3", "3"),
    baseEnvironment("CPU", "Example CPU 2", "databricks_example_cpu_2", "2"),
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

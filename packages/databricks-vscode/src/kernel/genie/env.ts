/**
 * The environment Genie runs with: the child environment (`kernel.childEnv()`)
 * without the extension's connection. Genie chooses its own profile from its
 * own config, and its external auth helper (`databricks`) follows the profile
 * the environment names, so a connected profile that differs from Genie's
 * would make Genie act as the wrong identity, or fail. The rest (PATH, the
 * proxy and certificate settings, GENIE_HOME) passes through.
 */
export function genieEnv(childEnv: Readonly<Record<string, string>>): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(childEnv)) {
        if (!name.toUpperCase().startsWith("DATABRICKS_") && !name.startsWith("BUNDLE_VAR_")) {
            env[name] = value;
        }
    }
    return env;
}

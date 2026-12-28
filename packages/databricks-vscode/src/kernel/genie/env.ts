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

/**
 * The environment of the terminal that runs Genie's terminal app with the extension's layer (`genie -p`): Genie's
 * environment, plus the config file the window's profiles are in. The layer names those profiles, and Genie's auth
 * command, and the `databricks` commands Genie runs, find them only in that file. The bundled CLI's folder isn't
 * added to PATH: Genie puts the CLI it ships first on PATH for its sign-in and its commands. The terminal is
 * started with `strictEnv`, so VS Code neither merges its own environment nor applies the extensions'
 * environment collections: the two terminal variables it would set come from here.
 */
export function genieTerminalEnv(
    childEnv: Readonly<Record<string, string>>,
): Record<string, string> {
    const env = genieEnv(childEnv);
    const configFile = childEnv.DATABRICKS_CONFIG_FILE;
    if (configFile !== undefined && configFile !== "") {
        env.DATABRICKS_CONFIG_FILE = configFile;
    }
    env.TERM_PROGRAM = "vscode";
    env.COLORTERM = "truecolor";
    return env;
}

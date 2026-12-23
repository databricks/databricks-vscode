import { describe, expect, it } from "vitest";
import { genieEnv, genieTerminalEnv } from "./env";

describe("genieEnv", () => {
    it("drops the connection the extension's child environment carries", () => {
        const child = {
            PATH: "/usr/bin",
            HTTPS_PROXY: "http://proxy.example.com:3128",
            GENIE_HOME: "/home/me/.genie",
            DATABRICKS_CONFIG_FILE: "/home/me/.databrickscfg",
            DATABRICKS_CONFIG_PROFILE: "connected",
            DATABRICKS_HOST: "https://fake-workspace.example.com",
            DATABRICKS_TOKEN: "dapi-test",
            DATABRICKS_CLUSTER_ID: "0000-test",
            BUNDLE_VAR_env: "dev",
        };
        const env = genieEnv(child);
        expect(env).toEqual({
            PATH: "/usr/bin",
            HTTPS_PROXY: "http://proxy.example.com:3128",
            GENIE_HOME: "/home/me/.genie",
        });
    });

    it("drops the variables whatever their case", () => {
        expect(genieEnv({ databricks_config_profile: "x", PATH: "/bin" })).toEqual({
            PATH: "/bin",
        });
    });
});

describe("genieTerminalEnv", () => {
    const child = {
        PATH: "/usr/bin",
        HTTPS_PROXY: "http://proxy.example.com:3128",
        GENIE_HOME: "/home/me/.genie",
        DATABRICKS_CONFIG_FILE: "/home/me/custom.databrickscfg",
        DATABRICKS_CONFIG_PROFILE: "connected",
        DATABRICKS_HOST: "https://fake-workspace.example.com",
        DATABRICKS_WORKSPACE_ID: "1234567890",
        DATABRICKS_CLI_PATH: "/extension/bin/databricks",
        DATABRICKS_CLUSTER_ID: "0000-test",
        BUNDLE_VAR_env: "dev",
    };

    it("is Genie's environment with the config file the layer's profiles are in, and VS Code's terminal variables", () => {
        expect(genieTerminalEnv(child)).toEqual({
            PATH: "/usr/bin",
            HTTPS_PROXY: "http://proxy.example.com:3128",
            GENIE_HOME: "/home/me/.genie",
            DATABRICKS_CONFIG_FILE: "/home/me/custom.databrickscfg",
            TERM_PROGRAM: "vscode",
            COLORTERM: "truecolor",
        });
    });

    it("names no config file when the child environment has none", () => {
        expect(genieTerminalEnv({ PATH: "/bin" })).toEqual({
            PATH: "/bin",
            TERM_PROGRAM: "vscode",
            COLORTERM: "truecolor",
        });
    });
});

import { describe, expect, it } from "vitest";
import {
    describeSshCompute,
    isBaseEnvironmentName,
    sshConnectArgs,
    sshConnectCommandLine,
    sshConnectEnv,
} from "./ssh";

describe("the ssh connect command", () => {
    it("connects to serverless by default", () => {
        expect(sshConnectArgs({ kind: "serverless" }, "vscode")).toEqual([
            "ssh",
            "connect",
            "--ide=vscode",
            "--auto-approve",
        ]);
    });

    it("asks for a GPU accelerator on serverless", () => {
        expect(sshConnectArgs({ kind: "serverless", accelerator: "GPU_8xH100" }, "cursor")).toEqual(
            ["ssh", "connect", "--ide=cursor", "--auto-approve", "--accelerator=GPU_8xH100"],
        );
    });

    it("starts a stopped dedicated cluster", () => {
        expect(sshConnectArgs({ kind: "cluster", clusterId: "0123-abc" }, "vscode")).toEqual([
            "ssh",
            "connect",
            "--ide=vscode",
            "--auto-approve",
            "--cluster=0123-abc",
            "--auto-start-cluster",
        ]);
    });

    it("passes a base environment on serverless, after the accelerator", () => {
        expect(
            sshConnectArgs(
                {
                    kind: "serverless",
                    baseEnvironment: "workspace-base-environments/databricks_example_cpu_2",
                },
                "vscode",
            ),
        ).toEqual([
            "ssh",
            "connect",
            "--ide=vscode",
            "--auto-approve",
            "--base-environment=workspace-base-environments/databricks_example_cpu_2",
        ]);
        expect(
            sshConnectArgs(
                {
                    kind: "serverless",
                    accelerator: "GPU_1xA10",
                    baseEnvironment: "workspace-base-environments/databricks_example_gpu_2",
                },
                "vscode",
            ),
        ).toEqual([
            "ssh",
            "connect",
            "--ide=vscode",
            "--auto-approve",
            "--accelerator=GPU_1xA10",
            "--base-environment=workspace-base-environments/databricks_example_gpu_2",
        ]);
    });

    it.each([
        "databricks_example_cpu_2",
        "workspace-base-environments/",
        "workspace-base-environments/a b",
        "workspace-base-environments/x; rm -rf ~",
        "workspace-base-environments/x/../y",
        "workspace-base-environments/$(whoami)",
        // `$` must not match before a trailing newline.
        "workspace-base-environments/x\n",
        "./env.yaml",
    ])("never passes the base environment %j", (value) => {
        expect(isBaseEnvironmentName(value)).toBe(false);
        const args = sshConnectArgs({ kind: "serverless", baseEnvironment: value }, "vscode");
        expect(args.some((a) => a.startsWith("--base-environment"))).toBe(false);
        expect(
            sshConnectCommandLine(
                "/cli",
                { kind: "serverless", baseEnvironment: value },
                "vscode",
                "posix",
            ),
        ).toBe("'/cli' ssh connect --ide=vscode --auto-approve");
    });

    it("describes the compute for the log, with only what it passes", () => {
        expect(describeSshCompute({ kind: "cluster", clusterId: "0123-abc" })).toBe(
            "cluster 0123-abc",
        );
        expect(describeSshCompute({ kind: "serverless" })).toBe("serverless");
        expect(describeSshCompute({ kind: "serverless", accelerator: "GPU_8xH100" })).toBe(
            "serverless (GPU_8xH100)",
        );
        expect(
            describeSshCompute({
                kind: "serverless",
                baseEnvironment: "workspace-base-environments/databricks_example_cpu_2",
            }),
        ).toBe(
            "serverless with base environment workspace-base-environments/databricks_example_cpu_2",
        );
        expect(
            describeSshCompute({
                kind: "serverless",
                accelerator: "GPU_1xA10",
                baseEnvironment: "workspace-base-environments/databricks_example_gpu_2",
            }),
        ).toBe(
            "serverless (GPU_1xA10) with base environment workspace-base-environments/databricks_example_gpu_2",
        );
        expect(describeSshCompute({ kind: "serverless", baseEnvironment: "./env.yaml" })).toBe(
            "serverless",
        );
    });

    it.each([
        [
            "posix",
            "/opt/my ext/databricks",
            "'/opt/my ext/databricks' ssh connect --ide=vscode --auto-approve",
        ],
        [
            "powershell",
            "C:\\ext\\databricks.exe",
            "& 'C:\\ext\\databricks.exe' ssh connect --ide=vscode --auto-approve",
        ],
        [
            "cmd",
            "C:\\ext\\databricks.exe",
            '"C:\\ext\\databricks.exe" ssh connect --ide=vscode --auto-approve',
        ],
    ] as const)("quotes the CLI for %s", (kind, cli, line) => {
        expect(sshConnectCommandLine(cli, { kind: "serverless" }, "vscode", kind)).toBe(line);
    });

    it("asks the CLI for text output", () => {
        expect(
            sshConnectEnv({
                DATABRICKS_OUTPUT_FORMAT: "json",
                DATABRICKS_CONFIG_PROFILE: "DEFAULT",
            }),
        ).toEqual({
            DATABRICKS_OUTPUT_FORMAT: "text",
            DATABRICKS_CONFIG_PROFILE: "DEFAULT",
        });
    });

    it("passes the editor's command only when it was found", () => {
        const childEnv = { DATABRICKS_OUTPUT_FORMAT: "json" };
        expect(sshConnectEnv(childEnv, "/opt/editor/bin/code")).toEqual({
            DATABRICKS_OUTPUT_FORMAT: "text",
            DATABRICKS_SSH_IDE_COMMAND: "/opt/editor/bin/code",
        });
        expect(sshConnectEnv(childEnv)).not.toHaveProperty("DATABRICKS_SSH_IDE_COMMAND");
    });

    it("keeps an editor command the environment already sets", () => {
        const childEnv = { DATABRICKS_SSH_IDE_COMMAND: "/home/me/bin/code" };
        expect(sshConnectEnv(childEnv, "/opt/editor/bin/code")).toEqual({
            DATABRICKS_OUTPUT_FORMAT: "text",
            DATABRICKS_SSH_IDE_COMMAND: "/home/me/bin/code",
        });
    });
});

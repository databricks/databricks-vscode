// The default config, pointed at the mock workspace (mock/README.md): VS Code and
// the specs' own calls go through the mock's proxy. MOCK_FOLDER_ONLY=1 drops
// the window without a folder (wdio.conf.ts).
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as base } from "./wdio.conf.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

// run-e2e.sh's MOCK_PROXY_PORT, for a run beside another.
const proxy = `http://127.0.0.1:${process.env.MOCK_PROXY_PORT ?? "8888"}`;
// The mock's intercepting proxy, which the trust windows go through: its certificate is in no store, so what a
// window trusts is only what it's given here, whatever run-e2e.sh made the OS store trust.
const interceptingProxy = `http://127.0.0.1:${process.env.MOCK_INTERCEPT_PORT ?? "8889"}`;
const INTERCEPT_CA = path.join(
    process.env.MOCK_DIR ?? "/tmp/databricks-vscode-e2e-mock",
    "intercept-cert.pem",
);

// The proxy-TLS journey (proxy_tls.trust.e2e.ts), in two windows that trust the mock's CA in different ways.
const TRUST_SPEC = "./src/proxy_tls.trust.e2e.ts";
// Every spec, and every spec but the trust one: `--spec` runs a spec in each window that doesn't exclude it, so the
// trust windows exclude these, or they'd run, say, the serverless spec with the wrong profile.
const ALL_SPECS = fs.globSync("src/**/*.e2e.ts").map((f) => `./${f.split("\\").join("/")}`);
const OTHER_SPECS = ALL_SPECS.filter((f) => f !== TRUST_SPEC);
// Each trust window's CA variables, in place of run-e2e.sh's, which name the mock's own certificate. VS Code reads
// them at start. SSL_CERT_FILE is unset in both: Node's system store reads it, so the window would test nothing.
const CA_VARIABLES = {
    untrusted: { NODE_EXTRA_CA_CERTS: undefined, SSL_CERT_FILE: undefined },
    trusted: { NODE_EXTRA_CA_CERTS: INTERCEPT_CA, SSL_CERT_FILE: undefined },
} as const;
const folderWindow = (base.capabilities as WebdriverIO.Capabilities[])[0]!;

// The Genie Code journeys (mock/genie): one window has the fake `genie` first on its PATH, the other has no `genie` at
// all, and each runs its own spec. The fake's log of what the extension sent is FAKE_GENIE_LOG in the first. The third
// has the fake too, and refuses the profiles listed in FAKE_GENIE_REFUSE_FILE (one per line): its spec empties the file
// to let Genie accept the profile, so the file is written again at the start of each run. The two with the fake keep its
// config in FAKE_GENIE_HOME, in their own home (below).
const GENIE_BIN = path.join(here, "mock", "genie", "bin");
const GENIE_LOG = path.join(os.tmpdir(), "databricks-vscode-e2e", "genie.jsonl");
const REFUSED_GENIE_LOG = path.join(os.tmpdir(), "databricks-vscode-e2e", "genie-refused.jsonl");
const GENIE_REFUSE_FILE = path.join(os.tmpdir(), "databricks-vscode-e2e", "genie-refuse.txt");
/** Set in the installed window's environment only, for genie.e2e.ts's terminal step. */
const AMBIENT_DATABRICKS_VARIABLE = "DATABRICKS_GENIE_E2E_AMBIENT";
/** The colour theme of a screenshot run of the Genie Code specs: light and high contrast; dark, the default, is unset. */
const GENIE_THEME = { light: "Default Light Modern", hc: "Default High Contrast" }[
    process.env.GENIE_THEME ?? ""
];
const GENIE_SPECS = {
    installed: "./src/genie.e2e.ts",
    missing: "./src/genie_not_installed.e2e.ts",
    refused: "./src/genie_refused.e2e.ts",
} as const;
// The launcher's PATH, as the worker had it: every window but the installed one gets it back, so a fake from an
// earlier window doesn't reach a later one.
const launcherPath = process.env.PATH ?? "";
const launcherHome = process.env.HOME;
const launcherInstallDir = process.env.GENIE_INSTALL_DIR;
const launcherGenieHome = process.env.GENIE_HOME;

const trustWindow = (
    trust: keyof typeof CA_VARIABLES,
    userSettings: Record<string, unknown>,
): WebdriverIO.Capabilities => ({
    ...folderWindow,
    "databricks:caTrust": trust,
    "wdio:specs": [TRUST_SPEC],
    "wdio:exclude": OTHER_SPECS,
    "wdio:vscodeOptions": {
        ...folderWindow["wdio:vscodeOptions"],
        userSettings: {
            ...folderWindow["wdio:vscodeOptions"]?.userSettings,
            "http.proxy": interceptingProxy,
            ...userSettings,
        },
    },
});

const genieWindow = (
    state: keyof typeof GENIE_SPECS,
    mapped: WebdriverIO.Capabilities,
): WebdriverIO.Capabilities => {
    const spec = GENIE_SPECS[state];
    return {
        ...mapped,
        "databricks:genie": state,
        "wdio:specs": [spec],
        "wdio:exclude": ALL_SPECS.filter((f) => f !== spec),
        "wdio:vscodeOptions": {
            ...mapped["wdio:vscodeOptions"],
            // The panel is opt-in, as a user turns it on: these windows opt in through their settings.
            userSettings: {
                ...mapped["wdio:vscodeOptions"]?.userSettings,
                "databricks.experiments.optInto": ["views.genie"],
                // The screenshot runs choose the theme (GENIE_THEME): dark, the default, takes them all.
                ...(GENIE_THEME !== undefined ? { "workbench.colorTheme": GENIE_THEME } : {}),
            },
        },
    };
};

const mockWindows = (base.capabilities as WebdriverIO.Capabilities[]).map((c) => ({
    ...c,
    "wdio:vscodeOptions": {
        ...c["wdio:vscodeOptions"],
        userSettings: {
            ...c["wdio:vscodeOptions"]?.userSettings,
            "http.proxy": proxy,
            "http.systemCertificates": false,
        },
    },
}));

export const config: WebdriverIO.Config = {
    ...base,
    // Specs that call the workspace themselves (destroy) reach the mock through its proxy.
    before() {
        http.setGlobalProxyFromEnv({ HTTPS_PROXY: proxy, NO_PROXY: "localhost,127.0.0.1" });
    },
    // The worker's own environment, not the launcher's: E2E_WORKERS runs several windows at once, and
    // the launcher's environment is shared by every worker it starts. Other windows keep what run-e2e.sh set.
    async beforeSession(config, capabilities, specs) {
        const caps = capabilities as Record<string, unknown>;
        const trust = caps["databricks:caTrust"];
        if (trust === "untrusted" || trust === "trusted") {
            for (const [name, value] of Object.entries(CA_VARIABLES[trust])) {
                if (value === undefined) {
                    delete process.env[name];
                } else {
                    process.env[name] = value;
                }
            }
        }
        const genie = caps["databricks:genie"];
        const withFake = genie === "installed" || genie === "refused";
        process.env.PATH = launcherPath;
        if (launcherHome === undefined) {
            delete process.env.HOME;
        } else {
            process.env.HOME = launcherHome;
        }
        if (launcherInstallDir === undefined) {
            delete process.env.GENIE_INSTALL_DIR;
        } else {
            process.env.GENIE_INSTALL_DIR = launcherInstallDir;
        }
        if (launcherGenieHome === undefined) {
            delete process.env.GENIE_HOME;
        } else {
            process.env.GENIE_HOME = launcherGenieHome;
        }
        if (withFake) {
            const log = genie === "refused" ? REFUSED_GENIE_LOG : GENIE_LOG;
            fs.mkdirSync(path.dirname(log), { recursive: true });
            fs.writeFileSync(log, "");
            process.env.FAKE_GENIE_LOG = log;
        } else {
            delete process.env.FAKE_GENIE_LOG;
        }
        if (genie === "refused") {
            fs.mkdirSync(path.dirname(GENIE_REFUSE_FILE), { recursive: true });
            fs.writeFileSync(GENIE_REFUSE_FILE, "DEFAULT\n", { mode: 0o600 });
            process.env.FAKE_GENIE_REFUSE_FILE = GENIE_REFUSE_FILE;
        } else {
            delete process.env.FAKE_GENIE_REFUSE_FILE;
        }
        if (genie === "missing" || withFake) {
            // Only the spec's own Genie may answer here. A `genie` on the PATH, in ~/.local/bin or ~/.genie (the home) or in
            // GENIE_INSTALL_DIR would be found first, and it is the user's real one on a machine that has it, which
            // the mock suite must never run. So the PATH drops every folder that holds a `genie`, the home is a fresh,
            // empty one, GENIE_INSTALL_DIR an empty folder, and GENIE_HOME unset, so Genie's config is the fake's own, not
            // a folder the launcher's environment names. The installed window puts the fake first.
            const others = launcherPath
                .split(path.delimiter)
                .filter((dir) => dir !== "" && !fs.existsSync(path.join(dir, "genie")));
            process.env.PATH = (withFake ? [GENIE_BIN, ...others] : others).join(path.delimiter);
            process.env.HOME = fs.mkdtempSync(
                path.join(os.tmpdir(), "databricks-vscode-e2e-home-"),
            );
            process.env.GENIE_INSTALL_DIR = fs.mkdtempSync(
                path.join(os.tmpdir(), "databricks-vscode-e2e-genie-"),
            );
            delete process.env.GENIE_HOME;
        }
        // The fake writes its config (setup does) in the window's own home, never in the user's ~/.genie.
        if (withFake) {
            process.env.FAKE_GENIE_HOME = path.join(process.env.HOME ?? "", ".genie");
        } else {
            delete process.env.FAKE_GENIE_HOME;
        }
        // A variable of the editor's own environment, as a user's shell may export: Genie's terminal must not get it.
        if (genie === "installed") {
            process.env[AMBIENT_DATABRICKS_VARIABLE] = "from-the-editor";
        } else {
            delete process.env[AMBIENT_DATABRICKS_VARIABLE];
        }
        return base.beforeSession!(config, capabilities, specs);
    },
    capabilities: [
        ...mockWindows,
        // Verification off on purpose: this window tests the setting itself (http.proxyStrictSSL: false,
        // no CA trusted, the OS store off too). The one window that does.
        trustWindow("untrusted", {
            "http.proxyStrictSSL": false,
            "http.systemCertificates": false,
        }),
        trustWindow("trusted", {}),
        genieWindow("installed", mockWindows[0]!),
        genieWindow("missing", mockWindows[0]!),
        genieWindow("refused", mockWindows[0]!),
    ],
};

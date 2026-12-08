# Release: v2.24.2

## packages/databricks-vscode

## (2026-12-08)

-   Make 2.x's workflows and links work on release/2.x (#2389) ([78339de](https://github.com/databricks/databricks-vscode/commit/78339de)), closes [#2389](https://github.com/databricks/databricks-vscode/issues/2389)

# Release: v2.24.1

## packages/databricks-vscode

## (2026-11-23)

-   The invitation to try the v3 pre-release now appears once in each new window, including for users who saw it in 2.24.0, until you choose "Don't show again" or switch. [#2341](https://github.com/databricks/databricks-vscode/pull/2341)

# Release: v2.24.0

## packages/databricks-vscode

## (2026-11-20)

-   Deploy feature specs with Unity Catalog grants, set catalog isolation mode, and configure pipeline testing (Beta) in bundle YAML. The bundled Databricks CLI was updated from 1.24.0 to 1.27.0. Bundle deployments also retry transient file upload failures and preserve manually configured app compute sizes when the bundle omits them. [CLI 1.26.0](https://github.com/databricks/cli/releases/tag/v1.26.0) · [CLI 1.27.0](https://github.com/databricks/cli/releases/tag/v1.27.0)
-   Selecting multiple pipeline tables in Bundle Resource Explorer sends a separate refresh flag for each table. If you pass arguments manually, replace `--refresh orders,payments` with `--refresh orders --refresh payments`. The same applies to `--full-refresh`. [#2333](https://github.com/databricks/databricks-vscode/pull/2333)
-   Use Databricks `%pip` in Jupyter notebooks opened over SSH on serverless environment versions 5 and 6 and on dedicated clusters running recent Databricks Runtime versions. [CLI 1.25.0](https://github.com/databricks/cli/releases/tag/v1.25.0)
-   Install Databricks AI tools for GitHub Copilot when VS Code provides the `copilot` launcher but the Copilot CLI still needs to be installed. The extension offers to install the CLI and retry. [#2295](https://github.com/databricks/databricks-vscode/pull/2295)
-   Signed-in users with a connected bundle project can switch to the v3 pre-release from a one-time invitation in local VS Code or VS Code Insiders 1.128.0 and later. The invitation runs through December 2, 2026 (UTC). [#2331](https://github.com/databricks/databricks-vscode/pull/2331)

# Release: v2.23.1

## packages/databricks-vscode

## (2026-11-05)

-   Treat a bundle variable used as the value of a secret as sensitive, as part of the update to Databricks CLI v1.24.0 (#2286) ([40eb86e](https://github.com/databricks/databricks-vscode/commit/40eb86e)). If another field, such as a job parameter or the secret's `comment`, references that variable, `bundle validate` and `bundle deploy` fail, because the value would be used in plain text. Mark other variables that hold secrets with `sensitive: true` to get the same protection. If you can't change the bundle yet, stay on extension v2.23.0. Serverless SSH connections get a new default connection name, so the first connection after the update is set up again; the old connection's SSH keys and known hosts in your local `.databricks` folder are no longer used and can be removed. Signing in with a profile name that contains a dot, such as `team.prod`, no longer overwrites the host and token of the `[team]` profile. `bundle deploy` no longer redeploys an app on every run because of its `config.env` values. See the [CLI release notes](https://github.com/databricks/cli/releases/tag/v1.24.0) for details
-   Open the remote window for a Databricks SSH tunnel when the `code` or `cursor` command is not on your PATH: the extension now finds the editor executable in its install folder (#2285) ([004553b](https://github.com/databricks/databricks-vscode/commit/004553b))

# Release: v2.23.0

## packages/databricks-vscode

## (2026-10-29)

-   Add the `databricks.notebooks.configureJupyterCellMarkers` setting to opt out of the extension writing Jupyter cell-marker settings to your workspace settings. Disable it in User settings and reload the window; settings written earlier are not removed (#2239, #1729) ([70df03f](https://github.com/databricks/databricks-vscode/commit/70df03f))
-   Stay compatible with upcoming Databricks CLI versions that drop the `valid` field from `databricks auth profiles` output (#2190) ([29f2962](https://github.com/databricks/databricks-vscode/commit/29f2962))
-   `claude` and `codex` are now available in SSH tunnel connections, preconfigured with Unity Gateway (#2276)
-   Update Databricks CLI to v1.23.0 (#2276) ([060043f](https://github.com/databricks/databricks-vscode/commit/060043f)). Bundle deploys upload files through the legacy import endpoint again, so notebooks (including SQL notebooks) are no longer uploaded as plain files. Adds the `workspace.sync_mode` bundle setting (`overwrite`, `in-place`, `immutable`), which replaces the now-deprecated `presets.source_linked_deployment` and `experimental.immutable_folder`. See the [CLI release notes](https://github.com/databricks/cli/releases/tag/v1.23.0) for details

# Release: v2.22.0

## packages/databricks-vscode

## (2026-10-22)

-   fix(bundle): find sub-projects without blocking the extension host (#2249) ([5ebf39f](https://github.com/databricks/databricks-vscode/commit/5ebf39f))
-   fix(network): let VS Code handle proxies and certificates for SDK calls (#2266) ([589041a](https://github.com/databricks/databricks-vscode/commit/589041a))
-   fix(python-setup): recover a uv workspace member from a constraint conflict (#2254) ([7752f5d](https://github.com/databricks/databricks-vscode/commit/7752f5d))
-   fix(python-setup): select the shared uv workspace venv for a workspace member (#2253) ([faa6f58](https://github.com/databricks/databricks-vscode/commit/faa6f58))
-   Expose the bundle Configuration view and Bundle Resource Explorer in Databricks Remote SSH mode (#2236) ([375dd8d](https://github.com/databricks/databricks-vscode/commit/375dd8d))
-   Update Databricks CLI to v1.22.1 (#2270) ([bc837b5](https://github.com/databricks/databricks-vscode/commit/bc837b5))

# Release: v2.21.0

## packages/databricks-vscode

## (2026-10-12)

-   Remove the Terraform deployment engine, as part of the update to Databricks CLI v1.20.0 (#2243) ([b087b77](https://github.com/databricks/databricks-vscode/commit/b087b77)). Bundles now always deploy with the direct engine: setting `bundle.engine: terraform` or `DATABRICKS_BUNDLE_ENGINE=terraform` is an error, and if existing Terraform state can't be migrated, the deploy fails instead of falling back to Terraform. If you still need Terraform, stay on extension v2.20.0. The extension also no longer ships the Terraform binary that security scans flagged (#2166). See the [CLI release notes](https://github.com/databricks/cli/releases/tag/v1.20.0) for details
-   Verify TLS certificates for SDK calls again by default: an unset `databricks.proxy.strictSSL` now falls back to `http.proxyStrictSSL` (verification was skipped since v2.19.0), and honor `http.systemCertificates` (#2244) ([8654191](https://github.com/databricks/databricks-vscode/commit/8654191))
-   Sort folders alphabetically in the Workspace File System view (#2233) ([9b26c33](https://github.com/databricks/databricks-vscode/commit/9b26c33)), see #2231

# Release: v2.20.0

## packages/databricks-vscode

## (2026-10-01)

-   Require VS Code 1.104 or later (#2216) ([7186e67](https://github.com/databricks/databricks-vscode/commit/7186e67)) — older VS Code versions stay on v2.19.0
-   Refresh the Bundle Variables view when an override is saved or reset, instead of relying on the file watcher, which could miss changes on Linux (#2220) ([1fb5024](https://github.com/databricks/databricks-vscode/commit/1fb5024))
-   Update Databricks CLI to v1.19.0 (#2229) ([575d64f](https://github.com/databricks/databricks-vscode/commit/575d64f)) — bundle deploy now migrates existing Terraform deployment state to the direct engine before deploying, and errors out when a configured `workspace_id` does not match the connected workspace; see the [CLI release notes](https://github.com/databricks/cli/releases/tag/v1.19.0) for details

# Release: v2.19.0

## packages/databricks-vscode

## (2026-09-25)

-   Add a setting to override CLI path (#2205, #2199) ([d5ea7eb](https://github.com/databricks/databricks-vscode/commit/d5ea7eb))
-   Add HTTP proxy and corporate-CA support for SDK and bundled CLI (#2178) ([dd8a1c8](https://github.com/databricks/databricks-vscode/commit/dd8a1c8))
-   Update Databricks CLI to v1.18.0 (#2209) ([b90792c](https://github.com/databricks/databricks-vscode/commit/b90792c))
-   Bound email-redaction regex to avoid ReDoS on larg… (#2202) ([7bbc670](https://github.com/databricks/databricks-vscode/commit/7bbc670))

# Release: v2.18.0

## packages/databricks-vscode

## (2026-09-17)

-   Report the chosen preset in the Python setup success panel (#2192) ([b4cf108](https://github.com/databricks/databricks-vscode/commit/b4cf108))
-   Update Databricks CLI to v1.17.0 (#2200) ([313a4c1](https://github.com/databricks/databricks-vscode/commit/313a4c1)) - allows SSH sessions to survive transient disconnects; see the [CLI release notes](https://github.com/databricks/cli/releases/tag/v1.17.0) for details

# Release: v2.17.2

## packages/databricks-vscode

## (2026-09-11)

-   Update Databricks CLI to v1.16.1 (#2189) ([abc516c](https://github.com/databricks/databricks-vscode/commit/abc516c)) — fixes an SSH transfer regression affecting transfers larger than 1 MiB; see the [CLI release notes](https://github.com/databricks/cli/releases) for details

# Release: v2.17.0

## packages/databricks-vscode

## (2026-09-10)

-   Add a Python environment setup preset picker to choose a Full, DB Connect, or Python-only environment (#2179) ([f7e0004](https://github.com/databricks/databricks-vscode/commit/f7e0004))
-   Recover from a dependency constraint conflict during Python setup by offering to retry as a DB Connect environment (#2186) ([06cfbf1](https://github.com/databricks/databricks-vscode/commit/06cfbf1))
-   Add recovery UX for Python download failures (#2164) ([ea38e82](https://github.com/databricks/databricks-vscode/commit/ea38e82))
-   Show an actionable error when Python setup hits a merge conflict on a `pyproject.toml` without a `[project]` table (#2180) ([685670e](https://github.com/databricks/databricks-vscode/commit/685670e))
-   Preserve script stdout when an Upload-and-Run file fails (#2171) ([05ebc1c](https://github.com/databricks/databricks-vscode/commit/05ebc1c))
-   Update Databricks CLI to v1.16.0 (#2175, #2183) ([51c8bc6](https://github.com/databricks/databricks-vscode/commit/51c8bc6)) — see the [CLI release notes](https://github.com/databricks/cli/releases) for changes

# Release: v2.16.0

## packages/databricks-vscode

## (2026-09-03)

-   Add a manual mode to opt out of automated Python environment (uv) setup (#2158) ([9ab3cab](https://github.com/databricks/databricks-vscode/commit/9ab3cab))
-   Offer a one-click "Install uv" action when uv is missing (#2162) ([9f6f125](https://github.com/databricks/databricks-vscode/commit/9f6f125))
-   Prompt re-login on setup-local session expiry instead of a hard error (#2163) ([3ebc920](https://github.com/databricks/databricks-vscode/commit/3ebc920))
-   Normalize notebook cell source before wrapping jobs, fixing "Run as Databricks Job" when a cell's source is a JSON string (#2143) ([3b8a4dd](https://github.com/databricks/databricks-vscode/commit/3b8a4dd)) — reported in [#2142](https://github.com/databricks/databricks-vscode/issues/2142)
-   Update Databricks CLI to v1.14.1 (#2160) ([e3ddf06](https://github.com/databricks/databricks-vscode/commit/e3ddf06)) — see the [CLI release notes](https://github.com/databricks/cli/releases) for changes

# Release: v2.15.0

## packages/databricks-vscode

## (2026-08-26)

-   AI tools installation now flags agents that can't be installed, in the picker and the Agents tree (#2150) ([c04fb15](https://github.com/databricks/databricks-vscode/commit/c04fb15))
-   Warn when a bundle uses the deprecated Terraform engine (#2152) ([5e558df](https://github.com/databricks/databricks-vscode/commit/5e558df))
-   Update Databricks CLI to v1.14.0 (#2154) ([9a24562](https://github.com/databricks/databricks-vscode/commit/9a24562))

# Release: v2.14.1

## packages/databricks-vscode

## (2026-08-21)

-   Narrate live progress during Python environment setup (#2139) ([f606d0a](https://github.com/databricks/databricks-vscode/commit/f606d0a))
-   Pre-check the host CLI before starting the SSH tunnel (#2127) ([5af58f2](https://github.com/databricks/databricks-vscode/commit/5af58f2))
-   Show an info toast on a successful Python environment setup that had warnings (#2138) ([2acdc44](https://github.com/databricks/databricks-vscode/commit/2acdc44))
-   Avoid duplicate profile section creation in `.databrickscfg` during OAuth setup (#2133) ([6e1c472](https://github.com/databricks/databricks-vscode/commit/6e1c472))

# Release: v2.14.0

## packages/databricks-vscode

## (2026-08-20)

-   Introduce frictionless Python environment setup that makes local Python setup for Databricks development just work. Because the extension already knows the compute you are targeting — a cluster's DBR version or a serverless environment version — it uses that single input to automatically build a local `.venv` whose Python version and package set exactly match the runtime, eliminating the classic "works locally, breaks on Databricks" mismatch. This release delivers the fully automated uv path: one click in VS Code (or the `databricks environments setup-local` CLI command) resolves the target, fetches runtime-pinned dependency artifacts, installs the correct Python, and provisions a matched environment with `databricks-connect` ready to go (#2124) ([315f77d](https://github.com/databricks/databricks-vscode/commit/315f77d))
-   Add explicit per-row Copy actions to the configuration view (#2115) ([fe1e4aa](https://github.com/databricks/databricks-vscode/commit/fe1e4aa))
-   Update Databricks CLI to v1.13.0 (#2136, #2109) ([43af52d](https://github.com/databricks/databricks-vscode/commit/43af52d)) — see the [CLI release notes](https://github.com/databricks/cli/releases) for changes

# Release: v2.13.1

## packages/databricks-vscode

## (2026-08-12)

-   Build terminal commands for the shell that runs them, fixing "Create a new Databricks project" and other terminal actions on Windows with cmd.exe (#2092) ([ebcf7c9](https://github.com/databricks/databricks-vscode/commit/ebcf7c9)) — reported in [#1822](https://github.com/databricks/databricks-vscode/issues/1822)
-   Fix "Show Bundle Logs", "Show Logs" and "Show Error Logs" doing nothing on hosts that scope the log channel id, such as Cursor (#2093) ([a1c7e84](https://github.com/databricks/databricks-vscode/commit/a1c7e84))

# Release: v2.13.0

## packages/databricks-vscode

## (2026-08-06)

-   Add AI tools support (#2025) ([845c435](https://github.com/databricks/databricks-vscode/commit/845c435))
-   Enable Unity Catalog (and Docs) in Databricks Remote SSH mode (#2016) ([b5e1754](https://github.com/databricks/databricks-vscode/commit/b5e1754))
-   Enable starting SSH tunnels (#1989) ([2c7c896](https://github.com/databricks/databricks-vscode/commit/2c7c896))
-   Update Databricks CLI to v1.11.0 (#2085) ([cdd5b8c](https://github.com/databricks/databricks-vscode/commit/cdd5b8c)) — see the [CLI release notes](https://github.com/databricks/cli/releases) for changes since v1.9.0

# Release: v2.12.4

## packages/databricks-vscode

## (2026-07-30)

-   Fix job run status not updating when the CLI returns a modern job-run URL (#2018) ([d8f06d7](https://github.com/databricks/databricks-vscode/commit/d8f06d7))
-   Update Databricks CLI to v1.9.0 (#2035) ([9e6dc8d](https://github.com/databricks/databricks-vscode/commit/9e6dc8d)) — see the [CLI release notes](https://github.com/databricks/cli/releases) for changes since v1.7.0

# Release: v2.12.3

## packages/databricks-vscode

## (2026-07-14)

-   Always pass `--host` on databricks-cli login so custom workspace hosts are not redirected to the public login page (#2009) ([d2f0518](https://github.com/databricks/databricks-vscode/commit/d2f0518)) — fixes the OAuth sign-in regression reported in [#2011](https://github.com/databricks/databricks-vscode/issues/2011)
-   Update Databricks CLI to v1.7.0 (#1999) ([f2e56f2](https://github.com/databricks/databricks-vscode/commit/f2e56f2)) — see the [CLI release notes](https://github.com/databricks/cli/releases) for changes since v1.2.0; notably the direct deployment engine is now GA and the default for new deployments

# Release: v2.12.2

## packages/databricks-vscode

## (2026-07-08)

-   Bump bcryptjs from 2.4.3 to 3.0.3 (#1960) ([e585b10](https://github.com/databricks/databricks-vscode/commit/e585b10))
-   Bump markdown-it from 12.3.2 to 14.2.0 (#1951) ([1622807](https://github.com/databricks/databricks-vscode/commit/1622807))
-   Bump shell-quote from 1.8.1 to 1.8.4 (#1952) ([4467305](https://github.com/databricks/databricks-vscode/commit/4467305))
-   Upgrade @vscode/extension-telemetry 0.9.9 → 1.5.2 (#1967) ([1fc0f75](https://github.com/databricks/databricks-vscode/commit/1fc0f75))

# Release: v2.12.1

## packages/databricks-vscode

## (2026-07-02)

-   [telemetry] Detect Python package manager(s) at project setup (#1918) ([133c453](https://github.com/databricks/databricks-vscode/commit/133c453)), closes [#1918](https://github.com/databricks/databricks-vscode/issues/1918)
-   Correctly resolve relative includes in `databricks.yml` from parent folders (#1870) ([06a3abc](https://github.com/databricks/databricks-vscode/commit/06a3abc)), closes [#1870](https://github.com/databricks/databricks-vscode/issues/1870) [#1818](https://github.com/databricks/databricks-vscode/issues/1818) [#1731](https://github.com/databricks/databricks-vscode/issues/1731)
-   Rename schema name, databricks-asset-bundles.json to declarative-automatation-bundles.json (#1885) ([a91942c](https://github.com/databricks/databricks-vscode/commit/a91942c)), closes [#1885](https://github.com/databricks/databricks-vscode/issues/1885)

# Release: v2.12.0

## packages/databricks-vscode

## (2026-06-24)

-   Add create file support to WSFS explorer (#1922) ([430a4d8](https://github.com/databricks/databricks-vscode/commit/430a4d8)), closes [#1922](https://github.com/databricks/databricks-vscode/issues/1922)
-   Bound databricks-cli login timeout to fix indefinite WSL hang (#1921) ([a56cb82](https://github.com/databricks/databricks-vscode/commit/a56cb82)), closes [#1921](https://github.com/databricks/databricks-vscode/issues/1921) [#1917](https://github.com/databricks/databricks-vscode/issues/1917)
-   Fix Databricks Connect run/debug interpreter split-brain (#1912) ([2bebf16](https://github.com/databricks/databricks-vscode/commit/2bebf16)), closes [#1912](https://github.com/databricks/databricks-vscode/issues/1912) [#1905](https://github.com/databricks/databricks-vscode/issues/1905)
-   Fix Volume "Open in Databricks" routing to volume URL (#1925) ([630e267](https://github.com/databricks/databricks-vscode/commit/630e267)), closes [#1925](https://github.com/databricks/databricks-vscode/issues/1925)

# Release: v2.11.1

## packages/databricks-vscode

## (2026-06-18)

-   fix: use correct target folder for createFolder/uploadFile in Workspace fs (#1913) ([be427e9](https://github.com/databricks/databricks-vscode/commit/be427e9)), closes [#1913](https://github.com/databricks/databricks-vscode/issues/1913)
-   Drop the “or greater” addition on the line where extension suggests to activate a Python environment ([13452fb](https://github.com/databricks/databricks-vscode/commit/13452fb)), closes [#1915](https://github.com/databricks/databricks-vscode/issues/1915)
-   Gate WSFS and docs panels on extension activation (#1909) ([308f687](https://github.com/databricks/databricks-vscode/commit/308f687)), closes [#1909](https://github.com/databricks/databricks-vscode/issues/1909)
-   Pass DATABRICKS_CLI_PATH and resolve the platform-specific CLI binary (#1910) ([6fcb630](https://github.com/databricks/databricks-vscode/commit/6fcb630)), closes [#1910](https://github.com/databricks/databricks-vscode/issues/1910) [#1903](https://github.com/databricks/databricks-vscode/issues/1903)

# Release: v2.11.0

## packages/databricks-vscode

## (2026-06-04)

-   New feature: Unity catalog explorer
-   New feature: Workspace filesystem explorer
-   Add support for SPOG host URLs
-   Bump Databricks CLI version to 1.2.0

# Release: v2.10.8

## packages/databricks-vscode

## (2026-05-20)

-   Bump Databricks JS SDK to 0.17.0

# Release: v2.10.7

## packages/databricks-vscode

## (2026-05-07)

-   Add remote mode for initial Remote Development compatibility (#1861) ([9e768db](https://github.com/databricks/databricks-vscode/commit/9e768db))
-   Rename "Databricks Asset Bundles" → "Declarative Automation Bundles" (#1864) ([62a94e1](https://github.com/databricks/databricks-vscode/commit/62a94e1))
-   Preserve profile name in Databricks CLI auth provider (#1877) ([3f54441](https://github.com/databricks/databricks-vscode/commit/3f54441))
-   Fix new profile sign in using already existing host under different profile (#1893) ([c4c25fb](https://github.com/databricks/databricks-vscode/commit/c4c25fb))
-   Include profiles with `account_id` in `listProfiles` results (#1894) ([d6e2e5d](https://github.com/databricks/databricks-vscode/commit/d6e2e5d))
-   Update minimal python and dbconnect versions for serverless (#1884) ([5a1a1d5](https://github.com/databricks/databricks-vscode/commit/5a1a1d5))
-   Update Databricks CLI to v0.297.2 (#1882) ([ea77424](https://github.com/databricks/databricks-vscode/commit/ea77424)) — see the [CLI release notes](https://github.com/databricks/cli/releases) for changes since v0.286.0

# Release: v2.10.6

## packages/databricks-vscode

## (2026-03-16)

-   Handle 404 from @databricks/sdk-experimental (#1855) ([0093352](https://github.com/databricks/databricks-vscode/commit/0093352)), closes [#1843](https://github.com/databricks/databricks-vscode/issues/1843) [#1853](https://github.com/databricks/databricks-vscode/issues/1853) [#1856](https://github.com/databricks/databricks-vscode/issues/1856)

# Release: v2.10.5

## packages/databricks-vscode

## (2026-01-29)

-   Update Databricks CLI to v0.286.0

# Release: v2.10.4

## packages/databricks-vscode

## (2025-12-15)

-   Update Databricks CLI to v0.280.0

# Release: v2.10.3

## packages/databricks-vscode

## (2025-08-28)

-   Update Databricks CLI to v0.266.0. **Note that there are breaking changes**, see [the CLI release notes](https://github.com/databricks/cli/releases/tag/v0.266.0)

# Release: v2.10.2

## packages/databricks-vscode

## (2025-07-14)

-   Update Databricks CLI to v0.259.0

# Release: v2.10.1

## packages/databricks-vscode

## (2025-06-10)

-   Use UV to manage venv dependencies when it's available
-   Support complex variables in the extension UI
-   Avoid sys.exit in the jupyter init scripts
-   Update Databricks CLI to v0.253.0

# Release: v2.9.4

## packages/databricks-vscode

## (2025-04-25)

-   Rollback Databricks CLI to v0.245.0 to fix auth problems

# Release: v2.9.3

## packages/databricks-vscode

## (2025-04-23)

-   Update JS SDK
-   Update Databricks CLI to v0.248.0

# Release: v2.9.2

## packages/databricks-vscode

## (2025-03-31)

-   Fix a windows-only bug where it was not possible to run databricks notebooks locally with the %run magic
-   Update Databricks CLI to v0.245.0

# Release: v2.9.1

## packages/databricks-vscode

## (2025-03-27)

-   Cleanup old databricks-init scripts from the ipython startup directory

# Release: v2.9.0

## packages/databricks-vscode

## (2025-03-25)

-   Link bundle resources to their source definitions
-   Always show warnings before destroying a bundle
-   Show error notifications after failed environment setup
-   Simplify profile selection UI in the auth setup flow, promote OAuth option
-   Avoid python extension interference in the bundle-init terminal
-   Improvements for Databricks Connect integration with notebooks:
    -   Fix ProgressHandler conflicts with datetime imports
    -   Ignore DBTITLE magic comments in .py notebooks
    -   Correctly escape file paths for the %run magic
    -   Execute multiple statements in cells with %sql magic
-   Update Databricks CLI to v0.244.0

# Release: v2.8.0

## packages/databricks-vscode

## (2025-03-04)

-   Add Documentation panel
-   Ensure run button is visible for notebook editors
-   Properly terminate debug session if the workflow webview was closed
-   Update Databricks CLI to v0.242.0

# Release: v2.7.0

## packages/databricks-vscode

## (2025-02-26)

-   Add serverless support to the extension
-   Suggest to configure autocomplete globals as a part of env panel flow
-   Do not reject unauthorized hosts if proxyStrictSSL is false
-   Force deploy commands now pass `--force` flag to the CLI (and not just `--force-lock`)
-   Hide auto-generated cell in ipynb workflows
-   Update Databricks CLI to v0.241.2

# Release: v2.6.0

## packages/databricks-vscode

## (2025-01-21)

-   Monorepo support
    -   If there are multiple bundles in the repo, you can now select an "active" bundle in the extension panel
    -   Switching between active bundles within one workspace doesn't reload the IDE
    -   Run actions are only available for files under the active bundle
-   Show all DABs resources in the explorer panel

# Release: v2.5.1

## packages/databricks-vscode

## (2025-01-09)

-   Fix login flow on Windows under CMD.exe with Azure CLI
-   Better messaging about required python versions
-   Log validate and summary errors to the Databricks Bundle Logs output channel
-   Suppress GRPC warnings from Databricks Connect

# Release: v2.5.0

## packages/databricks-vscode

## (2024-12-12)

-   Check out [What's New 2.5](./resources/whats-new/2.5.md)
-   New DLT features:
    -   Add validation and partial update actions
    -   Show events of the currently running updates
    -   Expose warning and error events as source code diagnostics
    -   Show pipeline datasets and their schemas in the resource explorer
-   Expose Resource Explorer panel inline actions in context menus
-   Increase the polling time for job run statuses
-   Fix bundle logs showing 'undefined' or duplicating error messages
-   Depend on new python debugger extension for local execution
-   Update internal JS SDK
-   Update Databricks CLI to v0.236.0

# Release: v2.4.8

## packages/databricks-vscode

## (2024-10-31)

-   Simplify UI for selecting virtual environments
-   Correctly render variables panel with overridden lookup vars
-   Fix the start dates for job and pipeline runs
-   Update Databricks CLI to 0.232.1

# Release: v2.4.7

## packages/databricks-vscode

## (2024-10-24)

-   Don't initialise spark progress widget if it's not supported
-   Fix CLI cancellation on windows
-   Focus configuration view when users attempt to login or setup Databricks Connect
-   Let users install Databricks Connect even if python version doesn't match DBR requirements
-   Show login command in the run button conext menu if the extension is logged out
-   Don't show error notifications during login process if `.databrickscfg` file doesn't exist
-   Prevent welcome view flashes when opening the configuration panel
-   Update the CLI to v0.231.0
-   Use `bundle sync` instead of `bundle deploy` for remote run commands

# Release: v2.4.6

## packages/databricks-vscode

## (2024-10-15)

-   Update CLI to 0.230, use verbose deploy command

# Release: v2.4.5

## packages/databricks-vscode

## (2024-10-10)

-   Use saved profile from the legacy config

# Release: v2.4.4

## packages/databricks-vscode

## (2024-09-26)

# Release: v2.4.3

## packages/databricks-vscode

## (2024-09-25)

-   Update Databricks CLI to 228.1
-   Cancel workflow run if the webview panel is closed before the run even started
-   Add DBConnect Progress widget
-   Let users cancel `deploy` and `destroy` bundle operations

# Release: v2.4.2

## packages/databricks-vscode

## (2024-09-06)

-   Remove README note about upcoming release

# Release: v2.4.1

## packages/databricks-vscode

## (2024-09-05)

-   Bump CLI to 0.228.0

# Release: v2.4.0

## packages/databricks-vscode

## (2024-08-26)

-   Remove private preview warning
-   Bump CLI to 0.227.1

# Release: v2.3.4-preview

## packages/databricks-vscode

## (2024-08-30)

-   Fix the marketplace note

# Release: v2.3.3-preview

## packages/databricks-vscode

## (2024-08-30)

-   Update marketplace note

# Release: v2.3.2-preview

## packages/databricks-vscode

## (2024-08-22)

-   Allow cancelling login, fix spaces in path for dbconnect and minor UI fixes
-   Bump CLI to 0.227
-   Cleanup redundant commands and fix errors when resetting bundle variables
-   Fix deployment tag and README links on Marketplace
-   Fix run button visibility logic
-   Use Info log level for the CLI stderr

# Release: v2.3.1-preview

## packages/databricks-vscode

## (2024-08-13)

-   Fix: Allow CLI path to have spaces.
-   Fix: Show the correct title for Cluster Selector.
-   Fix: Check whether local python version matches version required by selected cluster for Databricks Connect v2.
-   Update CLI to v0.225.0.

# Release: v2.3.0-preview

## packages/databricks-vscode

## (2024-07-18)

-   Bring back sync functionality.
-   Show correct default value for variables in bundle variable UI.
-   Update CLI to v0.223.2.

# Release: v2.2.2-preview

## packages/databricks-vscode

## (2024-07-03)

-   Fix CLI output parsing

# Release: v2.2.1-preview

## packages/databricks-vscode

## (2024-06-27)

-   Add exception handlers to bootstrap python code

# Release: v2.2.0-preview

## packages/databricks-vscode

## (2024-06-26)

-   Add cwd and project root to sys.path for dbconnect runner
-   Add support for multiple vscode workspaces
-   Update CLI to 0.221.0

# Release: v2.1.2-preview

## packages/databricks-vscode

## (2024-05-06)

-   Bring back `login` public API
-   Install dbconnect in a child process

# Release: v2.1.1-preview

## packages/databricks-vscode

## (2024-05-02)

-   Add support for `--force-lock` for deploy and destroy
-   Add support for `bundle destroy` command
-   Cleanup extension commands
-   Export `DATABRICKS_CLI_UPSTREAM` to the terminals
-   Update CLI to 0.219.0

# Release: v2.1.0-preview

## packages/databricks-vscode

## (2024-04-24)

-   Feature: Add a interface for specifying bundle variables.
-   Feature: Allow opting out of cluster override and make it more visible in UI.
-   Feature: Update databricks CLI to v0.218.0. Declarative Automation Bundles (DABs) are now GA!
-   Feature: Add UI and wizard to help manage virtual environments and Databricks Connect v2 versions.

# Release: v2.0.4-preview

## packages/databricks-vscode

## (2024-04-09)

-   Fix: avoid terraform errors on DABs projects with older version of databricks terraform provider

# Release: v2.0.3-preview

## packages/databricks-vscode

## (2024-04-08)

-   Bundle cli dependencies

# Release: v2.0.2-preview

## packages/databricks-vscode

## (2024-04-03)

-   Fix: Add currently selected python environment to path for wheel builds.
-   Fix: Add extension name to the private preview terms and conditions popup.
-   Bump databricks cli to v0.216.0.
-   Revamp the welcome views so that users can see all the critical actions in all scenarios.
-   Fix: Ignore stderr for validate and summary commands
-   Fix: Use packaged CLI if a cli path is not specified in .databrickscfg profile

# Release: v2.0.1-preview

## packages/databricks-vscode

## <small>v2.0.1-preview (2024-03-07)</small>

-   Declarative Automation Bundles (DABs) are now available in VS Code which allows you to:
    -   easily set up, author and run Databricks projects from VS Code.
    -   leverage the DABs Resource Explorer so you can easily see all your Jobs and Pipelines in one place and run them with one click.
-   All our run methods are now consolidated into 1 run menu.
-   Update databricks cli to v0.215.0.

<img src="./images/dabs_vsc.gif" alt="dabs_demo" width="800"/>

# Release: v1.2.5

## packages/databricks-vscode

## <small>1.2.5 (2024-01-10)</small>

-   Explicitly clear terminal environment variables before injecting new ones.
-   Fix race conditions around setting environment variable for the metadata url.
-   Show warning when the extension doesn't have permissions to execute the CLI.
-   Store `lastInstalledExtensionVersion` in the global storage so we only show `what's new` once.
-   Update the license.
-   Update Databricks CLI to v0.211.0.
-   Fix the telemetry.

# Release: v1.2.4

## packages/databricks-vscode

## <small>1.2.4 (2023-12-05)</small>

-   Fix: set notebook directory as current directory for pip installs from workspace fs, closes [#958](https://github.com/databricks/databricks-vscode/issues/958)
-   Fix: show error for a corrupted config file
-   Feature: update Databricks CLI to v0.210.1

# Release: v1.2.3

## packages/databricks-vscode

## <small>1.2.3 (2023-11-06)</small>

-   Fix: Make configuration wizard sticky
-   Feature: Use databricks CLI log-file option to capture the logs. This deprecates the `databricks.cli.verboseMode` option.
-   Feature: Upgrade databricks cli to `v0.209.0`.

# Release: v1.2.2

## packages/databricks-vscode

## <small>1.2.2 (2023-10-23)</small>

-   Fix: 'Error 403 Token is expiring within 30 seconds.' error when authenticating to an Azure workspace using Azure CLI authentication type.

# Release: v1.2.1

## packages/databricks-vscode

## <small>1.2.1 (2023-10-18)</small>

-   Fix: Fix the "what's new" popup so that it actually shows on a version update.

# Release: v1.2.0

## packages/databricks-vscode

## 1.2.0 (2023-10-18)

-   Feature: Enable advanced notebook support by default.
-   Feature: Show 'What's New' popup on first start after upgrade to a new version.
-   Feature: Upgrade minimum supported VS Code version to 1.83.0.

# Release: v1.1.5

## packages/databricks-vscode

## <small>1.1.5 (2023-10-05)</small>

-   Fix: Path delimiter when appending cli binary path to PATH. Fixes [#885](https://github.com/databricks/databricks-vscode/issues/885)

CLI Changes

-   Fix: Infinite syncing issue when 2 files of the same name but different extensions are created.

# Release: v1.1.4

## packages/databricks-vscode

## <small>1.1.4 (2023-09-29)</small>

-   Feature: Allow custom databricks hosts. Fixes [#664](https://github.com/databricks/databricks-vscode/issues/664)
-   Feature: Append to the end of existing `SPARK_CONNECT_USER_AGENT` instead of overwritting it. Closes [#854](https://github.com/databricks/databricks-vscode/issues/854)
-   Feature: Passthrough `no_proxy` env var. Closes [#847](https://github.com/databricks/databricks-vscode/issues/847)
-   Fix: Pin DB Connect V2 version to 13.3.2.
-   Fix: Update Databricks Connect V2 setup prompts.

# Release: v1.1.3

## packages/databricks-vscode

## <small>1.1.3 (2023-09-21)</small>

-   Fix: Environment variables are always exported to the terminal irrespective of DB Connect V2 being enabled or not.
-   Fix: Invalid access mode prompt now explicitly states that it is for DB Connect V2

CLI Changes

-   Fix: Fixed a bug which was causing OAuth login flow to hang, when called from the extension.

# Release: v1.1.2

## packages/databricks-vscode

## <small>1.1.2 (2023-09-07)</small>

-   Fix: Append databricks cli path to the end of PATH. Now cli binary installed on the system takes priority over the binary packaged with the extension when running from the integrated terminal.
-   Feature: Bump databricks cli to v0.204.0
-   Fix: Export DATABRICKS_HOST env var with correct protocol (#841) ([2b62e41](https://github.com/databricks/databricks-vscode/commit/2b62e41)), fixes [#836](https://github.com/databricks/databricks-vscode/issues/836)
-   Feature(experimental): Support for %run magics and # MAGIC commands in databricks notebooks
-   Feature(experimental): Find and load environment variables configured by the extension in notebooks. These variables are required to automatically configure DB Connect V2, dbutils (from databricks python SDK) etc.

CLI Changes

-   Fix: The pattern .\* in a .gitignore file can match the root directory. Never ignore root directory when syncing. Fixes [#837](https://github.com/databricks/databricks-vscode/issues/837).

# Release: v1.1.1

## packages/databricks-vscode

## <small>1.1.1 (2023-08-03)</small>

-   Fix: Add explicit dependency on ms jupyter extension
-   Fix: Export `SPARK_REMOTE` environment variable for `profile` authentication type
-   Fix: Wsfs wrapper preamble being ignored when %pip install restarts jupyter kernel, closes [#823](https://github.com/databricks/databricks-vscode/issues/823)
-   Fix: Handle token refresh for az cli
-   Fix: Correctly handle HOME environment variable on windows[#795](https://github.com/databricks/databricks-vscode/issues/795)

# Release: v1.1.0

## packages/databricks-vscode

## 1.1.0 (2023-07-10)

-   Feature: Enable DB Connect V2 by default.
-   Experimental: Allow Jupyter code lenses to parse and interpret databricks notebooks (python files)
-   Experimental: Add an init script for Jupyter notebooks
-   Experimental: Handle magic commands in init script.
-   Experimental: Show errors in notebook init scripts
-   Fix: Block changes to VS Code configs unless we are in a Databricks project

# Release: v1.0.0

## packages/databricks-vscode

## 1.0.0 (2023-06-23)

-   Feature: Add AWS OAuth and Azure Client Secret auth. These can be used through a `.databrickscfg` profile.
-   Feature: Make cluster and workspace views experimental
-   Fix: Add current version information to `Update dbconnect` popup message
-   Fix: Set PYDEVD_WARN_SLOW_RESOLVE_TIMEOUT environment variable. This prevents timeouts when fetching dataframes using dbconnect.

# Release: v0.3.15

## packages/databricks-vscode

## <small>0.3.15 (2023-06-14)</small>

-   Feature: Make workspace the default sync destination
-   Fix: `cd` to directory of the source file when using `%sh` magic in notebooks from a workspace directory, fixes [#734](https://github.com/databricks/databricks-vscode/issues/734)
-   Fix: Wrapper notebook for notebooks in workspace directories, now includes the directory root information, enabling interactive execution in Databricks web UI.
-   Fix: `databrickcfg` profile based authentication was not working for Python SDK and DB Connect V2.
-   Fix: Kill execution if cluster is not running or sync destination is not attached instead of blocking.
-   Fix: Show sync errors in the UI.

# Release: v0.3.14

## packages/databricks-vscode

## <small>0.3.14 (2023-06-02)</small>

-   Fix: Fix error handling when repos limit is reached, fixes [#726](https://github.com/databricks/databricks-vscode/issues/726)
-   Patch: Port error handling code from GO SDK
-   Telemetry: Record SDK AuthType instead of VSCode AuthType
-   Fix: Bump dependencies
-   Feature: Support all authentication methods for interactive debugging with dbconnect.
-   Fix: Improve error message to switch from repos to workspace FS.
-   Fix: Rename `bricks` cli to `databricks`
-   Telemetry: Record sync destination type
-   Fix: Properly escape calls to python so that they work with directories with spaces, fixes [#715](https://github.com/databricks/databricks-vscode/issues/715)

# Release: v0.3.13

## packages/databricks-vscode

## <small>0.3.13 (2023-05-09)</small>

-   Fix: Gracefully handle virtual /Repos/me folder, closes [#693](https://github.com/databricks/databricks-vscode/issues/693) [#683](https://github.com/databricks/databricks-vscode/issues/683) [#691](https://github.com/databricks/databricks-vscode/issues/691) [#688](https://github.com/databricks/databricks-vscode/issues/688)
-   Feature: Start sending Telemetry from the VS Code Extension.

# Release: v0.3.12

## packages/databricks-vscode

## <small>0.3.12 (2023-05-03)</small>

-   Fix: "Configure Autocompletion for Globals" was unable find type stubs, closes [#678](https://github.com/databricks/databricks-vscode/issues/678)
-   Fix: .databricks.env file would start adding multiple quotes to existing variables

# Release: v0.3.11

## packages/databricks-vscode

## <small>0.3.11 (2023-04-25)</small>

-   Feature: All customers should start seeing prompt for switching to using Workspace as sync destination.
-   Feature: Move autocompletion for globals to `__builtins__.py` from internal stubs.
-   Fix: Prepend cwd to PYTHONPATH so that local changes take precedence over installed libraries, fixes [#673](https://github.com/databricks/databricks-vscode/issues/673)

# Release: v0.3.10

## packages/databricks-vscode

## <small>0.3.10 (2023-04-20)</small>

-   Fix: Method for finding installed python packages was failing on windows.

# Release: v0.3.9

## packages/databricks-vscode

## <small>0.3.9 (2023-04-19)</small>

-   Feature: Experimental Databricks Connect V2 integration. Add `debugging.dbconnect` to `databricks.experimental.optIn` vscode workspace setting, to start using the new integration.
-   Feature: Next phase of Files in Workspace rollout. 50% of users should start seeing prompts to switch to workspace as sync destination.

# Release: v0.3.8

## packages/databricks-vscode

## <small>0.3.8 (2023-04-17)</small>

-   Feature: Add OAuth support.
-   Feature: Add Telemetry to VS Code Extension.
-   Fix: Don't sync .databricks folder even if it is not added to .gitignore, fixes [#628](https://github.com/databricks/databricks-vscode/issues/628)
-   Feature: Enable workspace folder as sync destination for some of the users. They should now see a popup to start using workspace as sync destination, if they are on clusters with `dbr 11.2` or greater.
-   Fix: Treat cluster in RESIZING state as running clusters, fixes [#618](https://github.com/databricks/databricks-vscode/issues/618)
-   Fix: Reverted changes to the exported API. This had broken some downstream projects such as [SQLTools Databricks Driver](https://github.com/databricks/sqltools-databricks-driver) and [Databricks Power Tools for VSCode](https://github.com/paiqo/Databricks-VSCode).
-   Feature: Environment files for python are now managed by the databricks extension. Added a setting `databricks.python.envFile` which overrides `python.envFile`. `python.envFile` is internally managed by the databricks extension. Users should use `databricks.python.envFile` instead.

# Release: v0.3.7

## packages/databricks-vscode

## <small>0.3.7 (2023-03-21)</small>

-   Fix: (Experimental) Show only directories in sync destination quickpick.
-   Fix: (Experimental) Fix creation of .ide if it doesn't exists.
-   Fix: Fix PATH delimiter on Windows, closes [#576](https://github.com/databricks/databricks-vscode/issues/576)

# Release: v0.3.5

## packages/databricks-vscode

## <small>0.3.5 (2023-03-17)</small>

-   Fix: Fix for syncing issues with files having " ", "+" and "#" characters in the file name, closes [#555](https://github.com/databricks/databricks-vscode/issues/555) reported by [@AndreiCalin24](https://github.com/AndreiCalin24) and [#468](https://github.com/databricks/databricks-vscode/issues/468) reported by [@arturomf94](https://github.com/arturomf94)
-   Fix: Prevent relogin when project.json is updated after first login.
-   Feature: (Experimental) Add prompts to switch to repos when Files in Workspace is not supported.
-   Feature: (Experimental) Provide default sync destination if not set.
-   Feature: (Experimental) Add transparent wrapper for workflow runs when running using files in workspace.

# Release: v0.3.4

## packages/databricks-vscode

## <small>0.3.4 (2023-03-10)</small>

-   Feature: Publish the extension also to [OpenVSIX](https://open-vsx.org/extension/databricks/sqltools-databricks-driver)
-   Feature: Add support for connecting to Azure China and Azure GovCloud workspaces, closes [#526](https://github.com/databricks/databricks-vscode/issues/526)
-   Fix: Make code synchronization more robust. Sync should no longer get stuck in `IN PROGRESS` state.

# Release: v0.3.3

## packages/databricks-vscode

## <small>0.3.3 (2023-03-06)</small>

-   Feature: Add refresh button to refresh results of a Workflow run, closes [#520](https://github.com/databricks/databricks-vscode/issues/470) reported by [@virtualdvid](https://github.com/virtualdvid)
-   Feature: Add `databricks.overrideDatabricksConfigFile` VS Code setting to override the location of `.databrickscfg` file, closes [#518](https://github.com/databricks/databricks-vscode/issues/518)
-   Fix: jump-to-error links were not displayed when `Run File on Databricks` runs failed
-   Fix: sync was hanging when moving files
-   Fix: Files with certain special characters (such as #-hash) in their names were not synced correctly.

# Release: v0.3.2

## packages/databricks-vscode

## <small>0.3.2 (2023-02-24)</small>

-   Fix: Support HTTP proxies when the proxy environment variable is lower case, closes [#476](https://github.com/databricks/databricks-vscode/issues/476) reported by [@wibbico](https://github.com/wibbico)
-   Fix: Increase timeouts to support uploading large files

# Release: v0.3.1

## packages/databricks-vscode

## <small>0.3.1 (2023-02-23)</small>

-   Feature: Add an option to silence the autocomplete dialog, closes [#497](https://github.com/databricks/databricks-vscode/issues/497)
-   Fix: Support `.databrickscfg` profiles that contain a dot, closes [#447](https://github.com/databricks/databricks-vscode/issues/447) reported by [@tahaum](https://github.com/tahaum)
-   Fix: Remove API timeout limit for execution context runs, closes [#482](https://github.com/databricks/databricks-vscode/issues/482) reported by [@sebrahimi1988](https://github.com/sebrahimi1988)
-   Fix: Show errors when parsing of host in `.databrickscfg` fails, closes [#479](https://github.com/databricks/databricks-vscode/issues/479)
-   Fix: Show error state in the UI when sync process fails
-   Minor: Rename title of the extension

# Release: v0.3.0

## packages/databricks-vscode

## 0.3.0 (2023-02-20)

-   ⚠️ Minor breaking change: This releases introduces a minor breaking change in the sync destination selection UI. The extension no longer lists Repos that have been created outside of the IDE. This prevents users from accidentally overwriting code in existing Repos. Existing sync destinations will continue to work but going forward users can only select Repos that have been created from the IDE
-   Feature: Improve code completion for `dbutils`
-   Fix: Allow creation of repos even if `/Repos/me` doesn't exist
-   Fix: Improve AAD login and prevent infinite loops when trying to use AAD

# Release: v0.2.4

## packages/databricks-vscode

## <small>0.2.4 (2023-02-16)</small>

-   Fix: Ignore symlinked folders when syncing code to Databricks, closes [#455](https://github.com/databricks/databricks-vscode/issues/455)
-   Fix: Improve handling of notebooks during sync
-   Fix: Fix Windows support for sync destination, closes [#458](https://github.com/databricks/databricks-vscode/issues/458)

# Release: v0.2.3

## packages/databricks-vscode

## <small>0.2.3 (2023-02-15)</small>

-   Fix: Add support for syncing files with spaces in their file names

# Release: v0.2.2

## packages/databricks-vscode

## <small>0.2.2 (2023-02-14)</small>

-   Minor: Fix image links in README.md

# Release: v0.2.1

## packages/databricks-vscode

## <small>0.2.1 (2023-02-14)</small>

-   Minor: Doc updates after extension was made public

# Release: v0.2.0

## packages/databricks-vscode

## 0.2.0 (2023-02-13)

-   Feature: Allow creation of Repos directly from the IDE
-   Feature: Add `bricks` CLI to the PATH of VS Code terminals
-   Feature: Watch `.gitignore` files for changes while sync is running
-   Breaking change: Rename extension from `databricks-vscode` to `databricks` so it can be published to the VS Code marketplace.

# Release: v0.0.11

## packages/databricks-vscode

## <small>0.0.11 (2023-01-30)</small>

-   Feature: Allow running Scala, R and SQL notebooks as workflow
-   Feature: List hostnames from `~/.databrickscfg` when selecting a host
-   Feature: Take into account `.gitignore` rules defined in parent directories for file syncronization.
-   Feature: Make `az login` work on Github CodeSpaces
-   Experimental feature: Add support for synchronizing to a workspace folder (Files in Workspace)
-   Fix: Don't show error when config file doesn't exist
-   Fix: Support `az login` when user doesn't have a subscription
-   Fix: Gracefully handle adding a profile when `~/.databrickscfg` doesn't exist
-   Fix: Running the "full sync" command now resets the synchronization state
-   UI tweaks: Clean up and unify items in the side panel

# Release: v0.0.10

## packages/databricks-vscode

## <small>0.0.10 (2023-01-16)</small>

-   Update to use the latest JavaScript SDK for Databricks

# Release: v0.0.9

## packages/databricks-vscode

## <small>0.0.9 (2023-01-09)</small>

-   Fix: Don't show `start cluster` icon for terminating clusters. Wait for termination.
-   Update license to Databricks License

# Release: v0.0.8

## packages/databricks-vscode

## <small>0.0.8 (2022-12-23)</small>

-   Fix: Properly detect the Azure CLI `az` on Windows
-   Fix: Fix synchronizing files located in folders on Windows
-   Fix: Improve host name validation in the workspace configuration wizard
-   Fix: Fix bug in project.json parsing

# Release: v0.0.7

## packages/databricks-vscode

## <small>0.0.7 (2022-12-20)</small>

-   Feature: Add code completion support for Databricks globals such as `spark` or `dbutils`
-   Feature: Add support for logging in using the Azure CLI. This allows users to use the extension with Azure Active Directory (AAD).

# Release: v0.0.6

## packages/databricks-vscode

## <small>0.0.6 (2022-12-05)</small>

-   Feature: Click to file from Python error stacktraces when using "Run on Databricks".
-   Feature: Show stdout when job fails with exception.

# Release: v0.0.5

## packages/databricks-vscode

## <small>0.0.5 (2022-11-30)</small>

-   Critical fix: Fix edge case where the sync command could have deleted the Databricks Repo
-   Fix: Make sure line numbers in python stack traces are correct.
-   Fix: Correctly generate logfile on Windows

# Release: v0.0.4

## packages/databricks-vscode

## <small>0.0.4 (2022-11-28)</small>

-   Feature: Support environment variables in 'Run on Databricks' custom debug config
-   Fix: Make copy to clipboard on OSX from the workflow run webview
-   Fix: Fix file synching on Windows
-   Fix: Properly handle starting a stopping cluster
-   Fix: Register `Databricks task` and kill task terminal on error

# Release: v0.0.3

## packages/databricks-vscode

## <small>0.0.3 (2022-11-21)</small>

-   Added command `Open full logs` to open the log output folder
-   Turn filtering of accessible cluster off by default. Can be enabled using the setting `databricks.clusters.onlyShowAccessibleClusters`
-   Allow running ipynb files as workflows
-   Improve handling cases where the user doesn't have administrator permissions in the Databricks workspace
-   Show warning when the name of the selected Databricks Repo doesn't match the local workspace name
-   Add setting `databricks.bricks.verboseMode` to show debug logs for the sync command

# Release: v0.0.2

## packages/databricks-vscode

## <small>0.0.2 (2022-11-15)</small>

-   First private preview release

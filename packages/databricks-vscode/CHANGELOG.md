# Unreleased

## packages/databricks-vscode

### New

- **Genie Code panel (opt-in).** To show it, add `views.genie` to the `databricks.experiments.optInto` setting. A Genie Code view in the secondary side bar, and an editor tab, runs Genie Code CLI's `genie app-server` in the window. It asks you to install or update Genie Code when it's missing or too old. It offers to set Genie up with your Databricks profile, which Genie saves in its config: Unity Gateway's profile for its models when you're signed in to Unity Gateway, and your workspace's for workspace work. Genie's profiles are changed only after you confirm. It shows Genie's replies, commands and edits. You choose Genie's four permission modes and approve edits and commands in the panel, review them in VS Code's diff editor, undo them, and resume earlier conversations. In editors whose side bar can't hold it, such as Cursor, a Genie Code row in Models & AI tools opens it. The panel isn't available in session windows.
- **Open Genie Code in terminal (opt-in, with the panel).** The command opens Genie Code CLI's own terminal app in a VS Code terminal, in your folder, signed in with your Databricks profiles: Unity Gateway's for its models when you're signed in to Unity Gateway, else your workspace's, and your workspace's for workspace work. The profiles go to a config of the extension's own, `databricks-vscode.config.toml` in Genie's config folder, which Genie reads over your `config.toml` and leaves that file as it is. Run it from the Command Palette or the Genie Code view's menu. It isn't available in session windows.
- **Run a file with Databricks Connect in one click.** "Run current file with Databricks Connect" and "Debug current file with Databricks Connect" are also in the editor's Run button, next to the Run on Databricks menu, while you're signed in. Pick one there once, and the button runs it in one click from then on, in that workspace. "Debug current file with Databricks Connect" has an icon of its own, so the button shows which of the two it runs.
- **F5 runs the active file with Databricks Connect.** In a project, F5's list ("Debug: Select and Start Debugging") has "Databricks..." > "Databricks Connect: Current File". Pick it once, and F5 debugs the active file with Databricks Connect from then on, and Ctrl+F5 runs it, without a `launch.json`. Signed out, it asks you to sign in.

### Changed

- A `launch.json` configuration with `"databricks": true` that names no `python` checks the project's Python environment first, as "Debug current file with Databricks Connect" does. When the environment isn't ready, you get the setup instead of an error from the run; when you're signed out, a Sign in button. It then runs on the interpreter that was checked. A configuration that names its `python` (or the older `pythonPath`), or has a `preLaunchTask`, runs as before, without the check.

### Fixed

- A notebook run with Databricks Connect on Python 3.14 starts its `spark` session again. The notebook startup script couldn't read its settings on 3.14.

# Release: v3.4.1

## packages/databricks-vscode

The extension now bundles Databricks CLI 1.32.0. Bundle validation rejects resource keys containing `*`. If you already deployed such a resource, [unbind it before renaming the key and bind it again](https://github.com/databricks/cli/pull/8601) to avoid recreating it.

### Fixed

- Sync and deploy keep the workspace copy of a file when the local file is unreadable or an `.ipynb` notebook contains invalid JSON.
- Sync no longer overwrites or deletes deployment locks and state files when `workspace.state_path` is inside `workspace.file_path`.
- Deploy and destroy keep a resource in state when the workspace rejects its deletion, even when deployment history is off.
- Remote SSH sessions retry the connection for up to 100 seconds when the network is unreachable.

# Release: v3.4.0

## packages/databricks-vscode

### New

- **AI agents can read the extension's state.** In GitHub Copilot's agent mode, the "Get Databricks project state" tool (`#databricksProjectState`) tells the agent which workspace, user and profile this window is signed in with, the bundle project and its target, and the compute code runs on, as the Connection and Project views show them. It also names the Workspace file system and Unity Catalog views when you can open them, so the agent can point you to them. It doesn't contact the workspace, and it never passes on tokens or other credentials. The "Select Databricks bundle target" tool (`#databricksSelectTarget`) lets the agent select another target in the same workspace, as the Project view's picker does; deploying, running and syncing from the extension then use that target. You can turn either tool off in Copilot's tools picker.

### Fixed

- On a unified host, a bundle target that names its workspace with `workspace.profile`, and has no `?o=` in its `workspace.host`, could connect to another workspace on that host: a profile saved for the target for that other workspace took precedence. It now connects to the workspace its `workspace.profile` names.
- The Project view's Resources update by themselves after a `bundle deploy` or `bundle destroy` run outside the extension. On this machine (a terminal, an AI agent or another tool) they update a few seconds after the run ends; after a deploy elsewhere, such as in CI or by a colleague on a shared target, they update when the window regains focus, and, while that deploy's lock stands, within five minutes of its end. A destroy elsewhere still shows the resources, as the CLI keeps its local copy when the remote state is gone.

# Release: v3.3.0

## packages/databricks-vscode

### New

- **Databricks: Send feedback**, in the Command Palette and the Project view's "..." menu, sends your feedback about the extension to Databricks, as the signed-in user, and shows its reference. You choose whether Databricks may contact you about it. A few days after you first sign in, the extension asks once whether you'd like to send feedback.

### Fixed

- Running a file with Databricks Connect works again on a `mode: production` target that uses a cluster.
- Running a file works again on a bundle target with no `mode`, which counts as development, as in version 2. Deploying such a target no longer asks for confirmation.
- In a Databricks remote session, a target that points at another workspace through a `<<` merge key, or under an empty block in an included file, is now paused instead of getting the session's token.

# Release: v3.2.0

## packages/databricks-vscode

The first release of version 3. These notes compare it with version 2.23.1. Your bundle projects and profiles carry over, and so do your settings, apart from the ones listed under "Changed or removed". Version 3 is on the VS Code Marketplace and Open VSX, so Cursor and other editors that install from Open VSX get it too. A Databricks remote session installs version 3 in its remote window when the remote VS Code is 1.128 or later. To go back to version 2, open Databricks in the Extensions view, choose "Install Specific Version..." and pick 2.24.1.

### New

- A **Connection** view at the top of the Databricks sidebar shows the window's workspace connection and its Unity Gateway connection, each with its profile, host, workspace and user.
- **Unity Gateway models in VS Code Chat**, under "Databricks", once you sign in with "Databricks: Sign in to Unity Gateway". Unity Gateway has a sign-in of its own, which can be another workspace than your project's. In 2.23.1 it was behind the `chat.unityGateway` experiment. It isn't available in Cursor or in a Databricks remote session.
- A **Models & AI tools** view shows how many models Unity Gateway offers, where they come from, and the AI tools, with or without a folder open. Clicking the Models row opens Chat's model picker.
- The Python, Python Debugger, Jupyter and YAML extensions are an extension pack: installed with Databricks, and started only when a feature needs one.
- Chat's model picker shows readable names for Unity Gateway models, such as "Claude Sonnet 5.5", instead of their service names.

### Changed or removed

- Version 3 needs VS Code 1.128 or later. On an older VS Code, you stay on version 2.
- The Configuration view is now called Project. Signing in moved to the Connection view above it, and the AI tools rows to Models & AI tools. The Project view no longer has an "Auth Type" row or "Copy Auth Type": the Connection view's workspace row names the profile.
- The Bundle Resource Explorer view is now a Resources group in the Project view.
- The Bundle Variables view is now a Variables group in the Project view, with Override and Reset on its row.
- The Quick Start guide is now a walkthrough, "Get started with Databricks", which VS Code opens on install, instead of a Markdown page.
- The Documentation view is gone: its guides are in the Get started walkthrough, and the bundles guide is also linked from the Project view when no folder is open.
- The "Databricks Connect enabled" or "disabled" status bar item is gone. The Python environment rows in the Project view show the same state.
- "Databricks: Logout" is now "Databricks: Sign out".
- The first sign-in on a machine with no profiles saves its profile without asking for a name: as the bundle target's `workspace.profile` when the target sets a valid one, otherwise as `DEFAULT`. The bundle target's own name is no longer used for it. The CLI uses `DEFAULT` for `databricks` commands in a terminal unless `DATABRICKS_CONFIG_PROFILE` or `DATABRICKS_HOST` is set or the config file names another default profile, so those commands now use a `DEFAULT` profile by default.
- With no compute chosen for a target, and no cluster named in its bundle, runs and Databricks Connect use serverless compute, instead of asking for one. "Upload and Run File" needs a cluster, so it's hidden until one is attached.
- Before a setup has run, the "Select compute", "Set up Python environment" and "Attach a cluster" rows are no longer red.
- Code run with Databricks Connect, and notebook kernels, no longer see `ARM_CLIENT_ID`, `ARM_CLIENT_SECRET`, `ARM_TENANT_ID`, `ARM_USE_MSI` or `GOOGLE_CREDENTIALS` from VS Code's environment, outside a Databricks remote session: the Databricks SDK there signs in with the project's profile. If your code needs them, set them in `python.envFile` and give the profile an explicit `auth_type`.
- The `databricks.logs.*` settings are gone. Set the level of the "Databricks Logs" output with "Developer: Set Log Level...".
- Migrating a `project.json` project to a bundle is no longer offered. To migrate one, open it with version 2.23 first.
- The bundled Databricks CLI is 1.28.0 (2.23.1 had 1.24.0). On serverless CPU compute, an SSH tunnel now uses environment version 5, so the first connection after the update starts a new server.

# Release: v3.1.0

## packages/databricks-vscode

The first pre-release of version 3. These notes compare it with version 2.23.1. Your bundle projects and profiles carry over, and so do your settings, apart from the ones listed under "Changed or removed". Version 3 is on the VS Code Marketplace only for now, so Cursor and other editors that install from Open VSX get version 2. A Databricks remote session installs version 2 in its remote window. To go back to version 2, open Databricks in the Extensions view and choose "Switch to Release Version".

### New

- A **Connection** view at the top of the Databricks sidebar shows the window's workspace connection and its Unity Gateway connection, each with its profile, host, workspace and user.
- **Unity Gateway models in VS Code Chat**, under "Databricks", once you sign in with "Databricks: Sign in to Unity Gateway". Unity Gateway has a sign-in of its own, which can be another workspace than your project's. In 2.23.1 it was behind the `chat.unityGateway` experiment. It isn't available in Cursor or in a Databricks remote session.
- A **Models & AI tools** view shows how many models Unity Gateway offers, where they come from, and the AI tools, with or without a folder open. Clicking the Models row opens Chat's model picker.
- **Unified hosts** (one URL for an account and its workspaces): the sign-in wizard asks for the workspace before the browser opens, and a profile that is signed in to the account but names no workspace shows a "Select a workspace" button. The wizard doesn't offer a personal access token there, because the CLI can't save a workspace for one.
- When the window is connected to a workspace, "Create a new Databricks project" asks only for the parent folder, and the new project uses that workspace's profile.
- The Python, Python Debugger, Jupyter and YAML extensions are an extension pack: installed with Databricks, and started only when a feature needs one.

### Fixed

- A Databricks config file the extension creates is readable only by you.
- On Windows, non-ASCII text in the project's environment file and in notebooks run with `%run` reaches Python as written.

### Changed or removed

- Version 3 needs VS Code 1.128 or later. On an older VS Code, you stay on version 2.
- The Configuration view is now called Project. Signing in moved to the Connection view above it, and the AI tools rows to Models & AI tools. The Project view no longer has an "Auth Type" row or "Copy Auth Type": the Connection view's workspace row names the profile.
- The Bundle Resource Explorer view is now a Resources group in the Project view.
- The Bundle Variables view is now a Variables group in the Project view, with Override and Reset on its row.
- The Quick Start guide is now a walkthrough, "Get started with Databricks", which VS Code opens on install, instead of a Markdown page.
- The Documentation view is gone: its guides are in the Get started walkthrough, and the bundles guide is also linked from the Project view when no folder is open.
- The "Databricks Connect enabled" or "disabled" status bar item is gone. The Python environment rows in the Project view show the same state.
- "Databricks: Logout" is now "Databricks: Sign out".
- The first sign-in on a machine with no profiles saves its profile without asking for a name: as the bundle target's `workspace.profile` when the target sets a valid one, otherwise as `DEFAULT`. The bundle target's own name is no longer used for it. The CLI uses `DEFAULT` for `databricks` commands in a terminal unless `DATABRICKS_CONFIG_PROFILE` or `DATABRICKS_HOST` is set or the config file names another default profile, so those commands now use a `DEFAULT` profile by default.
- With no compute chosen for a target, and no cluster named in its bundle, runs and Databricks Connect use serverless compute, instead of asking for one. "Upload and Run File" needs a cluster, so it's hidden until one is attached.
- Before a setup has run, the "Select compute", "Set up Python environment" and "Attach a cluster" rows are no longer red.
- Code run with Databricks Connect, and notebook kernels, no longer see `ARM_CLIENT_ID`, `ARM_CLIENT_SECRET`, `ARM_TENANT_ID`, `ARM_USE_MSI` or `GOOGLE_CREDENTIALS` from VS Code's environment, outside a Databricks remote session: the Databricks SDK there signs in with the project's profile. If your code needs them, set them in `python.envFile` and give the profile an explicit `auth_type`.
- The `databricks.logs.*` settings are gone. Set the level of the "Databricks Logs" output with "Developer: Set Log Level...".
- Migrating a `project.json` project to a bundle is no longer offered. To migrate one, open it with version 2.23 first.

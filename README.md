<div align="center">

<img src="packages/databricks-vscode/images/databricks-logo.png" alt="Databricks logo" width="96" height="96">

# Databricks extension for VS Code

Build on the Databricks Data Intelligence Platform from your editor. Sign in to a workspace,
explore Unity Catalog, deploy Declarative Automation Bundles, run Python on Databricks compute,
and chat with Databricks models.

[![VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-install-0078d4?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=databricks.databricks)
[![Open VSX](https://img.shields.io/open-vsx/v/databricks/databricks?label=Open%20VSX&color=a60ee5)](https://open-vsx.org/extension/databricks/databricks)
[![check](https://github.com/databricks/databricks-vscode/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/databricks/databricks-vscode/actions/workflows/check.yml)
[![License](https://img.shields.io/badge/license-Databricks-ff3621)](LICENSE)

[**Install**](https://marketplace.visualstudio.com/items?itemName=databricks.databricks) ·
[**Documentation**](https://docs.databricks.com/dev-tools/vscode-ext.html) ·
[**Changelog**](packages/databricks-vscode/CHANGELOG.md) ·
[**Report an issue**](https://github.com/databricks/databricks-vscode/issues/new/choose)

<img src=".github/readme/sign-in-and-chat.gif" alt="Signing in to a Databricks workspace with an existing profile from the Connection view, then choosing Claude Sonnet 5.5 from the Databricks models in GitHub Copilot Chat's model picker, asking for a query on samples.nyctaxi.trips, and the streamed reply" width="800">

</div>

## Features

<table>
<tr>
<td width="50%" valign="top">

### Connect to your workspace

Sign in with a profile or in your browser. The **Connection** view shows your host, workspace,
user, and auth type.

<img src=".github/readme/connect.png" alt="The Connection view with the workspace connection expanded to show host, workspace, user and auth type">

</td>
<td width="50%" valign="top">

### Explore Unity Catalog

Browse catalogs, schemas, tables, volumes, and models. Open a table to see its details and
permissions, or jump to it in Databricks.

<img src=".github/readme/explore.png" alt="The details page of the samples.nyctaxi.trips table">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Chat with Databricks models

Sign in to Unity Gateway, then pick a Databricks model in VS Code Chat. Requires GitHub
Copilot Chat. Not available in Cursor or in a Databricks session window.

<img src=".github/readme/chat.png" alt="VS Code Chat answering with a SQL query on samples.nyctaxi.trips, using a Databricks model">

</td>
<td width="50%" valign="top">

### Deploy and run bundles

Create a Declarative Automation Bundle project, deploy it to a target, and run its jobs and
pipelines from the **Project** view.

<img src=".github/readme/deploy.png" alt="A bundle job run that finished successfully, with the run status in the Project view and the run log in the terminal">

</td>
</tr>
</table>

It also covers:

- **Python on Databricks.** Run Python files on a cluster, or run a notebook or
  Python file as a job. With Databricks Connect, run and debug Python locally, and run notebook
  cells in VS Code's Jupyter notebooks.
- **AI tools for coding agents.** Install Databricks skills and plugins from the
  **Models & AI Tools** view.
- **Sync.** Keep your local project in sync with the workspace for a development target.
- **SSH tunnel.** Connect your IDE to Databricks compute through an SSH tunnel.
- **Workspace files.** Browse the files in your workspace.

## Getting started

1. Install **Databricks** from the
   [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=databricks.databricks)
   or, for Cursor and other editors that use Open VSX, from
   [Open VSX](https://open-vsx.org/extension/databricks/databricks).
2. Open the Databricks view in the Activity Bar and sign in to your workspace.
3. Run **Databricks: Show Quickstart** from the Command Palette. It walks you through connecting,
   exploring data, using Databricks models, working on Databricks compute, deploying jobs and
   pipelines, and running Python with Databricks Connect.

Version 3 requires VS Code 1.128 or later. On older versions of VS Code, the extension stays on
version 2. The [User Guide](https://docs.databricks.com/dev-tools/vscode-ext.html) covers each
feature in detail.

## Repository layout

| Package                                                       | What it is                                                            |
| ------------------------------------------------------------- | --------------------------------------------------------------------- |
| [`databricks-vscode`](packages/databricks-vscode)             | The extension published to the Marketplace and Open VSX               |
| [`databricks-vscode-types`](packages/databricks-vscode-types) | Types for the extension's public API, for extensions that build on it |
| [`databricks-vscode-e2e`](packages/databricks-vscode-e2e)     | WebdriverIO end-to-end specs, and the mock workspace they run on      |

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), then see:

- [DEVLOOP.md](DEVLOOP.md): set up your machine and see your change running in VS Code
- [AGENTS.md](AGENTS.md): commands, the checks to run before you push, and the code's rules
- [ARCHITECTURE.md](ARCHITECTURE.md): how the extension is structured, and why

Found a bug? [Open an issue](https://github.com/databricks/databricks-vscode/issues/new/choose) and
attach the
[extension logs](https://docs.databricks.com/en/dev-tools/vscode-ext/troubleshooting.html#send-usage-logs-to-databricks).
To report a security vulnerability, follow [SECURITY.md](SECURITY.md) instead of opening a public
issue.

## Telemetry

The extension collects anonymized telemetry about its behavior and performance. To see what it
collects, run `code --telemetry`. To turn telemetry off, set `telemetry.telemetryLevel` to `off`.

## License

[Databricks License](LICENSE). See [NOTICE](NOTICE) for third-party notices.

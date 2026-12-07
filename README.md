# Databricks extension for VSCode

| System                                                                                            | Status                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build ([release/2.x branch](https://github.com/databricks/databricks-vscode/commits/release/2.x)) | [![GitHub CI Status](https://github.com/databricks/databricks-vscode/actions/workflows/push.yml/badge.svg?branch=release/2.x)](https://github.com/databricks/databricks-vscode/actions/workflows/push.yml) [![codecov](https://codecov.io/gh/databricks/databricks-vscode/branch/release/2.x/graph/badge.svg?token=PUN77X0W3Z)](https://codecov.io/gh/databricks/databricks-vscode) |
| [Marketplace](https://marketplace.visualstudio.com/items?itemName=databricks.databricks)          | [![Marketplace Version](https://img.shields.io/vscode-marketplace/v/databricks.databricks.svg) ![Marketplace Downloads](https://img.shields.io/vscode-marketplace/d/databricks.databricks.svg)](https://marketplace.visualstudio.com/items?itemName=databricks.databricks)                                                                                                          |

## Introduction

This repository contains the source code for Databricks extensions for VSCode.

Currently, we have the following packages:

-   [databricks-vscode](https://github.com/databricks/databricks-vscode/tree/release/2.x/packages/databricks-vscode)
    The VSCode extension for Databricks published to the VSCode marketplace.
-   [databricks-vscode-types](https://github.com/databricks/databricks-vscode/tree/release/2.x/packages/databricks-vscode-types)
    Type definition of the public API of the VSCode extension.

### Getting Started

Prepare yarn:

```
npm install -g yarn@3
yarn install
```

The Databricks JavaScript SDK (`@databricks/sdk-experimental`) is a regular npm dependency and is installed automatically by `yarn install` — no separate step is required.

Prepare Databricks CLI:

```
yarn workspace databricks run package:cli:fetch
```

After that you are ready to build and test the `databricks-vscode` extension.

To test changes from a local CLI checkout in the extension, see
[Previewing local CLI changes](CONTRIBUTING.md#previewing-local-cli-changes).

### Found an issue?

If you find an issue/bug or have a feature request, please file an issue here: https://github.com/databricks/databricks-vscode/issues/new

Also please append the logs as per these instructions https://docs.databricks.com/dev-tools/vscode-ext.html#send-usage-logs-to-databricks.

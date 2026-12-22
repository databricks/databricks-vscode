#!/bin/bash
set -ex

CLI_VERSION=$(cat package.json | jq -r .cli.version)

CLI_ARCH=$1
if [ -z "$CLI_ARCH" ]; then
    CLI_ARCH="$(uname -s | awk '{print tolower($0)}')_$(uname -m)"
fi

CLI_DEST=$2
if [ -z "$CLI_DEST" ]; then
    CLI_DEST=./bin
fi

CLI_DIR=$(mktemp -d -t databricks-XXXXXXXXXX)
pushd $CLI_DIR
curl -L -O "https://github.com/databricks/cli/releases/download/v${CLI_VERSION}/databricks_cli_${CLI_VERSION}_${CLI_ARCH}.zip"
curl -L -O "https://github.com/databricks/cli/releases/download/v${CLI_VERSION}/databricks_cli_${CLI_VERSION}_SHA256SUMS"
if command -v sha256sum &>/dev/null; then
    grep "databricks_cli_${CLI_VERSION}_${CLI_ARCH}.zip" "databricks_cli_${CLI_VERSION}_SHA256SUMS" | sha256sum -c -
else
    echo "checking sum2"
    grep "databricks_cli_${CLI_VERSION}_${CLI_ARCH}.zip" "databricks_cli_${CLI_VERSION}_SHA256SUMS" | shasum -a 256 -c -
fi
if command -v unzip &>/dev/null; then
    unzip databricks_*_$CLI_ARCH.zip
elif command -v powershell.exe &>/dev/null; then
    powershell.exe -NoProfile -NonInteractive -Command "Expand-Archive -LiteralPath databricks_cli_${CLI_VERSION}_${CLI_ARCH}.zip -DestinationPath . -Force"
else
    echo "Need unzip or powershell.exe to extract databricks_cli_${CLI_VERSION}_${CLI_ARCH}.zip" >&2
    exit 1
fi
rm databricks_*_$CLI_ARCH.zip
rm databricks_*_SHA256SUMS
ls

popd
mkdir -p $CLI_DEST
cd $CLI_DEST
rm -rf databricks
mv $CLI_DIR/databricks* .
rm -rf $CLI_DIR

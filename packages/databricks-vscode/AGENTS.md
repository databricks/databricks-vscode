# databricks-vscode: architecture and conventions

Read the root `AGENTS.md` first; its hard rules apply here. Paths below are
relative to `src/` unless they start with the package or repo root.

## Layers

| Layer                                   | May import                            | Holds                                                                                                                                                                                                                                                                                                               |
| --------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/`                             | nothing else in `src/`                | VS Code and OS adapters: commands, context keys, state, settings, log, reactive values (`reactive.ts`: `State`, `Resource`), child processes, workspace, `ui/` (tree, quick pick, sections for the configuration and Models & AI tools views, `WebviewHost`)                                                        |
| `kernel/`                               | `platform/`                           | shared services without UI: the CLI gateway (`cli/`), connection (`connection/`), active project (`project/`), bundle (`bundle/`), compute (`compute/`), the Unity Gateway sign-in and its models (`unity-gateway/`), telemetry, the host and its capabilities (`host/`), and the `Feature` contract (`feature.ts`) |
| `features/<name>/`                      | `platform/`, `kernel/`, its own files | views, commands, providers, debug adapters                                                                                                                                                                                                                                                                          |
| `extension.ts`, `features.ts`, `api.ts` | anything                              | the bootstrap: builds the kernel, registers `FEATURES`, returns the public API                                                                                                                                                                                                                                      |

- `kernel/` has no `vscode` import, so it is tested under plain Node. When it
  needs something from VS Code, `extension.ts` passes it in.
- In `platform/`, only `workspace.ts`, `ui/quickPick.ts`, `ui/treeCommands.ts`
  and `ui/WebviewHost.ts` load `vscode` at runtime; the rest use `import type`.
- `test-support/` is importable only from tests.
- Action modules (`features/<name>/actions.ts` or `actions/`, and
  `platform/actions.ts`) import no `vscode`, not even types, and no adapter;
  `test/contract/tools.test.ts` also loads each with a `vscode` that throws,
  which catches one reached through another module.
- These rules are in `.dependency-cruiser.cjs` (package root), which
  `test/contract/boundaries.test.ts` runs on `src/` and on a fixture that
  breaks each rule once; add a fixture with every new rule. Oxlint bans
  `/dist/` imports and the legacy `@databricks/sdk-experimental`.
- Rules about calls rather than imports are oxlint rules: the JS plugin
  `oxlint-plugin.mjs` (package root), scoped in the repo's `.oxlintrc.json`
  and tested by `test/contract/lintRules.test.ts` on a fixture that breaks
  each rule once, plus `no-restricted-properties` for `showErrorMessage` in
  `features/`.

## Features

A feature is `features/<name>/index.ts` exporting a `Feature` (`kernel/feature.ts`),
listed in `features.ts`. It gets a `FeatureContext`:

- `ctx.kernel`: the services (`Kernel` in `kernel/feature.ts`): `cli`,
  `processes`, `connection`, `project`, `bundle`, `compute`, `state`,
  `settings`, `contextKeys`, `files`, `extensionDependencies` (the other
  extensions it relies on, which may be missing or disabled), `childEnv()`,
  `capabilities`.
- `ctx.commands`: `register`, `registerInternal`, `execute`.
- `ctx.actions`: `register`, for an action that AI agents run as a language
  model tool (`platform/actions.ts`; "Add an agent tool" in the root
  `AGENTS.md`).
- `ctx.sections`: rows of the configuration view.
- `ctx.telemetry`, `ctx.log` (tagged with the feature id), `ctx.subscriptions`.
- `ctx.whileConnected(start)` / `ctx.whileProjectSession(start)`: run `start`
  for each connection or project session, and dispose what it returns when
  that ends (sign-out, target change, project gone). Use these for anything
  tied to a connection or target instead of tracking changes by hand; the
  listener budget in `test/budgets/session.test.ts` catches leaks.

A feature that throws in `register()` is logged and skipped; `start()` errors
are logged. Neither stops the other features.

### Commands and scopes

- A command can require a scope: `{scope: "connection"}` (signed in) or
  `{scope: "project"}` (active bundle project). The registry resolves it and,
  when missing, shows the scope's own error (for example "Sign in"); the
  handler receives the scope value first, then the `executeCommand` arguments.
- Command IDs and argument orders are the old extension's (for example
  `destroy(force, warn)`); the manifest contract keeps every old command.
- Cross-feature calls: declare `internalCommand<Arg, Result>("databricks.…")`
  in `kernel/<area>/commands.ts` (see `kernel/connection/commands.ts`), have
  the owner `ctx.commands.registerInternal(...)` it, and call it with
  `ctx.commands.execute(...)`. `execute` resolves `undefined` when the command
  was cancelled or failed (its error is already shown). Internal commands are
  not contributed; list them in `INTERNAL_COMMANDS` in
  `test/contract/manifest.test.ts`.

### Where things live

Find a feature with `ls features/`; these are the parts whose location isn't
obvious from the name:

- `features/run/`: the `databricks` and `databricks-workflow` debug adapters.
  The Python they send to the workspace is in `resources/python/` (package
  root), with unittest tests in `resources/python/tests/`.
- `features/python/`: Databricks Connect, environment setup (`setup/uv/`
  through `databricks environments setup-local`, `setup/external/` through
  pip), the env file `.databricks/.databricks.env` (read by
  `resources/python/dbconnect-bootstrap.py` and the IPython startup script
  `resources/python/00-databricks-init.py`), notebooks and autocomplete stubs.
  The ms-python API is loaded on first use, through
  `kernel.extensionDependencies` (below).
- `kernel/host/`: where the extension host runs (`detectHost`): a local
  window, or a session window that the CLI's SSH tunnel opened on Databricks
  compute (remote mode, SSH-03). Features read what it allows,
  `kernel.capabilities` (`capabilitiesOf`), never where they run. In a
  session the connection is the session's, a project's bundle commands run
  only for a target in the session's workspace (`kernel.targetAccess`,
  `kernel/project/targetAccess.ts`), the Python feature selects the
  session's interpreter, and the compute is the session's: a target's saved
  compute choices (`capabilities.compute`) don't apply, and choosing compute
  and the run commands that need it are unavailable.
- `kernel/connection/`: besides profiles and `ApiClients`, small clients
  (`ClusterListClient`) for APIs the modular SDK lacks; add new ones there,
  built through `connection.api.get(...)`.
  `pipelineEvents.ts` reads the fields the SDK drops from the raw response,
  through a client from `connection.api.fresh(...)`. The SDK puts single-segment
  path values in the URL unencoded, so pass every name in such a field
  (`fullNameArg` and the like) through `pathValue()`. Not multi-segment ones,
  such as file paths, which the SDK encodes itself. `nodeHttpClient.ts` is the transport every
  in-process request uses (2.22.0's, over `node:https`, so VS Code's proxy and certificate settings apply;
  the `http-through-transport` lint rule bans `fetch`). The deprecated `databricks.proxy.*` settings
  are no longer read; the connection feature warns when one is set.
- `kernel/cli/commands/`: typed CLI subcommands, which build the arguments
  and parse the output; `kernel/cli/Cli.ts` only runs them. Add a subcommand
  there rather than passing raw arguments from a feature.
- `kernel/project/TargetFiles.ts`: per-target choices in
  `vscode.overrides.json` (compute, etc.) and `vscode.bundlevars.json`
  (variable overrides, passed to the CLI as `BUNDLE_VAR_*` by `childEnv`).
- `features/<name>/actions.ts`: what AI agents can run, as language model
  tools; `features/project/actions.ts` has `databricks_get_project_state` and
  `databricks_select_target`, the action of the target picker's command. Its
  `guard` refuses a target that names another workspace than the window's, or
  whose workspace it can't tell, and allows any target in a remote session
  window; the picker runs `run` without it.
- `kernel/bundle/BundleOperations.ts`: deploy, destroy and one-off sync run in
  a queue, one at a time; `bundle run` runs beside it.
- `kernel/genie/`: Genie Code CLI's `genie app-server` (JSON-RPC, one message
  per line, over stdio): finding `genie` and checking its version
  (`install.ts`), the peer that matches requests, replies and notifications
  (`rpc.ts`), the process, started through `kernel.processes` with Genie's
  environment, `genieEnv(kernel.childEnv())` (`env.ts`, `server.ts`), the
  session: threads, turns, modes, approvals
  (`session.ts`), with Genie's two profiles (`workspaces()`, `useProfile()`,
  `selectDefaultWorkspace()`: a refusal rejects with `ProfileRefused`, Genie's
  message: an error reply, or for `useProfile()` an outcome other than
  `selected`, or for `selectDefaultWorkspace()` a `writeStatus` other than
  `ok`), and the parsing of the messages the panel reads
  (`protocol.ts`). No `vscode`. A feature that needs the session creates one
  and disposes it; approvals are answered through it, never left waiting.
  `layer.ts` is Genie's config layer for the window's profiles,
  `$GENIE_HOME/databricks-vscode.config.toml`, which `genie -p databricks-vscode`
  reads over the user's `config.toml` without changing it: a whole provider and
  the default workspace, merged into what Genie saved there itself (folder trust,
  its TUI's flags), which is kept.
- `features/genie/`: the Genie Code panel, opt-in (`views.genie` in `databricks.experiments.optInto`): off, its views and commands are hidden by `SHOW_GENIE_VIEW`, nothing is detected or started, and turning it off ends the session (`GenieChat.endSession`). `chat.ts` is the controller, which
  has no `vscode` import: the editor's parts come in through
  `GenieEnvironment` (`index.ts` builds it). Its setup offers a card for the
  profiles Genie lacks, and a banner when Genie's differ from the window's or it
  has none (`setupFor`, `mismatch`; a sign-in change reads Genie again,
  `profilesChanged`); the window's profiles are the Unity Gateway sign-in's
  for models, else the workspace's, and the workspace's for the default. A
  refused profile is `signInRefused`, named for its sign-in (Unity Gateway's
  actions run its internal commands, `kernel/unity-gateway/commands.ts`), and
  a profile Genie confirms but doesn't read back is refused too, with the state
  `accepted` ("didn't save"), so the card isn't offered again on the spot:
  Retry reads Genie again and offers the card if Genie still lacks a profile.
  A profile the banner's change had Genie refuse is shown with Genie's message,
  not as a note, and its sign-in's actions in place of the banner's button, for
  as long as the window expects that profile and hasn't signed in again
  (`refusal`: a sign-in change or Retry clears it). A `genie` newer than
  `TESTED_GENIE_VERSION` (`kernel/genie/install.ts`, a newer minor for 0.x, a
  newer major after 1.0) shows a note under the header (`newerGenie`); setup
  goes on as usual.
  `conversation.ts` turns Genie's
  events into the items the page shows, `hunks.ts` applies Genie's diffs
  forwards or backwards, `review.ts` is the diff editor and the undo as one
  `WorkspaceEdit` per file. The page is `resources/webview-ui/genie.*`, plain
  DOM code, with the messages in `pageProtocol.ts`. Where the editor's
  secondary side bar can't hold the panel (`secondarySideBar`, from
  `platform/editor.ts`, as in Cursor), `index.ts` adds a Genie Code row to
  Models & AI tools (`GenieSection.ts`) that reveals the view, which such an
  editor shows in the Explorer.
  `terminal.ts` is "Open Genie Code in terminal": it writes the layer and starts
  `genie -p databricks-vscode` as a terminal's process, in the window's folder,
  with `genieTerminalEnv` and `strictEnv`, so no extension's environment
  collection reaches Genie, and hidden until shown, so the Python extension
  doesn't type its activation into Genie's prompt. It is separate from the
  panel's session.

## Compatibility with the old extension

`test/contract/` holds the old extension's surface: `oldManifest.json`
(commands, settings, menus, welcome content, debuggers), `oldTelemetry.ts`
(event names and property types, checked by `yarn typecheck`) and
`fixtures/oldState.json` (stored state, `stateMigration.test.ts`). Keep old
names for commands, settings, state keys and telemetry events. Anything
removed or changed needs an entry with a reason in the test's
`REMOVED_*`/`RETIRED_*`/`CHANGED` list. `e2eContract.json` lists the
commands, views and titles the e2e specs use.

## Conventions

### Tests

- vitest under plain Node: `src/**/*.test.ts`, next to the code
  (`foo.ts` -> `foo.test.ts`). Run one file with
  `yarn workspace databricks vitest run src/path/to/foo.test.ts`.
- `vscode` is aliased to `test-support/vscode.ts` (`vitest.config.mts`), a
  minimal stand-in that records calls in `host` (commands, errors, quick
  picks, tree providers). Call `host.reset()` between tests. Extend it when
  code needs more, without modelling behaviour no test relies on.
- `invokeTool(name, input)` (`test-support/fakes.ts`) runs a registered
  language model tool as chat does; `fakeFeatureHost()` records its
  `toolInvocation` events in `invocations`.
- Fakes are in `test-support/`: `fakeKernel()`, `fakeFeatureHost()`,
  `fakeMemento()`, `fakeSettings()`, `FakeHttpClient`, fake CLI, clusters and
  files, and `useTempDirs()` for temporary folders.
- Tests that load the real kernel mock `@vscode/extension-telemetry` with
  `vi.mock` (it imports `vscode` itself); copy the block from
  `test/budgets/session.test.ts`.
- Spawning is injectable (`SpawnFn` in `platform/process.ts`); test with
  fakes, not real processes.

### Errors

- Throw `new UserFacingError(code, userMessage, {actions, cause})` from
  `platform/errors.ts`. `actions` are buttons whose `run()` is the fix.
- Throw `CancelledError` (or let VS Code's cancellation propagate) when the
  user dismisses a prompt; it is never shown.
- The registry logs any error a command throws and records it as a failed
  `commandExecution`; other errors show as "Error running command <id>:
  <message>". Calling `showErrorMessage` yourself skips all of that.
- An error with no command to throw to, as in a listener, a background task
  or a notification that doesn't end the command, goes to
  `ctx.commands.showError(new UserFacingError(...))`. It shows the message
  and actions as a failed command's would, and logs an action that fails.

### Logging

- Log through `ctx.log` (a `Logger` from `platform/log.ts`), or a
  `log.child(name)` of it. Entries go to the "Databricks Logs" channel and,
  at every level, to `sdk-and-extension-logs.json` under the extension's
  `logPath`. Nothing in `src/` uses `console`.
- What bundle CLI commands did goes to the "Databricks Bundle Logs" channel
  (`kernel.bundleLog`). Its name is frozen: the e2e specs select it.

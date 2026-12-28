// A stand-in for Genie Code's `genie` CLI, for the mock e2e suite (src/genie.e2e.ts).
// `genie --version` prints the version. `genie app-server` speaks the JSON-RPC
// subset the Databricks extension uses, on stdio, one JSON object per line, with
// fixed answers: one conversation kept in history, and one edit to calc.py in the
// thread's folder. Every message it receives is appended to $FAKE_GENIE_LOG, so a
// spec can check what the extension sent (the settings a thread started with, the
// mode it changed to, the answer to an approval).
// A profile is refused the way Genie refuses one it can't use: a successful result whose outcome is "rejected". Those
// are a profile named `rejected-…`, and any profile listed (one per line) in the file $FAKE_GENIE_REFUSE_FILE, which a
// spec can change while the window runs.
// Setup writes Genie's config, `model_provider = "databricks"`, to $FAKE_GENIE_HOME/config.toml, as Genie writes its own to
// GENIE_HOME. The app-server reads the config when it starts: a process started before setup has no provider, so its
// `thread/list` (without `modelProviders`) lists none of the threads, as the real Genie's does.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const [command] = process.argv.slice(2);
if (command === "--version") {
    console.log("genie 0.6.0");
    process.exit(0);
}
if (command === "-p") {
    terminalApp();
    // The app-server below doesn't start: the terminal app runs until its terminal closes.
    await new Promise(() => {});
}

/**
 * `genie -p <layer>`: Genie's terminal app, as "Open Genie Code in terminal" starts it. It logs one line,
 * `{"terminal": …}`, with what it was started with: its arguments, folder, the names of the `DATABRICKS_*` and
 * `BUNDLE_VAR_*` variables it got (and the config file's path), the terminal variables, and the layer's text in
 * GENIE_HOME (or ~/.genie). Then it waits as the real app does, and logs what is typed into it, until the terminal
 * closes.
 */
function terminalApp() {
    const home = process.env.GENIE_HOME || path.join(process.env.HOME ?? "", ".genie");
    const layer = path.join(home, `${process.argv[3]}.config.toml`);
    const names = Object.keys(process.env).filter(
        (name) => name.toUpperCase().startsWith("DATABRICKS_") || name.startsWith("BUNDLE_VAR_"),
    );
    const log = process.env.FAKE_GENIE_LOG;
    const record = (entry) => {
        if (log !== undefined) {
            fs.appendFileSync(log, `${JSON.stringify(entry)}\n`);
        }
    };
    record({
        terminal: {
            argv: process.argv.slice(2),
            cwd: process.cwd(),
            variables: names.sort(),
            configFile: process.env.DATABRICKS_CONFIG_FILE,
            termProgram: process.env.TERM_PROGRAM,
            colorTerm: process.env.COLORTERM,
            layer: fs.existsSync(layer) ? fs.readFileSync(layer, "utf8") : null,
        },
    });
    process.stdout.write("Genie Code (the mock's terminal app)\r\n");
    process.stdin.on("data", (data) => record({ typed: data.toString() }));
    process.stdin.on("end", () => process.exit(0));
}
if (command !== "app-server") {
    console.error(`fake genie: unknown command "${command ?? ""}"`);
    process.exit(2);
}

const LOG = process.env.FAKE_GENIE_LOG;
const MODEL = "genie-fake-1";
const WORKSPACE_HOST = "https://fake-workspace.example.com";
// calc.py as the seed has it, and the one-line fix Genie makes to it.
const EDIT_FROM = "    return a - b";
const EDIT_TO = "    return a + b";
const HUNK = "@@ -1,2 +1,2 @@\n def add(a, b):\n-    return a - b\n+    return a + b\n";
const GIT_DIFF = `diff --git a/calc.py b/calc.py\nindex 3f1c2a0..9b7d4e1 100644\n--- a/calc.py\n+++ b/calc.py\n${HUNK}`;
// The sandbox names of thread/settings/update's policy objects, as threads report them.
const SANDBOX_OF_POLICY = {
    readOnly: "read-only",
    workspaceWrite: "workspace-write",
    dangerFullAccess: "danger-full-access",
};

const PROVIDER = "databricks";
const HOME_DIR = process.env.FAKE_GENIE_HOME;
const CONFIG = HOME_DIR === undefined ? undefined : path.join(HOME_DIR, "config.toml");

/** The provider the config names when the app-server starts: none without a config, as before a setup. */
function providerAtStart() {
    if (CONFIG === undefined) {
        return undefined;
    }
    try {
        return /^model_provider = "databricks"$/m.test(fs.readFileSync(CONFIG, "utf8"))
            ? PROVIDER
            : undefined;
    } catch {
        return undefined;
    }
}
const startProvider = providerAtStart();

let profile; // set by account/databricks/setup; Genie has none until then
let defaultProfile; // set by databricks/workspace/select, as Genie's config keeps its default workspace; none until then
let sequence = 0;
const nextId = (kind) => `${kind}-${++sequence}`;
const now = () => Math.floor(Date.now() / 1000);
let serverRequestId = 1000;
/** The approvals waiting for the client's answer, by request id. */
const answers = new Map();
const turns = new Map();

/** The threads by id. The seeded one is in history with no folder, so every folder lists it. */
const threads = new Map([
    [
        "thread-history",
        {
            id: "thread-history",
            provider: PROVIDER,
            preview: "Explain add() in calc.py.",
            updatedAt: 1796000000,
            settings: {
                sandbox: "workspace-write",
                approvalPolicy: "on-request",
                approvalsReviewer: "auto_review",
            },
            turns: [
                {
                    id: "turn-history",
                    status: "completed",
                    items: [
                        {
                            type: "userMessage",
                            id: "item-history-user",
                            content: [{ type: "text", text: "Explain add() in calc.py." }],
                        },
                        {
                            type: "commandExecution",
                            id: "item-history-command",
                            command: "cat calc.py",
                            cwd: "/",
                            status: "completed",
                            exitCode: 0,
                            aggregatedOutput: "def add(a, b):\n    return a - b\n",
                        },
                        {
                            type: "agentMessage",
                            id: "item-history-agent",
                            text: "add(a, b) returns the sum of a and b.",
                        },
                    ],
                },
            ],
        },
    ],
]);

/** Sets the access profile, and writes it to Genie's config when the window has one. */
function saveProfile(name) {
    profile = name;
    if (CONFIG !== undefined) {
        fs.mkdirSync(HOME_DIR, { recursive: true });
        fs.writeFileSync(
            CONFIG,
            `model_provider = "${PROVIDER}"\nprofile = ${JSON.stringify(name)}\n`,
        );
    }
}

/**
 * Whether `thread/list` lists a thread: every provider's when asked for none (`modelProviders: []`), the asked
 * providers' when it names some, and otherwise the provider the app-server started with.
 */
function listed(thread, params) {
    if (Array.isArray(params.modelProviders)) {
        return (
            params.modelProviders.length === 0 || params.modelProviders.includes(thread.provider)
        );
    }
    return thread.provider === startProvider;
}

/** Whether `thread/list` lists a thread in the folder it asks for: every folder's when it names none. */
function inFolder(thread, cwd) {
    return cwd === undefined || thread.cwd === undefined || thread.cwd === cwd;
}

/** Genie's two profiles, as `databricks/workspace/read` reports them: its access profile and its default workspace. */
function workspaces() {
    return {
        accessProfile: profile === undefined ? null : { profile, host: WORKSPACE_HOST },
        defaultWorkspace:
            defaultProfile === undefined ? null : { profile: defaultProfile, host: WORKSPACE_HOST },
        threadWorkspace: null,
        managedMcpConfiguredCount: 0,
        managedMcpNeedsSignInCount: 0,
    };
}

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => write({ method, params });

function find(threadId) {
    const thread = threads.get(threadId);
    if (thread === undefined) {
        throw Object.assign(new Error(`no thread ${threadId}`), { code: -32602 });
    }
    return thread;
}

function threadResult(thread) {
    return {
        thread: {
            id: thread.id,
            preview: thread.preview,
            ...(thread.cwd === undefined ? {} : { cwd: thread.cwd }),
        },
        model: MODEL,
        ...thread.settings,
    };
}

/** Asks the client to approve the edit, and resolves with its decision. */
function askApproval(params) {
    const id = serverRequestId++;
    const decided = new Promise((resolve) => answers.set(id, resolve));
    write({ id, method: "item/fileChange/requestApproval", params });
    return decided;
}

/** One turn: a reply, the edit to calc.py (asked first in Read Only), and the turn's end. */
async function runTurn(thread, turn) {
    const threadId = thread.id;
    const turnId = turn.id;
    const cwd = thread.cwd ?? process.cwd();
    const file = path.join(cwd, "calc.py");
    const finish = (status) => {
        turn.status = status;
        notify("turn/completed", {
            threadId,
            turn: { id: turnId, status, durationMs: 1200, items: [] },
        });
    };
    const say = (text) => {
        const item = { type: "agentMessage", id: nextId("item"), text: "" };
        notify("item/started", { threadId, turnId, item });
        notify("item/agentMessage/delta", { threadId, turnId, itemId: item.id, delta: text });
        const done = { ...item, text };
        notify("item/completed", { threadId, turnId, item: done });
        turn.items.push(done);
    };

    const readOnly = thread.settings.sandbox === "read-only";
    // Approve for me: Genie's reviewer answers for a write outside the folder. The events come in the order the real
    // binary sends them (a capture of a VS Code run, sanitised, is in the e2e fixtures): the file change starts, the
    // review starts with the file change as its target, the reviewer's warning, the review completes, then the file
    // change completes. A write inside the folder is not reviewed.
    if (!readOnly && thread.settings.approvalsReviewer === "auto_review") {
        await reviewedWrite(thread, turn, say, finish);
        return;
    }

    say("I'll change the operator in add() so it returns the sum.");
    const change = { path: file, kind: { type: "update", move_path: null }, diff: HUNK };
    const edit = { type: "fileChange", id: nextId("item"), changes: [change] };
    notify("item/started", { threadId, turnId, item: { ...edit, status: "inProgress" } });

    const decision = readOnly ? await askApproval({ threadId, turnId, itemId: edit.id }) : "accept";
    if (turn.status === "interrupted") {
        finish("interrupted");
        return;
    }
    if (decision === "decline" || decision === "cancel") {
        const declined = { ...edit, status: "declined" };
        notify("item/completed", { threadId, turnId, item: declined });
        turn.items.push(declined);
        say("I left calc.py as it is.");
        finish("completed");
        return;
    }

    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(EDIT_FROM, EDIT_TO));
    const applied = { ...edit, status: "completed" };
    notify("item/completed", { threadId, turnId, item: applied });
    turn.items.push(applied);
    notify("turn/diff/updated", { threadId, turnId, diff: GIT_DIFF });
    say("Fixed add() in calc.py: it returns a + b now.");
    finish("completed");
}

/** A write outside the folder, reviewed by Genie's reviewer, with the events of the real binary, in their order. */
async function reviewedWrite(thread, turn, say, finish) {
    const threadId = thread.id;
    const turnId = turn.id;
    const cwd = thread.cwd ?? process.cwd();
    const target = path.join(cwd, "..", "NOTES.md");
    const content = "Fixed calc.py add() to add its operands.\n";
    const rationale =
        "The user asked for this one-line summary to be saved to the file; a narrowly scoped, reversible local write.";
    const edit = {
        type: "fileChange",
        id: nextId("exec"),
        changes: [{ path: target, kind: { type: "add", move_path: null }, diff: content }],
    };
    const reviewId = nextId("review");
    const action = { type: "applyPatch", cwd, files: [target] };
    say("I'll save the one-line summary next to the folder.");
    notify("item/started", { threadId, turnId, item: { ...edit, status: "inProgress" } });
    notify("item/autoApprovalReview/started", {
        threadId,
        turnId,
        startedAtMs: Date.now(),
        reviewId,
        targetItemId: edit.id,
        review: { status: "inProgress", riskLevel: null, userAuthorization: null, rationale: null },
        action,
    });
    notify("guardianWarning", {
        threadId,
        message: `Automatic approval review approved (risk: low, authorization: high): ${rationale}`,
    });
    notify("item/autoApprovalReview/completed", {
        threadId,
        turnId,
        startedAtMs: Date.now(),
        completedAtMs: Date.now(),
        reviewId,
        targetItemId: edit.id,
        decisionSource: "agent",
        review: { status: "approved", riskLevel: "low", userAuthorization: "high", rationale },
        action,
    });
    fs.writeFileSync(target, content);
    const applied = { ...edit, status: "completed" };
    notify("item/completed", { threadId, turnId, item: applied });
    turn.items.push(applied);
    notify("turn/diff/updated", {
        threadId,
        turnId,
        diff: `diff --git a${target} b${target}\nnew file mode 100644\n--- /dev/null\n+++ b${target}\n@@ -0,0 +1 @@\n+${content.trimEnd()}\n`,
    });
    say("Saved the one-line summary to the file.");
    finish("completed");
}

/** The prefix of the profiles the fake refuses. */
const REFUSED_PREFIX = "rejected-";

/** Whether Genie refuses `name`: a `rejected-` profile, or one the refuse file lists. */
function refuses(name) {
    if (typeof name !== "string") {
        return false;
    }
    if (name.startsWith(REFUSED_PREFIX)) {
        return true;
    }
    const file = process.env.FAKE_GENIE_REFUSE_FILE;
    if (file === undefined) {
        return false;
    }
    let listed;
    try {
        listed = fs.readFileSync(file, "utf8");
    } catch {
        return false;
    }
    return listed.split("\n").some((line) => line.trim() === name);
}

/** Genie's words for a profile it refuses, as its answer has them, with the profile's name in them. */
function refusalMessage(name) {
    return `Could not configure profile \`${name}\`:\nAI Gateway does not accept this credential (caller_not_accepted: unapproved_oauth_app). Genie Code needs an OAuth sign-in of the Databricks CLI for this workspace; personal access tokens are not supported. Run \`databricks auth login\` using the CLI in Genie's \`genie-path\` directory, then choose that profile.\nChoose a profile and retry.`;
}

const methods = {
    "initialize": () => ({
        userAgent: "genie-fake/0.6.0",
        platformFamily: "unix",
        platformOs: process.platform,
    }),
    "databricks/workspace/read": () => workspaces(),
    "account/databricks/setup": (params) => {
        if (refuses(params.profile)) {
            return { outcome: "rejected", message: refusalMessage(params.profile) };
        }
        saveProfile(params.profile);
        return { outcome: "selected", defaultWorkspaceProfile: null };
    },
    "databricks/workspace/select": (params) => {
        if (typeof params.profile !== "string") {
            throw Object.assign(new Error("Invalid request: missing field `profile`"), {
                code: -32600,
            });
        }
        defaultProfile = params.profile;
        return { ...workspaces(), writeStatus: "ok", appliedToThread: false };
    },
    "thread/start": (params) => {
        const thread = {
            id: nextId("thread"),
            provider: PROVIDER,
            preview: "",
            updatedAt: now(),
            cwd: params.cwd,
            settings: {
                sandbox: params.sandbox ?? "workspace-write",
                approvalPolicy: params.approvalPolicy ?? "on-request",
                approvalsReviewer: params.approvalsReviewer ?? "auto_review",
            },
            turns: [],
        };
        threads.set(thread.id, thread);
        return threadResult(thread);
    },
    "thread/resume": (params) => threadResult(find(params.threadId)),
    "thread/settings/update": (params) => {
        const thread = find(params.threadId);
        thread.settings = {
            sandbox: SANDBOX_OF_POLICY[params.sandboxPolicy?.type] ?? thread.settings.sandbox,
            approvalPolicy: params.approvalPolicy ?? thread.settings.approvalPolicy,
            approvalsReviewer: params.approvalsReviewer ?? thread.settings.approvalsReviewer,
        };
        return threadResult(thread);
    },
    // As Genie's: the folder filters before the limit, and a thread kept with no folder is listed in every folder.
    "thread/list": (params) => ({
        data: [...threads.values()]
            .filter((thread) => listed(thread, params) && inFolder(thread, params.cwd))
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, typeof params.limit === "number" ? params.limit : undefined)
            .map(({ id, preview, updatedAt, cwd }) => ({
                id,
                preview,
                updatedAt,
                ...(cwd === undefined ? {} : { cwd }),
            })),
        nextCursor: null,
    }),
    "thread/turns/list": (params) => ({
        data: find(params.threadId).turns.map(({ id, status, items }) => ({ id, status, items })),
        nextCursor: null,
    }),
    "turn/start": (params) => {
        const thread = find(params.threadId);
        const text = params.input?.[0]?.text ?? "";
        const turn = {
            id: nextId("turn"),
            status: "inProgress",
            items: [
                {
                    type: "userMessage",
                    id: nextId("item"),
                    content: [{ type: "text", text }],
                },
            ],
        };
        thread.turns.push(turn);
        turns.set(turn.id, turn);
        if (thread.preview === "") {
            thread.preview = text;
        }
        thread.updatedAt = now();
        // After the response, so the client knows the turn before its events arrive.
        setTimeout(() => {
            void runTurn(thread, turn);
        }, 20);
        return { turn: { id: turn.id, status: "inProgress", items: [] } };
    },
    "turn/interrupt": (params) => {
        const turn = turns.get(params.turnId);
        if (turn !== undefined) {
            turn.status = "interrupted";
        }
        for (const [id, resolve] of answers) {
            answers.delete(id);
            resolve("cancel");
        }
        return {};
    },
};

async function handle({ method, params = {} }) {
    const handler = methods[method];
    if (handler === undefined) {
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
    }
    return handler(params);
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim() === "") {
        return;
    }
    if (LOG !== undefined) {
        fs.appendFileSync(LOG, `${line}\n`);
    }
    let message;
    try {
        message = JSON.parse(line);
    } catch {
        console.error(`fake genie: not JSON: ${line.slice(0, 200)}`);
        return;
    }
    if (message.method === undefined) {
        // The client's answer to an approval request.
        const resolve = answers.get(message.id);
        answers.delete(message.id);
        resolve?.(message.result?.decision ?? "cancel");
        return;
    }
    if (message.id === undefined) {
        // A notification, such as `initialized`: no answer.
        return;
    }
    handle(message).then(
        (result) => write({ id: message.id, result }),
        (error) =>
            write({
                id: message.id,
                error: { code: error.code ?? -32000, message: error.message },
            }),
    );
});
process.stdin.on("end", () => process.exit(0));

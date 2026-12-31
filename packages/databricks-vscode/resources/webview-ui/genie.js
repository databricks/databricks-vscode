// The Genie Code page: setup, the conversation and the input. It renders what the extension
// sends (`view`, `item`, `context`; pageProtocol.ts) and posts what the user does. Everything
// from Genie is shown as text: no HTML is parsed from a reply, and events are bound with
// addEventListener, so the page's strict Content Security Policy holds.
(function () {
    "use strict";

    const vscode = acquireVsCodeApi();
    const isEditor = window.GENIE_SURFACE === "editor";
    const $ = (id) => document.getElementById(id);
    const post = (message) => vscode.postMessage(message);
    // The empty state's mark: the extension gives the page both marks, and the theme's class picks one (genie.css).
    if (window.GENIE_MARKS !== undefined) {
        $("empty-mark-light").src = window.GENIE_MARKS.light;
        $("empty-mark-dark").src = window.GENIE_MARKS.dark;
    }

    const state = {
        view: undefined,
        /** The timeline's node for each item, by item id, and the JSON each was built from. */
        nodes: new Map(),
        keys: new Map(),
        busy: false,
        busySince: undefined,
        /** The approvals waiting for an answer, by item id. */
        waiting: new Set(),
        /** When each pending approval first showed, by item id, so its wait can be counted. */
        approvalSince: new Map(),
        /** The files the conversation named as changed or edited: a bare file name among them is a link. */
        files: new Set(),
        /** The status the announcement last said: working, waiting, or idle. */
        phase: "idle",
        /** The texts sent and not yet answered, in order: the box keeps each one until it is taken. */
        sending: [],
        /** Items whose `details` the user opened or shut, so a re-render keeps them as they were. */
        opened: new Set(),
        shut: new Set(),
        context: null,
        contextDismissed: false,
        /** Whether the timeline shows its end: it then keeps to it as messages grow and the area changes size. */
        atEnd: true,
    };

    /** The popup list open now: its anchor, its options, what picking one does, and the option with the focus. */
    const menu = { anchor: undefined, options: [], pick: undefined, index: 0 };

    /** The icon of each of Genie's four permission modes. */
    const MODE_ICONS = {
        readOnly: "eye",
        default: "shield",
        approveForMe: "person",
        fullAccess: "unlock",
    };

    /** A chevron that turns when its row opens: the disclosure of a tool row. */
    const chevron = () =>
        h("span", { "class": "codicon codicon-chevron-right", "aria-hidden": "true" });

    /** A DOM element. Children that are strings become text; an `on…` key binds an event listener. */
    function h(tag, props, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props || {})) {
            if (value === undefined || value === null || value === false) {
                continue;
            }
            if (key === "class") {
                node.className = value;
            } else if (key === "text") {
                node.textContent = value;
            } else if (key.startsWith("on")) {
                node.addEventListener(key.slice(2), value);
            } else {
                node.setAttribute(key, value === true ? "" : String(value));
            }
        }
        for (const child of children.flat()) {
            if (child === undefined || child === null || child === false) {
                continue;
            }
            node.append(child instanceof Node ? child : document.createTextNode(String(child)));
        }
        return node;
    }

    /** Keeps a `details` element open or shut across re-renders of its item. */
    function remember(node, id, openByDefault) {
        node.open = state.opened.has(id) || (openByDefault && !state.shut.has(id));
        node.addEventListener("toggle", () => {
            if (node.open) {
                state.opened.add(id);
                state.shut.delete(id);
            } else {
                state.shut.add(id);
                state.opened.delete(id);
            }
        });
        return node;
    }

    function copyLine(text) {
        return h(
            "div",
            { class: "copy-line" },
            h("pre", { text }),
            h(
                "button",
                {
                    "type": "button",
                    "class": "secondary",
                    "aria-label": "Copy the command",
                    "onclick": () => post({ type: "copy", text }),
                },
                "Copy",
            ),
        );
    }

    function plural(n, word) {
        return `${n} ${word}${n === 1 ? "" : "s"}`;
    }

    // Setup -----------------------------------------------------------------

    function renderSetup(setup) {
        const box = $("setup");
        box.replaceChildren();
        const retry = (label) =>
            h(
                "button",
                { type: "button", class: "secondary", onclick: () => post({ type: "retry" }) },
                label,
            );
        switch (setup.kind) {
            case "checking":
                box.append(h("p", { class: "note", text: "Checking Genie Code…" }));
                break;
            case "notInstalled":
                box.append(
                    h("h2", { text: "Genie Code isn't installed" }),
                    h("p", { text: "Install it in a terminal, then retry." }),
                    copyLine(setup.windows ? setup.powershell : setup.command),
                    h(
                        "p",
                        {},
                        "Setup guide: ",
                        h("a", { href: setup.docsUrl, text: "Genie Code CLI documentation" }),
                    ),
                    retry("Retry"),
                );
                break;
            case "tooOld":
                box.append(
                    h("h2", { text: "Genie Code is out of date" }),
                    h("p", {
                        text: `Genie Code ${setup.version} is older than ${setup.minimum}, which this panel needs. Update it in a terminal:`,
                    }),
                    copyLine("genie update"),
                    retry("Retry"),
                );
                break;
            case "unreadable":
                box.append(
                    h("h2", { text: "Couldn't read Genie Code's version" }),
                    h("p", { class: "note", text: setup.path }),
                    h("pre", { text: setup.output }),
                    retry("Retry"),
                );
                break;
            case "needsSignIn":
                box.append(
                    h("h2", { text: "Sign in to Databricks" }),
                    h("p", {
                        text: "Sign in to a workspace in the Connection view. Genie Code then uses that sign-in.",
                    }),
                    h(
                        "div",
                        { class: "actions" },
                        h(
                            "button",
                            { type: "button", onclick: () => post({ type: "signIn" }) },
                            "Sign in",
                        ),
                        retry("Retry"),
                    ),
                );
                break;
            case "signInRefused":
                box.append(
                    h("h2", {
                        text: setup.accepted
                            ? `Genie Code didn't save ${setup.profile}`
                            : `Genie Code didn't accept ${setup.profile}`,
                    }),
                    h("p", { class: "error message", text: setup.message }),
                    h("p", {
                        class: "note",
                        text:
                            setup.source === "unityGateway"
                                ? "The profile is from the Unity Gateway sign-in, which Genie Code uses for its models."
                                : "The profile is from the workspace connection, which Genie Code uses for its models.",
                    }),
                    h("div", { class: "actions" }, ...refusalActions(setup), retry("Retry")),
                );
                break;
            case "confirmSetUp":
                box.append(
                    h("h2", { text: "Set up Genie Code" }),
                    h("p", { text: setup.summary }),
                    h("p", {
                        class: "note",
                        text: `Genie saves this in its config (${setup.configFile}), which its terminal app uses too.`,
                    }),
                    h(
                        "div",
                        { class: "actions" },
                        h(
                            "button",
                            { type: "button", onclick: () => post({ type: "setUp" }) },
                            "Set up Genie Code",
                        ),
                    ),
                );
                break;
            case "defaultRefused":
                box.append(
                    h("h2", { text: "Genie Code didn't set its workspace" }),
                    h("p", {
                        text: `Genie Code couldn't use ${setup.profile} for workspace work (jobs, bundle deploys and MCP servers).`,
                    }),
                    h("p", { class: "error", text: setup.message }),
                    retry("Retry"),
                );
                break;
            case "stopped":
                box.append(
                    h("h2", { text: "Genie Code stopped" }),
                    h("p", { class: "error", text: setup.message }),
                    setup.detail ? h("pre", { text: setup.detail }) : null,
                    retry("Restart"),
                );
                announce("Genie Code stopped.");
                break;
            default:
                break;
        }
        box.hidden = setup.kind === "ready";
    }

    /**
     * The actions for a profile Genie refused, by the sign-in it came from: Unity Gateway's switch, and its sign-out
     * when the workspace connection has another profile; or the workspace connection's switch.
     */
    /** The buttons for a refused profile, from `refusalActionList` (profileBanner.js). */
    function refusalActions(refusal) {
        return refusalActionList(refusal).map((action) =>
            h(
                "button",
                {
                    type: "button",
                    class: action.secondary ? "secondary" : undefined,
                    onclick: () => post({ type: action.message }),
                },
                action.label,
            ),
        );
    }

    // Header ----------------------------------------------------------------

    function renderHeader(view) {
        const profile = $("profile-item");
        profile.hidden = !view.profile;
        $("profile").textContent = view.profile ?? "";
        profile.title = [
            view.host ? `Host: ${view.host}` : "",
            view.defaultProfile
                ? `Default workspace: ${view.defaultProfile}${view.defaultHost ? ` (${view.defaultHost})` : ""}`
                : "",
        ]
            .filter((line) => line !== "")
            .join("\n");
        $("model-item").hidden = !view.model;
        $("model").textContent = view.model ?? "";
        $("status-row").hidden = !view.profile && !view.model;
        $("toolbar").hidden = !isEditor;

        // The permission picker: its label is the mode in effect, and its list is the modes Genie gives.
        const current = view.modes.find((m) => m.id === view.mode);
        $("mode-label").textContent = current ? current.label : "Genie's default";
        $("mode-button").disabled = view.busy;
        $("mode-button").title = current
            ? current.description
            : "Genie's own default for this conversation.";
        if (view.busy) {
            closeMenu(false);
        }

        const mismatch = view.mismatch;
        $("mismatch").hidden = mismatch === undefined;
        if (mismatch !== undefined) {
            const both = mismatch.access !== undefined && mismatch.default !== undefined;
            $("mismatch-text").textContent = profileBannerText(mismatch);
            $("mismatch-terminal").textContent =
                `Changing ${both ? "them" : "it"} also changes Genie's settings for its terminal app.`;
            // A profile Genie refused has no button: its message and the actions for its sign-in are shown instead.
            $("use-profiles").hidden = mismatch.action === undefined;
            $("use-profiles").textContent = mismatch.action ?? "";
            $("use-profiles").disabled = view.busy;
            const refusal = mismatch.refused;
            $("mismatch-refusal").hidden = refusal === undefined;
            $("mismatch-refusal").textContent = refusal === undefined ? "" : refusal.message;
            $("mismatch-actions").hidden = refusal === undefined;
            $("mismatch-actions").replaceChildren(
                ...(refusal === undefined ? [] : refusalActions(refusal)),
            );
        }

        // A newer Genie than the panel was tested with: one quiet line, and setup goes on as usual.
        const newer = view.newerGenie;
        $("newer-genie").hidden = newer === undefined;
        $("newer-genie").textContent =
            newer === undefined
                ? ""
                : `Tested with Genie Code ${newer.tested}; this is ${newer.version}. If something doesn't work, update the Databricks extension.`;
    }

    // Conversation ----------------------------------------------------------

    /**
     * Shows the conversation. Only what changed is built again: an item whose JSON is the same keeps its node, so
     * focus and scroll stay where the user left them. The timeline follows the end only while it is there already.
     */
    function renderTimeline(items) {
        closeMenuIfGone();
        const timeline = $("timeline");
        const follow = timeline.children.length === 0 || isAtBottom(timeline);
        const scrollTop = timeline.scrollTop;
        const wanted = new Set(items.map((item) => item.id));
        for (const [id, node] of state.nodes) {
            if (!wanted.has(id)) {
                node.remove();
                state.nodes.delete(id);
                state.keys.delete(id);
            }
        }
        state.waiting.clear();
        state.files.clear();
        for (const item of items) {
            noteItem(item);
        }
        items.forEach((item, index) => {
            const key = JSON.stringify(item);
            let node = state.nodes.get(item.id);
            if (node === undefined || state.keys.get(item.id) !== key) {
                const built = build(item);
                if (node !== undefined) {
                    node.replaceWith(built);
                }
                node = built;
                state.nodes.set(item.id, node);
                state.keys.set(item.id, key);
            }
            // A node already in its place is not moved: a moved node loses its focus.
            const at = timeline.children[index];
            if (at !== node) {
                timeline.insertBefore(node, at ?? null);
            }
        });
        timeline.scrollTop = follow ? timeline.scrollHeight : scrollTop;
    }

    /** One item changed: its node is built again in place, and the focus moves to it when it was in the old one. */
    function renderItem(item) {
        closeMenuIfGone();
        noteItem(item);
        const node = state.nodes.get(item.id);
        if (node === undefined) {
            addNode(item);
            return;
        }
        const key = JSON.stringify(item);
        if (state.keys.get(item.id) === key) {
            return;
        }
        const focused = node.contains(document.activeElement);
        const timeline = $("timeline");
        const follow = isAtBottom(timeline);
        const built = build(item);
        node.replaceWith(built);
        if (follow) {
            timeline.scrollTop = timeline.scrollHeight;
        }
        state.nodes.set(item.id, built);
        state.keys.set(item.id, key);
        if (focused) {
            // The control the user pressed is gone: the card keeps the focus, so keyboard use goes on from there.
            // An answered approval is a details line: its summary, which takes the focus itself, keeps it.
            if (built.tagName === "DETAILS") {
                built.querySelector(":scope > summary")?.focus({ preventScroll: true });
            } else {
                built.tabIndex = -1;
                built.focus({ preventScroll: true });
            }
        }
    }

    function addNode(item) {
        const timeline = $("timeline");
        const node = build(item);
        const atBottom = isAtBottom(timeline);
        timeline.append(node);
        state.nodes.set(item.id, node);
        state.keys.set(item.id, JSON.stringify(item));
        if (atBottom) {
            timeline.scrollTop = timeline.scrollHeight;
        }
    }

    function scrollToEnd() {
        const timeline = $("timeline");
        timeline.scrollTop = timeline.scrollHeight;
    }

    function isAtBottom(timeline) {
        return timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 40;
    }

    /** What an item adds to the state the page keeps about the conversation: the waiting approvals, the files. */
    function noteItem(item) {
        if (item.kind === "approval") {
            if (item.state === "waiting") {
                state.waiting.add(item.id);
                if (!state.approvalSince.has(item.id)) {
                    state.approvalSince.set(item.id, Date.now());
                }
            } else {
                state.waiting.delete(item.id);
            }
        } else if (item.kind === "edit" || item.kind === "changes") {
            for (const file of item.files) {
                state.files.add(file.name);
            }
        }
    }

    function build(item) {
        switch (item.kind) {
            case "user":
                return h(
                    "div",
                    { "class": "msg user", "data-id": item.id },
                    item.text,
                    item.context
                        ? h("span", { class: "context", text: `Context: ${item.context}` })
                        : null,
                );
            case "agent":
                return h(
                    "div",
                    { "class": "msg agent", "data-id": item.id, "aria-busy": item.streaming },
                    markdown(item.text),
                );
            case "steps":
                return steps(item);
            case "edit":
                return edit(item);
            case "approval":
                return approval(item);
            case "review":
                return h("p", { "class": "status", "data-id": item.id }, reviewerNote(item));
            case "changes":
                return changes(item);
            case "note":
                return h("p", {
                    "class": item.tone === "error" ? "note error" : "note",
                    "role": "status",
                    "data-id": item.id,
                    "text": item.text,
                });
            default:
                return h(
                    "p",
                    { "class": "status", "data-id": item.id },
                    item.label,
                    item.status ? ` (${item.status})` : "",
                );
        }
    }

    function steps(item) {
        const running = item.commands.some((c) => c.status === "running");
        const count = item.commands.length;
        const label = running
            ? `Running ${plural(count, "command")}…`
            : `Ran ${plural(count, "command")}`;
        const node = remember(
            h(
                "details",
                { "class": "steps", "data-id": item.id },
                h("summary", {}, chevron(), h("span", { text: label })),
            ),
            item.id,
            false,
        );
        for (const command of item.commands) {
            const status =
                command.status === "failed"
                    ? "failed"
                    : command.status === "running"
                      ? "running"
                      : "done";
            const exit = command.exitCode === undefined ? "" : ` (exit ${command.exitCode})`;
            node.append(
                h(
                    "details",
                    { class: "step" },
                    h(
                        "summary",
                        {},
                        chevron(),
                        h("code", { class: "command", text: command.command }),
                        h("span", { class: "status", text: ` ${status}${exit}` }),
                    ),
                    command.output ? h("pre", { text: command.output }) : null,
                ),
            );
        }
        return node;
    }

    function edit(item) {
        const heading =
            item.status === "inProgress" || item.status === "in_progress"
                ? "Editing…"
                : `Edited ${plural(item.files.length, "file")}`;
        const card = h(
            "div",
            { "class": "card changes", "data-id": item.id },
            h("div", { class: "changes-header" }, h("span", { text: heading })),
        );
        for (const file of item.files) {
            const id = `${item.id}:${file.path}`;
            card.append(
                remember(
                    h(
                        "details",
                        {},
                        h(
                            "summary",
                            {},
                            chevron(),
                            h("code", { class: "command", title: file.path, text: file.name }),
                            h("span", { class: "added", text: ` +${file.added}` }),
                            h("span", { class: "removed", text: ` −${file.removed}` }),
                        ),
                        diff(file.diff),
                    ),
                    id,
                    true,
                ),
            );
        }
        return card;
    }

    /**
     * A command approval is answered once, as Genie asks: "for this session" is offered only where Genie allows it.
     * Waiting, it is a card with its buttons; once answered, it is one quiet line, as Copilot's confirmed tool calls.
     */
    function approval(item) {
        if (item.state !== "waiting") {
            return answeredApproval(item);
        }
        const title = approvalTitle(item);
        const card = h("div", {
            "class": "card approval",
            "role": "group",
            "aria-label": title,
            "data-id": item.id,
        });
        card.append(h("span", { class: "title", text: title }), ...approvalTargets(item));
        if (item.reason) {
            card.append(h("p", { class: "note", text: item.reason }));
        }
        const decide = (decision) => () =>
            post({ type: "decide", approvalId: approvalValue(item.approvalId), decision });
        const actions = h("div", { class: "actions" });
        const approve = h(
            "button",
            { type: "button", class: "primary", onclick: decide("accept") },
            "Approve",
        );
        if (item.allowSession) {
            // The chevron offers the session's allowance, as Copilot's split button does.
            const label =
                item.request === "file"
                    ? "Allow edits for this session"
                    : "Always allow this session";
            const more = h(
                "button",
                {
                    "type": "button",
                    "class": "primary",
                    "title": "More approval options",
                    "aria-label": `More approval options: ${label}`,
                    "aria-haspopup": "listbox",
                    "aria-expanded": "false",
                    "onclick": () =>
                        toggleMenu(
                            more,
                            "Approval options",
                            [{ title: label, icon: "shield" }],
                            decide("acceptForSession"),
                        ),
                },
                h("span", { "class": "codicon codicon-chevron-down", "aria-hidden": "true" }),
            );
            actions.append(h("div", { class: "split" }, approve, more));
        } else {
            actions.append(approve);
        }
        actions.append(
            h(
                "button",
                { type: "button", class: "secondary", onclick: decide("decline") },
                "Decline",
            ),
        );
        card.append(actions);
        if (item.request === "file") {
            const links = h("div", { class: "approval-links" });
            item.summary.forEach((file, index) => {
                links.append(
                    h("button", {
                        "type": "button",
                        "class": "ghost",
                        "aria-label": `Review in editor: ${file.name}`,
                        "onclick": () =>
                            post({ type: "reviewProposed", itemId: item.targetId, index }),
                        "text":
                            item.summary.length > 1
                                ? `Review in editor: ${file.name}`
                                : "Review in editor",
                    }),
                );
            });
            card.append(links);
        }
        return card;
    }

    function approvalTitle(item) {
        if (item.networkHost) {
            return `Genie wants network access to ${item.networkHost}`;
        }
        if (item.request === "file") {
            return `Genie wants to edit ${plural(item.summary.length || 1, "file")}`;
        }
        if (item.commandKind === "writeStdin") {
            return "Genie wants to send input to a running command";
        }
        return "Genie wants to run a command";
    }

    /** What an approval is for, as code blocks: the files it edits, or its command. */
    function approvalTargets(item) {
        if (item.request === "file") {
            return item.summary.map((file) =>
                h("code", { class: "code-block", title: file.path, text: file.name }),
            );
        }
        return item.command ? [h("code", { class: "code-block", text: item.command })] : [];
    }

    /** What an approval was for, in the words of its answered line: the files, the command, or the host. */
    function approvalSubject(item) {
        if (item.networkHost) {
            return `access ${item.networkHost}`;
        }
        if (item.request === "file") {
            const names = item.summary.map((file) => file.name).join(", ");
            return `edit ${names || "a file"}`;
        }
        if (item.commandKind === "writeStdin") {
            return "send input to a running command";
        }
        return item.command
            ? ["run ", h("code", { class: "command", text: item.command })]
            : "run a command";
    }

    /**
     * An answered approval is one line: "Approved: edit calc.py", "Declined: run `rm -rf build`". Its details, what it
     * was for and Genie's reason, open from the line or its chevron.
     */
    function answeredApproval(item) {
        return remember(
            h(
                "details",
                { "class": "approval-done", "data-id": item.id },
                h(
                    "summary",
                    {},
                    chevron(),
                    h(
                        "span",
                        { class: "approval-line" },
                        `${APPROVAL_TEXT[item.state] || item.state}: `,
                        approvalSubject(item),
                    ),
                ),
                h(
                    "div",
                    { class: "approval-details" },
                    approvalTargets(item),
                    item.reason ? h("p", { class: "note", text: item.reason }) : null,
                ),
            ),
            item.id,
            false,
        );
    }

    /** What an undo that didn't happen says, per file. */
    const UNDO_TEXT = {
        undone: "Undone",
        changed: "Changed since Genie's edit; left as it is",
        unsaved: "Unsaved edits in the editor: save or discard them, then undo",
        unsupported: "Binary change: can't be undone here",
    };

    /** A changes card, as Copilot's editing session: its header with Undo all, then a row per file. */
    function changes(item) {
        // "unsaved" keeps its Undo: the note says to save or discard the editor's edits, then undo again.
        const canUndo = (f) => f.undo === "available" || f.undo === "unsaved";
        const available = item.files.some(canUndo);
        const card = h("div", { "class": "card changes", "data-id": item.id });
        card.append(
            h(
                "div",
                { class: "changes-header" },
                h("span", { text: `${plural(item.files.length, "file")} changed` }),
                h("span", { class: "spacer" }),
                available && item.files.length > 1
                    ? h(
                          "button",
                          {
                              "type": "button",
                              "class": "ghost",
                              "data-undo": "",
                              "disabled": state.busy,
                              "onclick": () => post({ type: "undo", turnId: item.turnId }),
                          },
                          "Undo all",
                      )
                    : null,
            ),
        );
        item.files.forEach((file, index) => {
            const label =
                file.change === "create"
                    ? "New file"
                    : file.change === "delete"
                      ? "Deleted file"
                      : "";
            const actions = h("span", { class: "file-actions" });
            const row = h(
                "div",
                { class: "file-row" },
                h("span", { "class": "codicon codicon-file", "aria-hidden": "true" }),
                h("button", {
                    type: "button",
                    class: "file-link file-name",
                    title: `Open ${file.name}`,
                    onclick: () => post({ type: "openFile", file: file.name }),
                    text: file.name,
                }),
                label ? h("span", { class: "status", text: label }) : null,
                file.change === "binary"
                    ? null
                    : h("span", { class: "added", text: `+${file.added}` }),
                file.change === "binary"
                    ? null
                    : h("span", { class: "removed", text: `−${file.removed}` }),
                actions,
            );
            if (file.undo === "unsaved") {
                row.append(h("span", { class: "status", text: UNDO_TEXT.unsaved }));
            }
            if (canUndo(file)) {
                if (file.change !== "binary") {
                    actions.append(
                        h(
                            "button",
                            {
                                "type": "button",
                                "class": "icon-action",
                                "title": "Review: the file before and after Genie's turn",
                                "aria-label": `Review ${file.name}`,
                                "onclick": () =>
                                    post({ type: "reviewTurn", turnId: item.turnId, index }),
                            },
                            h("span", { "class": "codicon codicon-diff", "aria-hidden": "true" }),
                        ),
                    );
                }
                actions.append(
                    h(
                        "button",
                        {
                            "type": "button",
                            "class": "icon-action",
                            "data-undo": "",
                            "disabled": state.busy,
                            "title": "Undo this file's change",
                            "aria-label": `Undo ${file.name}`,
                            "onclick": () => post({ type: "undo", turnId: item.turnId, index }),
                        },
                        h("span", { "class": "codicon codicon-discard", "aria-hidden": "true" }),
                    ),
                );
            } else {
                row.append(h("span", { class: "status", text: UNDO_TEXT[file.undo] || file.undo }));
            }
            card.append(row);
        });
        return card;
    }

    const APPROVAL_TEXT = {
        approved: "Approved",
        approvedForSession: "Approved for this session",
        declined: "Declined",
        cancelled: "Cancelled",
    };

    function reviewerNote(item) {
        const parts = [`Reviewer: ${item.status || "reviewed"}`];
        if (item.risk) {
            parts.push(`risk ${item.risk}`);
        }
        if (item.authorization) {
            parts.push(`authorization ${item.authorization}`);
        }
        return item.rationale ? `${parts.join(", ")}. ${item.rationale}` : `${parts.join(", ")}.`;
    }

    /** Approval IDs are numbers or strings from the server; the page keeps them as the server sent them. */
    function approvalValue(id) {
        const number = Number(id);
        return String(number) === id ? number : id;
    }

    function diff(text) {
        const block = h("div", { class: "diff" });
        for (const line of text.split("\n")) {
            if (line === "") {
                continue;
            }
            const kind = line.startsWith("@@")
                ? "hunk"
                : line.startsWith("+")
                  ? "add"
                  : line.startsWith("-")
                    ? "remove"
                    : "";
            block.append(h("span", { class: `line ${kind}`, text: line }));
        }
        return block;
    }

    // Markdown: the subset Genie's replies use. Everything is built as nodes, never as HTML.

    function markdown(text) {
        const out = [];
        const lines = text.split("\n");
        let i = 0;
        const bullet = /^\s*([-*]|\d+\.)\s+/;
        while (i < lines.length) {
            const line = lines[i];
            if (line.startsWith("```")) {
                const code = [];
                i++;
                while (i < lines.length && !lines[i].startsWith("```")) {
                    code.push(lines[i]);
                    i++;
                }
                i++;
                out.push(h("pre", {}, h("code", { text: code.join("\n") })));
                continue;
            }
            if (/^#{1,3}\s/.test(line)) {
                out.push(h("h4", {}, inline(line.replace(/^#{1,3}\s*/, ""))));
                i++;
                continue;
            }
            if (bullet.test(line)) {
                const ordered = /^\s*\d+\./.test(line);
                const items = [];
                while (i < lines.length && bullet.test(lines[i])) {
                    items.push(h("li", {}, inline(lines[i].replace(bullet, ""))));
                    i++;
                }
                out.push(h(ordered ? "ol" : "ul", {}, items));
                continue;
            }
            if (line.trim() === "") {
                i++;
                continue;
            }
            const paragraph = [];
            while (
                i < lines.length &&
                lines[i].trim() !== "" &&
                !/^```|^#{1,3}\s/.test(lines[i]) &&
                !bullet.test(lines[i])
            ) {
                paragraph.push(lines[i]);
                i++;
            }
            out.push(h("p", {}, inline(paragraph.join(" "))));
        }
        return out;
    }

    function inline(text) {
        const nodes = [];
        const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
        let last = 0;
        let match;
        while ((match = pattern.exec(text)) !== null) {
            if (match.index > last) {
                nodes.push(text.slice(last, match.index));
            }
            if (match[1] !== undefined) {
                nodes.push(codeOrFile(match[1]));
            } else if (match[2] !== undefined) {
                nodes.push(h("strong", { text: match[2] }));
            } else {
                nodes.push(h("a", { href: match[4], text: match[3] }));
            }
            last = pattern.lastIndex;
        }
        if (last < text.length) {
            nodes.push(text.slice(last));
        }
        return nodes;
    }

    /** Code that names a file is a link that opens it, at its line; `fileLinks.js` says which code that is. */
    function codeOrFile(code) {
        const target = fileLinkFor(code, state.files);
        if (target === undefined) {
            return h("code", { text: code });
        }
        return h("button", {
            type: "button",
            class: "file-link",
            title: `Open ${code}`,
            onclick: () => post({ type: "openFile", ...target }),
            text: code,
        });
    }

    // Menus: the permission picker, and an approval's chevron, are one popup list ------

    /**
     * Opens a popup list above `anchor` (below it, when there is no room above), or closes it when it is open there
     * already. Its options are `{title, description?, tooltip?, icon, selected?, disabled?}`: the description is the
     * one line under the title, the tooltip the option's full explanation. Picking one calls `pick`.
     */
    function toggleMenu(anchor, label, options, pick) {
        if (menu.anchor === anchor) {
            closeMenu(true);
            return;
        }
        closeMenu(false);
        const list = $("menu");
        menu.anchor = anchor;
        menu.options = options;
        menu.pick = pick;
        menu.index = Math.max(
            0,
            options.findIndex((option) => option.selected),
        );
        list.setAttribute("aria-label", label);
        list.replaceChildren(...options.map((option, index) => optionNode(option, index)));
        list.hidden = false;
        anchor.setAttribute("aria-expanded", "true");
        placeMenu();
        list.children[menu.index]?.focus({ preventScroll: true });
    }

    function closeMenu(restoreFocus) {
        const anchor = menu.anchor;
        if (anchor === undefined) {
            return;
        }
        menu.anchor = undefined;
        menu.options = [];
        menu.pick = undefined;
        $("menu").hidden = true;
        $("menu").replaceChildren();
        if (anchor.isConnected) {
            anchor.setAttribute("aria-expanded", "false");
            if (restoreFocus) {
                anchor.focus({ preventScroll: true });
            }
        }
    }

    function closeMenuIfGone() {
        if (menu.anchor !== undefined && !menu.anchor.isConnected) {
            closeMenu(false);
        }
    }

    function optionNode(option, index) {
        return h(
            "div",
            {
                "class": "menu-option",
                "role": "option",
                "tabindex": "-1",
                "aria-selected": option.selected ? "true" : "false",
                "aria-disabled": option.disabled ? "true" : undefined,
                "title": option.tooltip,
                "onclick": () => chooseOption(index),
            },
            h("span", { "class": `codicon codicon-${option.icon}`, "aria-hidden": "true" }),
            h(
                "span",
                { class: "menu-text" },
                h("span", { class: "title", text: option.title }),
                option.description ? h("span", { class: "desc", text: option.description }) : null,
            ),
            h("span", { "class": "codicon codicon-check check", "aria-hidden": "true" }),
        );
    }

    function chooseOption(index) {
        const option = menu.options[index];
        const pick = menu.pick;
        closeMenu(true);
        if (option !== undefined && !option.disabled && pick !== undefined) {
            pick(option);
        }
    }

    /** Above the anchor when there is room for the list there, else below it, and inside the side bar. */
    function placeMenu() {
        const list = $("menu");
        const at = menu.anchor.getBoundingClientRect();
        const left = Math.max(4, Math.min(at.left, window.innerWidth - list.offsetWidth - 4));
        list.style.left = `${left}px`;
        const above = at.top >= list.offsetHeight + 8;
        list.style.top = above ? "auto" : `${at.bottom + 4}px`;
        list.style.bottom = above ? `${window.innerHeight - at.top + 4}px` : "auto";
    }

    function modeOptions() {
        const view = state.view;
        const options = [];
        if (view.mode === undefined) {
            // Only a thread whose settings are outside Genie's four modes shows this, and it is not a choice.
            options.push({
                title: "Genie's default",
                icon: "circle-slash",
                selected: true,
                disabled: true,
            });
        }
        for (const mode of view.modes) {
            options.push({
                id: mode.id,
                title: mode.label,
                description: mode.summary,
                tooltip: mode.description,
                icon: MODE_ICONS[mode.id] ?? "shield",
                selected: mode.id === view.mode,
            });
        }
        return options;
    }

    // Context, busy state and the input -------------------------------------

    function setContext(context) {
        const changed = JSON.stringify(context) !== JSON.stringify(state.context);
        state.context = context;
        if (changed) {
            state.contextDismissed = false;
        }
        const shown = context !== null && !state.contextDismissed;
        $("context-row").hidden = !shown;
        if (shown) {
            const range = context.hasSelection ? `:${context.startLine}-${context.endLine}` : "";
            $("context-text").textContent = `${context.file}${range}`;
        }
    }

    /**
     * The status line: what the panel waits for, and for how long. Seconds count up while it waits. The
     * announcement says only the changes of state, so a screen reader doesn't hear the seconds.
     */
    function updateStatus() {
        const waiting = [...state.waiting];
        const working = state.busy;
        $("status").hidden = !working && waiting.length === 0;
        if (waiting.length > 0) {
            const since = state.approvalSince.get(waiting[0]) ?? Date.now();
            $("status-text").textContent =
                `Waiting for your approval · ${Math.floor((Date.now() - since) / 1000)}s`;
        } else if (working) {
            const since = state.busySince ?? Date.now();
            $("status-text").textContent = `Working · ${Math.floor((Date.now() - since) / 1000)}s`;
        }
        const phase = waiting.length > 0 ? "waiting" : working ? "working" : "idle";
        if (phase !== state.phase) {
            state.phase = phase;
            if (phase === "waiting") {
                announce("Genie Code is waiting for your approval.");
            } else if (phase === "working") {
                announce("Genie Code is working.");
            } else {
                announce("Genie Code is done.");
            }
        }
    }

    /** Says a change of state to a screen reader, through the live region that holds only these. */
    function announce(text) {
        $("announce").textContent = text;
    }

    function updateBusy(busy) {
        if (busy && state.busySince === undefined) {
            state.busySince = Date.now();
        }
        if (!busy) {
            state.busySince = undefined;
        }
        state.busy = busy;
        updateSend();
        for (const undo of document.querySelectorAll("[data-undo]")) {
            undo.disabled = busy;
        }
        updateStatus();
    }

    /** The send button sends while no reply runs, and is the Stop button, with its own label, while one does. */
    function updateSend() {
        const send = $("send");
        const icon = send.querySelector(".codicon");
        if (state.busy) {
            send.type = "button";
            send.disabled = false;
            send.classList.add("stop");
            // The filled stop of VS Code's chat Cancel (debug-stop is an outlined square).
            icon.className = "codicon codicon-stop-circle";
            send.title = "Stop";
            send.setAttribute("aria-label", "Stop");
        } else {
            send.type = "submit";
            send.disabled = $("input").value.trim() === "";
            send.classList.remove("stop");
            icon.className = "codicon codicon-arrow-up";
            send.title = "Send";
            send.setAttribute("aria-label", "Send");
        }
    }

    /** The box follows its text: it grows to eight lines, then scrolls. The count, the send button follow it. */
    function updateInput() {
        const input = $("input");
        const max = parseFloat(getComputedStyle(input).maxHeight) || Infinity;
        input.style.height = "auto";
        input.style.height = `${Math.min(input.scrollHeight, max)}px`;
        // A scrollbar only once the text is taller than the eight lines it may grow to.
        input.style.overflowY = input.scrollHeight > max ? "auto" : "hidden";
        updateCount();
        updateSend();
    }

    setInterval(updateStatus, 1000);

    /**
     * The conversation area is the timeline, or the empty state while the conversation has nothing in it. Neither is
     * shown until Genie is ready: the setup is shown then. The timeline is shown before its items are placed, since a
     * hidden timeline has no height to scroll to the end.
     */
    function showConversation(ready, empty) {
        $("empty").hidden = !(ready && empty);
        $("timeline").hidden = !ready || empty;
    }

    function renderView(view) {
        state.view = view;
        const ready = view.setup.kind === "ready";
        $("header").hidden = !ready;
        $("composer").hidden = !ready;
        showConversation(ready, view.empty);
        renderSetup(view.setup);
        if (ready) {
            $("input").maxLength = view.messageLimit;
            renderHeader(view);
            renderTimeline(view.items);
            updateBusy(view.busy);
            updateInput();
        }
        setContext(view.context);
    }

    /** The count of characters, shown once the message is near its limit. */
    function updateCount() {
        const limit = state.view?.messageLimit ?? 0;
        const length = $("input").value.length;
        const near = limit > 0 && length >= limit * 0.8;
        $("count").hidden = !near;
        $("count").textContent = `${length} / ${limit}`;
    }

    window.addEventListener("message", (event) => {
        const message = event.data;
        if (message === null || typeof message !== "object") {
            return;
        }
        switch (message.type) {
            case "view":
                renderView(message.view);
                break;
            case "item":
                if (state.view !== undefined && state.view.setup.kind === "ready") {
                    // An item is in the conversation now, so the empty state goes.
                    showConversation(true, false);
                    renderItem(message.item);
                }
                break;
            case "context":
                setContext(message.context);
                break;
            case "sendResult": {
                // The text stays in the box until the extension takes the message, and is cleared only if it is unchanged.
                const sent = state.sending.shift();
                if (message.accepted && sent !== undefined && $("input").value.trim() === sent) {
                    $("input").value = "";
                    updateInput();
                }
                break;
            }
            default:
                break;
        }
    });

    $("composer").addEventListener("submit", (event) => {
        event.preventDefault();
        const text = $("input").value.trim();
        if (text === "" || state.busy) {
            return;
        }
        const withContext = state.context !== null && !state.contextDismissed;
        state.sending.push(text);
        // Sending is reading on from the end: the timeline goes there, whatever was scrolled to before.
        state.atEnd = true;
        scrollToEnd();
        post({ type: "send", text, withContext });
    });
    $("input").addEventListener("input", updateInput);
    $("input").addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            $("composer").requestSubmit();
        }
    });
    $("send").addEventListener("click", () => {
        if (state.busy) {
            post({ type: "stop" });
        }
    });
    $("context-remove").addEventListener("click", () => {
        state.contextDismissed = true;
        setContext(state.context);
    });
    $("mode-button").addEventListener("click", () =>
        toggleMenu($("mode-button"), "Permissions", modeOptions(), (option) =>
            post({ type: "setMode", mode: option.id }),
        ),
    );
    $("menu").addEventListener("keydown", (event) => {
        const last = menu.options.length - 1;
        const focusAt = (index) => {
            menu.index = index;
            $("menu").children[index]?.focus();
        };
        switch (event.key) {
            case "ArrowDown":
                focusAt(menu.index >= last ? 0 : menu.index + 1);
                break;
            case "ArrowUp":
                focusAt(menu.index <= 0 ? last : menu.index - 1);
                break;
            case "Home":
                focusAt(0);
                break;
            case "End":
                focusAt(last);
                break;
            case "Enter":
            case " ":
                chooseOption(menu.index);
                break;
            case "Escape":
                closeMenu(true);
                break;
            case "Tab":
                closeMenu(false);
                return;
            default:
                return;
        }
        event.preventDefault();
    });
    // A click anywhere else closes the list; the button that opened it toggles it itself.
    document.addEventListener("pointerdown", (event) => {
        if (
            menu.anchor !== undefined &&
            !$("menu").contains(event.target) &&
            !menu.anchor.contains(event.target)
        ) {
            closeMenu(false);
        }
    });
    window.addEventListener("resize", () => closeMenu(false));
    // The user's own scrolling says whether to keep to the end. When the area changes size (the progress line shows
    // or goes, the input grows) while the end is in view, the timeline stays there.
    $("timeline").addEventListener("scroll", () => {
        state.atEnd = isAtBottom($("timeline"));
    });
    new ResizeObserver(() => {
        if (state.atEnd) {
            scrollToEnd();
        }
    }).observe($("timeline"));
    $("use-profiles").addEventListener("click", () => post({ type: "useWindowProfiles" }));
    $("new").addEventListener("click", () => post({ type: "newConversation" }));
    $("history").addEventListener("click", () => post({ type: "history" }));

    post({ type: "ready" });
})();

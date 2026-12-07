import { ContextMenu, type TreeItem } from "wdio-vscode-service";
import { elements } from "./view.ts";

/**
 * The context menu that is on screen, or undefined. VS Code also keeps hidden
 * menus in the workbench, and since 1.144 one of them (the chat's response
 * selection menu) comes before the real ones in the DOM. A lookup for the
 * first `.monaco-menu-container` then finds that one, which never shows, so
 * the menu lookups here take the first one that is displayed.
 */
async function shownContextMenu(): Promise<WebdriverIO.Element | undefined> {
    for (const element of await elements(".monaco-menu-container")) {
        if (await element.isDisplayed()) {
            return element;
        }
    }
    return undefined;
}

/** Closes the menu on screen, if any: an open menu covers the page and intercepts clicks. */
export async function closeShownContextMenu(): Promise<void> {
    if ((await shownContextMenu()) === undefined) {
        return;
    }
    await browser.keys(["Escape"]);
    await browser.waitUntil(async () => (await shownContextMenu()) === undefined, {
        timeout: 5_000,
        timeoutMsg: "The context menu didn't close",
    });
}

/** Waits for a context menu to show, and returns it, or undefined after `timeout` ms. */
export async function waitForShownContextMenu(
    timeout = 5_000,
): Promise<WebdriverIO.Element | undefined> {
    let menu: WebdriverIO.Element | undefined;
    await browser
        .waitUntil(
            async () => {
                menu = await shownContextMenu();
                return menu !== undefined;
            },
            { timeout, interval: 200 },
        )
        .catch(() => false);
    return menu;
}

/** The text of the tree's focused row, or undefined when no row of `target`'s tree has focus. */
async function focusedRowText(target: TreeItem): Promise<string | undefined> {
    const focused = target.elem.parentElement().$(".monaco-list-row.focused");
    return (await focused.isExisting()) ? await focused.getText() : undefined;
}

/**
 * Where to right-click `row`, in viewport pixels: a point of the part of the row its list
 * doesn't clip, which is on the row itself and not on something drawn over it. When no such
 * point shows, `scrollBy` is how far to scroll the list, from the list's middle (`x`, `y`), to
 * bring the row to that middle.
 */
async function placeToClick(
    row: WebdriverIO.Element,
): Promise<{ x: number; y: number; scrollBy?: number }> {
    return browser.execute((el: HTMLElement) => {
        const rect = el.getBoundingClientRect();
        const list = (el.closest(".monaco-list") ?? el.parentElement ?? el).getBoundingClientRect();
        const top = Math.max(rect.top, list.top);
        const bottom = Math.min(rect.bottom, list.bottom);
        const x = Math.round(rect.left + rect.width / 2);
        const y = Math.round((top + bottom) / 2);
        const hit = bottom - top >= rect.height / 2 ? document.elementFromPoint(x, y) : null;
        if (hit !== null && el.contains(hit)) {
            return { x, y };
        }
        return {
            x: Math.round((list.left + list.right) / 2),
            y: Math.round((list.top + list.bottom) / 2),
            scrollBy: Math.round((rect.top + rect.bottom) / 2 - (list.top + list.bottom) / 2),
        };
    }, row);
}

/**
 * Right-clicks a point of `row` that shows. WebDriver aims at the middle of the row's box
 * in the window, which the list may clip: `findUCItem` pages through the tree and can
 * return a row at its edge, half hidden. That click comes down on whatever is at that
 * point, or, outside the window, after a native scroll Monaco's list doesn't follow.
 */
async function rightClick(row: WebdriverIO.Element): Promise<void> {
    let place = await placeToClick(row);
    if (place.scrollBy !== undefined) {
        await browser
            .action("wheel")
            .scroll({ x: place.x, y: place.y, deltaY: place.scrollBy })
            .perform();
        await browser.pause(300);
        place = await placeToClick(row);
    }
    if (place.scrollBy !== undefined) {
        await row.click({ button: 2 });
        return;
    }
    await browser
        .action("pointer", { parameters: { pointerType: "mouse" } })
        .move({ origin: "viewport", x: place.x, y: place.y })
        .down({ button: 2 })
        .up({ button: 2 })
        .perform();
}

/**
 * Right-clicks `target` and returns its context menu, once it shows and loads its items.
 *
 * The right-click can come down on another row: on Linux CI it has opened the
 * menu of the Jobs group, the row above a job, so "Copy" copied "Jobs", and the
 * menu of the last catalog for `system`. The menu's actions then take that row.
 * VS Code focuses the row it opens a menu for, so a menu on any other row is
 * closed and the right-click tried again.
 */
export async function openContextMenu(target: TreeItem, attempts = 3): Promise<ContextMenu> {
    let expected = "";
    let focused: string | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        await closeShownContextMenu();
        expected = await target.elem.getText();
        await rightClick(await target.elem.getElement());
        const menu = await waitForShownContextMenu();
        if (menu === undefined) {
            throw new Error("Right-clicking the item opened no context menu");
        }
        focused = await focusedRowText(target);
        // With no focused row to compare, the menu is taken as the item's.
        if (focused === undefined || focused === expected) {
            // The service scopes a menu to its base element; here, the one that shows.
            const { locatorMap } = await browser.getWorkbench();
            return new ContextMenu(locatorMap, browser.$(menu)).wait();
        }
    }
    await closeShownContextMenu();
    throw new Error(`Right-clicking "${expected}" opened the menu of "${focused}" each time`);
}

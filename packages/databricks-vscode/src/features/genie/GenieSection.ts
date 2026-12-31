import { ThemeIcon, TreeItemCollapsibleState } from "vscode";
import {
    MODELS_SECTION_ORDER,
    type ConfigurationItem,
    type ConfigurationSection,
} from "../../platform/ui/sections";

/** The view the row reveals: the panel's side bar view, which the editor shows in the Explorer. */
const GENIE_VIEW_REVEAL = "genieChatView.focus";

const ROW_ID = "GENIE.row";

/**
 * The Genie Code row in Models & AI tools, where the editor's secondary side
 * bar can't hold the panel: a click reveals the view, which such an editor
 * shows in the Explorer, and its inline action opens the panel in an editor
 * tab. Added only where the editor lacks the side bar, and only where the
 * panel runs (`register`).
 */
export class GenieSection implements ConfigurationSection {
    readonly id = "genie";
    readonly view = "modelsAndAiTools";
    readonly order = MODELS_SECTION_ORDER.genie;

    getChildren(parent?: ConfigurationItem): ConfigurationItem[] {
        if (parent !== undefined) {
            return [];
        }
        return [
            {
                label: "Genie Code",
                id: ROW_ID,
                description: "In the Explorer",
                tooltip:
                    "Genie Code's view is in the Explorer in this editor, which has no secondary side bar for it. Click to show it, or use the button to open it in an editor tab.",
                contextValue: "databricks.genie.row",
                iconPath: new ThemeIcon("sparkle"),
                collapsibleState: TreeItemCollapsibleState.None,
                command: { title: "Show Genie Code", command: GENIE_VIEW_REVEAL },
            },
        ];
    }
}

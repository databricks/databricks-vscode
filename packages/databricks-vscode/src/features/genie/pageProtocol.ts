// The messages between the Genie page and the extension. What the page sends
// is validated here (`WebviewHost` drops what doesn't parse); what the page
// gets is the state below, which `resources/webview-ui/genie.js` renders.
import { z } from "zod";
import type { GenieMode } from "../../kernel/genie/modes";
import type { Item } from "./conversation";

const approvalId = z.union([z.number().int(), z.string().max(200)]);
const index = z.number().int().min(0).max(10_000);
/** The longest message the page sends, in characters: its text box stops there, and a longer one is refused. */
export const MAX_MESSAGE_LENGTH = 20_000;

export const PageMessage = z.discriminatedUnion("type", [
    z.object({ type: z.literal("ready") }),
    z.object({
        type: z.literal("send"),
        text: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
        withContext: z.boolean(),
    }),
    z.object({ type: z.literal("stop") }),
    z.object({ type: z.literal("newConversation") }),
    z.object({ type: z.literal("history") }),
    z.object({
        type: z.literal("setMode"),
        mode: z.enum(["readOnly", "default", "approveForMe", "fullAccess"]),
    }),
    z.object({ type: z.literal("setUp") }),
    z.object({ type: z.literal("useWindowProfiles") }),
    z.object({ type: z.literal("signIn") }),
    z.object({ type: z.literal("unityGatewaySignIn") }),
    z.object({ type: z.literal("unityGatewaySignOut") }),
    z.object({ type: z.literal("retry") }),
    z.object({ type: z.literal("copy"), text: z.string().max(4_000) }),
    z.object({
        type: z.literal("decide"),
        approvalId,
        decision: z.enum(["accept", "acceptForSession", "decline"]),
    }),
    z.object({ type: z.literal("reviewProposed"), itemId: z.string().max(200), index }),
    z.object({ type: z.literal("reviewTurn"), turnId: z.string().max(200), index }),
    z.object({ type: z.literal("undo"), turnId: z.string().max(200), index: index.optional() }),
    z.object({
        type: z.literal("openFile"),
        file: z.string().max(4_096),
        line: z.number().int().min(1).optional(),
    }),
]);
export type PageMessage = z.infer<typeof PageMessage>;

/** Where the editor's selection is, offered as context in a removable chip. */
export interface EditorContext {
    readonly file: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly hasSelection: boolean;
}

interface ModeOption {
    readonly id: GenieMode;
    readonly label: string;
    /** The one line the picker shows. */
    readonly summary: string;
    /** The full explanation, the option's tooltip. */
    readonly description: string;
}

/** Where a profile came from: Unity Gateway's sign-in, or the workspace connection. */
export type ProfileSource = "unityGateway" | "workspace";

/** What the setup step shows instead of the conversation. */
export type SetupView =
    | { readonly kind: "checking" }
    | {
          readonly kind: "notInstalled";
          readonly command: string;
          readonly powershell: string;
          readonly windows: boolean;
          readonly docsUrl: string;
      }
    | { readonly kind: "tooOld"; readonly version: string; readonly minimum: string }
    | { readonly kind: "unreadable"; readonly path: string; readonly output: string }
    | { readonly kind: "needsSignIn" }
    | {
          readonly kind: "confirmSetUp";
          /** The access profile to set, when Genie has none. */
          readonly access?: string;
          /** The default workspace to set, when Genie has none. */
          readonly default?: string;
          /** What setting them does, in words. */
          readonly summary: string;
          /** Genie's config file, which the change is written to. */
          readonly configFile: string;
      }
    /**
     * Genie doesn't accept the access profile. `message` is Genie's own words; `source` is the sign-in the profile
     * came from. `signOut` is set when signing out of Unity Gateway would leave the workspace connection's profile.
     * `accepted` is set when Genie confirmed the profile but its settings don't show it: the page says it wasn't saved.
     */
    | {
          readonly kind: "signInRefused";
          readonly profile: string;
          readonly source: ProfileSource;
          readonly message: string;
          readonly signOut?: boolean;
          readonly accepted?: true;
      }
    | { readonly kind: "defaultRefused"; readonly profile: string; readonly message: string }
    | { readonly kind: "stopped"; readonly message: string; readonly detail?: string }
    | { readonly kind: "ready" };

/**
 * A profile of Genie's that differs from the window's, or that Genie lacks (`current` is then absent), with the
 * window's name for it.
 */
export interface ProfileDiff {
    readonly current?: string;
    readonly expected: string;
}

/**
 * A profile the banner offered that Genie refused: `message` is Genie's own words, and `source` is the sign-in the
 * profile came from, which decides the actions. `signOut` is set when signing out of Unity Gateway would leave the
 * workspace connection's profile.
 */
export interface ProfileRefusal {
    readonly profile: string;
    readonly source: ProfileSource;
    readonly message: string;
    readonly signOut?: boolean;
}

/**
 * Genie's profiles that differ from the window's, or are missing. `action` is the banner's button, which sets them,
 * and is absent when the profiles it would set were all refused: `refused` shows Genie's message and the actions in
 * their place.
 */
export interface ProfileMismatch {
    readonly access?: ProfileDiff;
    readonly default?: ProfileDiff;
    readonly action?: string;
    readonly refused?: ProfileRefusal;
}

export interface PageView {
    readonly setup: SetupView;
    /** Genie's access profile, and its host. */
    readonly profile?: string;
    readonly host?: string;
    /** Genie's default workspace, and its host. */
    readonly defaultProfile?: string;
    readonly defaultHost?: string;
    readonly model?: string;
    /** The mode of the thread, or the one the next thread starts with; undefined is Genie's own default. */
    readonly mode?: GenieMode;
    readonly modes: readonly ModeOption[];
    /** The longest message the page may send (`MAX_MESSAGE_LENGTH`). */
    readonly messageLimit: number;
    readonly mismatch?: ProfileMismatch;
    /** Genie is newer than the one the panel was tested with: a quiet note under the header, `major.minor` of each. */
    readonly newerGenie?: { readonly tested: string; readonly version: string };
    readonly busy: boolean;
    readonly context: EditorContext | null;
    readonly items: readonly Item[];
    /**
     * The conversation has nothing in it yet, and Genie is ready and no history is loading: the page shows its empty
     * state in place of the conversation.
     */
    readonly empty: boolean;
}

/** What the extension sends the page. */
export type PageOut =
    | { readonly type: "view"; readonly view: PageView }
    | { readonly type: "item"; readonly item: Item }
    | { readonly type: "context"; readonly context: EditorContext | null }
    /** The answer to a `send`: when false, the message wasn't sent, and the page keeps its text. */
    | { readonly type: "sendResult"; readonly accepted: boolean };

import { stateKey } from "../../platform/state";
import { GENIE_MODES, type GenieMode } from "../../kernel/genie/modes";

/** The permission mode the user last chose in this workspace; undefined is Genie's own default. */
export const GENIE_MODE = stateKey<GenieMode | undefined>(
    "genie.permissionMode",
    "workspace",
    undefined,
);

/**
 * The stored mode, when it is one of the four. Anything else (a value from another version, or a damaged
 * file) is Genie's default, rather than a mode Genie can't be sent.
 */
export function savedMode(stored: unknown): GenieMode | undefined {
    return GENIE_MODES.find((mode) => mode.id === stored)?.id;
}

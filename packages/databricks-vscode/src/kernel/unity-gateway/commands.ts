import { internalCommand } from "../../platform/commands";

/**
 * Unity Gateway's sign-in and sign-out as typed internal commands, for a feature that acts on them (the Genie Code
 * panel, when a profile Genie refuses came from Unity Gateway). The unity-gateway feature registers them.
 */

/** Unity Gateway's sign-in: the wizard for the profile it signs in with. */
export const UNITY_GATEWAY_SIGN_IN = internalCommand<undefined, void>(
    "databricks.unityGateway.signIn",
);

/** Signs Unity Gateway out, as its Connection row does. */
export const UNITY_GATEWAY_SIGN_OUT = internalCommand<undefined, void>(
    "databricks.unityGateway.signOut",
);

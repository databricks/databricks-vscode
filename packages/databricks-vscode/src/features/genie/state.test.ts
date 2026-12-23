import { describe, expect, it } from "vitest";
import { savedMode } from "./state";

describe("savedMode", () => {
    it("keeps a stored mode that is one of the four", () => {
        expect(savedMode("fullAccess")).toBe("fullAccess");
        expect(savedMode("readOnly")).toBe("readOnly");
    });

    it("reads anything else as Genie's default, so a send never starts with a mode Genie lacks", () => {
        expect(savedMode("bogus")).toBeUndefined();
        expect(savedMode(42)).toBeUndefined();
        expect(savedMode({ id: "default" })).toBeUndefined();
        expect(savedMode(undefined)).toBeUndefined();
    });
});

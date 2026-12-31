import { describe, expect, it } from "vitest";
import {
    compareVersions,
    detectGenie,
    isNewerThanTested,
    parseVersion,
    type GenieLocations,
    type VersionProbe,
} from "./install";

/** Locations with `probe` answering from a table; anything not in it is missing. */
function locations(
    answers: Record<string, VersionProbe>,
    overrides: Partial<GenieLocations> = {},
): GenieLocations {
    return {
        probe: async (binary) => answers[binary] ?? { kind: "missing" },
        exists: (path) => path in answers,
        home: "/home/me",
        executable: "genie",
        join: (dir, name) => `${dir}/${name}`,
        ...overrides,
    };
}

describe("detectGenie", () => {
    it("finds genie on the PATH and reads its version", async () => {
        const found = await detectGenie(
            locations({ genie: { kind: "ok", output: "genie 0.6.0\n" } }),
        );
        expect(found).toEqual({ status: "ready", path: "genie", version: "0.6.0" });
    });

    it("says it is too old below the minimum", async () => {
        const found = await detectGenie(
            locations({ genie: { kind: "ok", output: "genie 0.5.9" } }),
        );
        expect(found).toEqual({ status: "tooOld", path: "genie", version: "0.5.9" });
    });

    it("looks in GENIE_INSTALL_DIR when the PATH has none", async () => {
        const found = await detectGenie(
            locations(
                { "/opt/genie/genie": { kind: "ok", output: "genie 0.7.1" } },
                { installDir: "/opt/genie" },
            ),
        );
        expect(found).toEqual({ status: "ready", path: "/opt/genie/genie", version: "0.7.1" });
    });

    it("looks in ~/.local/bin, where the install script puts it", async () => {
        const found = await detectGenie(
            locations({ "/home/me/.local/bin/genie": { kind: "ok", output: "genie 0.6.2" } }),
        );
        expect(found).toEqual({
            status: "ready",
            path: "/home/me/.local/bin/genie",
            version: "0.6.2",
        });
    });

    it("looks for the install script's own binary in ~/.genie, the only genie.exe on Windows", async () => {
        const binary = "C:\\Users\\me\\.genie\\packages\\standalone\\current\\bin\\genie.exe";
        const found = await detectGenie(
            locations(
                // The launcher the script puts on the PATH is genie.cmd, so "genie.exe" isn't found there.
                { [binary]: { kind: "ok", output: "genie 0.6.0" } },
                {
                    home: "C:\\Users\\me",
                    executable: "genie.exe",
                    join: (dir, name) => `${dir}\\${name}`,
                },
            ),
        );
        expect(found).toEqual({ status: "ready", path: binary, version: "0.6.0" });
    });

    it("looks for that binary in GENIE_HOME when it is set", async () => {
        const found = await detectGenie(
            locations(
                {
                    "/data/genie/packages/standalone/current/bin/genie": {
                        kind: "ok",
                        output: "genie 0.6.0",
                    },
                },
                { genieHome: "/data/genie" },
            ),
        );
        expect(found).toMatchObject({
            status: "ready",
            path: "/data/genie/packages/standalone/current/bin/genie",
        });
    });

    it("prefers ~/.local/bin to the binary it links to", async () => {
        const found = await detectGenie(
            locations({
                "/home/me/.local/bin/genie": { kind: "ok", output: "genie 0.6.0" },
                "/home/me/.genie/packages/standalone/current/bin/genie": {
                    kind: "ok",
                    output: "genie 0.6.0",
                },
            }),
        );
        expect(found).toMatchObject({ path: "/home/me/.local/bin/genie" });
    });

    it("says it is not installed when none of the places has it", async () => {
        expect(await detectGenie(locations({}))).toEqual({ status: "notInstalled" });
    });

    it("reports a binary whose version it can't read, or that fails to run", async () => {
        expect(
            await detectGenie(locations({ genie: { kind: "ok", output: "unexpected" } })),
        ).toEqual({ status: "unreadable", path: "genie", output: "unexpected" });
        expect(
            await detectGenie(
                locations({ genie: { kind: "failed", message: "permission denied" } }),
            ),
        ).toEqual({ status: "unreadable", path: "genie", output: "permission denied" });
    });
});

describe("version helpers", () => {
    it("reads x.y.z from the output", () => {
        expect(parseVersion("genie 0.6.0 (abc)")).toBe("0.6.0");
        expect(parseVersion("no version")).toBeUndefined();
    });

    it("compares numerically, part by part", () => {
        expect(compareVersions("0.10.0", "0.6.0")).toBeGreaterThan(0);
        expect(compareVersions("0.6.0", "0.6.0")).toBe(0);
        expect(compareVersions("0.5.9", "0.6.0")).toBeLessThan(0);
    });
});

describe("isNewerThanTested", () => {
    it("counts a newer minor of 0.x, compared as numbers, but never a patch", () => {
        expect(isNewerThanTested("0.6.0", "0.6.0")).toBe(false);
        expect(isNewerThanTested("0.6.9", "0.6.0")).toBe(false);
        expect(isNewerThanTested("0.7.0", "0.6.0")).toBe(true);
        expect(isNewerThanTested("0.10.0", "0.6.0")).toBe(true);
    });

    it("counts any 1.x as newer than a tested 0.x", () => {
        expect(isNewerThanTested("1.0.0", "0.6.0")).toBe(true);
    });

    it("from 1.0 on, counts only a newer major", () => {
        expect(isNewerThanTested("1.9.0", "1.2.0")).toBe(false);
        expect(isNewerThanTested("2.0.0", "1.2.0")).toBe(true);
    });

    it("never counts an older version", () => {
        expect(isNewerThanTested("0.5.9", "0.6.0")).toBe(false);
        expect(isNewerThanTested("0.9.0", "1.2.0")).toBe(false);
    });
});

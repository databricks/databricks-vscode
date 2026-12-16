/**
 * The tools contract. `package.json` stays hand-written: its
 * `languageModelTools` must say what the registered actions are, the schemas
 * must be ones every model accepts, and the specs must load without VS Code,
 * so commands, tools and a later MCP server can share them.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { FEATURES } from "../../features";
import { registerFeatures, type SessionSupport } from "../../kernel/feature";
import type { ActionSpec } from "../../platform/actions";
import { fakeFeatureHost, fakeKernel, invokeTool } from "../../test-support/fakes";
import { SERVERLESS_SESSION } from "../../test-support/sessionEnv";
import { lm, host as vscode } from "../../test-support/vscode";

const packageDir = path.resolve(__dirname, "../../..");
const srcDir = path.join(packageDir, "src");

interface ToolContribution {
    readonly name: string;
    readonly displayName: string;
    readonly modelDescription: string;
    readonly userDescription: string;
    readonly toolReferenceName: string;
    readonly canBeReferencedInPrompt: boolean;
    readonly inputSchema: Record<string, unknown>;
}

const contributed: ToolContribution[] =
    JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf-8")).contributes
        .languageModelTools ?? [];

type Spec = ActionSpec<unknown, z.ZodObject, unknown>;

/**
 * The input's JSON Schema as a tool's `inputSchema`. `io: "input"` describes
 * what the model may send, so a field with a default isn't required; `$schema`
 * is left out, as VS Code's own tools do.
 */
function inputSchema(input: z.ZodObject): Record<string, unknown> {
    const { $schema: _dialect, ...schema } = z.toJSONSchema(input, { io: "input" });
    return schema;
}

/** The `languageModelTools` entry the registry says a spec has. */
function contribution(spec: Spec): ToolContribution {
    const { name, displayName, toolReferenceName, userDescription, modelDescription } = spec.tool;
    return {
        name,
        displayName,
        toolReferenceName,
        canBeReferencedInPrompt: true,
        userDescription,
        modelDescription,
        inputSchema: inputSchema(spec.input),
    };
}

/**
 * The JSON Schema keywords every model accepts. Some models behind Unity
 * Gateway reject `minItems`, `pattern` and `exclusiveMinimum`
 * (`kernel/unity-gateway/UnityGatewayModels.ts`), so the list allows rather
 * than forbids: a keyword is out until it is known to work.
 */
const OBJECT_KEYWORDS = new Set(["type", "properties", "required"]);
const PROPERTY_KEYWORDS = new Set(["type", "description", "enum", "default"]);
const PROPERTY_TYPES = new Set(["string", "number", "integer", "boolean"]);

function schemaProblems(name: string, schema: Record<string, unknown>): string[] {
    const problems = Object.keys(schema)
        .filter((k) => !OBJECT_KEYWORDS.has(k))
        .map((k) => `${name}: the input uses "${k}"`);
    if (schema.type !== "object") {
        problems.push(`${name}: the input isn't an object`);
    }
    const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const [property, definition] of Object.entries(properties)) {
        problems.push(
            ...Object.keys(definition)
                .filter((k) => !PROPERTY_KEYWORDS.has(k))
                .map((k) => `${name}.${property}: uses "${k}"`),
        );
        if (!PROPERTY_TYPES.has(String(definition.type))) {
            problems.push(`${name}.${property}: is a ${String(definition.type)}, not a flat value`);
        }
        if (typeof definition.description !== "string") {
            problems.push(`${name}.${property}: has no description for the model`);
        }
    }
    return problems;
}

/** Why a module didn't load: vitest wraps the mock factory's error. */
function loadFailure(error: unknown): string {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    return cause instanceof Error ? cause.message : String(cause);
}

/** The modules that may hold action specs, as `.dependency-cruiser.cjs` names them, and the registry's own. */
function actionModules(): string[] {
    const features = path.join(srcDir, "features");
    return [path.join(srcDir, "platform", "actions.ts")].concat(
        fs
            .readdirSync(features)
            .sort()
            .flatMap((feature) => {
                const file = path.join(features, feature, "actions.ts");
                const dir = path.join(features, feature, "actions");
                return [
                    ...(fs.existsSync(file) ? [file] : []),
                    ...(fs.existsSync(dir)
                        ? fs
                              .readdirSync(dir)
                              .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
                              .map((f) => path.join(dir, f))
                        : []),
                ];
            }),
    );
}

describe("tools contract", () => {
    let specs: readonly Spec[];

    beforeAll(() => {
        vscode.reset();
        const fake = fakeFeatureHost();
        registerFeatures(FEATURES, fake.host);
        specs = fake.host.actions.registered() as readonly Spec[];
    });

    afterEach(() => {
        vi.doUnmock("vscode");
        vi.resetModules();
    });

    it("contributes in package.json exactly the tools the registry registers", () => {
        const expected = specs.map(contribution);
        expect(
            contributed,
            `package.json contributes.languageModelTools should be:\n${JSON.stringify(expected, null, 4)}\n`,
        ).toEqual(expected);
    });

    it("names each tool databricks_<verb>_<noun>, with a reference name of its own", () => {
        const problems = specs.flatMap(({ tool }) => [
            ...(/^databricks(_[a-z]+){2,}$/.test(tool.name) ? [] : [`${tool.name}: name`]),
            ...(/^databricks[A-Z][A-Za-z]*$/.test(tool.toolReferenceName)
                ? []
                : [`${tool.name}: toolReferenceName ${tool.toolReferenceName}`]),
        ]);
        expect(problems).toEqual([]);
        expect(new Set(specs.map((s) => s.tool.toolReferenceName)).size).toBe(specs.length);
    });

    it("describes each tool to the model in sentences", () => {
        const sentences = /^[A-Z].*\.$/s;
        expect(
            specs
                .filter(
                    ({ tool }) =>
                        !sentences.test(tool.modelDescription) ||
                        !sentences.test(tool.userDescription),
                )
                .map((s) => s.tool.name),
        ).toEqual([]);
    });

    it("gives each tool a flat input every model accepts", () => {
        expect(specs.flatMap((s) => schemaProblems(s.tool.name, inputSchema(s.input)))).toEqual([]);
    });

    it("rejects the schema keywords some models refuse, and nested input", () => {
        const refused = z.object({
            tags: z.array(z.string()).min(1).describe("Tags"),
            name: z.string().regex(/^x/).describe("Name"),
            count: z.number().positive().describe("Count"),
            nested: z.object({ a: z.string() }).describe("Nested"),
        });
        const problems = schemaProblems("probe", inputSchema(refused));
        expect(problems).toEqual(
            expect.arrayContaining([
                'probe.tags: uses "minItems"',
                "probe.tags: is a array, not a flat value",
                'probe.name: uses "pattern"',
                'probe.count: uses "exclusiveMinimum"',
                "probe.nested: is a object, not a flat value",
            ]),
        );
    });

    it("declares every action in its feature's actions module", async () => {
        const exported = new Set<unknown>();
        for (const file of actionModules()) {
            const module = (await import(file)) as Record<string, { id?: unknown } | undefined>;
            Object.values(module).forEach((v) => exported.add(v?.id));
        }
        expect(specs.filter((s) => !exported.has(s.id)).map((s) => s.id)).toEqual([]);
    });

    it("answers in a session window as each action's session entry says", async () => {
        vscode.reset();
        const fake = fakeFeatureHost(fakeKernel({ host: SERVERLESS_SESSION }));
        registerFeatures(FEATURES, fake.host);
        const entries = new Map<string, SessionSupport>(
            FEATURES.flatMap((f) => Object.entries(f.session ?? {})),
        );
        const problems: string[] = [];
        for (const { id, tool } of fake.host.actions.registered()) {
            const support = entries.get(id);
            const answer = await invokeTool(tool.name, {}).then(
                () => "ran",
                (e: unknown) => (e instanceof Error ? e.message : String(e)),
            );
            const refused = fake.invocations.at(-1)?.errorCode === "UNAVAILABLE_IN_SESSION";
            if (typeof support === "object" && "unavailable" in support) {
                const expected = `${support.unavailable} ${support.instead}`;
                if (!refused || answer !== expected) {
                    problems.push(`${tool.name}: answered "${answer}", not "${expected}"`);
                }
            } else if (refused) {
                problems.push(`${tool.name}: declared ${JSON.stringify(support)}, but refused`);
            }
        }
        expect(problems).toEqual([]);
    });

    it.each([
        ["without the tools API", () => Reflect.deleteProperty(lm, "registerTool")],
        [
            "whose tools API is a stub that throws",
            () =>
                Object.defineProperty(lm, "registerTool", {
                    configurable: true,
                    value: () => {
                        throw new Error("Not supported.");
                    },
                }),
        ],
    ])("registers every feature, without tools, in an editor %s, such as Cursor", (_, stub) => {
        vscode.reset();
        const registerTool = Object.getOwnPropertyDescriptor(lm, "registerTool")!;
        stub();
        try {
            const registered = registerFeatures(FEATURES, fakeFeatureHost().host);
            expect(
                registered.filter((r) => r.error !== undefined).map((r) => r.feature.id),
            ).toEqual([]);
            expect(vscode.tools.size).toBe(0);
        } finally {
            Object.defineProperty(lm, "registerTool", registerTool);
        }
    });

    it("loads every actions module without loading vscode, even through another module", async () => {
        const modules = actionModules();
        expect(modules.length).toBeGreaterThan(0);
        vi.resetModules();
        vi.doMock("vscode", () => {
            throw new Error("vscode was loaded");
        });
        const failures: string[] = [];
        for (const file of modules) {
            await import(file).catch((e: unknown) =>
                failures.push(`${path.relative(srcDir, file)}: ${loadFailure(e)}`),
            );
        }
        expect(failures).toEqual([]);
    });

    it("detects a module that loads vscode through another module", async () => {
        vi.resetModules();
        vi.doMock("vscode", () => {
            throw new Error("vscode was loaded");
        });
        // The Target row's section loads vscode at runtime, so an actions module mustn't import it.
        const failure = await import(path.join(srcDir, "features/project/TargetSection.ts")).then(
            () => "loaded",
            loadFailure,
        );
        expect(failure).toBe("vscode was loaded");
    });
});

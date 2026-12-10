import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { beforeAll, describe, expect, it } from "vitest";
import { type Compiled, compileFixture, requestNamed, scriptOf } from "../support/compile.js";

/**
 * **The response check the collection carries, graded as Postman runs it.** `fidelity.test.ts` grades
 * the conversion over the corpus; this suite reads the check out of an emitted collection and judges
 * literal bodies with it under `ajv@6.12.5`, the version the Postman sandbox pins, for the two things
 * TypeSpec 1.18's `@typespec/openapi3` publishes differently: an enum member renamed for JSON and a
 * tuple's length. Each verdict is stated as a literal and held to the document's own under Ajv 2020-12.
 */

const here = fileURLToPath(new URL(".", import.meta.url));

interface AjvSix {
	validate(schema: unknown, data: unknown): boolean;
}
/** Constructed per assertion with the assertion's options, as chai-postman constructs it. */
const Ajv6 = createRequire(import.meta.url)("ajv6") as new (options: object) => AjvSix;

const CHECK = /^\s*pm\.response\.to\.have\.jsonSchema\((.*), \{ unknownFormats: (\[.*\]) \}\);$/;

let compiled: Compiled;
let check: { readonly schema: unknown; readonly unknownFormats: readonly string[] };
let byDocument: (value: unknown) => boolean;

beforeAll(async () => {
	compiled = await compileFixture(here, "responses", { outName: "emitted-checks", openapi: true });
	const lines = scriptOf(requestNamed(compiled.collection(), "read"))
		.map((line) => CHECK.exec(line))
		.filter((match) => match !== null);
	if (lines.length !== 1) throw new Error(`expected one schema check, found ${lines.length}`);
	const [match] = lines;
	check = {
		schema: JSON.parse(match?.[1] ?? "null") as unknown,
		unknownFormats: JSON.parse(match?.[2] ?? "[]") as string[],
	};
	const ajv2020 = new Ajv2020({ strict: false, allErrors: true, validateFormats: true });
	addFormats.default(ajv2020);
	ajv2020.addSchema(compiled.document() as object, "https://document.test/openapi.json");
	const validate = ajv2020.getSchema(
		"https://document.test/openapi.json#/paths/~1books~1{bookId}/get/responses/200/content/application~1json/schema",
	);
	if (validate === undefined)
		throw new Error("the document states no schema for GET /books/{bookId}");
	byDocument = (value) => validate(value) === true;
}, 180_000);

/** What `pm.response.to.have.jsonSchema` answers for `value`; a throw fails the assertion. */
function byPostman(value: unknown): boolean {
	const ajv6 = new Ajv6({ allErrors: true, logger: false, unknownFormats: check.unknownFormats });
	try {
		return ajv6.validate(check.schema, value);
	} catch {
		return false;
	}
}

// A member with no encoded name, so the tuple arms judge the tuple alone.
const book = { title: "Dune", stock: "inStock", shelf: ["A", 3] };

/** Each value's verdict, Postman's beside the document's, so a failure names the value. */
function verdicts(values: Readonly<Record<string, unknown>>): Record<string, [boolean, boolean]> {
	return Object.fromEntries(
		Object.entries(values).map(([name, value]) => [name, [byPostman(value), byDocument(value)]]),
	);
}

describe("the response check the collection carries, under Postman's validator", () => {
	it("is the one the emitter wrote for the read, with the formats Ajv 6 does not know", () => {
		expect(check.unknownFormats).toEqual(["int32"]);
		expect(compiled.diagnostics).toEqual([]);
	});

	it("checks an enum member renamed for JSON as its encoded name, never its declared value", () => {
		expect(
			verdicts({
				"the encoded name": { ...book, stock: "backorder" },
				"another member": { ...book, stock: "inStock" },
				"the declared value": { ...book, stock: "delayed" },
			}),
		).toEqual({
			"the encoded name": [true, true],
			"another member": [true, true],
			"the declared value": [false, false],
		});
	});

	it("checks a tuple at exactly its length", () => {
		expect(
			verdicts({
				"both positions": { ...book, shelf: ["A", 3] },
				"one position": { ...book, shelf: ["A"] },
				"three values": { ...book, shelf: ["A", 3, 4] },
				empty: { ...book, shelf: [] },
			}),
		).toEqual({
			"both positions": [true, true],
			"one position": [false, false],
			"three values": [false, false],
			empty: [false, false],
		});
	});
});

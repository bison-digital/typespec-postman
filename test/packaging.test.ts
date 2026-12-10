import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * **What a stranger gets when they install this package.** Every other suite runs inside the
 * checkout, where a source file importing an undeclared package still works. This one reads the
 * manifest as a consumer's install would, and the real tarball `pnpm pack` produces.
 */

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
	name: string;
	license?: string;
	repository?: unknown;
	files: readonly string[];
	publishConfig?: { access?: string; provenance?: boolean };
	exports: Record<string, string | Record<string, string>>;
	peerDependencies?: Record<string, string>;
	peerDependenciesMeta?: Record<string, { optional?: boolean }>;
	dependencies?: Record<string, string>;
};

/** `@scope/name/sub` -> `@scope/name`; builtins and relative paths are not packages. */
function packageOf(specifier: string): string | undefined {
	if (specifier.startsWith(".") || specifier.startsWith("node:")) return undefined;
	const parts = specifier.split("/");
	return specifier.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
}

describe("the package declares what it needs to run outside this checkout", () => {
	const sources = readdirSync(join(packageRoot, "src")).filter((name) => name.endsWith(".ts"));
	const imported = new Set(
		sources.flatMap((name) => {
			const text = readFileSync(join(packageRoot, "src", name), "utf8");
			return [...text.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)]
				.map((match) => packageOf(match[1] ?? ""))
				.filter((value): value is string => value !== undefined);
		}),
	);

	it("has source to inspect at all", () => {
		expect(imported.size).toBeGreaterThanOrEqual(2);
	});

	it("declares every package src/ imports as a peer, and depends on nothing at run time", () => {
		const declared = new Set(Object.keys(manifest.peerDependencies ?? {}));
		expect([...imported].filter((name) => !declared.has(name))).toEqual([]);
		// The output is JSON: nothing this emitter writes imports anything, so it has no dependencies.
		expect(manifest.dependencies ?? {}).toEqual({});
	});

	it("marks versioning optional, because only a versioned spec needs it", () => {
		expect(manifest.peerDependenciesMeta?.["@typespec/versioning"]?.optional).toBe(true);
	});

	/**
	 * **typespec-http-graphql is read, never imported**: its requests come off the module the compiler
	 * ran, through `program.emitters`. The peer states which versions publish them, and is optional,
	 * because only a spec with a GraphQL surface has any. Only 0.6, its TypeSpec 1.18 release: 0.5 and
	 * earlier follow the 1.17 document, where an enum member renamed for JSON stands for its declared
	 * value, which the requests this release writes no longer send.
	 */
	it("names typespec-http-graphql as an optional peer it never imports", () => {
		expect(manifest.peerDependencies?.["typespec-http-graphql"]).toBe("^0.6.0");
		expect(manifest.peerDependenciesMeta?.["typespec-http-graphql"]?.optional).toBe(true);
		expect(imported.has("typespec-http-graphql")).toBe(false);
	});

	it("names ranges, never paths", () => {
		for (const [name, range] of Object.entries(manifest.peerDependencies ?? {})) {
			expect(`${name}: ${range}`).not.toMatch(/\b(?:file|link|portal):/);
		}
	});
});

describe("the package is configured to publish the way it claims", () => {
	it("declares public access, provenance and a licence", () => {
		expect(manifest.publishConfig?.access).toBe("public");
		expect(manifest.publishConfig?.provenance).toBe(true);
		expect(manifest.license).toBe("MIT");
		expect(manifest.repository).toBeDefined();
	});

	it("tells adopters to install it as a devDependency", () => {
		expect(readFileSync(join(packageRoot, "README.md"), "utf8")).toContain("devDependency");
	});

	it("has a release workflow that publishes only from a tag, with provenance", () => {
		const workflow = readFileSync(join(packageRoot, ".github", "workflows", "release.yml"), "utf8");
		expect(workflow).toMatch(/id-token:\s*write/);
		expect(workflow).toMatch(/--provenance/);
		expect(workflow).toMatch(/tags:\s*\["v\*"\]/);
		expect(workflow).not.toMatch(/branches:\s*\[\s*["']?main/);
	});

	/**
	 * **The Postman CLI is a third-party binary that runs with the repository checked out**, so it is
	 * fetched by version and checked against a recorded digest, never piped from an installer that
	 * serves whatever is latest. And only the read-only `verify` job runs it: in `pack` it could
	 * rewrite `dist/` before the tarball is made, and provenance would attest the result.
	 */
	it("installs the Postman CLI by version and digest, and never from an installer piped to a shell", () => {
		for (const name of ["ci.yml", "release.yml"]) {
			const workflow = readFileSync(join(packageRoot, ".github", "workflows", name), "utf8");
			expect(workflow, name).not.toMatch(/\|\s*(?:ba|z)?sh\b/);
			expect(workflow, name).not.toMatch(/dl-cli\.pstmn\.io\/(?:install|download\/latest)/);
			expect(workflow, name).toMatch(
				/https:\/\/dl-cli\.pstmn\.io\/download\/version\/\$POSTMAN_CLI_VERSION\/linux64/,
			);
			expect(workflow, name).toMatch(/POSTMAN_CLI_SHA256: [0-9a-f]{64}\n/);
			expect(workflow, name).toMatch(/sha256sum --check --strict/);
		}
	});

	it("keeps the Postman CLI out of the jobs that pack and publish", () => {
		const workflow = readFileSync(join(packageRoot, ".github", "workflows", "release.yml"), "utf8");
		// The CLI's marks, not the word: the package's own name, `typespec-postman`, is in `publish`.
		const POSTMAN_CLI = /pstmn|postman-cli|POSTMAN_CLI|\bpostman --/;
		const order = ["verify", "pack", "publish", "release"];
		const starts = order.map((job) => workflow.indexOf(`\n  ${job}:\n`));
		// Non-vacuity: all four jobs exist, in this order.
		expect(starts[0]).toBeGreaterThan(0);
		expect(starts).toEqual([...starts].sort((a, b) => a - b));
		const [verify, pack, publish, release] = order.map((_, i) =>
			workflow.slice(starts[i], starts[i + 1] ?? workflow.length),
		);

		expect(verify).toMatch(/sha256sum --check --strict/);
		expect(verify).toContain("pnpm test");
		expect(verify).not.toMatch(/id-token|contents:\s*write/);

		expect(pack).toMatch(/needs: verify/);
		expect(pack).toContain("pnpm pack");
		expect(pack).not.toMatch(POSTMAN_CLI);
		expect(pack).not.toMatch(/id-token|contents:\s*write/);

		// The job that holds npm's trust runs nothing of the repository's: it publishes the tarball
		// `pack` made, from an artifact, and stores no token.
		expect(publish).toMatch(/needs: pack/);
		expect(publish).toMatch(/id-token:\s*write/);
		expect(publish).toMatch(/environment: npm/);
		expect(publish).not.toMatch(POSTMAN_CLI);
		expect(publish).not.toMatch(/actions\/checkout|pnpm install|NPM_TOKEN/);

		expect(release).toMatch(/needs: publish/);
		expect(release).not.toMatch(POSTMAN_CLI);
		expect(release).not.toMatch(/id-token/);
	});

	it("runs every gate in CI, by name, including the system suites that need the Postman CLI", () => {
		const ci = readFileSync(join(packageRoot, ".github", "workflows", "ci.yml"), "utf8");
		for (const gate of [
			"pnpm build",
			"pnpm test",
			"pnpm typecheck",
			"pnpm lint",
			"pnpm format:check",
			"postman",
		]) {
			expect(ci, gate).toContain(gate);
		}
	});
});

describe("the tarball", () => {
	let workspace = "";
	let extracted = "";

	beforeAll(() => {
		workspace = mkdtempSync(join(tmpdir(), "typespec-postman-pack-"));
		const output = execFileSync("pnpm", ["pack", "--pack-destination", workspace], {
			cwd: packageRoot,
			encoding: "utf8",
		});
		const tarball = output
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line.endsWith(".tgz"))
			.at(-1);
		expect(tarball, output).toBeDefined();
		execFileSync("tar", ["-xzf", tarball ?? "", "-C", workspace]);
		extracted = join(workspace, "package");
	}, 300_000);

	afterAll(() => {
		if (workspace !== "") rmSync(workspace, { recursive: true, force: true });
	});

	it("ships every path its entry points resolve to", () => {
		for (const entry of Object.values(manifest.exports)) {
			// A target is a path, `"./package.json": "./package.json"`, or a path per condition.
			for (const target of typeof entry === "string" ? [entry] : Object.values(entry))
				expect(existsSync(join(extracted, target)), target).toBe(true);
		}
		expect(existsSync(join(extracted, "LICENSE"))).toBe(true);
		expect(existsSync(join(extracted, "README.md"))).toBe(true);
	});

	it("ships no tests, fixtures or example output", () => {
		expect(existsSync(join(extracted, "dist", "test"))).toBe(false);
		expect(existsSync(join(extracted, "test"))).toBe(false);
		expect(existsSync(join(extracted, "example"))).toBe(false);
	});
});

describe("the manifest is exported", () => {
	/**
	 * A tool that finds a package's root or version through its `package.json`, such as a check that
	 * two emitters resolve one copy of typespec-http-zod, resolves it by name. Asked of Node itself,
	 * through the package's own self-reference, so the `exports` map is the one a consumer's Node reads.
	 */
	it("resolves typespec-postman/package.json by name, as Node reads the exports map", () => {
		const resolved = execFileSync(
			process.execPath,
			[
				"--input-type=module",
				"--eval",
				'console.log(import.meta.resolve("typespec-postman/package.json"))',
			],
			{ cwd: packageRoot, encoding: "utf8" },
		).trim();
		const found = JSON.parse(readFileSync(fileURLToPath(resolved), "utf8")) as { name: string };
		expect(found.name).toBe("typespec-postman");
	});
});

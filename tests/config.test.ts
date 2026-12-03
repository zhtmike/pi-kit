import assert from "node:assert/strict";
import { DEFAULT_CONFIG, DEFAULT_SESSION_TITLE, loadConfig, standingCovers, ASK_SHAPES } from "../src/config.ts";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

let failures = 0;
const t = (name: string, fn: () => void) => {
	try {
		fn();
		console.log(`ok - ${name}`);
	} catch (e) {
		failures++;
		console.error(`FAIL - ${name}: ${(e as Error).message}`);
	}
};

const withDir = (files: Record<string, string>, fn: (dir: string) => void): void => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pikit-cfg-"));
	for (const [rel, text] of Object.entries(files)) {
		const p = path.join(dir, rel);
		fs.mkdirSync(path.dirname(p), { recursive: true });
		fs.writeFileSync(p, text);
	}
	try {
		fn(dir);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
};

t("defaults: no files → the titler has no model, and load refuses naming both files and the fix", () => {
	withDir({}, (dir) => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = path.join(dir, "agent");
		try {
			assert.throws(
				() => loadConfig(path.join(dir, "proj")),
				new RegExp(
					`config key 'sessionTitle\\.model' is not set in .*agent/pi-kit\\.json or .*proj/\\.pi/pi-kit\\.json — the session titler needs its model: \\{ "sessionTitle": \\{ "model": "provider/model-id" \\} \\} with a cheap model from pi --list-models`,
				),
			);
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
});

t("defaults: only the titler model set → empty owners, no standing allows, the titler's other fields defaulted", () => {
	withDir({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash" } }) }, (dir) => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = path.join(dir, "agent");
		try {
			const cfg = loadConfig(path.join(dir, "proj"));
			assert.deepEqual(cfg.ownerLogins, []);
			assert.deepEqual(cfg.standingAllows, []);
			assert.equal(cfg.agentName, "pi");
			assert.deepEqual(cfg.sessionTitle, { ...DEFAULT_SESSION_TITLE, model: "zai/glm-5.3-flash" });
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
});

t("nested overwrite: agent dir then project, later layers win whole keys", () => {
	withDir(
		{
			"agent/pi-kit.json": JSON.stringify({ agentName: "k", ownerLogins: ["a"], standingAllows: [{ repo: "a/r", shapes: ["push"] }], sessionTitle: { model: "zai/glm-5.3-flash" } }),
			"proj/.pi/pi-kit.json": JSON.stringify({ ownerLogins: ["b"] }),
		},
		(dir) => {
			const prev = process.env.PI_CODING_AGENT_DIR;
			process.env.PI_CODING_AGENT_DIR = path.join(dir, "agent");
			try {
				const cfg = loadConfig(path.join(dir, "proj"));
				assert.equal(cfg.agentName, "k"); // untouched key survives from agent layer
				assert.deepEqual(cfg.ownerLogins, ["b"]); // arrays replace, never merge
				assert.equal(cfg.standingAllows.length, 1);
				assert.equal(cfg.sessionTitle.model, "zai/glm-5.3-flash"); // the whole section survives as one key
			} finally {
				if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
				else process.env.PI_CODING_AGENT_DIR = prev;
			}
		},
	);
});

t("unknown key throws naming the file and valid keys", () => {
	withDir({ "agent/pi-kit.json": JSON.stringify({ nope: 1 }) }, (dir) => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = path.join(dir, "agent");
		try {
			assert.throws(() => loadConfig(dir), /unknown config key 'nope'.*agentName, ownerLogins, standingAllows/);
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
});

t("destructive/refuse shapes are rejected at load with the valid list", () => {
	withDir({ "agent/pi-kit.json": JSON.stringify({ standingAllows: [{ repo: "a/r", shapes: ["git push --force"] }] }) }, (dir) => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = path.join(dir, "agent");
		try {
			assert.throws(() => loadConfig(dir), /not a standing-allowable shape.*valid shapes: commit, push, pr, comment, tag, release/);
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
});

t("standingCovers: exact repo, wildcard, and miss", () => {
	const cfg = { ...DEFAULT_CONFIG, standingAllows: [{ repo: "zhtmike/skills", shapes: ["commit" as const] }, { repo: "*", shapes: ["comment" as const] }] };
	assert.equal(standingCovers(cfg, "zhtmike/skills", "commit"), true);
	assert.equal(standingCovers(cfg, "ZhtMike/Skills", "commit"), true); // case-insensitive
	assert.equal(standingCovers(cfg, "zhtmike/other", "commit"), false);
	assert.equal(standingCovers(cfg, "zhtmike/other", "comment"), true); // *
	assert.equal(standingCovers(cfg, undefined, "comment"), true); // * matches even unresolvable repos
	assert.equal(standingCovers(cfg, undefined, "commit"), false);
});

t("ask shapes are the only allowable set", () => {
	assert.deepEqual([...ASK_SHAPES], ["commit", "push", "pr", "comment", "tag", "release"]);
});

// --- sessionTitle -----------------------------------------------------------------------------

const loadWith = (files: Record<string, string>): ReturnType<typeof loadConfig> => {
	let cfg: ReturnType<typeof loadConfig> | undefined;
	withDir(files, (dir) => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = path.join(dir, "agent");
		try {
			cfg = loadConfig(path.join(dir, "proj"));
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
	return cfg!;
};

t("sessionTitle: a partial object takes defaults for the fields it leaves out — except the model", () => {
	const cfg = loadWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash", maxLength: 30 } }) });
	assert.deepEqual(cfg.sessionTitle, { ...DEFAULT_SESSION_TITLE, model: "zai/glm-5.3-flash", maxLength: 30 });
	const every = loadWith({
		"agent/pi-kit.json": JSON.stringify({
			sessionTitle: { model: "openrouter/meta/llama-3.1-8b", maxLength: 1, promptChars: 200000, timeoutMs: 600000, instructions: "Name it." },
		}),
	});
	assert.deepEqual(every.sessionTitle, { model: "openrouter/meta/llama-3.1-8b", maxLength: 1, promptChars: 200000, timeoutMs: 600000, instructions: "Name it." });
	// Installed titler, no model — in a partial object, as an explicit null, or not at all: load refuses.
	const missing = /config key 'sessionTitle\.model' is not set in .*agent\/pi-kit\.json or .*proj\/\.pi\/pi-kit\.json — the session titler needs its model/;
	assert.throws(() => loadWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { maxLength: 30 } }) }), missing);
	assert.throws(() => loadWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: null } }) }), missing);
	assert.throws(() => loadWith({ "agent/pi-kit.json": JSON.stringify({ agentName: "k" }) }), missing);
});

t("sessionTitle: a later layer replaces the whole object — unset fields return to defaults, not to the earlier layer", () => {
	const agent = { "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "anthropic/claude-haiku", maxLength: 30 } }) };
	const cfg = loadWith({ ...agent, "proj/.pi/pi-kit.json": JSON.stringify({ sessionTitle: { model: "anthropic/claude-haiku", maxLength: 40 } }) });
	assert.equal(cfg.sessionTitle.maxLength, 40);
	assert.equal(cfg.sessionTitle.promptChars, DEFAULT_SESSION_TITLE.promptChars); // the agent layer's section is gone whole
	// A later section without the model drops it too — keys whole cuts both ways, and load says so.
	assert.throws(() => loadWith({ ...agent, "proj/.pi/pi-kit.json": JSON.stringify({ sessionTitle: { maxLength: 40 } }) }), /config key 'sessionTitle\.model' is not set in .*agent\/pi-kit\.json or .*proj\/\.pi\/pi-kit\.json/);
});

t("sessionTitle: an unknown subkey throws naming it and the valid subkeys", () => {
	assert.throws(
		() => loadWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash", titel: 1 } }) }),
		/unknown config key 'sessionTitle\.titel' in .*pi-kit\.json — valid keys: sessionTitle\.model, sessionTitle\.maxLength, sessionTitle\.promptChars, sessionTitle\.timeoutMs, sessionTitle\.instructions/,
	);
});

t("sessionTitle: every invalid value names the key, the file, and the valid shape", () => {
	const section = (over: Record<string, unknown>) => ({ model: "zai/glm-5.3-flash", ...over });
	const bad = (value: unknown, re: RegExp) =>
		assert.throws(() => loadWith({ "proj/.pi/pi-kit.json": JSON.stringify({ sessionTitle: value }) }), re);
	bad("on", /config key 'sessionTitle' in .*pi-kit\.json must be an object \{model, maxLength, promptChars, timeoutMs, instructions\}/);
	bad(section({ model: "claude" }), /'sessionTitle\.model' in .*pi-kit\.json must be null or "provider\/model-id", got "claude"/);
	bad(section({ model: "" }), /'sessionTitle\.model' in .*pi-kit\.json must be null or "provider\/model-id", got ""/);
	bad(section({ maxLength: 0 }), /'sessionTitle\.maxLength' in .*pi-kit\.json must be an integer 1–500, got 0/);
	bad(section({ maxLength: 1.5 }), /'sessionTitle\.maxLength' in .*pi-kit\.json must be an integer 1–500, got 1\.5/);
	bad(section({ promptChars: "2000" }), /'sessionTitle\.promptChars' in .*pi-kit\.json must be an integer 1–200000, got "2000"/);
	bad(section({ timeoutMs: 60_001.5 }), /'sessionTitle\.timeoutMs' in .*pi-kit\.json must be an integer 1–600000, got 60001\.5/);
	bad(section({ instructions: "  " }), /'sessionTitle\.instructions' in .*pi-kit\.json must be a non-empty string, got "  "/);
});

process.exit(failures === 0 ? 0 : 1);

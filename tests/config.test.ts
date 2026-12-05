import assert from "node:assert/strict";
import { DEFAULT_BTW, DEFAULT_CONFIG, DEFAULT_SESSION_TITLE, loadConfig, standingCovers, ASK_SHAPES, type ConfigWarning, type LoadedConfig } from "../src/config.ts";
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

/** `loadConfig` over a temp agent dir + project dir, with the agent-dir env var set for the call only. */
const loadWith = (files: Record<string, string>): LoadedConfig => {
	let loaded: LoadedConfig | undefined;
	withDir(files, (dir) => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = path.join(dir, "agent");
		try {
			loaded = loadConfig(path.join(dir, "proj"));
		} finally {
			if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prev;
		}
	});
	return loaded!;
};

const unsetModel = /config key 'sessionTitle\.model' is not set in .*agent\/pi-kit\.json or .*proj\/\.pi\/pi-kit\.json — the session titler is off; \{ "sessionTitle": \{ "model": "provider\/model-id" \} \} with a cheap model from pi --list-models/;
const unsetBtw = /config key 'btw\.model' is not set in .*agent\/pi-kit\.json or .*proj\/\.pi\/pi-kit\.json — \/btw is off; \{ "btw": \{ "model": "provider\/model-id" \} \} with a cheap model from pi --list-models/;
/** The warnings keyed by section — one per off section, none for a section in force. */
const bySection = (warnings: ConfigWarning[]): Partial<Record<ConfigWarning["section"], string>> => Object.fromEntries(warnings.map((w) => [w.section, w.message]));

const offWith = (files: Record<string, string>, re: RegExp): void => {
	const { config, warnings } = loadWith(files);
	assert.equal(config.sessionTitle, null);
	assert.equal(warnings.filter((w) => w.section === "sessionTitle").length, 1);
	assert.match(bySection(warnings).sessionTitle!, re);
};

t("defaults: no files → both soft sections off, one warning each in section order, naming both files and the fix; the gates take their defaults", () => {
	const { config, warnings } = loadWith({});
	assert.deepEqual(config, DEFAULT_CONFIG);
	assert.deepEqual(warnings.map((w) => w.section), ["sessionTitle", "btw"]);
	assert.match(warnings[0]!.message, unsetModel);
	assert.match(warnings[1]!.message, unsetBtw);
});

t("defaults: only the titler model set → empty owners, no standing allows, the titler's fields defaulted; /btw off with its own warning", () => {
	const { config: cfg, warnings } = loadWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash" } }) });
	assert.deepEqual(cfg.ownerLogins, []);
	assert.deepEqual(cfg.standingAllows, []);
	assert.equal(cfg.agentName, "pi");
	assert.deepEqual(cfg.sessionTitle, { ...DEFAULT_SESSION_TITLE, model: "zai/glm-5.3-flash" });
	assert.equal(cfg.btw, null);
	assert.deepEqual(warnings.map((w) => w.section), ["btw"]);
	assert.match(warnings[0]!.message, unsetBtw);
});

t("nested overwrite: agent dir then project, later layers win whole keys", () => {
	const { config: cfg, warnings } = loadWith({
		"agent/pi-kit.json": JSON.stringify({ agentName: "k", ownerLogins: ["a"], standingAllows: [{ repo: "a/r", shapes: ["push"] }], sessionTitle: { model: "zai/glm-5.3-flash" }, btw: { model: "zai/glm-5.3-flash", timeoutMs: 1000 } }),
		"proj/.pi/pi-kit.json": JSON.stringify({ ownerLogins: ["b"] }),
	});
	assert.equal(cfg.agentName, "k"); // untouched key survives from agent layer
	assert.deepEqual(cfg.ownerLogins, ["b"]); // arrays replace, never merge
	assert.equal(cfg.standingAllows.length, 1);
	assert.equal(cfg.sessionTitle?.model, "zai/glm-5.3-flash"); // the whole section survives as one key
	assert.deepEqual(cfg.btw, { model: "zai/glm-5.3-flash", timeoutMs: 1000 }); // so does btw, field by field
	assert.deepEqual(warnings, []);
});

t("unknown key throws naming the file and valid keys", () => {
	withDir({ "agent/pi-kit.json": JSON.stringify({ nope: 1 }) }, (dir) => {
		const prev = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = path.join(dir, "agent");
		try {
			assert.throws(() => loadConfig(dir), /unknown config key 'nope'.*agentName, ownerLogins, standingAllows, sessionTitle, btw/);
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

t("invalid JSON in either file still throws — a gate key cannot be read behind it", () => {
	assert.throws(() => loadWith({ "proj/.pi/pi-kit.json": "{ not json" }), /invalid JSON in .*proj\/\.pi\/pi-kit\.json/);
	assert.throws(() => loadWith({ "agent/pi-kit.json": "[1]" }), /invalid config in .*agent\/pi-kit\.json: expected a JSON object/);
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

// --- sessionTitle — a soft section: off with a warning, never a fence ------------------------

t("sessionTitle: a partial object takes defaults for the fields it leaves out — except the model", () => {
	const { config, warnings } = loadWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash", maxLength: 30 } }) });
	assert.equal(bySection(warnings).sessionTitle, undefined);
	assert.deepEqual(config.sessionTitle, { ...DEFAULT_SESSION_TITLE, model: "zai/glm-5.3-flash", maxLength: 30 });
	const every = loadWith({
		"agent/pi-kit.json": JSON.stringify({
			sessionTitle: { model: "openrouter/meta/llama-3.1-8b", maxLength: 1, promptChars: 200000, timeoutMs: 600000, instructions: "Name it." },
		}),
	});
	assert.deepEqual(every.config.sessionTitle, { model: "openrouter/meta/llama-3.1-8b", maxLength: 1, promptChars: 200000, timeoutMs: 600000, instructions: "Name it." });
	// The titler with no model — in a partial object, as an explicit null, or not at all — is off, and the warning says where to set it.
	offWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { maxLength: 30 } }) }, unsetModel);
	offWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: null } }) }, /config key 'sessionTitle\.model' in .*pi-kit\.json must be "provider\/model-id", got null/);
	offWith({ "agent/pi-kit.json": JSON.stringify({ agentName: "k" }) }, unsetModel);
});

t("sessionTitle: a later layer replaces the whole object — unset fields return to defaults, not to the earlier layer", () => {
	const agent = { "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "anthropic/claude-haiku", maxLength: 30 } }) };
	const later = loadWith({ ...agent, "proj/.pi/pi-kit.json": JSON.stringify({ sessionTitle: { model: "anthropic/claude-haiku", maxLength: 40 } }) });
	assert.equal(later.config.sessionTitle?.maxLength, 40);
	assert.equal(later.config.sessionTitle?.promptChars, DEFAULT_SESSION_TITLE.promptChars); // the agent layer's section is gone whole
	assert.equal(bySection(later.warnings).sessionTitle, undefined);
	// A later section without the model drops it too — keys whole cuts both ways, and the warning says so.
	offWith({ ...agent, "proj/.pi/pi-kit.json": JSON.stringify({ sessionTitle: { maxLength: 40 } }) }, unsetModel);
});

t("sessionTitle: last layer wins both ways — a valid later section turns an earlier broken one on, a broken one turns an earlier valid one off", () => {
	const broken = { "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash", titel: 1 } }) };
	const valid = { "proj/.pi/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash" } }) };
	const repaired = loadWith({ ...broken, ...valid });
	assert.deepEqual(repaired.config.sessionTitle, { ...DEFAULT_SESSION_TITLE, model: "zai/glm-5.3-flash" });
	assert.equal(bySection(repaired.warnings).sessionTitle, undefined); // the superseded diagnostic describes a section not in force
	offWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash" } }), "proj/.pi/pi-kit.json": JSON.stringify({ sessionTitle: "on" }) }, /config key 'sessionTitle' in .*proj\/\.pi\/pi-kit\.json must be an object/);
});

t("sessionTitle: an unknown subkey turns the section off, the warning naming it and the valid subkeys", () => {
	offWith(
		{ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash", titel: 1 } }) },
		/unknown config key 'sessionTitle\.titel' in .*pi-kit\.json — valid keys: sessionTitle\.model, sessionTitle\.maxLength, sessionTitle\.promptChars, sessionTitle\.timeoutMs, sessionTitle\.instructions/,
	);
});

t("sessionTitle: every invalid value turns the section off, the warning naming the key, the file, and the valid shape", () => {
	const section = (over: Record<string, unknown>) => ({ model: "zai/glm-5.3-flash", ...over });
	const bad = (value: unknown, re: RegExp) => offWith({ "proj/.pi/pi-kit.json": JSON.stringify({ sessionTitle: value }) }, re);
	for (const value of ["on", null, 3]) bad(value, new RegExp(`config key 'sessionTitle' in .*pi-kit\\.json must be an object \\{model, maxLength, promptChars, timeoutMs, instructions\\}, got ${JSON.stringify(value)}`));
	bad(section({ model: "claude" }), /'sessionTitle\.model' in .*pi-kit\.json must be "provider\/model-id", got "claude"/);
	bad(section({ model: "" }), /'sessionTitle\.model' in .*pi-kit\.json must be "provider\/model-id", got ""/);
	bad(section({ maxLength: 0 }), /'sessionTitle\.maxLength' in .*pi-kit\.json must be an integer 1–500, got 0/);
	bad(section({ maxLength: 1.5 }), /'sessionTitle\.maxLength' in .*pi-kit\.json must be an integer 1–500, got 1\.5/);
	bad(section({ promptChars: "2000" }), /'sessionTitle\.promptChars' in .*pi-kit\.json must be an integer 1–200000, got "2000"/);
	bad(section({ timeoutMs: 60_001.5 }), /'sessionTitle\.timeoutMs' in .*pi-kit\.json must be an integer 1–600000, got 60001\.5/);
	bad(section({ instructions: "  " }), /'sessionTitle\.instructions' in .*pi-kit\.json must be a non-empty string, got "  "/);
});

t("a broken sessionTitle never fences: the gate keys beside it still load, and a bad gate key beside it still throws", () => {
	const { config, warnings } = loadWith({ "agent/pi-kit.json": JSON.stringify({ agentName: "k", ownerLogins: ["a"], sessionTitle: "on" }) });
	assert.equal(config.agentName, "k");
	assert.deepEqual(config.ownerLogins, ["a"]);
	assert.equal(config.sessionTitle, null);
	assert.match(bySection(warnings).sessionTitle!, /config key 'sessionTitle' in .*pi-kit\.json must be an object/);
	assert.throws(() => loadWith({ "agent/pi-kit.json": JSON.stringify({ nope: 1, sessionTitle: "on" }) }), /unknown config key 'nope'/);
});

// --- btw — the second soft section, the same rules ------------------------------------------------

const btwOffWith = (files: Record<string, string>, re: RegExp): void => {
	const { config, warnings } = loadWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash" } }), ...files });
	assert.equal(config.btw, null);
	assert.equal(warnings.filter((w) => w.section === "btw").length, 1);
	assert.match(bySection(warnings).btw!, re);
};

t("btw: model required, timeoutMs defaulted or set within its range; no warning while it is in force", () => {
	const { config, warnings } = loadWith({ "agent/pi-kit.json": JSON.stringify({ sessionTitle: { model: "zai/glm-5.3-flash" }, btw: { model: "zai/glm-5.3-flash" } }) });
	assert.deepEqual(config.btw, { ...DEFAULT_BTW, model: "zai/glm-5.3-flash" });
	assert.deepEqual(warnings, []);
	const tuned = loadWith({ "agent/pi-kit.json": JSON.stringify({ btw: { model: "zai/glm-5.3-flash", timeoutMs: 600_000 } }) });
	assert.deepEqual(tuned.config.btw, { model: "zai/glm-5.3-flash", timeoutMs: 600_000 });
	assert.deepEqual(tuned.warnings.map((w) => w.section), ["sessionTitle"]); // the titler is the one off here
});

t("btw: absent, model-less, null, or malformed turns /btw off with the diagnostic naming key, file, and shape", () => {
	btwOffWith({}, unsetBtw);
	btwOffWith({ "proj/.pi/pi-kit.json": JSON.stringify({ btw: { timeoutMs: 1000 } }) }, unsetBtw);
	btwOffWith({ "proj/.pi/pi-kit.json": JSON.stringify({ btw: null }) }, /config key 'btw' in .*proj\/\.pi\/pi-kit\.json must be an object \{model, timeoutMs\}, got null/);
	btwOffWith({ "proj/.pi/pi-kit.json": JSON.stringify({ btw: { model: "zai/glm-5.3-flash", titel: 1 } }) }, /unknown config key 'btw\.titel' in .*pi-kit\.json — valid keys: btw\.model, btw\.timeoutMs/);
	btwOffWith({ "proj/.pi/pi-kit.json": JSON.stringify({ btw: { model: "flash" } }) }, /config key 'btw\.model' in .*pi-kit\.json must be "provider\/model-id", got "flash"/);
	btwOffWith({ "proj/.pi/pi-kit.json": JSON.stringify({ btw: { model: "zai/glm-5.3-flash", timeoutMs: 0 } }) }, /config key 'btw\.timeoutMs' in .*pi-kit\.json must be an integer 1–600000, got 0/);
});

t("btw: last layer wins both ways, and each section is decided on its own", () => {
	const broken = { "agent/pi-kit.json": JSON.stringify({ btw: "on" }) };
	const valid = { "proj/.pi/pi-kit.json": JSON.stringify({ btw: { model: "zai/glm-5.3-flash" } }) };
	const repaired = loadWith({ ...broken, ...valid });
	assert.deepEqual(repaired.config.btw, { ...DEFAULT_BTW, model: "zai/glm-5.3-flash" });
	assert.equal(bySection(repaired.warnings).btw, undefined);
	btwOffWith({ "agent/pi-kit.json": JSON.stringify({ btw: { model: "zai/glm-5.3-flash" } }), "proj/.pi/pi-kit.json": JSON.stringify({ btw: { model: "zai/glm-5.3-flash", timeoutMs: 1.5 } }) }, /'btw\.timeoutMs' in .*proj\/\.pi\/pi-kit\.json must be an integer 1–600000, got 1\.5/);
	// A valid btw beside a broken sessionTitle: one warning, for the titler only.
	const mixed = loadWith({ "agent/pi-kit.json": JSON.stringify({ btw: { model: "zai/glm-5.3-flash" }, sessionTitle: "on" }) });
	assert.deepEqual(mixed.config.btw, { ...DEFAULT_BTW, model: "zai/glm-5.3-flash" });
	assert.deepEqual(mixed.warnings.map((w) => w.section), ["sessionTitle"]);
});

process.exit(failures === 0 ? 0 : 1);

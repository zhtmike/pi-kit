import assert from "node:assert/strict";
import { cleanTitle, clip, firstUserPrompt, resolveTitleModel, titleRequest, type TitleModel } from "../src/title.ts";
import { DEFAULT_SESSION_TITLE, type SessionTitleConfig } from "../src/config.ts";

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

const st = (over: Partial<SessionTitleConfig> = {}): SessionTitleConfig => ({ ...DEFAULT_SESSION_TITLE, ...over });
const model = (provider: string, id: string): TitleModel => ({ provider, id });
const yes = () => true;

// --- firstUserPrompt -----------------------------------------------------------------------

t("firstUserPrompt: an empty branch (nothing persisted yet) → undefined", () => {
	assert.equal(firstUserPrompt([]), undefined);
});

t("firstUserPrompt: the first user message wins over later turns, whatever the content shape", () => {
	const entries = [
		{ type: "message", message: { role: "user", content: [{ type: "text", text: "Fix the login bug" }, { type: "image", data: "…" }] } },
		{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "On it" }] } },
		{ type: "message", message: { role: "user", content: "Actually the logout one" } },
	];
	assert.equal(firstUserPrompt(entries), "Fix the login bug");
	assert.equal(firstUserPrompt([{ type: "message", message: { role: "user", content: "plain string" } }]), "plain string");
});

t("firstUserPrompt: custom messages, tool results, and blank user text are not prompts", () => {
	const entries = [
		{ type: "custom_message", customType: "x", content: "injected", message: { role: "user", content: "injected" } },
		{ type: "message", message: { role: "user", content: "   \n " } },
		{ type: "message", message: { role: "toolResult", toolName: "read", content: [{ type: "text", text: "output" }] } },
		{ type: "message", message: { role: "user", content: [{ type: "text", text: "real" }, { type: "text", text: "prompt" }] } },
	];
	assert.equal(firstUserPrompt(entries), "real\nprompt");
	assert.equal(firstUserPrompt(entries.slice(0, 3)), undefined);
});

// --- titleRequest ------------------------------------------------------------------------------

t("titleRequest: system = instructions + cap + examples; user = the task next to the fenced prompt; the answer cap scales with maxLength", () => {
	const r = titleRequest(st({ maxLength: 40, instructions: "Name it." }), "  Fix the login bug  ", 123);
	const [system, cap, examples] = r.systemPrompt.split("\n\n");
	assert.equal(system, "Name it.");
	assert.equal(cap, "At most 40 characters.");
	assert.match(examples, /^Examples:\n.* → Fix login redirect loop on mobile Safari\n.* → 修复登录重试测试偶发失败$/);
	assert.deepEqual(r.messages, [{ role: "user", content: "Write the session title for this message. Output the title only.\n\n<message>\nFix the login bug\n</message>", timestamp: 123 }]);
	assert.equal(r.maxTokens, 160);
	assert.equal(titleRequest(st({ maxLength: 10 }), "x").maxTokens, 64); // the floor covers tiny caps
	assert.equal(titleRequest(st({ maxLength: 60 }), "x").maxTokens, 240);
});

t("clip: short text passes whole; long text is cut to promptChars code points and marked", () => {
	assert.equal(clip("short", 10), "short");
	const long = "x".repeat(50);
	assert.equal(clip(long, 10), `${"x".repeat(10)}\n…[truncated]`);
	assert.equal(clip("ab😀cd", 3), "ab😀\n…[truncated]"); // code points, not UTF-16 units — the emoji is not split
	const r = titleRequest(st({ promptChars: 5 }), long);
	assert.match(r.messages[0].content, /<message>\nxxxxx\n…\[truncated\]\n<\/message>$/);
});

// --- resolveTitleModel ----------------------------------------------------------------------

t("resolveTitleModel: an unset model (unreachable past loadConfig) refuses without a lookup", () => {
	let lookups = 0;
	const pick = resolveTitleModel(st(), yes, () => {
		lookups++;
		return model("zai", "glm-5.3-flash");
	});
	assert.equal(lookups, 0);
	assert.equal(pick.ok, false);
	assert.match((pick as { reason: string }).reason, /sessionTitle\.model is unset — loadConfig refuses a config without it/);
});

t("resolveTitleModel: the configured model is used as found — the first \/ splits provider from id", () => {
	const seen: string[] = [];
	const found = model("openrouter", "meta/llama-3.1-8b");
	const pick = resolveTitleModel(st({ model: "openrouter/meta/llama-3.1-8b" }), yes, (p, id) => {
		seen.push(`${p}|${id}`);
		return found; // ids may carry slashes of their own
	});
	assert.deepEqual(seen, ["openrouter|meta/llama-3.1-8b"]);
	assert.deepEqual(pick, { ok: true, model: found });
});

t("resolveTitleModel: an unknown or unauthenticated pin is loud — no fallback, no other model is consulted", () => {
	const cfg = st({ model: "anthropic/nope" });
	const unknown = resolveTitleModel(cfg, yes, () => undefined);
	assert.equal(unknown.ok, false);
	assert.match((unknown as { reason: string }).reason, /sessionTitle\.model 'anthropic\/nope' is not a known model — use a provider\/model-id from pi --list-models/);
	const noauth = resolveTitleModel(cfg, () => false, () => model("anthropic", "nope"));
	assert.equal(noauth.ok, false);
	assert.match((noauth as { reason: string }).reason, /'anthropic\/nope' has no configured auth — \/login for that provider/);
});

// --- cleanTitle ------------------------------------------------------------------------------

t("cleanTitle: a plain title passes; wrapping quotes and code fences come off", () => {
	assert.equal(cleanTitle("Fix the login bug", 60), "Fix the login bug");
	assert.equal(cleanTitle(`"Fix the login bug"`, 60), "Fix the login bug");
	assert.equal(cleanTitle("“修复登录”", 60), "修复登录");
	assert.equal(cleanTitle("「ログイン修正」", 60), "ログイン修正");
	assert.equal(cleanTitle("```\nFix the login bug\n```", 60), "Fix the login bug");
	assert.equal(cleanTitle("`Fix the login bug`", 60), "Fix the login bug");
});

t("cleanTitle: labels, markdown, bullets, and the sentence period come off; a hyphenated word stays", () => {
	assert.equal(cleanTitle("Title: Fix the login bug.", 60), "Fix the login bug");
	assert.equal(cleanTitle("**Title:** Fix the login bug", 60), "Fix the login bug");
	assert.equal(cleanTitle("标题：修复登录", 60), "修复登录");
	assert.equal(cleanTitle("Title — Fix the login bug", 60), "Fix the login bug");
	assert.equal(cleanTitle("Title-case the header", 60), "Title-case the header");
	assert.equal(cleanTitle("## Fix **the** `login` [bug](https://x.y/z)", 60), "Fix the login bug");
	assert.equal(cleanTitle("- Fix __init__.py import", 60), "Fix __init__.py import");
	assert.equal(cleanTitle("1. Fix the login bug", 60), "Fix the login bug");
	assert.equal(cleanTitle("• 修好登录。", 60), "修好登录");
	assert.equal(cleanTitle("Why does login crash?", 60), "Why does login crash?");
	// Wrappers nest — one pass leaves the inner one behind, so they peel in rounds.
	assert.equal(cleanTitle("- Title: Fix the login bug", 60), "Fix the login bug");
	assert.equal(cleanTitle("1) **Title:** Fix the login bug", 60), "Fix the login bug");
	assert.equal(cleanTitle('- **"Fix"**', 60), "Fix");
	assert.equal(cleanTitle("“Title: Fix”", 60), "Fix");
});

t("cleanTitle: the first line that survives peeling wins — a bare label on line one is skipped; nothing left → undefined", () => {
	assert.equal(cleanTitle("\n\n  Fix the login   bug \n\n(explained below)", 60), "Fix the login bug");
	assert.equal(cleanTitle("Title:\nFix the login bug", 60), "Fix the login bug");
	assert.equal(cleanTitle("- \n• Fix the login bug", 60), "Fix the login bug");
	assert.equal(cleanTitle("", 60), undefined);
	assert.equal(cleanTitle("```\n```\n", 60), undefined);
	assert.equal(cleanTitle("**\"**", 60), undefined);
	assert.equal(cleanTitle("...", 60), undefined);
});

t("cleanTitle: the cap cuts at a space past the half-way mark, else hard; separators at the cut drop", () => {
	assert.equal(cleanTitle("Fix the login bug in the auth module", 20), "Fix the login bug"); // 20 code points end mid-word: back to the last space
	assert.equal(cleanTitle("Fix the login bug in the auth module", 23), "Fix the login bug in");
	assert.equal(cleanTitle("修复登录页面在移动端的重定向问题", 10), "修复登录页面在移动端"); // no space to back up to: the hard cut keeps all 10
	assert.equal(cleanTitle("Fix, the: login bug", 9), "Fix");
	assert.equal(cleanTitle("abcdefghij", 4), "abcd");
	assert.equal(cleanTitle("x".repeat(61), 60), "x".repeat(60));
});

process.exit(failures === 0 ? 0 : 1);

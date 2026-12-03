/**
 * Session titles — the pure core behind the titler in index.ts: which text is titled
 * (the first real user message on the active branch, else the prompt starting
 * the run), the titling request, the titling model (the configured one or none
 * — never a pick), and the sanitizer that turns a model reply into a plain-text
 * title. No host imports — the model and entry shapes below are structural
 * slices the host types satisfy.
 */

import type { SessionTitleConfig } from "./config.ts";

/** The slice of a chat model the resolver reads — pi's `Model<Api>` is assignable. */
export interface TitleModel {
	provider: string;
	id: string;
}

/** The slice of a session entry `firstUserPrompt` reads — pi's `SessionEntry` is assignable. */
export interface TitleEntry {
	type: string;
	message?: { role?: string; content?: unknown };
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((b) => b !== null && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string")
		.map((b) => (b as { text: string }).text)
		.join("\n");
}

/**
 * The first real user message on the branch — `message` entries only (custom
 * messages, tool results, and assistant turns are not prompts); undefined when
 * the branch holds none, as before a session's first persisted prompt.
 */
export function firstUserPrompt(entries: readonly TitleEntry[]): string | undefined {
	for (const entry of entries) {
		if (entry.type !== "message" || entry.message?.role !== "user") continue;
		const text = textOf(entry.message.content);
		if (text.trim() !== "") return text;
	}
	return undefined;
}

export interface TitleRequest {
	systemPrompt: string;
	messages: { role: "user"; content: string; timestamp: number }[];
	/** Answer-token cap handed to the call — pi adds the thinking budget on top, so reasoning models keep room. */
	maxTokens: number;
}

/**
 * Few-shot pairs — the output contract shown, not told: a short plain phrase in
 * the message's own language. Arrow-formatted; a `Title:` label would be echoed.
 */
const EXAMPLES: readonly (readonly [message: string, title: string])[] = [
	["Why does the login page redirect-loop on mobile Safari? nginx config below: server { listen 443; …", "Fix login redirect loop on mobile Safari"],
	["修复 src/auth/retry.spec.ts 里登录重试的偶发失败——在 CI 高负载下才复现，先不要排查", "修复登录重试测试偶发失败"],
];

/** Cut to `maxChars` code points, marked when cut — a pasted log must not become the whole request. */
export function clip(text: string, maxChars: number): string {
	const chars = Array.from(text.trim());
	return chars.length <= maxChars ? chars.join("") : `${chars.slice(0, maxChars).join("")}\n…[truncated]`;
}

/**
 * The titling request. The system prompt is the configured instructions plus
 * the code-owned contract: the length cap and the examples. The user turn restates
 * the task next to the content and fences the prompt inside `<message>` — the
 * first prompt often carries instructions of its own, and a light model follows
 * the last instruction it sees. The answer cap scales with `maxLength` (any
 * tokenizer stays under 4 tokens a code point; the floor covers tiny caps).
 */
export function titleRequest(cfg: SessionTitleConfig, prompt: string, now = Date.now()): TitleRequest {
	const examples = EXAMPLES.map(([message, title]) => `${message} → ${title}`).join("\n");
	return {
		systemPrompt: [cfg.instructions, `At most ${cfg.maxLength} characters.`, `Examples:\n${examples}`].join("\n\n"),
		messages: [
			{
				role: "user",
				content: `Write the session title for this message. Output the title only.\n\n<message>\n${clip(prompt, cfg.promptChars)}\n</message>`,
				timestamp: now,
			},
		],
		maxTokens: Math.max(64, 4 * cfg.maxLength),
	};
}

export type TitleModelPick<T extends TitleModel> = { ok: true; model: T } | { ok: false; reason: string };

/**
 * The titling model is the configured one or none — never a pick. The first
 * `/` splits `sessionTitle.model` into provider and id (ids may carry slashes
 * of their own); unknown and unauthenticated pins are loud, naming the fix.
 * `loadConfig` refuses an unset model, so that branch is the type's, not a
 * feature.
 */
export function resolveTitleModel<T extends TitleModel>(
	cfg: SessionTitleConfig,
	hasAuth: (m: T) => boolean,
	find: (provider: string, modelId: string) => T | undefined,
): TitleModelPick<T> {
	if (cfg.model === null) return { ok: false, reason: "sessionTitle.model is unset — loadConfig refuses a config without it" };
	const slash = cfg.model.indexOf("/");
	const pinned = find(cfg.model.slice(0, slash), cfg.model.slice(slash + 1));
	if (pinned === undefined) {
		return { ok: false, reason: `sessionTitle.model '${cfg.model}' is not a known model — use a provider/model-id from pi --list-models` };
	}
	if (!hasAuth(pinned)) {
		return { ok: false, reason: `sessionTitle.model '${cfg.model}' has no configured auth — /login for that provider` };
	}
	return { ok: true, model: pinned };
}

const FENCE_RE = /^```[^\n]*\n?([\s\S]*?)\n?```\s*$/;
const WRAP_RE = /^["'“”‘’「」『』«»‹›`]+|["'“”‘’「」『』«»‹›`]+$/g;
const LABEL_RE = /^(?:\*\*|__)?(?:title|subject|topic|session title|标题|標題|主題|件名|タイトル|제목)\s*(?:[:：]|\*\*|__|\s[—–-]\s)\s*/i;
/** A leading bullet or ordinal — a bare bullet with nothing after it is one too. */
const BULLET_RE = /^(?:[-–—•·▪►→](?:\s+|$)|\d+[.)]\s+)/;
const TRAILING_RE = /[.。…\s]+$/;

/**
 * One reply line → the bare title: markdown markers off, then label, quotes,
 * and bullet peeled in rounds until nothing changes — wrappers nest (`- "Fix"`,
 * `1) **Title:** Fix`), and one pass leaves the inner one behind. Whitespace
 * collapses and the sentence period drops last.
 */
function bare(line: string): string {
	let s = line
		.replace(/^#+\s*/, "")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/[*`]/g, "")
		.trim();
	for (let rounds = 0; rounds < 5; rounds++) {
		const next = s.replace(LABEL_RE, "").replace(WRAP_RE, "").replace(BULLET_RE, "").trim();
		if (next === s) break;
		s = next;
	}
	return s.replace(/\s+/g, " ").replace(TRAILING_RE, "");
}

/** Cap at `maxLength` code points — at the last space when one sits past the half-way mark, so words survive. */
function cap(s: string, maxLength: number): string | undefined {
	const chars = Array.from(s);
	if (chars.length <= maxLength) return s;
	const cut = chars.slice(0, maxLength).join("");
	const lastSpace = cut.lastIndexOf(" ");
	const out = (lastSpace >= Math.floor(maxLength / 2) ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:，、–—-]+$/, "");
	return out === "" ? undefined : out;
}

/**
 * A model reply → the title: the first line that still holds text once peeled
 * (a `Title:` label alone on line one is not it), capped. Undefined when no
 * line survives — the caller reports that rather than storing an empty name.
 */
export function cleanTitle(raw: string, maxLength: number): string | undefined {
	const trimmed = raw.trim();
	const body = FENCE_RE.exec(trimmed)?.[1] ?? trimmed;
	for (const line of body.split(/\r?\n/)) {
		const s = bare(line);
		if (s !== "") return cap(s, maxLength);
	}
	return undefined;
}

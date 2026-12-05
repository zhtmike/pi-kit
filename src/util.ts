/**
 * Small shared helpers — no host imports (plain-node testable).
 */

import * as path from "node:path";

/** Branch name → file slug (pr_<branch-slug>.md). */
export function slugify(branch: string): string {
	return (
		branch
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "branch"
	);
}

/**
 * Expand a classifier-extracted path the way the shell would have run it:
 * a leading `~`/`~/` against home, `$VAR`/`${VAR}` against env. Unexpandable
 * names (unset vars, `${VAR:-def}`, same-line assignments) stay literal —
 * `UNEXPANDED_RE` marks that residue so consumers block loudly instead of
 * quietly gating the wrong tree.
 */
export function expandShellPath(raw: string, home: string, env: Record<string, string | undefined>): string {
	let out = raw;
	if (out === "~") out = home;
	else if (out.startsWith("~/")) out = path.join(home, out.slice(2));
	return out.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, braced: string | undefined, plain: string | undefined) => {
		const v = env[(braced ?? plain) as string];
		return v !== undefined && v !== "" ? v : whole;
	});
}

/** Residue of an unexpanded shell path — a variable or tilde form stayed literal. */
export const UNEXPANDED_RE = /[$~]/;

/** The text of a message content — a plain string, or the text blocks of an array; everything else is empty. */
export function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((b) => b !== null && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string")
		.map((b) => (b as { text: string }).text)
		.join("\n");
}

/** Cut to `maxChars` code points, marked when cut — a pasted log must not become the whole request. */
export function clip(text: string, maxChars: number): string {
	const chars = Array.from(text.trim());
	return chars.length <= maxChars ? chars.join("") : `${chars.slice(0, maxChars).join("")}\n…[truncated]`;
}

/** `clip` for one line: whitespace collapsed, the cut marked without a newline. */
export function clipLine(text: string, maxChars: number): string {
	return clip(text.replace(/\s+/g, " "), maxChars).replace(/\n…\[truncated]$/, "…");
}

const ARG_CHARS = 120;

/** One tool call's argument, one line — the command for bash, the path for the file tools, JSON otherwise. */
export function summarizeArgs(toolName: string, args: unknown): string {
	if (args === null || typeof args !== "object") return clipLine(String(args), ARG_CHARS);
	const a = args as Record<string, unknown>;
	if (toolName === "bash" && typeof a.command === "string") return clipLine(a.command, ARG_CHARS);
	const p = a.path ?? a.file_path;
	if (typeof p === "string") return clipLine(p, ARG_CHARS);
	return clipLine(JSON.stringify(a), ARG_CHARS);
}

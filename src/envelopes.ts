/**
 * Review-surface envelopes — the universal shapes post emits and draft
 * enforces (disclosure presence, template coverage). Verdict vocabularies
 * are fixed: reply `addressed` / `skipped`, summary `clean` / `minor` /
 * `blocking`; every other token stays prose.
 * Pure: no host imports.
 */

import { ASSISTANCE_HEADING_RE, ASSISTANCE_HEADING_SHAPE, assistanceSection, replyMarker, summaryFooter, type Identity } from "./identity.ts";
import * as fs from "node:fs";
import * as path from "node:path";

// --- review -------------------------------------------------------------------------

export type SummaryVerdict = "clean" | "minor" | "blocking";

/** Register-free severity glosses — merge directives are the free text's business, never fixed prose. */
export const SUMMARY_VERDICTS: Record<SummaryVerdict, string> = {
	clean: "no findings",
	minor: "no blocking findings; everything below is cleanup-grade",
	blocking: "blocking findings below",
};

export function verdictLine(verdict: SummaryVerdict): string {
	return `**Verdict: ${verdict} — ${SUMMARY_VERDICTS[verdict]}.**`;
}

export interface ReplyInput {
	verdict: "addressed" | "skipped";
	/** The finding, request, or comment replied to — rendered at the top as a > blockquote. */
	quote: string;
	/** The reply's own answer, below the verdict opener. */
	answers?: string;
	/** The commit that addressed it — required when verdict is `addressed`. */
	commit?: string;
	/** The commit's page under the target repo — required when verdict is `addressed`; the link the opener carries. */
	commitUrl?: string;
	verification?: string;
	/** Why it was skipped — required when verdict is `skipped`. */
	reason?: string;
}

/** A cite's location — `path`, or `path:line` (1-based). */
export interface Cite {
	path: string;
	line?: number;
}

/** The locations a cite names — `path` or `path:line`, several comma-separated; a part that is neither refuses naming itself. */
export function parseCites(cites: string): Cite[] {
	return cites.split(",").map((raw, i) => {
		const part = raw.trim();
		const refuse = (why: string): never => {
			throw new Error(`cite part ${i + 1} '${part}' is not a location — ${why}; pass \`path\` or \`path:line\`, several locations comma-separated`);
		};
		if (part === "") refuse("an empty part is no location");
		const m = /^(.*?):(\d+)$/.exec(part);
		const path = m === null ? part : m[1];
		if (path === "") refuse("no path before the line");
		if (/\s/.test(path)) refuse("a path has no spaces");
		if (path.includes("`")) refuse("a path has no backticks — one would close the label's code span");
		if (m !== null && !/^[1-9]\d*$/.test(m[2])) refuse("lines are 1-based");
		return m === null ? { path } : { path, line: Number(m[2]) };
	});
}

/** The location's page under a blob prefix — `(`, `)`, `#`, `?`, `&` are encoded too: `)` would close the markdown destination, `#`/`?` would end the URL's path, `&` would read as an entity. */
export function blobUrl(blobBase: string, cite: Cite): string {
	const path = encodeURI(cite.path).replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/#/g, "%23").replace(/\?/g, "%3F").replace(/&/g, "%26");
	return `${blobBase}${path}${cite.line === undefined ? "" : `#L${cite.line}`}`;
}

/** The cite as posted: each location a link to its file — `\`path:line\`` label, the page under the target. */
export function citeText(cites: string, blobBase: string | undefined): string {
	if (blobBase === undefined) throw new Error("a cite links its location — pass blobBase (the target repo's blob prefix at the PR head)");
	return parseCites(cites)
		.map((l) => `[\`${l.path}${l.line === undefined ? "" : `:${l.line}`}\`](${blobUrl(blobBase, l)})`)
		.join(", ");
}

export interface CommentInput {
	severity: string;
	label?: string;
	cites?: string;
	/** `https://<host>/<owner>/<name>/blob/<head sha>/` — the prefix a cite links under; required when `cites` is present. */
	blobBase?: string;
	ask: string;
	fact?: string;
}

/** The thread body: bold label, [severity], cite, then `ask — fact` (each optional part dropped when absent). */
export function commentText(c: CommentInput): string {
	const parts: string[] = [];
	if (c.label !== undefined && c.label.trim() !== "") parts.push(`**${c.label.trim()}**`);
	parts.push(`[${c.severity}]`);
	if (c.cites !== undefined && c.cites.trim() !== "") parts.push(`${citeText(c.cites, c.blobBase)} —`);
	parts.push(c.fact !== undefined && c.fact.trim() !== "" ? `${c.ask} — ${c.fact}` : c.ask);
	return parts.join(" ");
}

export function replyText(r: ReplyInput, id: Identity): string {
	let opener: string;
	if (r.verdict === "addressed") {
		if (r.commit === undefined || r.commit === "") {
			throw new Error("an `addressed` reply names the commit that did it — pass `commit` (full or short sha)");
		}
		if (r.commitUrl === undefined || r.commitUrl === "") {
			throw new Error("an `addressed` reply links the commit it names — pass `commitUrl` (the commit's page under the target repo)");
		}
		// GitHub autolinks a bare full sha only — a short sha, backticked or bare, stays plain text: the label
		// is the short form, the target an explicit link.
		opener = `Addressed in [\`${r.commit.toLowerCase().slice(0, 7)}\`](${r.commitUrl}):`;
	} else if (r.reason === undefined || r.reason === "") {
		throw new Error("a `skipped` reply names its reasoning — pass `reason`");
	} else {
		opener = "Skipped, with reasoning:";
	}
	if (r.quote === undefined || r.quote.trim() === "") {
		throw new Error("a reply opens with what it answers — pass `quote` (the finding, request, or comment, rendered as a > blockquote)");
	}
	// The quoted original opens the reply (GitHub-native > that survives collapsed
	// threads); the verdict and the answers land below it.
	const lines = r.quote.trim().split("\n").map((l) => `> ${l}`.trimEnd());
	lines.push("", opener);
	if (r.answers !== undefined && r.answers.trim() !== "") lines.push(`- Answers: ${r.answers.trim()}`);
	if (r.verification !== undefined && r.verification.trim() !== "") lines.push(`- Verification: ${r.verification.trim()}`);
	if (r.verdict === "skipped" && r.reason !== undefined) lines.push(`- Reason: ${r.reason.trim()}`);
	const marker = replyMarker(id);
	// a text already ENDING in its own marker never gains a second — a marker
	// inside a quoted line is the quoted reply's own, and this reply keeps its
	const body = lines.join("\n");
	if (body.trimEnd().endsWith(marker)) return body;
	lines.push("", marker);
	return lines.join("\n");
}

/** The posted summary: verdict line, text, footer — the tool's footer is the only one (validatePost refused a text carrying its own). */
export function summaryText(verdict: SummaryVerdict, text: string, id: Identity): string {
	if (text.trim() === "") throw new Error("summary text is empty — compose the review body first");
	return `${verdictLine(verdict)}\n\n${text.replace(/\s+$/, "")}\n\n${summaryFooter(id)}`;
}

/** A standalone comment body carries the tool's marker — always appended (validatePost refused a body carrying its own). */
export function appendMarker(body: string, id: Identity): string {
	if (body.trim() === "") throw new Error("the posted body is empty — compose the text first");
	return `${body.replace(/\s+$/, "")}\n\n${replyMarker(id)}`;
}

// --- draft --------------------------------------------------------------------------

export interface DraftCheck {
	/** The final body (disclosure appended when it was absent). */
	body: string;
	/** Template headings the body was missing (non-empty only with `templateError`). */
	templateMissing: string[];
	/** `assistance` was passed while the body already carries the section — the caller refuses. */
	assistanceConflict: boolean;
}

/** The line-start form of the assistance heading — what templateHeadings skips a template's own disclosure with. */
const ASSISTANCE_HEADING_LINE_RE = new RegExp(String.raw`^${ASSISTANCE_HEADING_SHAPE}`, "i");

/** Markdown headings a PR template pins (## Section / # Section lines). */
export function templateHeadings(template: string): string[] {
	return template
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => /^#{1,3}\s+\S/.test(l) && !ASSISTANCE_HEADING_LINE_RE.test(l));
}

export function checkDraft(body: string, assistance: string | undefined, template: string | undefined, id: Identity): DraftCheck {
	let out = body.replace(/\s+$/, "");
	// `assistance` plus a body already carrying the section is a direct
	// contradiction — detected here, refused by the caller.
	const assistanceConflict = assistance !== undefined && assistance.trim() !== "" && ASSISTANCE_HEADING_RE.test(out);
	// A repo template may carry its own AI/assistance section — when it does,
	// the body MUST fill it (that section is the disclosure) and nothing is
	// appended on top; when it does not, the tool appends its own section.
	const templateOwnsDisclosure = template !== undefined && ASSISTANCE_HEADING_RE.test(template);
	if (template !== undefined && template.trim() !== "") {
		const bodyLines = new Set(out.split("\n").map((l) => l.trim()));
		const missing = templateHeadings(template).filter((h) => !bodyLines.has(h));
		if (missing.length > 0) {
			return { body: out, templateMissing: missing, assistanceConflict };
		}
	}
	if (templateOwnsDisclosure) {
		if (!ASSISTANCE_HEADING_RE.test(out)) {
			const heading = (template ?? "").split("\n").find((l) => ASSISTANCE_HEADING_RE.test(l))?.trim() ?? "the template's AI-assistance section";
			throw new Error(`the PR template pins its own disclosure (${heading}) — fill that section in the body; nothing is appended on top of a template that carries one`);
		}
		return { body: out, templateMissing: [], assistanceConflict };
	}
	if (!ASSISTANCE_HEADING_RE.test(out)) {
		if (assistance === undefined || assistance.trim() === "") {
			throw new Error(
				"the PR body carries no AI-assistance section — pass `assistance` (what the agent did, what the human reviewed and stands behind) and the tool appends the section, or end the body with your own '## AI assistance' section",
			);
		}
		out = `${out}\n\n${assistanceSection(id, assistance)}`;
	}
	return { body: out, templateMissing: [], assistanceConflict };
}

// --- PR template discovery (draft) -------------------------------------------------------

/** Single-file PR template candidates, in preference order, either case. */
export const TEMPLATE_CANDIDATES = [
	".github/PULL_REQUEST_TEMPLATE.md",
	".github/pull_request_template.md",
	"PULL_REQUEST_TEMPLATE.md",
	"pull_request_template.md",
	"docs/PULL_REQUEST_TEMPLATE.md",
];
const TEMPLATE_DIRS = [".github/PULL_REQUEST_TEMPLATE", ".github/pull_request_template", "PULL_REQUEST_TEMPLATE"];

/** The repo's PR template: a candidate file, else a template directory's `default.md` or first `.md`. undefined when the repo pins none. */
export function readTemplate(root: string): { path: string; text: string } | undefined {
	for (const rel of TEMPLATE_CANDIDATES) {
		const p = path.join(root, rel);
		if (fs.existsSync(p)) return { path: rel, text: fs.readFileSync(p, "utf8") };
	}
	for (const dir of TEMPLATE_DIRS) {
		const d = path.join(root, dir);
		if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) continue;
		const files = fs.readdirSync(d).filter((f) => f.endsWith(".md")).sort();
		const pick = files.includes("default.md") ? "default.md" : files[0];
		if (pick !== undefined) return { path: `${dir}/${pick}`, text: fs.readFileSync(path.join(d, pick), "utf8") };
	}
	return undefined;
}

// --- remote URLs ------------------------------------------------------------------------

export interface RemoteIdent {
	host: string;
	owner: string;
	name: string;
}

/** Local parse of a git remote URL; unresolvable (SSH alias, non-GitHub host) → undefined. */
export function parseRemoteUrl(url: string): RemoteIdent | undefined {
	const https = url.match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/#?]+?)(?:\.git)?\/?$/);
	if (https) return { host: https[1].toLowerCase(), owner: https[2], name: https[3] };
	const scp = url.match(/^git@([^:]+):([^/]+)\/([^/#?]+?)(?:\.git)?\/?$/);
	if (scp) return { host: scp[1].toLowerCase(), owner: scp[2], name: scp[3] };
	const ssh = url.match(/^ssh:\/\/git@([^/]+)\/([^/]+)\/([^/#?]+?)(?:\.git)?\/?$/);
	if (ssh) return { host: ssh[1].toLowerCase(), owner: ssh[2], name: ssh[3] };
	return undefined;
}

/** Only GitHub hosts carry the compare URL and owner semantics pi-kit checks. */
export function isGithubHost(host: string): boolean {
	return host === "github.com" || host.endsWith(".github.com");
}

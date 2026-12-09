/**
 * The buildkite tool's pure core — reading a public Buildkite build without
 * credentials: target parsing, request URLs, response shape checks, the
 * attempt rule and the outcome classification, log cleaning and views, and the
 * decision-attached refusal reasons (each with its next step). The HTTP call
 * is passed in, so the tests run bare against fixtures. No host imports.
 * Buildkite's public data routes are undocumented: every response is checked
 * for the expected shape and an unrecognized one is declared — never an empty
 * or partial answer passed off as complete. Nothing here knows a repository's
 * or a pipeline's log format; the failure vocabulary names test runners and
 * shells only.
 */

// --- constants -------------------------------------------------------------------------

export const HOST = "https://buildkite.com";
export const SUMMARY_TIMEOUT_MS = 30_000;
export const LOG_TIMEOUT_MS = 120_000;
/** The whole result text stays under this — pi's own tool-side default (50 KiB) with headroom for the header. */
export const OUTPUT_CAP_BYTES = 40 * 1024;
export const LINE_CLIP_CHARS = 500;
/** The default view keeps the newest this many distinct failure lines; `match` keeps as many distinct matches. */
export const FAILURE_LINES_CAP = 40;
export const CONTEXT_LINES = 1;
export const TAIL_LINES = 30;
/** `jobs` hints at most this many `log` calls. */
export const LOG_HINT_CAP = 5;

// --- the target ------------------------------------------------------------------------------

export interface BuildTarget {
	org: string;
	pipeline: string;
	number: number;
	/** The `#<job uuid>` fragment of a pasted URL — selects that job for action `log`. */
	jobId?: string;
}

/** A refusal: the reason, and the next step as the inner text of a `[next: …]` hint. */
export interface Refusal {
	ok: false;
	reason: string;
	next: string;
}

const SLUG = "[A-Za-z0-9_-]+";
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const URL_RE = new RegExp(`^(?:https?:\\/\\/)?(?:www\\.)?buildkite\\.com/(${SLUG})/(${SLUG})/builds/(\\d+)(?=[/?#]|$)`, "i");
const SHORT_RE = new RegExp(`^(${SLUG})/(${SLUG})#(\\d+)$`);

export function shortForm(t: BuildTarget): string {
	return `${t.org}/${t.pipeline}#${t.number}`;
}

/** The build page a browser opens — the fallback every "route changed" refusal names. */
export function buildPageUrl(t: BuildTarget): string {
	return `${HOST}/${t.org}/${t.pipeline}/builds/${t.number}`;
}

/**
 * What a user pastes: the build URL (any trailing path, `?query`, or `#<job uuid>` fragment) or the
 * short form results print. Anything else refuses naming the accepted forms, before any request.
 * The host is always buildkite.com and slugs are lowercase — a scheme-less, `www.`, or upper-case spelling normalizes.
 */
export function parseTarget(input: string): { ok: true; target: BuildTarget } | Refusal {
	const s = input.trim();
	const short = SHORT_RE.exec(s);
	if (short !== null) return { ok: true, target: { org: short[1]!.toLowerCase(), pipeline: short[2]!.toLowerCase(), number: Number(short[3]) } };
	const url = URL_RE.exec(s);
	if (url === null) return targetRefusal(input);
	const target: BuildTarget = { org: url[1]!.toLowerCase(), pipeline: url[2]!.toLowerCase(), number: Number(url[3]) };
	const rest = s.slice(url[0].length);
	const hash = rest.indexOf("#");
	if (hash !== -1) {
		const frag = rest.slice(hash + 1);
		if (frag !== "" && !UUID_RE.test(frag)) {
			return {
				ok: false,
				reason: `the URL fragment '#${frag}' is not a job id — a fragment selects a job for action log and must be the job's uuid, as in …/builds/<n>#<job uuid>; a job's name goes in the job parameter`,
				next: `buildkite(build "${shortForm(target)}", action "log", job "<a job id or a unique name substring>") — or drop the fragment`,
			};
		}
		if (frag !== "") target.jobId = frag.toLowerCase();
	}
	return { ok: true, target };
}

function targetRefusal(input: string): Refusal {
	return {
		ok: false,
		reason: `'${input.trim()}' is not a Buildkite build address. Accepted forms: the build page URL \`https://buildkite.com/<org>/<pipeline>/builds/<n>\` (a trailing path, \`?query\`, or \`#<job uuid>\` fragment may follow), or the short form \`<org>/<pipeline>#<n>\` that results print`,
		next: `buildkite(build "<org>/<pipeline>#<n>") — the short form results print; or buildkite(build "https://buildkite.com/<org>/<pipeline>/builds/<n>") with the address the browser shows`,
	};
}

/** One call, rendered as the hint's ready-to-issue form. */
export function buildkiteCall(c: { build: string; action?: string; job?: string; match?: string; tail?: number }): string {
	const parts = [`build ${JSON.stringify(c.build)}`];
	if (c.action !== undefined) parts.push(`action ${JSON.stringify(c.action)}`);
	if (c.job !== undefined) parts.push(`job ${JSON.stringify(c.job)}`);
	if (c.match !== undefined) parts.push(`match ${JSON.stringify(c.match)}`);
	if (c.tail !== undefined) parts.push(`tail ${c.tail}`);
	return `buildkite(${parts.join(", ")})`;
}

// --- parameters -------------------------------------------------------------------------------

export type BuildkiteAction = "jobs" | "log";

export interface BuildkiteParams {
	build: string;
	action?: string;
	job?: string;
	match?: string;
	tail?: number;
}

export interface ValidatedParams {
	target: BuildTarget;
	action: BuildkiteAction;
	job?: string;
	/** The pattern as given, validated as a JavaScript regular expression. */
	match?: string;
	tail?: number;
	/** The same call again — the short form for build, as results print it. */
	sameCall: string;
}

const ACTIONS: readonly BuildkiteAction[] = ["jobs", "log"];

/** Parameter validation before any request: the target, the action, and the parameters the chosen action reads. */
export function validateParams(p: BuildkiteParams): { ok: true; params: ValidatedParams } | Refusal {
	if (typeof p.build !== "string" || p.build.trim() === "") return targetRefusal(String(p.build));
	const t = parseTarget(p.build);
	if (!t.ok) return t;
	const action = (p.action ?? "jobs") as BuildkiteAction;
	if (!ACTIONS.includes(action)) {
		return { ok: false, reason: `action '${action}' is not one of: jobs, log`, next: `buildkite(build "${shortForm(t.target)}") — jobs is the default; buildkite(build "${shortForm(t.target)}", action "log", job "<job>") reads one job's log` };
	}
	const sameCall = buildkiteCall({ build: shortForm(t.target), action, job: p.job, match: p.match, tail: p.tail });
	if (action === "jobs") {
		const stray = (["job", "match", "tail"] as const).filter((k) => p[k] !== undefined);
		if (stray.length > 0) {
			return { ok: false, reason: `${stray.join(", ")} serve action log — action jobs reads only build`, next: `buildkite(build "${shortForm(t.target)}", action "log"${stray.map((k) => `, ${k} ${JSON.stringify(p[k])}`).join("")}) — the call that reads ${stray.join(", ")}` };
		}
		return { ok: true, params: { target: t.target, action, sameCall } };
	}
	if (p.job !== undefined && String(p.job).trim() === "") {
		return { ok: false, reason: "job is empty — pass a job id, or a name substring unique among the build's jobs, or drop the parameter", next: `buildkite(build "${shortForm(t.target)}", action "log", job "<a job id or a unique name substring>") — or drop the parameter` };
	}
	if (p.match !== undefined && p.tail !== undefined) {
		return { ok: false, reason: "match and tail are two different views of the log — pass one", next: `buildkite(build "${shortForm(t.target)}", action "log", job ${JSON.stringify(p.job ?? "<job>")}, match ${JSON.stringify(p.match)}) — or the same call with tail ${p.tail} alone` };
	}
	let match: string | undefined;
	if (p.match !== undefined) {
		if (p.match === "") {
			return { ok: false, reason: "match is empty — pass a regular expression (JavaScript syntax)", next: `buildkite(build "${shortForm(t.target)}", action "log", job ${JSON.stringify(p.job ?? "<job>")}, match "<pattern>")` };
		}
		try {
			new RegExp(p.match);
			match = p.match;
		} catch (e) {
			return { ok: false, reason: `match '${p.match}' is not a valid regular expression (JavaScript syntax) — ${(e as Error).message}`, next: `buildkite(build "${shortForm(t.target)}", action "log", job ${JSON.stringify(p.job ?? "<job>")}, match "<a valid JavaScript regular expression>")` };
		}
	}
	if (p.tail !== undefined && (!Number.isInteger(p.tail) || p.tail < 1)) {
		return { ok: false, reason: `tail '${String(p.tail)}' is not a whole number of lines ≥ 1`, next: `buildkite(build "${shortForm(t.target)}", action "log", job ${JSON.stringify(p.job ?? "<job>")}, tail <lines>)` };
	}
	return { ok: true, params: { target: t.target, action, job: p.job, match, tail: p.tail, sameCall } };
}

// --- the HTTP contract ------------------------------------------------------------------------

export interface HttpRequest {
	url: string;
	timeoutMs: number;
}

/** A response as the transport reports it — a 3xx comes back as is with its `Location`; the core decides. */
export interface HttpResponse {
	status: number;
	contentType: string | undefined;
	location: string | undefined;
	body: string;
	/** Bytes received, before decoding. */
	bytes: number;
}

/** A transport failure: the deadline, the tool's own abort, or a network error. */
export interface HttpFailure {
	kind: "timeout" | "aborted" | "network";
	url: string;
	detail: string;
}

/** The HTTP call — anonymous GET, bounded by the timeout and the signal, following no redirect of its own. */
export type HttpFn = (req: HttpRequest, signal: AbortSignal | undefined) => Promise<HttpResponse>;

// --- responses: shape checks ---------------------------------------------------------------------

export interface Summary {
	state: string;
	number: number;
	branch: string | null;
	commit: string | null;
	startedAt: string | null;
	finishedAt: string | null;
	/** `#<id>` or the URL — whatever the summary carries. */
	pullRequest: string | null;
	notRunReason: string | null;
	/** The summary's `build_data_base_path`, validated against the target. */
	dataPath: string;
}

export interface JobRecord {
	id: string;
	name: string;
	state: string;
	passed: boolean;
	softFailed: boolean;
	stackErrored: boolean;
	stackErrorDetail: string | null;
	exitStatus: number | null;
	retriedIn: string | null;
	startedAt: string | null;
	finishedAt: string | null;
	timedOutAt: string | null;
	canceledAt: string | null;
	agentName: string | null;
	command: string | null;
	/** The record's `base_path`, validated against the target and the id. */
	basePath: string;
}

export interface JobsPage {
	records: JobRecord[];
	hasNextPage: boolean;
}

export function isRefusal(r: unknown): r is Refusal {
	return r !== null && typeof r === "object" && (r as Refusal).ok === false;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const preview = (v: unknown): string => {
	const s = typeof v === "string" ? v : JSON.stringify(v) ?? String(v);
	return s.length > 200 ? `${s.slice(0, 200)}…` : s;
};

/** The next step of every "the route changed shape" refusal — the browser page is what is left. */
function routeChangedNext(t: BuildTarget): string {
	return `open ${buildPageUrl(t)} in a browser — the data route changed shape; nothing more can be read anonymously — report it`;
}

function fieldProblem(what: string, field: string, cameBack: unknown): string {
	return `${what} carries no \`${field}\` of the expected shape — came back: ${preview(cameBack)}`;
}

function typedString(v: unknown): string | null | undefined {
	return v === undefined ? undefined : v === null ? null : typeof v === "string" ? v : undefined;
}

/** The summary JSON — object, `state` string, `number` the build asked for, `build_data_base_path` in the target's shape. */
export function parseSummary(json: unknown, t: BuildTarget, url: string): { ok: true; summary: Summary } | Refusal {
	const what = `the build summary at ${url}`;
	if (!isObj(json)) return { ok: false, reason: `${what} is not a JSON object — came back: ${preview(json)}`, next: routeChangedNext(t) };
	if (typeof json.state !== "string" || json.state === "") return { ok: false, reason: fieldProblem(what, "state", json), next: routeChangedNext(t) };
	const num = typeof json.number === "number" ? json.number : typeof json.number === "string" && /^\d+$/.test(json.number) ? Number(json.number) : undefined;
	if (num === undefined) return { ok: false, reason: fieldProblem(what, "number", json), next: routeChangedNext(t) };
	if (num !== t.number) {
		return { ok: false, reason: `${what} is for build ${num}, not ${t.number} — the address and the answer disagree`, next: `buildkite(build "${t.org}/${t.pipeline}#${num}") reads the build that answered, if that is the one meant` };
	}
	const dataPath = json.build_data_base_path;
	const expectedData = `/${t.org}/${t.pipeline}/builds/${t.number}/data`;
	if (typeof dataPath !== "string" || dataPath.replace(/\/+$/, "") !== expectedData) {
		return {
			ok: false,
			reason: `${what} carries \`build_data_base_path\` '${preview(dataPath)}' — not '${expectedData}': a path from a response is requested only in the shape of the already-validated slugs and build number, so the jobs were not requested (the route changed, or the pipeline is not public)`,
			next: routeChangedNext(t),
		};
	}
	const optional: Record<string, unknown> = {};
	for (const k of ["branch_name", "commit_id", "started_at", "finished_at", "not_run_reason"]) {
		const v = typedString(json[k]);
		if (v === undefined) return { ok: false, reason: fieldProblem(what, k, json[k]), next: routeChangedNext(t) };
		optional[k] = v;
	}
	let pullRequest: string | null = null;
	const pr = json.pull_request;
	if (pr !== undefined && pr !== null) {
		if (!isObj(pr)) return { ok: false, reason: fieldProblem(what, "pull_request", pr), next: routeChangedNext(t) };
		const id = typeof pr.id === "string" || typeof pr.number === "number" ? String(pr.id ?? pr.number) : undefined;
		pullRequest = id !== undefined && /^\d+$/.test(id) ? `#${id}` : typeof pr.url === "string" ? pr.url : null;
	}
	return {
		ok: true,
		summary: {
			state: json.state,
			number: num,
			branch: optional.branch_name as string | null,
			commit: optional.commit_id as string | null,
			startedAt: optional.started_at as string | null,
			finishedAt: optional.finished_at as string | null,
			pullRequest,
			notRunReason: optional.not_run_reason as string | null,
			dataPath,
		},
	};
}

/** A string-or-null field as read: `ok: false` when present with another type. */
type StrField = { ok: true; value: string | null } | { ok: false };
const strField = (v: unknown): StrField => (v === null ? { ok: true, value: null } : typeof v === "string" ? { ok: true, value: v } : { ok: false });

/** The fields the outcome is read from — absent or mistyped is a changed route, never a guessed outcome. */
const REQUIRED_STRINGS = ["id", "name", "state"] as const;
const REQUIRED_BOOLS = ["passed", "soft_failed", "stack_errored"] as const;
const REQUIRED_NULLABLE = ["retried_in_job_uuid", "started_at"] as const;
/** Display fields — absent reads as null (`—`), present with another type refuses. */
const OPTIONAL_NULLABLE = ["finished_at", "timed_out_at", "canceled_at", "agent_name", "command", "stack_error_detail"] as const;

/** One job record — every field the outcome is read from must be present and typed; a display field may be absent. */
export function parseJobRecord(rec: unknown, i: number, t: BuildTarget): { ok: true; record: JobRecord } | Refusal {
	const what = `the jobs response's record ${i}`;
	const bad = (field: string): Refusal => ({ ok: false, reason: fieldProblem(what, field, rec), next: routeChangedNext(t) });
	if (!isObj(rec)) return { ok: false, reason: `${what} is not a JSON object — came back: ${preview(rec)}`, next: routeChangedNext(t) };
	for (const k of REQUIRED_STRINGS) if (typeof rec[k] !== "string") return bad(k);
	for (const k of REQUIRED_BOOLS) if (typeof rec[k] !== "boolean") return bad(k);
	const required: Record<string, string | null> = {};
	for (const k of REQUIRED_NULLABLE) {
		const f = strField(rec[k]);
		if (!f.ok) return bad(k);
		required[k] = f.value;
	}
	const exit = rec.exit_status;
	if (exit !== null && typeof exit !== "number") return bad("exit_status");
	const optional: Record<string, string | null> = {};
	for (const k of OPTIONAL_NULLABLE) {
		if (rec[k] === undefined) {
			optional[k] = null;
			continue;
		}
		const f = strField(rec[k]);
		if (!f.ok) return bad(k);
		optional[k] = f.value;
	}
	const id = (rec.id as string).toLowerCase();
	if (!UUID_RE.test(id)) return { ok: false, reason: `${what} carries id '${id}' — not a job uuid`, next: routeChangedNext(t) };
	if (typeof rec.base_path !== "string") return bad("base_path");
	const basePath = rec.base_path;
	const expectedBase = `/organizations/${t.org}/pipelines/${t.pipeline}/builds/${t.number}/jobs/${id}`;
	if (basePath !== expectedBase) {
		return { ok: false, reason: `${what} carries \`base_path\` '${preview(basePath)}' — not '${expectedBase}': the log route is requested only in the shape of the already-validated slugs, build number and job id`, next: routeChangedNext(t) };
	}
	const retriedIn = required.retried_in_job_uuid;
	return {
		ok: true,
		record: {
			id,
			name: rec.name as string,
			state: rec.state as string,
			passed: rec.passed as boolean,
			softFailed: rec.soft_failed as boolean,
			stackErrored: rec.stack_errored as boolean,
			stackErrorDetail: optional.stack_error_detail,
			exitStatus: exit as number | null,
			retriedIn: retriedIn === null ? null : retriedIn.toLowerCase(),
			startedAt: required.started_at,
			finishedAt: optional.finished_at,
			timedOutAt: optional.timed_out_at,
			canceledAt: optional.canceled_at,
			agentName: optional.agent_name,
			command: optional.command,
			basePath,
		},
	};
}

/** The jobs page — `{has_next_page, records: []}`; every record through parseJobRecord. */
export function parseJobsPage(json: unknown, t: BuildTarget, url: string): { ok: true; page: JobsPage } | Refusal {
	const what = `the jobs response at ${url}`;
	if (!isObj(json)) return { ok: false, reason: `${what} is not a JSON object — came back: ${preview(json)}`, next: routeChangedNext(t) };
	if (!Array.isArray(json.records)) return { ok: false, reason: fieldProblem(what, "records", json), next: routeChangedNext(t) };
	if (typeof json.has_next_page !== "boolean") return { ok: false, reason: fieldProblem(what, "has_next_page", json), next: routeChangedNext(t) };
	const records: JobRecord[] = [];
	for (let i = 0; i < json.records.length; i++) {
		const r = parseJobRecord(json.records[i], i, t);
		if (!r.ok) return r;
		records.push(r.record);
	}
	return { ok: true, page: { records, hasNextPage: json.has_next_page } };
}

// --- classification ----------------------------------------------------------------------------

export type Outcome =
	| { kind: "passed" }
	| { kind: "failed" }
	| { kind: "soft-failed" }
	| { kind: "timed-out" }
	| { kind: "canceled" }
	| { kind: "never-ran" }
	| { kind: "errored-before-running" }
	| { kind: "in-flight"; state: string }
	| { kind: "unknown"; state: string };

/** In flight: observed (`running`, `reserved`, `scheduled`) and Buildkite's glossary `pending`. A state in no list is unknown — never read as passed or in flight. */
export const IN_FLIGHT_STATES: readonly string[] = ["running", "reserved", "scheduled", "pending"];
const TERMINAL_BUILD_STATES: readonly string[] = ["passed", "failed", "canceled", "not_run", "skipped", "broken"];

/**
 * The outcome, read from the record in this order: never ran (waiting_failed), timed out, canceled,
 * errored before running (stack_errored, with its error text), soft-failed (the build still passed),
 * failed (finished and not passed). `finished` is both the passed and the failed state.
 */
export function outcomeOf(j: JobRecord): Outcome {
	if (j.state === "waiting_failed") return { kind: "never-ran" };
	if (j.state === "timed_out") return { kind: "timed-out" };
	if (j.state === "canceled") return { kind: "canceled" };
	if (j.stackErrored || j.state === "stack_errored") return { kind: "errored-before-running" };
	if (j.softFailed) return { kind: "soft-failed" };
	if (j.state === "finished") return j.passed ? { kind: "passed" } : { kind: "failed" };
	if (IN_FLIGHT_STATES.includes(j.state)) return { kind: "in-flight", state: j.state };
	return { kind: "unknown", state: j.state };
}

/** A job did not pass when it reached a terminal state without being `finished` with `passed` true. */
export function didNotPass(o: Outcome): boolean {
	return o.kind !== "passed" && o.kind !== "in-flight" && o.kind !== "unknown";
}

/** The attempt rule: a record whose `retried_in_job_uuid` is set is a superseded attempt — excluded from `jobs`, counted in its header, reached by `log` only by id. */
export function isSuperseded(j: JobRecord): boolean {
	return j.retriedIn !== null && j.retriedIn !== "";
}

export function buildInFlight(state: string): boolean {
	return !TERMINAL_BUILD_STATES.includes(state);
}

// --- the jobs result ------------------------------------------------------------------------------

export interface ListedJob {
	/** The record's position in the response — the build order. */
	index: number;
	record: JobRecord;
	outcome: Outcome;
}

export interface JobsResult {
	kind: "jobs";
	target: BuildTarget;
	summary: Summary;
	hasNextPage: boolean;
	/** Disjoint, all taken from the records read. */
	counts: { passed: number; didNotPass: number; inFlight: number; unknown: number; superseded: number };
	/** Every job that did not pass, is in flight, or is unknown — in build order. */
	listed: ListedJob[];
	inFlight: boolean;
}

export function jobsResult(target: BuildTarget, summary: Summary, page: JobsPage): JobsResult {
	const counts = { passed: 0, didNotPass: 0, inFlight: 0, unknown: 0, superseded: 0 };
	const listed: ListedJob[] = [];
	page.records.forEach((record, index) => {
		if (isSuperseded(record)) {
			counts.superseded++;
			return;
		}
		const outcome = outcomeOf(record);
		if (outcome.kind === "passed") counts.passed++;
		else if (didNotPass(outcome)) {
			counts.didNotPass++;
			listed.push({ index, record, outcome });
		} else if (outcome.kind === "in-flight") {
			counts.inFlight++;
			listed.push({ index, record, outcome });
		} else {
			counts.unknown++;
			listed.push({ index, record, outcome });
		}
	});
	return { kind: "jobs", target, summary, hasNextPage: page.hasNextPage, counts, listed, inFlight: buildInFlight(summary.state) };
}

// --- job resolution ------------------------------------------------------------------------------

/** How many candidates a refusal lists with ids and calls — enough for a whole build's jobs; the rest are counted. */
const CANDIDATE_CAP = 60;

function candidateLines(jobs: readonly JobRecord[]): string {
	return jobs
		.slice(0, CANDIDATE_CAP)
		.map((j) => `  ${j.name} — ${j.id}`)
		.concat(jobs.length > CANDIDATE_CAP ? [`  … and ${jobs.length - CANDIDATE_CAP} more`] : [])
		.join("\n");
}

/**
 * The log's job: the URL fragment's job, else `job` — an id (a superseded attempt is reached by id), or a
 * name substring unique among the non-superseded jobs — else, when exactly one job did not pass, that job.
 * Anything else refuses listing the candidates with their ids and ready-to-issue calls.
 */
export function resolveJob(t: BuildTarget, page: JobsPage, jobParam: string | undefined): { ok: true; record: JobRecord } | Refusal {
	const short = shortForm(t);
	const all = page.records;
	const finals = all.filter((j) => !isSuperseded(j));
	const call = (j: JobRecord): string => buildkiteCall({ build: short, action: "log", job: j.id });
	const notInBuild = (id: string): Refusal => ({
		ok: false,
		reason: `job id '${id}' is not in ${short} — the build's jobs:\n${candidateLines(all)}`,
		next: all.length === 0 ? `buildkite(build "${short}", action "jobs") — the build has no job to read` : `${call(finals[0] ?? all[0]!)} — or the same call with another job's id above`,
	});
	if (t.jobId !== undefined) {
		const hit = all.find((j) => j.id === t.jobId);
		return hit !== undefined ? { ok: true, record: hit } : notInBuild(t.jobId);
	}
	if (jobParam === undefined) {
		const failed = finals.filter((j) => didNotPass(outcomeOf(j)));
		if (failed.length === 1) return { ok: true, record: failed[0]! };
		if (failed.length === 0) {
			return {
				ok: false,
				reason: `${short}: no job did not pass, so no log is implied — name a job by id or by a name substring unique among the build's jobs:\n${candidateLines(finals)}`,
				next: finals.length === 0 ? `buildkite(build "${short}", action "jobs") lists the build` : `buildkite(build "${short}", action "log", job "<a job id or a unique name substring above>")`,
			};
		}
		return {
			ok: false,
			reason: `${short}: ${failed.length} jobs did not pass, so no log is implied — name one by id or by a name substring:\n${candidateLines(failed)}`,
			next: `${failed
				.slice(0, CANDIDATE_CAP)
				.map(call)
				.join("; ")}${failed.length > CANDIDATE_CAP ? `; … the same call with the other ids above` : ""}`,
		};
	}
	const q = jobParam.trim();
	if (UUID_RE.test(q)) {
		const hit = all.find((j) => j.id === q.toLowerCase());
		return hit !== undefined ? { ok: true, record: hit } : notInBuild(q);
	}
	const needle = q.toLowerCase();
	const hits = finals.filter((j) => j.name.toLowerCase().includes(needle));
	if (hits.length === 1) return { ok: true, record: hits[0]! };
	if (hits.length === 0) {
		return {
			ok: false,
			reason: `no job of ${short} is named with '${q}' — the build's jobs:\n${candidateLines(finals)}`,
			next: finals.length === 0 ? `buildkite(build "${short}", action "jobs") lists the build` : `buildkite(build "${short}", action "log", job "<a job id or a unique name substring above>")`,
		};
	}
	return {
		ok: false,
		reason: `'${q}' names ${hits.length} jobs of ${short} — a name substring must be unique (a superseded attempt is reached by its id):\n${candidateLines(hits)}`,
		next: `${hits
			.slice(0, CANDIDATE_CAP)
			.map(call)
			.join("; ")}${hits.length > CANDIDATE_CAP ? `; … the same call with the other ids above` : ""}`,
	};
}

// --- log cleaning ------------------------------------------------------------------------------

const ESCAPE_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]_PX^][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-Z\\-_]/g;
/** Control characters other than tab — a stray BEL or backspace after the escape sequences are gone. */
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/**
 * One cleaned line: the APC timestamp prefix and every escape sequence removed, then the carriage
 * returns — the run before a line end is a terminator and is dropped; one inside a line starts an
 * overwrite, of which only the segment after the last is kept.
 */
export function cleanLine(raw: string): string {
	const s = raw.replace(ESCAPE_RE, "").replace(CONTROL_RE, "");
	const body = s.replace(/\r+$/, "");
	return body.includes("\r") ? body.slice(body.lastIndexOf("\r") + 1) : body;
}

/**
 * The log split on line ends — a trailing empty line included, an empty body no lines at all —
 * each line cleaned.
 */
export function cleanLog(body: string): string[] {
	return body === "" ? [] : body.split("\n").map(cleanLine);
}

// --- failure-looking lines --------------------------------------------------------------------------

/** Whole words — a passing verdict read before any failure signal makes the line a passing line, never a failure line. */
export const PASSING_WORDS: readonly string[] = ["PASSED", "passed", "--- PASS", "ok"];
/** An uppercase verdict as a whole word at a line's start (a worker prefix such as `[gw2] ` may come first) or at its end. */
export const VERDICT_WORDS: readonly string[] = ["FAIL", "FAILED", "FAILURE", "ERROR", "ERRORS"];
/** The other strong signals, in the regexes below: `Traceback (most recent call last)`, a line beginning `E `, a raised exception name (a capitalized `…Error`/`…Exception` followed by `:`, `(`, whitespace or the line end — never one a test id names inside `[…]` or before `::`), an `…Error:` message, and a crash or timeout word (docs/api.md lists them). */

const longestFirst = (words: readonly string[]): string => [...words].sort((a, b) => b.length - a.length).join("|");
const VERDICT_ALT = longestFirst(VERDICT_WORDS);
const PASSING_RE = new RegExp(`\\b(?:${longestFirst(PASSING_WORDS.filter((w) => w !== "--- PASS"))})\\b|(?:^|\\s)---\\s*PASS\\b`);
const STRONG_CS_RE = new RegExp(
	[
		`^(?:\\[[^\\]]*\\]\\s*)?(?:${VERDICT_ALT})\\b`,
		`\\b(?:${VERDICT_ALT})\\s*$`,
		"Traceback \\(most recent call last\\)",
		"^E\\s",
		"(?<!\\[)\\b[A-Z][A-Za-z0-9]*(?:Error|Exception)\\b(?!::)(?=[:\\s(]|$)",
		"\\b[A-Za-z_]*Error(?!::):",
		"\\bTimeout",
		"\\bKilled",
		"\\bOOM",
		"\\brc=[1-9]\\d*\\b",
	].join("|"),
);
/** The crash words that read the same in any case — a shell prints `Aborted (core dumped)` capitalized; a test runner may not. `Killed` stays capitalized: a test id may say `killed`. */
const STRONG_CI_RE = /\btimed out\b|\bSegmentation fault\b|\bcore dumped\b|\bAborted\b/i;

/**
 * Read left to right: whichever comes first, a passing verdict or a strong signal, decides the line.
 * A passing verdict first makes a passing line; a strong signal first makes a failure line, and a
 * passing word later in the line — inside a test's name — does not undo that.
 */
export function isFailureLine(line: string): boolean {
	const strong = firstIndex(line, [STRONG_CS_RE, STRONG_CI_RE]);
	if (strong === -1) return false;
	const passing = firstIndex(line, [PASSING_RE]);
	return passing === -1 || strong < passing;
}

function firstIndex(line: string, res: readonly RegExp[]): number {
	let best = -1;
	for (const re of res) {
		const m = re.exec(line);
		if (m !== null && (best === -1 || m.index < best)) best = m.index;
	}
	return best;
}

/** Lines that differ only in numbers, quoted text or long hex runs are one line. */
function collapseKey(s: string): string {
	return s
		.replace(/\b[0-9a-fA-F]{8,}\b/g, "h")
		.replace(/[0-9]+/g, "#")
		.replace(/"[^"]*"|'[^']*'/g, '"…"');
}

// --- the views ----------------------------------------------------------------------------------------

export interface ScoredLine {
	/** The cleaned line's 1-based number. */
	n: number;
	text: string;
}

export interface RenderedLine {
	n: number;
	text: string;
	/** A selected line (a failure-looking line, a match); context and tail lines are not. */
	selected: boolean;
	/** How many lines this one stands for — the repeats collapsed into it. */
	repeat: number;
}

export interface ViewSection {
	title: string;
	/** Blocks of lines, oldest first; under the output cap the oldest block goes first. */
	blocks: RenderedLine[][];
}

export interface LogView {
	kind: "failure" | "match" | "tail";
	/** The pattern, when `match` was the view. */
	pattern?: string;
	/** Lines that qualified — every failure-looking line, or every match, before collapsing. */
	qualified: number;
	/** Distinct lines among the qualified, after collapsing. */
	distinct: number;
	/** Distinct lines dropped for exceeding the cap of the newest — the oldest first. */
	droppedByCap: number;
	sections: ViewSection[];
}

export interface ViewParams {
	/** A validated JavaScript regular expression, as given. */
	match?: string;
	tail?: number;
}

interface Group {
	last: ScoredLine;
	count: number;
}

function collapse(scored: readonly ScoredLine[]): Group[] {
	const byKey = new Map<string, Group>();
	for (const l of scored) {
		const key = collapseKey(l.text);
		const g = byKey.get(key);
		if (g !== undefined) {
			g.count++;
			g.last = l;
		} else byKey.set(key, { last: l, count: 1 });
	}
	return [...byKey.values()].sort((a, b) => a.last.n - b.last.n);
}

/** The newest `cap` distinct lines, oldest dropped first; the groups come back in build order. */
function newest(groups: readonly Group[], cap: number): { kept: Group[]; dropped: number } {
	const dropped = Math.max(0, groups.length - cap);
	return { kept: groups.slice(dropped), dropped };
}

const rendered = (l: ScoredLine, selected: boolean, repeat = 1): RenderedLine => ({ n: l.n, text: l.text, selected, repeat });

/** The default view's failure lines — the newest distinct ones with one line of context before and after, as blocks in build order. */
function failureBlocks(lines: readonly string[], groups: readonly Group[]): RenderedLine[][] {
	return groups.map((g) => {
		const n = g.last.n;
		const block: RenderedLine[] = [];
		if (n > 1) block.push(rendered({ n: n - 1, text: lines[n - 2]! }, false));
		block.push(rendered(g.last, true, g.count));
		if (n < lines.length) block.push(rendered({ n: n + 1, text: lines[n]! }, false));
		return block;
	});
}

/**
 * The three views over the cleaned lines: the default (failure-looking lines with context, then the
 * tail), `match` (the matching lines), or `tail` (the last `tail` lines). Repeats collapse; the
 * newest distinct lines survive the cap, the oldest dropped first.
 */
export function buildView(lines: readonly string[], v: ViewParams): LogView {
	if (v.match !== undefined) {
		const re = new RegExp(v.match);
		const scored: ScoredLine[] = [];
		lines.forEach((text, i) => {
			if (re.test(text)) scored.push({ n: i + 1, text });
		});
		const groups = collapse(scored);
		const { kept, dropped } = newest(groups, FAILURE_LINES_CAP);
		return { kind: "match", pattern: v.match, qualified: scored.length, distinct: groups.length, droppedByCap: dropped, sections: [{ title: "matches", blocks: kept.map((g) => [rendered(g.last, true, g.count)]) }] };
	}
	if (v.tail !== undefined) {
		const start = Math.max(0, lines.length - v.tail);
		const blocks = lines.slice(start).map((text, i) => [rendered({ n: start + i + 1, text }, true)]);
		return { kind: "tail", qualified: blocks.length, distinct: blocks.length, droppedByCap: 0, sections: [{ title: "tail", blocks }] };
	}
	const scored: ScoredLine[] = [];
	lines.forEach((text, i) => {
		if (isFailureLine(text)) scored.push({ n: i + 1, text });
	});
	const groups = collapse(scored);
	const { kept, dropped } = newest(groups, FAILURE_LINES_CAP);
	const tailStart = Math.max(0, lines.length - TAIL_LINES);
	return {
		kind: "failure",
		qualified: scored.length,
		distinct: groups.length,
		droppedByCap: dropped,
		sections: [
			{ title: "failures", blocks: failureBlocks(lines, kept) },
			{ title: "tail", blocks: lines.slice(tailStart).map((text, i) => [rendered({ n: tailStart + i + 1, text }, false)]) },
		],
	};
}

// --- reading ----------------------------------------------------------------------------------------

/** An unexpected status — neither a success nor one this reader knows (1xx, 6xx); declared, never read as anything. */
function unexpectedStatus(url: string, status: number, t: BuildTarget): Refusal {
	return { ok: false, reason: `${url} answered ${status} — neither a success nor a status this reader knows; nothing is shown`, next: `open ${buildPageUrl(t)} in a browser, and report the status — nothing more can be read here` };
}

/** The status class of a summary or jobs response (neither follows a redirect): not public, or transient. */
function statusRefusal(res: HttpResponse, url: string, t: BuildTarget, sameCall: string): Refusal | undefined {
	if (res.status < 200 || res.status > 599) return unexpectedStatus(url, res.status, t);
	if (res.status >= 300 && res.status < 400) return notPublic(url, res.status, ` — a redirect to '${res.location ?? "(no location)"}', not followed`, t);
	if (res.status === 429 || res.status >= 500) return transient(url, res.status, sameCall);
	if (res.status >= 400) return notPublic(url, res.status, "", t);
	return undefined;
}

function notPublic(url: string, status: number, note: string, t: BuildTarget): Refusal {
	return {
		ok: false,
		reason: `${url} answered ${status}${note} — the build does not exist or its pipeline is not public. Reading a non-public pipeline needs membership in that Buildkite organization: the REST API, the Buildkite MCP server and \`bk\` read nothing anonymously either`,
		next: `buildkite(build "${t.org}/${t.pipeline}#${t.number}") with a build of a public pipeline — the browser page ${buildPageUrl(t)} shows whether it renders without a login; a member of the organization reads a private one through the REST API, the MCP server or bk`,
	};
}

function transient(url: string, status: number, sameCall: string): Refusal {
	return { ok: false, reason: `${url} answered ${status} — transient (rate limiting or a server error); the same call can be repeated`, next: `${sameCall} — repeat the same call` };
}

function transportRefusal(e: unknown, url: string, timeoutMs: number, sameCall: string): Refusal {
	const f = e as Partial<HttpFailure> | undefined;
	const kind = f !== null && typeof f === "object" && typeof f.kind === "string" ? f.kind : "network";
	if (kind === "timeout") return { ok: false, reason: `${url} did not answer within ${timeoutMs / 1000} s — the request was abandoned`, next: `${sameCall} — repeat the same call` };
	if (kind === "aborted") return { ok: false, reason: `the call was cancelled before ${url} answered`, next: "nothing to repeat — the call was cancelled; issue it again only if the read is still wanted" };
	const detail = f !== null && typeof f === "object" && typeof f.detail === "string" && f.detail !== "" ? f.detail : e instanceof Error ? e.message : String(e);
	return { ok: false, reason: `${url} could not be read — ${detail}`, next: `${sameCall} — repeat the same call; a failure that persists is this machine's network or the site` };
}

async function getJson(http: HttpFn, signal: AbortSignal | undefined, url: string, t: BuildTarget, sameCall: string): Promise<{ ok: true; json: unknown } | Refusal> {
	let res: HttpResponse;
	try {
		res = await http({ url, timeoutMs: SUMMARY_TIMEOUT_MS }, signal);
	} catch (e) {
		return transportRefusal(e, url, SUMMARY_TIMEOUT_MS, sameCall);
	}
	const r = statusRefusal(res, url, t, sameCall);
	if (r !== undefined) return r;
	let json: unknown;
	try {
		json = JSON.parse(res.body);
	} catch {
		return {
			ok: false,
			reason: `${url} answered ${res.status} with '${res.contentType ?? "no content type"}', not JSON — the build does not exist or its pipeline is not public, or the route changed. Reading a non-public pipeline needs membership in that Buildkite organization: the REST API, the Buildkite MCP server and \`bk\` read nothing anonymously either. What came back starts: ${preview(res.body)}`,
			next: `buildkite(build "${t.org}/${t.pipeline}#${t.number}") with a build of a public pipeline, or open ${buildPageUrl(t)} in a browser; a member of the organization reads a private one through the REST API, the MCP server or bk`,
		};
	}
	return { ok: true, json };
}

/** The job's log: `download.txt`, exactly one redirect followed and only to an `https:` location, `text/plain` or refused. */
async function getLog(http: HttpFn, signal: AbortSignal | undefined, job: JobRecord, t: BuildTarget, sameCall: string): Promise<{ ok: true; res: HttpResponse } | Refusal> {
	const url = `${HOST}${job.basePath}/download.txt`;
	const routeChanged = `open ${buildPageUrl(t)}#${job.id} in a browser — the job's log as Buildkite shows it; the log route changed`;
	const get = async (u: string): Promise<HttpResponse | Refusal> => {
		try {
			return await http({ url: u, timeoutMs: LOG_TIMEOUT_MS }, signal);
		} catch (e) {
			return transportRefusal(e, u, LOG_TIMEOUT_MS, sameCall);
		}
	};
	let res = await get(url);
	if (isRefusal(res)) return res;
	if (res.status >= 300 && res.status < 400) {
		const loc = res.location;
		if (loc === undefined || !/^https:\/\//i.test(loc)) {
			return { ok: false, reason: `${url} answered ${res.status} with a location that is not an https: URL${loc === undefined ? "" : ` — '${preview(loc)}'`}; not followed`, next: routeChanged };
		}
		res = await get(loc);
		if (isRefusal(res)) return res;
		if (res.status >= 300 && res.status < 400) {
			return { ok: false, reason: `the log's redirected location answered ${res.status} with another redirect — exactly one is followed`, next: routeChanged };
		}
	}
	if (res.status < 200 || res.status > 599) return unexpectedStatus(url, res.status, t);
	if (res.status === 429 || res.status >= 500) return transient(url, res.status, sameCall);
	if (res.status >= 400) {
		return { ok: false, reason: `${url} answered ${res.status} — the log route refused: the route may have changed, or this job has no stored log`, next: routeChanged };
	}
	if (res.contentType === undefined || !/^text\/plain\b/i.test(res.contentType)) {
		return { ok: false, reason: `${url} answered ${res.status} with content type '${res.contentType ?? "none"}', not text/plain — an HTML body where a log is expected is a changed route, not a log; nothing is shown`, next: routeChanged };
	}
	return { ok: true, res };
}

// --- the results ------------------------------------------------------------------------------------

export interface LogJob {
	record: JobRecord;
	outcome: Outcome;
}

export type LogResult =
	| { kind: "not-started"; target: BuildTarget; summary: Summary; hasNextPage: boolean; job: LogJob }
	| { kind: "view"; target: BuildTarget; summary: Summary; hasNextPage: boolean; job: LogJob; bytes: number; lines: string[]; view: LogView };

export type BuildkiteResult = JobsResult | LogResult;

/**
 * The whole read: validate (before any request), the summary, the jobs page, then `jobs` or `log` —
 * the job resolved, its log read and cleaned, the view built. Every failure is a refusal with its
 * next step.
 */
export async function readBuild(p: BuildkiteParams, http: HttpFn, signal: AbortSignal | undefined): Promise<{ ok: true; result: BuildkiteResult } | Refusal> {
	const v = validateParams(p);
	if (!v.ok) return v;
	const { target: t, sameCall } = v.params;
	const summaryUrl = `${HOST}/${t.org}/${t.pipeline}/builds/${t.number}.json`;
	const s = await getJson(http, signal, summaryUrl, t, sameCall);
	if (!s.ok) return s;
	const summary = parseSummary(s.json, t, summaryUrl);
	if (!summary.ok) return summary;
	const jobsUrl = `${HOST}${summary.summary.dataPath}/jobs.json`;
	const j = await getJson(http, signal, jobsUrl, t, sameCall);
	if (!j.ok) return j;
	const page = parseJobsPage(j.json, t, jobsUrl);
	if (!page.ok) return page;
	if (v.params.action === "jobs") return { ok: true, result: jobsResult(t, summary.summary, page.page) };
	const r = resolveJob(t, page.page, v.params.job);
	if (!r.ok) return r;
	const outcome = outcomeOf(r.record);
	const job: LogJob = { record: r.record, outcome };
	if (r.record.startedAt === null) {
		return { ok: true, result: { kind: "not-started", target: t, summary: summary.summary, hasNextPage: page.page.hasNextPage, job } };
	}
	const log = await getLog(http, signal, r.record, t, sameCall);
	if (!log.ok) return log;
	const lines = cleanLog(log.res.body);
	const view = buildView(lines, v.params);
	return { ok: true, result: { kind: "view", target: t, summary: summary.summary, hasNextPage: page.page.hasNextPage, job, bytes: log.res.bytes, lines, view } };
}

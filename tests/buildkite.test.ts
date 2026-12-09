import assert from "node:assert/strict";
import {
	CONTEXT_LINES,
	FAILURE_LINES_CAP,
	HOST,
	LOG_TIMEOUT_MS,
	OUTPUT_CAP_BYTES,
	SUMMARY_TIMEOUT_MS,
	TAIL_LINES,
	UUID_RE,
	buildPageUrl,
	buildView,
	buildkiteCall,
	cleanLine,
	cleanLog,
	isFailureLine,
	jobsResult,
	outcomeOf,
	parseJobsPage,
	parseSummary,
	parseTarget,
	readBuild,
	resolveJob,
	shortForm,
	validateParams,
	type BuildTarget,
	type HttpFn,
	type HttpRequest,
	type HttpResponse,
	type JobRecord,
	type Outcome,
	type JobsPage,
	type Refusal,
} from "../src/buildkite.ts";
import { buildkiteJobsBody, buildkiteLogBody, nextHint } from "../src/format.ts";

let failures = 0;
const pending: Promise<void>[] = [];
const t = (name: string, fn: () => void | Promise<void>): void => {
	const fail = (e: unknown): void => {
		failures++;
		console.error(`FAIL - ${name}: ${(e as Error).message}`);
	};
	try {
		const r = fn();
		if (r instanceof Promise) pending.push(r.then(() => console.log(`ok - ${name}`), fail));
		else console.log(`ok - ${name}`);
	} catch (e) {
		fail(e);
	}
};

const ORG = "vllm";
const PIPE = "vllm-omni-amd-ci";
const N = 18029;
const T: BuildTarget = { org: ORG, pipeline: PIPE, number: N };
const ID1 = "01a234c0-54e8-4ee1-9c49-ba96e49e5f01";
const ID2 = "01a234c0-54e8-4f70-874b-422fc8b9aab1";
const ID3 = "01a234c0-5500-472d-a0bb-5b856d7c221d";

// --- fixtures -------------------------------------------------------------------------------

interface JobJson {
	id: string;
	name: string;
	state: string;
	passed: boolean;
	soft_failed: boolean;
	exit_status: number | null;
	retried_in_job_uuid: string | null;
	started_at: string | null;
	finished_at: string | null;
	timed_out_at: string | null;
	canceled_at: string | null;
	agent_name: string | null;
	command: string;
	stack_errored: boolean;
	stack_error_detail: string | null;
	base_path: string;
	[key: string]: unknown;
}

/** A job record as the public jobs route returns it — a passing script job unless overridden; `base_path` follows the id. */
function job(over: Partial<JobJson> = {}): JobJson {
	const base: JobJson = {
		id: ID1,
		name: "mi300_1: Simple · Engine&Entrypoints Test",
		state: "finished",
		passed: true,
		soft_failed: false,
		exit_status: 0,
		retried_in_job_uuid: null,
		retries_count: 0,
		started_at: "2026-12-02T03:15:40.000Z",
		finished_at: "2026-12-02T03:40:00.000Z",
		timed_out_at: null,
		canceled_at: null,
		agent_name: "mi300-1",
		command: "bash .buildkite/amd/scripts/run-test.sh",
		stack_errored: false,
		stack_error_detail: null,
		base_path: "",
		path: "",
		type: "script",
	};
	const j = { ...base, ...over };
	j.base_path = `/organizations/${ORG}/pipelines/${PIPE}/builds/${N}/jobs/${j.id}`;
	j.path = `/${ORG}/${PIPE}/builds/${N}#${j.id}`;
	return j;
}

function summaryJson(over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		state: "failed",
		number: N,
		build_data_base_path: `/${ORG}/${PIPE}/builds/${N}/data`,
		branch_name: "zhtmike:duplex-action-capture-contract",
		commit_id: "23c3150d54c693b2617d8d0497cf3993669197fd",
		started_at: "2026-12-02T03:15:28.296Z",
		finished_at: "2026-12-02T03:44:05.039Z",
		pull_request: { id: "11493", number: null, url: "https://github.com/vllm-project/vllm-omni/pull/11493" },
		not_run_reason: null,
		statistics: { jobs_count: 53, jobs_failed_count: 2 },
		jobs: [],
		steps: [],
		...over,
	};
}

const SUMMARY_URL = `${HOST}/${ORG}/${PIPE}/builds/${N}.json`;
const JOBS_URL = `${HOST}/${ORG}/${PIPE}/builds/${N}/data/jobs.json`;
const LOG_URL = (id: string) => `${HOST}/organizations/${ORG}/pipelines/${PIPE}/builds/${N}/jobs/${id}/download.txt`;

type Route = HttpResponse | ((req: HttpRequest) => HttpResponse | Promise<HttpResponse>);
const res = (status: number, body: string, headers: { contentType?: string; location?: string } = {}): HttpResponse => ({ status, body, bytes: body.length, contentType: headers.contentType, location: headers.location });
const json = (v: unknown): HttpResponse => res(200, JSON.stringify(v), { contentType: "application/json; charset=utf-8" });

/** An HTTP double over a URL table, recording every request; an unknown URL throws — the test then fails loud. */
function fakeHttp(routes: Record<string, Route>, onRequest?: (req: HttpRequest) => void): { http: HttpFn; requests: HttpRequest[] } {
	const requests: HttpRequest[] = [];
	const http: HttpFn = async (req) => {
		requests.push(req);
		onRequest?.(req);
		const route = routes[req.url];
		if (route === undefined) throw new Error(`no route for ${req.url}`);
		return typeof route === "function" ? route(req) : route;
	};
	return { http, requests };
}

function amdJobs(): JobJson[] {
	const passed = Array.from({ length: 51 }, (_, i) => job({ id: `01a234c0-5${(490 + i).toString(16).padStart(3, "0")}-4ccd-895c-2a590e1b3c0${i % 10}`, name: `mi300_1: Suite ${i}` }));
	const failed1 = job({ id: ID1, name: "mi300_1: Simple · Engine&Entrypoints Test", passed: false, exit_status: 1, command: "pytest tests/engine tests/entrypoints" });
	const failed2 = job({ id: ID2, name: "mi300_1: Simple · Other Test · Shard 1/2", passed: false, exit_status: 1, command: "pytest tests/other --shard 1/2" });
	return [...passed.slice(0, 20), failed1, ...passed.slice(20, 40), failed2, ...passed.slice(40)];
}

const apc = (ms: number): string => `\x1b_bk;t=${1700000000000 + ms}\x07`;
const CR = "\r";

/** A raw Buildkite log as the download route serves it: APC timestamp on every line, `\r\r\n` ends, SGR color, an inner-CR overwrite. */
function rawLog(cleaned: (string | { overwrite: string[] })[]): string {
	return cleaned
		.map((l, i) => {
			const body = typeof l === "string" ? l : l.overwrite.join("\r");
			return `${apc(i)}${body}\r\r\n`;
		})
		.join("");
}

const AMD_FAILED = [
	'FAILED tests/engine/test_orchestrator.py::test_orchestrator_base_init[a] - TypeError: OrchestratorBase.__init__() missing 1 required keyword-only argument: \'stage_metadata\'',
	'FAILED tests/engine/test_orchestrator.py::test_orchestrator_base_init[b] - TypeError: OrchestratorBase.__init__() missing 1 required keyword-only argument: \'stage_metadata\'',
	"FAILED tests/engine/test_orchestrator.py::test_orchestrator_base_init[c] - TypeError: OrchestratorBase.__init__() missing 1 required keyword-only argument: 'stage_metadata'",
	'FAILED tests/engine/test_orchestrator.py::test_orchestrator_base_init[d] - TypeError: OrchestratorBase.__init__() missing 1 required keyword-only argument: \'stage_metadata\'',
	"FAILED tests/engine/test_orchestrator.py::test_orchestrator_base_init[e] - TypeError: OrchestratorBase.__init__() missing 1 required keyword-only argument: 'stage_metadata'",
];
const AMD_NOISE = [
	"\x1b[90m$\x1b[0m cd /var/lib/buildkite-agent/builds/mi300-1/vllm/vllm-omni-amd-ci",
	"# HF_TOKEN added",
	"tests/engine/test_orchestrator.py::test_parameters_passed_through PASSED",
	"[gw2] PASSED tests/other/test_x.py::test_error_handling",
	"[gw3] PASSED tests/other/test_x.py::test_timeout_behaviour",
	"collected 1200 items",
];

// --- the target ------------------------------------------------------------------------------

t("every accepted target form parses; the short form and the URL agree; the fragment selects a job", () => {
	const forms = [
		`https://buildkite.com/${ORG}/${PIPE}/builds/${N}`,
		`https://buildkite.com/${ORG}/${PIPE}/builds/${N}/steps`,
		`https://buildkite.com/${ORG}/${PIPE}/builds/${N}?foo=bar`,
		`http://buildkite.com/${ORG}/${PIPE}/builds/${N}#`,
		`buildkite.com/${ORG}/${PIPE}/builds/${N}`,
		`www.buildkite.com/${ORG}/${PIPE}/builds/${N}/`,
		`  https://buildkite.com/${ORG}/${PIPE}/builds/${N}  `,
		`${ORG}/${PIPE}#${N}`,
	];
	for (const f of forms) {
		const r = parseTarget(f);
		assert.equal(r.ok, true, f);
		if (r.ok) assert.deepEqual(r.target, T, f);
	}
	const upper = parseTarget(`https://buildkite.com/VLLM/VLLM-Omni-AMD-CI/builds/${N}`);
	assert.equal(upper.ok && upper.target.org === "vllm" && upper.target.pipeline === PIPE, true); // slugs are lowercase
	const frag = parseTarget(`https://buildkite.com/${ORG}/${PIPE}/builds/${N}#${ID1.toUpperCase()}`);
	assert.equal(frag.ok, true);
	if (frag.ok) assert.deepEqual(frag.target, { ...T, jobId: ID1 });
	assert.equal(shortForm(T), `${ORG}/${PIPE}#${N}`);
	assert.equal(buildPageUrl(T), `https://buildkite.com/${ORG}/${PIPE}/builds/${N}`);
});

t("a non-build input refuses naming the accepted forms, before any request; a non-uuid fragment refuses too", () => {
	for (const bad of ["", "   ", "https://github.com/vllm-project/vllm-omni/pull/11493", `https://buildkite.com/${ORG}/${PIPE}`, `https://buildkite.com/${ORG}/${PIPE}/builds/`, `https://buildkite.com/${ORG}/${PIPE}/builds/twelve`, `${ORG}/${PIPE}`, `${ORG}/${PIPE}#twelve`, `${ORG}#${N}`, `buildkite.com.evil/${ORG}/${PIPE}/builds/${N}`]) {
		const r = parseTarget(bad);
		assert.equal(r.ok, false, bad);
		if (!r.ok) {
			assert.match(r.reason, /Accepted forms: the build page URL `https:\/\/buildkite\.com\/<org>\/<pipeline>\/builds\/<n>`/);
			assert.match(r.reason, /short form `<org>\/<pipeline>#<n>` that results print/);
			assert.match(r.next, /^buildkite\(build "<org>\/<pipeline>#<n>"\)/);
		}
	}
	const f = parseTarget(`https://buildkite.com/${ORG}/${PIPE}/builds/${N}#not-a-uuid`);
	assert.equal(f.ok, false);
	if (!f.ok) {
		assert.match(f.reason, /the URL fragment '#not-a-uuid' is not a job id/);
		assert.match(f.next, /^buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "<a job id or a unique name substring>"\) — or drop the fragment$/);
	}
});

// --- parameters ----------------------------------------------------------------------------------

const SHORT = `${ORG}/${PIPE}#${N}`;
const CALL = `buildkite(build "${SHORT}", action "jobs")`; // the same call, as hints render it

t("validateParams: jobs is the default; the same call renders the short form", () => {
	const v = validateParams({ build: `https://buildkite.com/${ORG}/${PIPE}/builds/${N}` });
	assert.equal(v.ok, true);
	if (v.ok) {
		assert.equal(v.params.action, "jobs");
		assert.equal(v.params.sameCall, CALL);
	}
	const l = validateParams({ build: `${ORG}/${PIPE}#${N}`, action: "log", job: ID1, match: "^FAILED", tail: undefined });
	assert.equal(l.ok, true);
	if (l.ok) {
		assert.equal(l.params.match, "^FAILED");
		assert.equal(l.params.sameCall, `buildkite(build "${ORG}/${PIPE}#${N}", action "log", job "${ID1}", match "^FAILED")`);
	}
});

t("validateParams refuses: an unknown action, a misdirected parameter (naming the action that reads it), both views, an empty job, a bad regex, a bad tail", () => {
	const check = (p: Parameters<typeof validateParams>[0], re: RegExp, nextRe: RegExp): void => {
		const r = validateParams(p);
		assert.equal(r.ok, false, JSON.stringify(p));
		if (!r.ok) {
			assert.match(r.reason, re);
			assert.match(r.next, nextRe);
		}
	};
	check({ build: SHORT, action: "compare" }, /action 'compare' is not one of: jobs, log/, /^buildkite\(build "vllm\/vllm-omni-amd-ci#18029"\) — jobs is the default/);
	check({ build: SHORT, action: "jobs", job: ID1, tail: 5 }, /job, tail serve action log — action jobs reads only build/, /^buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "01a234c0-54e8-4ee1-9c49-ba96e49e5f01", tail 5\) — the call that reads job, tail$/);
	check({ build: SHORT, action: "log", match: "x", tail: 5 }, /match and tail are two different views of the log — pass one/, /^buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "<job>", match "x"\) — or the same call with tail 5 alone$/);
	check({ build: SHORT, action: "log", job: "  " }, /job is empty — pass a job id, or a name substring unique among the build's jobs, or drop the parameter/, /or drop the parameter\]?$|or drop the parameter$/);
	check({ build: SHORT, action: "log", match: "(" }, /match '\(' is not a valid regular expression \(JavaScript syntax\) — /, /^buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "<job>", match "<a valid JavaScript regular expression>"\)$/);
	check({ build: SHORT, action: "log", match: "" }, /match is empty — pass a regular expression \(JavaScript syntax\)/, /match "<pattern>"\)$/);
	check({ build: SHORT, action: "log", tail: 0 }, /tail '0' is not a whole number of lines ≥ 1/, /tail <lines>\)$/);
	check({ build: SHORT, action: "log", tail: 1.5 }, /tail '1\.5' is not a whole number of lines ≥ 1/, /tail <lines>\)$/);
	check({ build: "nonsense" }, /is not a Buildkite build address/, /^buildkite\(build "<org>\/<pipeline>#<n>"\)/);
});

// --- shape checks ---------------------------------------------------------------------------------

t("parseSummary reads the build's line; the pull request comes from pull_request.id; the paths are validated against the target", () => {
	const r = parseSummary(summaryJson(), T, SUMMARY_URL);
	assert.equal(r.ok, true);
	if (r.ok) {
		assert.equal(r.summary.pullRequest, "#11493");
		assert.equal(r.summary.state, "failed");
		assert.equal(r.summary.dataPath, `/${ORG}/${PIPE}/builds/${N}/data`);
		assert.equal(r.summary.notRunReason, null);
	}
	const prNumber = parseSummary(summaryJson({ pull_request: { id: null, number: 11672 } }), T, SUMMARY_URL);
	assert.equal(prNumber.ok && prNumber.summary.pullRequest, "#11672");
	const prUrl = parseSummary(summaryJson({ pull_request: { url: "https://github.com/x/y/pull/7" } }), T, SUMMARY_URL);
	assert.equal(prUrl.ok && prUrl.summary.pullRequest, "https://github.com/x/y/pull/7");
	const noPr = parseSummary(summaryJson({ pull_request: null, started_at: null, finished_at: null, branch_name: null }), T, SUMMARY_URL);
	assert.equal(noPr.ok && noPr.summary.startedAt, null);
	const trailing = parseSummary(summaryJson({ build_data_base_path: `/${ORG}/${PIPE}/builds/${N}/data/` }), T, SUMMARY_URL);
	assert.equal(trailing.ok, true);
});

t("parseSummary refuses another build's summary, a path outside the target's shape, and mistyped fields — naming what came back", () => {
	const other = parseSummary(summaryJson({ number: 18030 }), T, SUMMARY_URL);
	assert.equal(other.ok, false);
	if (!other.ok) assert.match(other.reason, /is for build 18030, not 18029 — the address and the answer disagree/);
	const path = parseSummary(summaryJson({ build_data_base_path: "/someone/else/builds/18029/data" }), T, SUMMARY_URL);
	assert.equal(path.ok, false);
	if (!path.ok) {
		assert.match(path.reason, /carries `build_data_base_path` '\/someone\/else\/builds\/18029\/data' — not '\/vllm\/vllm-omni-amd-ci\/builds\/18029\/data': a path from a response is requested only in the shape of the already-validated slugs and build number/);
		assert.match(path.next, /^open https:\/\/buildkite\.com\/vllm\/vllm-omni-amd-ci\/builds\/18029 in a browser — the data route changed shape; nothing more can be read anonymously — report it$/);
	}
	const typed = parseSummary(summaryJson({ state: 5 }), T, SUMMARY_URL);
	assert.equal(typed.ok, false);
	if (!typed.ok) assert.match(typed.reason, /the build summary at .*\.json carries no `state` of the expected shape — came back: \{"state":5,/);
	assert.equal(parseSummary([], T, SUMMARY_URL).ok, false);
	assert.equal(parseSummary("x", T, SUMMARY_URL).ok, false);
	const branch = parseSummary(summaryJson({ branch_name: 7 }), T, SUMMARY_URL);
	assert.equal(branch.ok, false);
	if (!branch.ok) assert.match(branch.reason, /carries no `branch_name`/);
});

t("parseJobsPage reads records and has_next_page; a missing or mistyped read-field refuses naming the record and the field", () => {
	const page = parseJobsPage({ has_next_page: false, has_previous_page: false, records: [job(), job({ id: ID2 })] }, T, JOBS_URL);
	assert.equal(page.ok, true);
	if (page.ok) {
		assert.equal(page.page.records.length, 2);
		assert.equal(page.page.hasNextPage, false);
		assert.equal(page.page.records[0]!.command, "bash .buildkite/amd/scripts/run-test.sh");
	}
	const missingState = parseJobsPage({ has_next_page: false, records: [job(), job({ id: ID2, state: undefined as unknown as string })] }, T, JOBS_URL);
	assert.equal(missingState.ok, false);
	if (!missingState.ok) assert.match(missingState.reason, /the jobs response's record 1 carries no `state` of the expected shape — came back: \{/);
	const wrongPath = parseJobsPage({ has_next_page: false, records: [{ ...job(), base_path: "/organizations/vllm/pipelines/other/builds/18029/jobs/" + ID1 }] }, T, JOBS_URL);
	assert.equal(wrongPath.ok, false);
	if (!wrongPath.ok) assert.match(wrongPath.reason, /record 0 carries `base_path` '\/organizations\/vllm\/pipelines\/other\/builds\/18029\/jobs\/01a234c0-54e8-4ee1-9c49-ba96e49e5f01' — not '\/organizations\/vllm\/pipelines\/vllm-omni-amd-ci\/builds\/18029\/jobs\/01a234c0-54e8-4ee1-9c49-ba96e49e5f01': the log route is requested only in the shape of the already-validated slugs, build number and job id/);
	const badExit = parseJobsPage({ has_next_page: false, records: [job({ exit_status: "1" as unknown as number })] }, T, JOBS_URL);
	assert.equal(badExit.ok, false);
	if (!badExit.ok) assert.match(badExit.reason, /record 0 carries no `exit_status` of the expected shape/);
	const absentDisplay = parseJobsPage({ has_next_page: false, records: [job({ agent_name: undefined, command: undefined, stack_error_detail: undefined } as unknown as Partial<JobJson>)] }, T, JOBS_URL);
	assert.equal(absentDisplay.ok, true);
	if (absentDisplay.ok) {
		assert.equal(absentDisplay.page.records[0]!.agentName, null);
		assert.equal(absentDisplay.page.records[0]!.command, null);
	}
	assert.equal(parseJobsPage({ records: [] }, T, JOBS_URL).ok, false); // no has_next_page
	assert.equal(parseJobsPage({ has_next_page: "no", records: [] }, T, JOBS_URL).ok, false);
	assert.equal(parseJobsPage({ has_next_page: false, records: {} }, T, JOBS_URL).ok, false);
	const notObj = parseJobsPage({ has_next_page: false, records: ["x"] }, T, JOBS_URL);
	assert.equal(notObj.ok, false);
	if (!notObj.ok) assert.match(notObj.reason, /record 0 is not a JSON object — came back: x/);
	const badId = parseJobsPage({ has_next_page: false, records: [job({ id: "not-a-uuid" })] }, T, JOBS_URL);
	assert.equal(badId.ok, false);
	if (!badId.ok) assert.match(badId.reason, /record 0 carries id 'not-a-uuid' — not a job uuid/);
});

// --- classification ------------------------------------------------------------------------------

function rec(over: Partial<JobJson>): JobRecord {
	const r = parseJobsPage({ has_next_page: false, records: [job(over)] }, T, JOBS_URL);
	if (!r.ok) throw new Error(r.reason);
	return r.page.records[0]!;
}

t("the classification from fixture records — every outcome, in the reading order", () => {
	assert.deepEqual(outcomeOf(rec({})), { kind: "passed" });
	assert.deepEqual(outcomeOf(rec({ passed: false, exit_status: 1 })), { kind: "failed" });
	assert.deepEqual(outcomeOf(rec({ passed: false, soft_failed: true, exit_status: 134 })), { kind: "soft-failed" });
	assert.deepEqual(outcomeOf(rec({ state: "timed_out", passed: false, exit_status: -1, timed_out_at: "2026-12-02T03:40:00.000Z" })), { kind: "timed-out" });
	assert.deepEqual(outcomeOf(rec({ state: "waiting_failed", passed: false, exit_status: null, started_at: null, agent_name: null, finished_at: null })), { kind: "never-ran" });
	assert.deepEqual(outcomeOf(rec({ state: "canceled", passed: false, exit_status: null, started_at: null, finished_at: null, canceled_at: "2026-12-02T06:13:46.878Z" })), { kind: "canceled" });
	assert.deepEqual(outcomeOf(rec({ state: "finished", passed: false, exit_status: -1, started_at: null, stack_errored: true, stack_error_detail: "Kubernetes rejected the podSpec" })), { kind: "errored-before-running" });
	// the order: canceled outranks stack_errored; stack_errored outranks soft-failed and finished
	assert.deepEqual(outcomeOf(rec({ state: "canceled", passed: false, stack_errored: true })), { kind: "canceled" });
	assert.deepEqual(outcomeOf(rec({ state: "finished", passed: false, soft_failed: true, stack_errored: true })), { kind: "errored-before-running" });
	for (const s of ["running", "reserved", "scheduled", "pending"]) assert.deepEqual(outcomeOf(rec({ state: s, passed: false, exit_status: null, started_at: s === "running" ? "2026-12-02T03:15:40.000Z" : null })), { kind: "in-flight", state: s }, s);
	assert.deepEqual(outcomeOf(rec({ state: "broken", passed: false })), { kind: "unknown", state: "broken" });
	assert.deepEqual(outcomeOf(rec({ state: "stack_errored", passed: false, stack_errored: false })), { kind: "errored-before-running" });
});

t("jobsResult: counts come from the records, not statistics; the attempt rule; the list is every non-passing, in-flight and unknown job in build order", () => {
	const superseded = job({ id: ID3, name: "Simple Test · Shard 1/5", passed: false, exit_status: -1, started_at: null, stack_errored: true, retried_in_job_uuid: ID1 });
	const records = [
		job({ id: "01a234c0-0000-4000-8000-000000000001" }),
		superseded,
		job({ id: "01a234c0-0000-4000-8000-000000000002", name: "b", state: "running", passed: false, exit_status: null }),
		job({ id: "01a234c0-0000-4000-8000-000000000003", name: "c", passed: false, exit_status: 1 }),
		job({ id: "01a234c0-0000-4000-8000-000000000004", name: "d", state: "broken", passed: false }),
		job({ id: "01a234c0-0000-4000-8000-000000000005", name: "e" }),
		job({ id: "01a234c0-0000-4000-8000-000000000006", name: "f", state: "timed_out", passed: false }),
	];
	const page = parseJobsPage({ has_next_page: false, records }, T, JOBS_URL);
	assert.equal(page.ok, true);
	const summary = parseSummary(summaryJson({ statistics: { jobs_count: 65, jobs_failed_count: 54 } }), T, SUMMARY_URL);
	assert.equal(summary.ok, true);
	if (!page.ok || !summary.ok) return;
	const r = jobsResult(T, summary.summary, page.page);
	assert.deepEqual(r.counts, { passed: 2, didNotPass: 2, inFlight: 1, unknown: 1, superseded: 1 });
	assert.deepEqual(
		r.listed.map((l) => l.record.id),
		["01a234c0-0000-4000-8000-000000000002", "01a234c0-0000-4000-8000-000000000003", "01a234c0-0000-4000-8000-000000000004", "01a234c0-0000-4000-8000-000000000006"],
	);
	assert.deepEqual(
		r.listed.map((l) => l.index),
		[2, 3, 4, 6],
	);
});

// --- job resolution --------------------------------------------------------------------------------

/** An agent-stack error as Buildkite records it: the first line quotes the job it names, the rest is the rejected podSpec. */
const detail = (id: string): string =>
	`Kubernetes rejected the podSpec built by agent-stack-k8s: failed to create job: jobs.batch "buildkite-${id}" is forbidden: ValidatingAdmissionPolicy 'l4-isolated-jobs' with binding 'l4-isolated-jobs' denied request: L4 jobs must target the explicitly checked recovery nodes\n\nmetadata:\n  annotations:\n    buildkite.com/build-branch: x\n  labels:\n    …`;
const FINAL = job({ id: ID1, name: "Simple Test · Shard 1/5", passed: false, exit_status: -1, retries_count: 1 });
const FIRST_ATTEMPT = job({ id: ID3, name: "Simple Test · Shard 1/5", passed: false, exit_status: -1, retried_in_job_uuid: ID1 });
const pageOf = (...records: JobJson[]): JobsPage => {
	const p = parseJobsPage({ has_next_page: false, records }, T, JOBS_URL);
	if (!p.ok) throw new Error(p.reason);
	return p.page;
};

t("a log by a retried job's name resolves to its final attempt; a superseded attempt is reached only by id; the fragment wins", () => {
	const page = pageOf(FIRST_ATTEMPT, FINAL);
	const byName = resolveJob(T, page, "shard 1/5");
	assert.equal(byName.ok, true);
	if (byName.ok) assert.equal(byName.record.id, ID1);
	const byId = resolveJob(T, page, ID3);
	assert.equal(byId.ok, true);
	if (byId.ok) assert.equal(byId.record.id, ID3);
	const byFrag = resolveJob({ ...T, jobId: ID3 }, page, ID1);
	assert.equal(byFrag.ok, true);
	if (byFrag.ok) assert.equal(byFrag.record.id, ID3);
	const implied = resolveJob(T, page, undefined);
	assert.equal(implied.ok, true);
	if (implied.ok) assert.equal(implied.record.id, ID1); // exactly one job did not pass — the final attempt
});

t("job resolution refuses: an id not in the build, no match, an ambiguous substring, and no job named when none or several did not pass — each listing candidates with ids and calls", () => {
	const page = pageOf(job({ id: "01a234c0-0000-4000-8000-000000000001", name: "mi300_1: A" }), job({ id: "01a234c0-0000-4000-8000-000000000002", name: "mi300_2: A · Shard 1/2", passed: false }), job({ id: "01a234c0-0000-4000-8000-000000000003", name: "mi300_2: A · Shard 2/2", passed: false }));
	const notIn = resolveJob(T, page, "01a25395-6985-4f35-b72d-b390defafb6c");
	assert.equal(notIn.ok, false);
	if (!notIn.ok) {
		assert.match(notIn.reason, /job id '01a25395-6985-4f35-b72d-b390defafb6c' is not in vllm\/vllm-omni-amd-ci#18029 — the build's jobs:\n  mi300_1: A — 01a234c0-0000-4000-8000-000000000001/);
		assert.match(notIn.next, /^buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "01a234c0-0000-4000-8000-000000000001"\) — or the same call with another job's id above$/);
	}
	const none = resolveJob(T, page, "nope");
	assert.equal(none.ok, false);
	if (!none.ok) assert.match(none.reason, /no job of vllm\/vllm-omni-amd-ci#18029 is named with 'nope' — the build's jobs:/);
	const ambiguous = resolveJob(T, page, "Shard");
	assert.equal(ambiguous.ok, false);
	if (!ambiguous.ok) {
		assert.match(ambiguous.reason, /'Shard' names 2 jobs of vllm\/vllm-omni-amd-ci#18029 — a name substring must be unique \(a superseded attempt is reached by its id\):/);
		assert.equal(ambiguous.next, `buildkite(build "vllm/vllm-omni-amd-ci#18029", action "log", job "01a234c0-0000-4000-8000-000000000002"); buildkite(build "vllm/vllm-omni-amd-ci#18029", action "log", job "01a234c0-0000-4000-8000-000000000003")`);
	}
	const several = resolveJob(T, page, undefined);
	assert.equal(several.ok, false);
	if (!several.ok) assert.match(several.reason, /2 jobs did not pass, so no log is implied — name one by id or by a name substring:/);
	const passed = pageOf(job({ id: "01a234c0-0000-4000-8000-000000000001" }));
	const zero = resolveJob(T, passed, undefined);
	assert.equal(zero.ok, false);
	if (!zero.ok) {
		assert.match(zero.reason, /no job did not pass, so no log is implied — name a job by id or by a name substring unique among the build's jobs:/);
		assert.match(zero.next, /^buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "<a job id or a unique name substring above>"\)$/);
	}
	const many = pageOf(...Array.from({ length: 62 }, (_, i) => job({ id: `01a234c0-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `j${i}`, passed: false })));
	const capped = resolveJob(T, many, undefined);
	assert.equal(capped.ok, false);
	if (!capped.ok) {
		assert.match(capped.reason, /… and 2 more$/);
		assert.match(capped.next, /; … the same call with the other ids above$/);
		assert.equal(capped.next.split("buildkite(").length - 1, 60);
	}
});

// --- log cleaning ----------------------------------------------------------------------------------

t("cleanLine removes the APC timestamp and escape sequences; the CR run before a line end is a terminator, an inner CR an overwrite", () => {
	assert.equal(cleanLine(`${apc(1)}\x1b[90m$\x1b[0m cd /workspace\r\r`), "$ cd /workspace");
	assert.equal(cleanLine(`${apc(2)}\x1b[31m✕ Error: The command exited with status 1\x1b[0m\r`), "✕ Error: The command exited with status 1");
	assert.equal(cleanLine("A\rB\r\r"), "B");
	assert.equal(cleanLine("progress 10%\rprogress 20%\rprogress 30%\r\r"), "progress 30%");
	assert.equal(cleanLine("no overwrite\r\r"), "no overwrite");
	assert.equal(cleanLine("\x1b]8;;https://x\x07link\x1b]8;;\x07\ttab\x07"), "link\ttab");
	assert.equal(cleanLine("plain"), "plain");
	assert.equal(cleanLine(""), "");
	assert.equal(cleanLine("\r\r"), "");
});

t("cleanLog splits on line ends, a trailing empty line included; an empty body has no lines", () => {
	const lines = cleanLog(rawLog(["a", "b"]));
	assert.deepEqual(lines, ["a", "b", ""]);
	assert.deepEqual(cleanLog(""), []);
	assert.deepEqual(cleanLog("a"), ["a"]);
});

// --- the verdict rule -----------------------------------------------------------------------------

t("the left-to-right verdict rule: a failure line whose test name carries a passing word is selected; a passing result line never is", () => {
	for (const yes of [
		"FAILED tests/engine/test_orchestrator.py::test_parameters_passed_through - TypeError: missing 'stage_metadata'",
		"[gw2] FAILED tests/x.py::test_y",
		"FAILED tests/x.py::test_y",
		"FAIL xpu dispatch (no card) (360s, rc=124)",
		"tests/xpu/test_dispatch.py::test_no_card FAIL xpu dispatch (no card) (360s, rc=124)",
		"ERROR tests/x.py::test_y - FileNotFoundError",
		"Traceback (most recent call last):",
		"E   AssertionError: assert 1 == 2",
		"E   ",
		"tests/x.py:12: ValueError: bad value",
		"Error: [Errno 17] File exists: '/fsx/hf_cache/x'",
		"Could not cache non-existence of file. Will ignore error and continue. Error: [Errno 17] File exists: /x",
		"FAILED tests/x.py::test_y[a \"b\"] - TypeError: 1",
		"RuntimeError: CUDA error: out of memory",
		"Killed",
		"bash: line 1: 12345 Aborted (core dumped)",
		"/path/x: Segmentation fault",
		"+++ Timeout +++",
		"test_x timed out after 360s",
		"OOMKilled",
		"rc=1",
		"[gw2] ERROR tests/x.py::test_y",
		"ERRORS at teardown",
		"FAILURE",
		"raise RuntimeError(\"sampler failed\")",
		"(MainProcess pid=245) ERROR 12-02 03:42:30 [stage_pool.py:2332] asyncio.exceptions.CancelledError",
		"tests/engine/test_orchestrator_dit_load_lifecycle.py:100: TypeError",
	]) assert.equal(isFailureLine(yes), true, yes);
	for (const no of [
		"[gw2] PASSED tests/x.py::test_y",
		"tests/x.py::test_y PASSED",
		"PASSED tests/x.py::test_error_handling",
		"passed",
		"--- PASS: TestX (0.00s)",
		"ok  \texample.com/pkg\t0.1s",
		"[gw3] PASSED tests/x.py::test_timeout_behaviour",
		"PASSED tests/x.py::test_y[a \"b\"] - TypeError: 1",
		"collected 1200 items",
		"rc=0",
		"error: lowercase is not a verdict",
		"tests/x.py::test_ok_passed_through",
		"# HF_TOKEN added",
		"",
		"SKIPPED tests/x.py::test_y",
		// a test id naming an exception is not a raised one
		"tests/engine/test_orchestrator_input_cache.py::test_rollback_preserves_outstanding_shm_media[ValueError] --- Running test: test_rollback_preserves_outstanding_shm_media",
		"tests/diffusion/attention/test_selector.py::test_sparse_platform_preserves_adapter_errors[RuntimeError]@file:/workspace/vllm-omni/tests/diffusion/attention/test_selector.py",
		"tests/diffusion/test_uniproc_executor.py::test_execute_request_keeps_error_metadata[error0-400-BadRequestError]",
		"[gw2] PASSED tests/x.py::test_y[TimeoutError]",
		"tests/buildkite/test_amd_gap_07_merge.py::test_gap_07_execution_guard[killed-connectors-2]@file:/workspace/vllm-omni/tests/buildkite/test_amd_gap_07_merge.py",
	]) assert.equal(isFailureLine(no), false, no);
});

// --- the views ------------------------------------------------------------------------------------

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const twoLetters = (i: number): string => LETTERS[Math.floor(i / LETTERS.length)]! + LETTERS[i % LETTERS.length]!;

/** A cleaned log with: noise, 24 repeats of one benign warning, passing tests with error-ish names, three numbered FAILED variants, 45 distinct failure lines, one long line, then a tail. */
function sampleLog(): string[] {
	const out: string[] = [];
	out.push(...AMD_NOISE);
	for (let i = 0; i < 24; i++) out.push(`Could not cache non-existence of file. Will ignore error and continue. Error: [Errno 17] File exists: /fsx/hf_cache/models--x/blobs/${1000 + i}`);
	out.push("FAILED tests/a.py::test_n[1]", "FAILED tests/a.py::test_n[2]", "FAILED tests/a.py::test_n[3]");
	for (let i = 0; i < 45; i++) out.push(`FAILED tests/suite_${twoLetters(i)}.py::test_x - AssertionError: ${twoLetters(i)}`);
	out.push(`E   ${"x".repeat(1500)}`);
	for (let i = 0; i < 40; i++) out.push(`tail line ${twoLetters(i)}`);
	return out;
}

t("the default view: repeats collapse (×N), the newest distinct survive the cap with the oldest dropped first, one line of context each, then the tail", () => {
	const lines = sampleLog();
	const v = buildView(lines, {});
	assert.equal(v.kind, "failure");
	assert.equal(v.qualified, 24 + 3 + 45 + 1);
	assert.equal(v.distinct, 1 + 1 + 45 + 1);
	assert.equal(v.droppedByCap, v.distinct - FAILURE_LINES_CAP);
	const [failures, tail] = v.sections;
	assert.equal(failures!.title, "failures");
	assert.equal(failures!.blocks.length, FAILURE_LINES_CAP);
	// the oldest groups go first: the benign repeats (lines 8–31) and the numbered variants (32–34) — both dropped
	const keptNs = failures!.blocks.map((b) => b[CONTEXT_LINES]!.n);
	assert.equal(keptNs[0], 6 + 24 + 3 + 6 + 1); // 45 distinct lines at 34..78: the first 6 dropped → first kept is line 40 (1-based)
	assert.equal(keptNs.at(-1), 6 + 24 + 3 + 45 + 1); // the long line
	// one line of context before and after
	const first = failures!.blocks[0]!;
	assert.equal(first.length, 3);
	assert.equal(first[0]!.selected, false);
	assert.equal(first[0]!.n, keptNs[0]! - 1);
	assert.equal(first[2]!.n, keptNs[0]! + 1);
	assert.equal(tail!.blocks.length, TAIL_LINES);
	assert.equal(tail!.blocks[0]![0]!.n, lines.length - TAIL_LINES + 1);
	assert.equal(tail!.blocks.at(-1)![0]!.n, lines.length);
	assert.equal(tail!.blocks[0]![0]!.selected, false);
});

t("the default view on a log with no failure line selects nothing", () => {
	const v = buildView(["a", "b", "PASSED tests/x.py::test_y"], {});
	assert.equal(v.kind, "failure");
	assert.equal(v.qualified, 0);
	assert.equal(v.sections[0]!.blocks.length, 0);
	assert.equal(v.sections[1]!.blocks.length, 3);
});

t("the collapse groups lines differing only in numbers, quoted text or long hex runs; the last occurrence is printed with its count", () => {
	const v = buildView(["ERROR a 1 deadbeefdeadbeef 'q'", "ERROR a 2 0123456789abcdef \"r\"", "ERROR b 1 deadbeefdeadbeef 'q'"], {});
	assert.equal(v.distinct, 2);
	const blocks = v.sections[0]!.blocks;
	assert.equal(blocks.length, 2);
	assert.equal(blocks[0]![CONTEXT_LINES]!.repeat, 2);
	assert.equal(blocks[0]![CONTEXT_LINES]!.n, 2);
	assert.equal(blocks[0]![CONTEXT_LINES]!.text, 'ERROR a 2 0123456789abcdef "r"');
});

t("match: the matching lines, grouped, newest-capped; tail: the last tail lines", () => {
	const lines = sampleLog();
	const m = buildView(lines, { match: "^FAILED tests/" });
	assert.equal(m.kind, "match");
	assert.equal(m.pattern, "^FAILED tests/");
	assert.equal(m.qualified, 3 + 45);
	assert.equal(m.distinct, 1 + 45);
	assert.equal(m.sections[0]!.blocks.length, FAILURE_LINES_CAP);
	assert.equal(m.sections[0]!.blocks[0]![0]!.selected, true);
	const g = buildView(lines, { match: "^FAILED tests/a" });
	assert.equal(g.qualified, 3);
	const tl = buildView(lines, { tail: 200 });
	assert.equal(tl.kind, "tail");
	assert.equal(tl.qualified, lines.length); // fewer lines than asked: all of them
	assert.equal(tl.sections[0]!.blocks[0]![0]!.n, 1);
	const twoHundred = buildView(Array.from({ length: 1000 }, (_, i) => `l${i}`), { tail: 200 });
	assert.equal(twoHundred.qualified, 200);
	assert.equal(twoHundred.sections[0]!.blocks[0]![0]!.n, 801);
	const all = buildView(["x"], { tail: 50 });
	assert.equal(all.qualified, 1);
});

// --- reading: statuses, transport, redirect ----------------------------------------------------------------

function amdRoutes(over: Record<string, Route> = {}): Record<string, Route> {
	return { [SUMMARY_URL]: json(summaryJson()), [JOBS_URL]: json({ has_next_page: false, has_previous_page: false, records: amdJobs() }), ...over };
}

t("the not-public refusal for a 3xx (not followed), a 4xx other than 429, and a 2xx that is not JSON — each naming the status and the URL, ending in the membership route", async () => {
	for (const [status, route] of [
		[302, res(302, "", { location: "https://buildkite.com/sign_in" })],
		[403, res(403, "<html>Forbidden</html>", { contentType: "text/html" })],
		[404, res(404, "<html>Not Found</html>", { contentType: "text/html" })],
		[406, res(406, "<html>Not Acceptable</html>", { contentType: "text/html" })],
		[200, res(200, "<!DOCTYPE html><html>Loading steps…</html>", { contentType: "text/html" })],
	] as const) {
		const { http, requests } = fakeHttp({ [SUMMARY_URL]: route });
		const r = await readBuild({ build: `https://buildkite.com/${ORG}/${PIPE}/builds/${N}` }, http, undefined);
		assert.equal(r.ok, false, String(status));
		if (!r.ok) {
			assert.match(r.reason, new RegExp(`^${SUMMARY_URL.replace(/[.]/g, "\\.")} answered ${status}`), String(status));
			assert.match(r.reason, /the build does not exist or its pipeline is not public/);
			assert.match(r.reason, /Reading a non-public pipeline needs membership in that Buildkite organization: the REST API, the Buildkite MCP server and `bk` read nothing anonymously either/);
			assert.match(r.next, /^buildkite\(build "vllm\/vllm-omni-amd-ci#18029"\) with a build of a public pipeline.*a member of the organization reads a private one through the REST API, the MCP server or bk$/);
		}
		assert.equal(requests.length, 1); // nothing else was requested
	}
	const redirect = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: res(302, "", { location: "https://buildkite.com/sign_in" }) }).http, undefined);
	assert.match((redirect as Refusal).reason, / — a redirect to 'https:\/\/buildkite\.com\/sign_in', not followed — the build does not exist/);
	const html = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: res(200, "<!DOCTYPE html><html>Loading steps…</html>", { contentType: "text/html" }) }).http, undefined);
	assert.match((html as Refusal).reason, /answered 200 with 'text\/html', not JSON — the build does not exist or its pipeline is not public, or the route changed\. Reading a non-public pipeline needs membership in that Buildkite organization: the REST API, the Buildkite MCP server and `bk` read nothing anonymously either\. What came back starts: <!DOCTYPE html><html>Loading steps…<\/html>/);
	assert.match((html as Refusal).next, /^buildkite\(build "vllm\/vllm-omni-amd-ci#18029"\) with a build of a public pipeline, or open https:\/\/buildkite\.com\/vllm\/vllm-omni-amd-ci\/builds\/18029 in a browser; a member of the organization reads a private one through the REST API, the MCP server or bk$/);
});

t("the transient refusal for a 429 and a 5xx — the same call can be repeated; a 1xx is declared unexpected", async () => {
	for (const status of [429, 500, 503]) {
		const r = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: res(status, "busy") }).http, undefined);
		assert.equal(r.ok, false);
		if (!r.ok) {
			assert.equal(r.reason, `${SUMMARY_URL} answered ${status} — transient (rate limiting or a server error); the same call can be repeated`);
			assert.equal(r.next, `${CALL} — repeat the same call`);
		}
	}
	const weird = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: res(100, "") }).http, undefined);
	assert.equal(weird.ok, false);
	if (!weird.ok) assert.match(weird.reason, /answered 100 — neither a success nor a status this reader knows; nothing is shown/);
});

t("a deadline names the endpoint and the seconds; a network error names what came back; an abort is not a retry", async () => {
	const timeout = await readBuild({ build: SHORT, action: "log", job: ID1 }, fakeHttp({ [SUMMARY_URL]: () => { throw { kind: "timeout", url: SUMMARY_URL, detail: "" }; } }).http, undefined);
	assert.equal(timeout.ok, false);
	if (!timeout.ok) {
		assert.equal(timeout.reason, `${SUMMARY_URL} did not answer within ${SUMMARY_TIMEOUT_MS / 1000} s — the request was abandoned`);
		assert.equal(timeout.next, `buildkite(build "${ORG}/${PIPE}#${N}", action "log", job "${ID1}") — repeat the same call`);
	}
	const logTimeout = await readBuild({ build: SHORT, action: "log", job: ID1 }, fakeHttp(amdRoutes({ [LOG_URL(ID1)]: () => { throw { kind: "timeout", url: LOG_URL(ID1), detail: "" }; } })).http, undefined);
	assert.match((logTimeout as Refusal).reason, new RegExp(`^${LOG_URL(ID1).replace(/[.]/g, "\\.")} did not answer within ${LOG_TIMEOUT_MS / 1000} s`));
	const network = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: () => { throw { kind: "network", url: SUMMARY_URL, detail: "getaddrinfo ENOTFOUND buildkite.com" }; } }).http, undefined);
	assert.equal(network.ok, false);
	if (!network.ok) {
		assert.equal(network.reason, `${SUMMARY_URL} could not be read — getaddrinfo ENOTFOUND buildkite.com`);
		assert.match(network.next, /^buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "jobs"\) — repeat the same call; a failure that persists is this machine's network or the site$/);
	}
	const plain = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: () => { throw new Error("socket hang up"); } }).http, undefined);
	assert.equal((plain as Refusal).reason, `${SUMMARY_URL} could not be read — socket hang up`);
	const aborted = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: () => { throw { kind: "aborted", url: SUMMARY_URL, detail: "" }; } }).http, undefined);
	assert.equal(aborted.ok, false);
	if (!aborted.ok) {
		assert.match(aborted.reason, /the call was cancelled before .*\.json answered/);
		assert.match(aborted.next, /^nothing to repeat — the call was cancelled/);
	}
});

t("a shape-mismatch refusal on a 2xx names what came back; the summary's number must match the address", async () => {
	const r = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: json({ error: "not found" }) }).http, undefined);
	assert.equal(r.ok, false);
	if (!r.ok) {
		assert.match(r.reason, /the build summary at .*\.json carries no `state` of the expected shape — came back: \{"error":"not found"\}/);
		assert.match(r.next, /^open https:\/\/buildkite\.com\/vllm\/vllm-omni-amd-ci\/builds\/18029 in a browser — the data route changed shape; nothing more can be read anonymously — report it$/);
	}
	const other = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: json(summaryJson({ number: 18030 })) }).http, undefined);
	assert.match((other as Refusal).reason, /is for build 18030, not 18029/);
});

// --- reading: end to end -------------------------------------------------------------------------------

t("jobs on the AMD-like build lists exactly the two failed jobs in build order; the hint names their log calls", async () => {
	const { http, requests } = fakeHttp(amdRoutes());
	const r = await readBuild({ build: `https://buildkite.com/${ORG}/${PIPE}/builds/${N}?foo=bar` }, http, undefined);
	assert.equal(r.ok, true);
	if (!r.ok) return;
	assert.equal(r.result.kind, "jobs");
	assert.deepEqual(requests.map((q) => [q.url, q.timeoutMs]), [
		[SUMMARY_URL, SUMMARY_TIMEOUT_MS],
		[JOBS_URL, SUMMARY_TIMEOUT_MS],
	]);
	if (r.result.kind !== "jobs") return;
	assert.deepEqual(r.result.counts, { passed: 51, didNotPass: 2, inFlight: 0, unknown: 0, superseded: 0 });
	assert.deepEqual(
		r.result.listed.map((l) => l.record.id),
		[ID1, ID2],
	);
	const body = buildkiteJobsBody(r.result);
	assert.equal(
		body,
		[
			`vllm/vllm-omni-amd-ci#18029 — state failed · branch zhtmike:duplex-action-capture-contract · commit 23c3150d54c693b2617d8d0497cf3993669197fd · pull request #11493 · started 2026-12-02 03:15:28Z · finished 2026-12-02 03:44:05Z (28m37s)`,
			`jobs, counted from the build's job records rather than Buildkite's summary: 51 passed · 2 did not pass · 0 in flight · 0 unknown · 0 superseded attempts not listed`,
			`jobs that did not pass, are in flight or are unknown, in build order (2):`,
			`1. mi300_1: Simple · Engine&Entrypoints Test — failed · exit 1 · agent mi300-1 · 2026-12-02 03:15:40Z → 2026-12-02 03:40:00Z (24m20s) · job ${ID1}`,
			`2. mi300_1: Simple · Other Test · Shard 1/2 — failed · exit 1 · agent mi300-1 · 2026-12-02 03:15:40Z → 2026-12-02 03:40:00Z (24m20s) · job ${ID2}`,
			`[next: buildkite(build "${ORG}/${PIPE}#${N}", action "log", job "${ID1}"); buildkite(build "${ORG}/${PIPE}#${N}", action "log", job "${ID2}")]`,
		].join("\n"),
	);
});

t("the hinted log call shows that job's FAILED tests/ lines; match='^FAILED tests/' returns exactly five and four", async () => {
	const BARE = Array.from({ length: 5 }, () => "FAILED"); // pytest's bare status lines
	const log1 = rawLog([...AMD_NOISE, ...AMD_FAILED, ...BARE, "=== 9 failed, 1191 passed in 2400.00s ===", ""]);
	const log2 = rawLog([...AMD_NOISE, ...AMD_FAILED.slice(0, 4), ...BARE.slice(0, 4), ""]);
	const { http } = fakeHttp(amdRoutes({ [LOG_URL(ID1)]: res(200, log1, { contentType: "text/plain; charset=utf-8" }), [LOG_URL(ID2)]: res(200, log2, { contentType: "text/plain; charset=utf-8" }) }));
	const l1 = await readBuild({ build: SHORT, action: "log", job: ID1 }, http, undefined);
	assert.equal(l1.ok, true);
	if (!l1.ok || l1.result.kind !== "view") return;
	assert.equal(l1.result.view.kind, "failure");
	assert.equal(l1.result.view.qualified, 10); // the five FAILED tests/ lines and the five bare status lines
	const m1 = await readBuild({ build: SHORT, action: "log", job: ID1, match: "^FAILED tests/" }, http, undefined);
	assert.equal(m1.ok, true);
	if (!m1.ok || m1.result.kind !== "view") return;
	assert.equal(m1.result.view.kind, "match");
	assert.equal(m1.result.view.qualified, 5);
	assert.deepEqual(
		m1.result.view.sections[0]!.blocks.map((b) => b[0]!.text),
		AMD_FAILED,
	);
	const m2 = await readBuild({ build: SHORT, action: "log", job: ID2, match: "^FAILED tests/" }, http, undefined);
	if (!m2.ok || m2.result.kind !== "view") return assert.fail("m2");
	assert.deepEqual(
		m2.result.view.sections[0]!.blocks.map((b) => b[0]!.text),
		AMD_FAILED.slice(0, 4),
	);
	const body = buildkiteLogBody(m1.result);
	assert.match(body, /^vllm\/vllm-omni-amd-ci#18029 · job mi300_1: Simple · Engine&Entrypoints Test · id 01a234c0-54e8-4ee1-9c49-ba96e49e5f01 — failed · exit 1 · agent mi300-1 · 2026-12-02 03:15:40Z → 2026-12-02 03:40:00Z \(24m20s\)\ncommand: pytest tests\/engine tests\/entrypoints\nlog: [\d,]+ bytes · 19 lines \(a trailing empty line counted\) · timestamps and escape sequences removed\n/);
	assert.match(body, new RegExp(`^view: lines matching the regular expression "\\^FAILED tests/" — the newest 40 distinct[^\\n]*\\nmatches of "\\^FAILED tests/" — 5 distinct lines of 5 lines:$`, "m"));
	for (const line of AMD_FAILED) assert.equal(body.includes(`: ${line}\n`), true, line);
	assert.equal(body.split("\n").filter((l) => /^> +\d+: FAILED tests\//.test(l)).length, 5);
});

t("a log on the Intel-like build surfaces the glued FAIL line by its rc; tail=200 states the tail of a 31,802-line log with the last line empty", () => {
	const lines = Array.from({ length: 31_802 }, (_, i) => `line ${twoLetters(i)} ${i}`);
	lines[29_295] = "tests/xpu/test_dispatch.py::test_no_card FAIL xpu dispatch (no card) (360s, rc=124)";
	const v = buildView(lines, {});
	assert.equal(v.qualified, 1);
	assert.equal(v.sections[0]!.blocks[0]![1]!.n, 29_296);
	const tl = buildView(lines, { tail: 200 });
	assert.equal(tl.qualified, 200);
	assert.equal(tl.sections[0]!.blocks.at(-1)![0]!.n, 31_802);
});

t("jobs on records like #21587's (superseded first attempts, errored finals, canceled jobs never started) reports the superseded count, lists the rest, and names no log call", async () => {
	const records: JobJson[] = [];
	for (let i = 0; i < 4; i++) records.push(job({ id: `01a234c1-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `passed ${i}` }));
	for (let i = 0; i < 29; i++) {
		const finalId = `01a234c4-0000-4000-8000-${String(100 + i).padStart(12, "0")}`;
		const firstId = `01a234c4-0000-4000-8000-${String(200 + i).padStart(12, "0")}`;
		records.push(job({ id: firstId, name: `Simple Test · Shard ${i}`, passed: false, exit_status: -1, started_at: null, finished_at: "2026-12-02T03:20:37.036Z", agent_name: null, stack_errored: true, stack_error_detail: detail(firstId), retried_in_job_uuid: finalId }));
		records.push(job({ id: finalId, name: `Simple Test · Shard ${i}`, passed: false, exit_status: -1, retries_count: 1, started_at: null, finished_at: "2026-12-02T03:20:39.332Z", agent_name: null, stack_errored: true, stack_error_detail: detail(finalId) }));
	}
	for (let i = 0; i < 4; i++) records.push(job({ id: `01a2352d-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `canceled ${i}`, state: "canceled", passed: false, exit_status: null, started_at: null, finished_at: null, canceled_at: "2026-12-02T06:13:46.878Z", agent_name: null }));
	const summary = summaryJson({ state: "canceled", build_data_base_path: "/vllm/vllm-omni/builds/21587/data", number: 21587, statistics: { jobs_count: 65, jobs_failed_count: 54 } });
	const t21587: BuildTarget = { org: "vllm", pipeline: "vllm-omni", number: 21587 };
	for (const r of records) r.base_path = r.base_path.replace("/vllm-omni-amd-ci/builds/18029/", "/vllm-omni/builds/21587/");
	const { http } = fakeHttp({ [`${HOST}/vllm/vllm-omni/builds/21587.json`]: json(summary), [`${HOST}/vllm/vllm-omni/builds/21587/data/jobs.json`]: json({ has_next_page: false, records }) });
	const r = await readBuild({ build: "vllm/vllm-omni#21587" }, http, undefined);
	assert.equal(r.ok, true);
	if (!r.ok || r.result.kind !== "jobs") return assert.fail("jobs");
	assert.deepEqual(r.result.counts, { passed: 4, didNotPass: 33, inFlight: 0, unknown: 0, superseded: 29 }); // 29 errored finals and 4 canceled
	assert.equal(r.result.listed.length, 33);
	const body = buildkiteJobsBody(r.result);
	assert.match(body, /^vllm\/vllm-omni#21587 — state canceled · /);
	assert.match(body, /jobs, counted from the build's job records rather than Buildkite's summary: 4 passed · 33 did not pass · 0 in flight · 0 unknown · 29 superseded attempts not listed\njobs that did not pass, are in flight or are unknown, in build order \(33\):\n1\. Simple Test · Shard 0 — errored before running — Kubernetes rejected the podSpec built by agent-stack-k8s: failed to create job: jobs\.batch "buildkite-01a234c4-0000-4000-8000-000000000100" is forbidden: ValidatingAdmissionPolicy 'l4-isolated-jobs' [^\n(]{100,}… \(\+6 more lines\) · exit -1 · agent — · never started · job 01a234c4-0000-4000-8000-000000000100/);
	assert.match(body, /\n2\. Simple Test · Shard 1 — errored before running — the same error as job 1 · exit -1 · agent — · never started · job 01a234c4-0000-4000-8000-000000000101\n/); // the first lines differ only in the job id they quote
	assert.equal(body.includes("Kubernetes rejected"), true);
	assert.equal(body.split("Kubernetes rejected").length - 1, 1); // the text prints once
	assert.match(body, /\n30\. canceled 0 — canceled · exit — · agent — · never started · job 01a2352d-0000-4000-8000-000000000000\n/);
	assert.match(body, /\n\[next: none of the 33 listed jobs that did not pass started, so none has a log to read — the build page https:\/\/buildkite\.com\/vllm\/vllm-omni\/builds\/21587 shows Buildkite's own view\]$/);
	// a log on one of them by its retried name → the final attempt; it never started → the error text and the jobs call, no view
	const l = await readBuild({ build: "vllm/vllm-omni#21587", action: "log", job: "Simple Test · Shard 3" }, http, undefined);
	assert.equal(l.ok, true);
	if (!l.ok || l.result.kind !== "not-started") return assert.fail("not-started");
	assert.equal(l.result.job.record.retriedIn, null); // the final attempt, not the superseded one
	const lb = buildkiteLogBody(l.result);
	assert.match(lb, /^vllm\/vllm-omni#21587 · job Simple Test · Shard 3 · id 01a234c4-0000-4000-8000-000000000103 — errored before running — Kubernetes rejected the podSpec built by agent-stack-k8s: failed to create job: jobs\.batch "buildkite-01a234c4-0000-4000-8000-000000000103" is forbidden: ValidatingAdmissionPolicy 'l4-isolated-jobs' [^\n(]{100,}… \(\+6 more lines\) · exit -1\nthe job never started \(started_at is null\), so there is no log to read\n\[next: buildkite\(build "vllm\/vllm-omni#21587", action "jobs"\) lists the build's jobs — this one has no log\]$/);
	const l2 = await readBuild({ build: "vllm/vllm-omni#21587", action: "log", job: "canceled 2" }, http, undefined);
	assert.equal(l2.ok && l2.result.kind === "not-started", true);
	if (l2.ok && l2.result.kind === "not-started") assert.match(buildkiteLogBody(l2.result), /— canceled · exit —\nthe job never started/);
});

t("a not-run build says so with Buildkite's reason before any count; a running build hints the repeat call", async () => {
	const notRun = summaryJson({ state: "not_run", not_run_reason: "Build not run: GitHub reported that this pull request could not be merged into its base branch.", started_at: null, finished_at: null, statistics: { jobs_count: 0 } });
	const r = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: json(notRun), [JOBS_URL]: json({ has_next_page: false, records: [] }) }).http, undefined);
	assert.equal(r.ok, true);
	if (!r.ok || r.result.kind !== "jobs") return assert.fail("jobs");
	assert.equal(buildkiteJobsBody(r.result), `vllm/vllm-omni-amd-ci#18029 — state not_run · branch zhtmike:duplex-action-capture-contract · commit 23c3150d54c693b2617d8d0497cf3993669197fd · pull request #11493 · started — · finished —\nthe build did not run — Build not run: GitHub reported that this pull request could not be merged into its base branch.\njobs, counted from the build's job records rather than Buildkite's summary: 0 passed · 0 did not pass · 0 in flight · 0 unknown · 0 superseded attempts not listed\nevery job passed — no job to list`);
	const running = amdJobs().map((j, i) => (i === 41 ? { ...j, state: "running", passed: false, exit_status: null, finished_at: null } : j)); // the second failed job is still running
	const rr = await readBuild({ build: SHORT }, fakeHttp(amdRoutes({ [SUMMARY_URL]: json(summaryJson({ state: "started", finished_at: null })), [JOBS_URL]: json({ has_next_page: true, records: running }) })).http, undefined);
	assert.equal(rr.ok, true);
	if (!rr.ok || rr.result.kind !== "jobs") return assert.fail("jobs");
	const body = buildkiteJobsBody(rr.result);
	assert.equal(body.split("\n")[2], "further pages of jobs exist and were not read — the paging parameter is unknown, so the counts and the list may be incomplete");
	assert.match(body, /jobs, counted from the build's job records rather than Buildkite's summary: 51 passed · 1 did not pass · 1 in flight · 0 unknown · 0 superseded attempts not listed/);
	assert.match(body, /\n1\. mi300_1: Simple · Engine&Entrypoints Test — failed · exit 1 · agent mi300-1 · [^\n]* · job 01a234c0-54e8-4ee1-9c49-ba96e49e5f01\n2\. mi300_1: Simple · Other Test · Shard 1\/2 — in flight \(running\) · exit — · agent mi300-1 · 2026-12-02 03:15:40Z → — · job 01a234c0-54e8-4f70-874b-422fc8b9aab1\n\[next: buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "01a234c0-54e8-4ee1-9c49-ba96e49e5f01"\); buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "jobs"\) — the build is in flight \(state started\); call again to re-read\]$/);
});

t("the log route: one redirect to an https: location is followed, exactly one; an http: location, a second redirect, a 4xx, a 429 and an HTML body each refuse", async () => {
	const s3 = "https://buildkite-cloud.s3.amazonaws.com/logs-by-pipeline/x/y.log?X-Amz-Signature=abc";
	const logBody = rawLog(["--- step", "FAILED tests/x.py::test_y - AssertionError: 1"]);
	const good = fakeHttp(amdRoutes({ [LOG_URL(ID1)]: res(302, "", { location: s3 }), [s3]: res(200, logBody, { contentType: "text/plain" }) }));
	const r = await readBuild({ build: SHORT, action: "log", job: ID1 }, good.http, undefined);
	assert.equal(r.ok, true);
	if (!r.ok || r.result.kind !== "view") return assert.fail("view");
	assert.deepEqual(
		good.requests.map((q) => [q.url, q.timeoutMs]),
		[
			[SUMMARY_URL, SUMMARY_TIMEOUT_MS],
			[JOBS_URL, SUMMARY_TIMEOUT_MS],
			[LOG_URL(ID1), LOG_TIMEOUT_MS],
			[s3, LOG_TIMEOUT_MS],
		],
	);
	assert.equal(r.result.bytes, logBody.length);
	assert.deepEqual(r.result.lines, ["--- step", "FAILED tests/x.py::test_y - AssertionError: 1", ""]);
	const cases: [Route | Record<string, Route>, RegExp][] = [
		[{ [LOG_URL(ID1)]: res(302, "", { location: "http://insecure.example/x.log" }) }, /^.*download\.txt answered 302 with a location that is not an https: URL — 'http:\/\/insecure\.example\/x\.log'; not followed$/],
		[{ [LOG_URL(ID1)]: res(302, "", { location: s3 }), [s3]: res(302, "", { location: "https://elsewhere/x.log" }) }, /the log's redirected location answered 302 with another redirect — exactly one is followed/],
		[{ [LOG_URL(ID1)]: res(404, "nope", { contentType: "text/plain" }) }, /download\.txt answered 404 — the log route refused: the route may have changed, or this job has no stored log/],
		[{ [LOG_URL(ID1)]: res(429, "slow down") }, /download\.txt answered 429 — transient \(rate limiting or a server error\); the same call can be repeated/],
		[{ [LOG_URL(ID1)]: res(200, "<html>login</html>", { contentType: "text/html; charset=utf-8" }) }, /download\.txt answered 200 with content type 'text\/html; charset=utf-8', not text\/plain — an HTML body where a log is expected is a changed route, not a log; nothing is shown/],
		[{ [LOG_URL(ID1)]: res(200, "no header") }, /answered 200 with content type 'none', not text\/plain/],
		[{ [LOG_URL(ID1)]: res(100, "") }, /download\.txt answered 100 — neither a success nor a status this reader knows; nothing is shown/],
	];
	for (const [routes, re] of cases) {
		const { http } = fakeHttp({ ...amdRoutes(), ...(routes as Record<string, Route>) });
		const x = await readBuild({ build: SHORT, action: "log", job: ID1 }, http, undefined);
		assert.equal(x.ok, false, String(re));
		if (!x.ok) {
			assert.match(x.reason, re);
			assert.match(x.next, /^open https:\/\/buildkite\.com\/vllm\/vllm-omni-amd-ci\/builds\/18029#01a234c0-54e8-4ee1-9c49-ba96e49e5f01 in a browser — the job's log as Buildkite shows it; the log route changed$|^buildkite\(.*\) — repeat the same call$|^open https:\/\/buildkite\.com\/vllm\/vllm-omni-amd-ci\/builds\/18029 in a browser, and report the status — nothing more can be read here$/);
		}
	}
});

t("the default view's body: the header names job, id, command, agent, exit status, bytes, lines and the rule; selected lines are marked, repeats counted, clips counted; the tail ends it", () => {
	const long = cleanLog(rawLog(sampleLog())); // 125 lines and the trailing empty one
	const target = T;
	const record = rec({});
	const summary = parseSummary(summaryJson(), target, SUMMARY_URL);
	if (!summary.ok) return assert.fail("summary");
	const result = { kind: "view" as const, target, summary: summary.summary, hasNextPage: false, job: { record: { ...record, passed: false, exitStatus: 1 }, outcome: { kind: "failed" } as const }, bytes: 6_778_439, lines: long, view: buildView(long, {}) };
	const body = buildkiteLogBody(result);
	const out = body.split("\n");
	assert.match(out[0]!, /^vllm\/vllm-omni-amd-ci#18029 · job mi300_1: Simple · Engine&Entrypoints Test · id 01a234c0-54e8-4ee1-9c49-ba96e49e5f01 — failed · exit 1 · agent mi300-1 · 2026-12-02 03:15:40Z → 2026-12-02 03:40:00Z \(24m20s\)$/);
	assert.equal(out[1], "command: bash .buildkite/amd/scripts/run-test.sh");
	assert.equal(out[2], `log: 6,778,439 bytes · ${long.length} lines (a trailing empty line counted) · timestamps and escape sequences removed`);
	assert.match(out[3]!, /^view: failure-looking lines by heuristic — an uppercase verdict at a line's start or end, a Traceback or E-line, a raised exception name, an …Error: message, or a crash or timeout word; a passing verdict first disqualifies\. Newest 40 distinct \(×N = repeated N times; lines differing only in numbers, quoted text or long hex runs count as one\), 1 line of context each; then the last 30 lines$/);
	assert.equal(out[4], "failure-looking lines — 40 distinct lines of 73 lines, 8 oldest dropped by the cap of 40; 1 printed line clipped at 500 chars:");
	// the oldest eight groups were dropped (the repeats, the numbered variants, six distinct lines); a dropped line still shows as a neighbour's context
	assert.match(body, /\n   39: FAILED tests\/suite_af\.py::test_x - AssertionError: af\n>  40: FAILED tests\/suite_ag\.py::test_x - AssertionError: ag\n>  41: FAILED tests\/suite_ah\.py::test_x - AssertionError: ah\n>  42: FAILED tests\/suite_ai\.py::test_x - AssertionError: ai\n/);
	assert.match(body, /\n>  78: FAILED tests\/suite_bs\.py::test_x - AssertionError: bs\n>  79: E {3}x{496}…\n   80: tail line aa\n/);
	assert.equal(body.split("\n").filter((l) => /^> +\d+: /.test(l)).length, 40); // every kept distinct line is marked
	assert.equal(body.split("\n").filter((l) => /^[> ] +\d+: .*×\d+$/.test(l)).length, 0); // every collapsed group sat among the dropped oldest
	assert.match(body, /\nlast 30 lines of the log:\n/);
	assert.match(body, /\n  119: tail line bn\n  120: \n\[next: /);
	assert.match(body, /\n\[next: buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "01a234c0-54e8-4ee1-9c49-ba96e49e5f01", match "<pattern>"\) — 8 oldest lines dropped; a match pattern reaches lines within the cap \(no parameter raises a cap\)\]$/);
});

t("a log with no failure line says so and shows the tail; a capped view says how many were dropped and how to continue; the output cap drops the oldest again", () => {
	const summary = parseSummary(summaryJson(), T, SUMMARY_URL);
	if (!summary.ok) return assert.fail("summary");
	const record = rec({ passed: false, exit_status: 1 });
	const mk = (lines: string[], view: ReturnType<typeof buildView>) => ({ kind: "view" as const, target: T, summary: summary.summary, hasNextPage: false, job: { record, outcome: outcomeOf(record) }, bytes: 100, lines, view });
	const quiet = buildkiteLogBody(mk(["a", "b", "PASSED x"], buildView(["a", "b", "PASSED x"], {})));
	assert.match(quiet, /\nview: failure-looking lines by heuristic[^\n]*\nno failure-looking line under the rule — the view is the tail alone\nlast 3 lines of the log:\n {2}1: a\n {2}2: b\n {2}3: PASSED x\n\[next: buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "01a234c0-54e8-4ee1-9c49-ba96e49e5f01", match "<pattern>"\) — no failure-looking line under the rule; a pattern of your own reaches this pipeline's lines\]$/);
	// forty distinct failure lines, each followed by two long non-failure lines: every block is three long lines, more than the cap holds
	const many = Array.from({ length: 40 }, (_, i) => [`ERROR ${twoLetters(i)} ${"y".repeat(600)}`, `ctx a ${twoLetters(i)} ${"y".repeat(600)}`, `ctx b ${twoLetters(i)} ${"y".repeat(600)}`]).flat();
	const capped = buildkiteLogBody(mk(many, buildView(many, {})));
	assert.ok(Buffer.byteLength(capped) <= OUTPUT_CAP_BYTES, `${Buffer.byteLength(capped)} bytes`);
	assert.match(capped, /\nfailure-looking lines — 40 distinct lines of 40 lines, \d+ more dropped to fit the output cap of 40 kB; \d+ printed lines clipped at 500 chars:\n/);
	assert.match(capped, /\nfailure-looking lines — 40 distinct lines of 40 lines, (\d+) more dropped to fit the output cap of 40 kB; (\d+) printed lines clipped at 500 chars:\n {3}\d+: ctx b \w+ y+…\n> +\d+: ERROR \w+ y+…\n {3}\d+: ctx a \w+ y+…\n/);
	const [, dropped, clippedN] = capped.match(/lines, (\d+) more dropped to fit the output cap of 40 kB; (\d+) printed lines clipped/) ?? [];
	assert.equal(Number(clippedN), 3 * (40 - Number(dropped)) + 30); // every printed line, the tail's included, is over the clip
	assert.match(capped, /\nlast 30 lines of the log:\n/); // the tail itself dropped nothing
	assert.match(capped, new RegExp(`\\n\\[next: buildkite\\(build "vllm/vllm-omni-amd-ci#18029", action "log", job "01a234c0-54e8-4ee1-9c49-ba96e49e5f01", match "<pattern>"\\) — ${dropped} oldest lines dropped; a match pattern`));
	assert.match(capped, /\n\[next: buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "01a234c0-54e8-4ee1-9c49-ba96e49e5f01", match "<pattern>"\) — \d+ oldest lines dropped; a match pattern reaches lines within the cap \(no parameter raises a cap\)\]$/);
	const tailed = buildkiteLogBody(mk(many, buildView(many, { tail: 120 })));
	assert.ok(Buffer.byteLength(tailed) <= OUTPUT_CAP_BYTES);
	assert.match(tailed, /\nview: the last 120 lines, numbered\nlast 120 lines of the log — \d+ oldest dropped to fit the output cap of 40 kB; \d+ printed lines clipped at 500 chars:\n/);
	assert.match(tailed, /\n\[next: buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "01a234c0-54e8-4ee1-9c49-ba96e49e5f01", match "<pattern>"\) — \d+ oldest lines dropped; a match pattern reaches lines within the cap \(no parameter raises a cap\)\]$/);
	// a tail larger than any log: the cap drops from the top in a handful of renders, not one block at a time
	const huge = Array.from({ length: 40_000 }, (_, i) => `line ${twoLetters(i)} ${"z".repeat(120)} ${i}`);
	const t0 = Date.now();
	const whole = buildkiteLogBody(mk(huge, buildView(huge, { tail: 40_000 })));
	const elapsed = Date.now() - t0;
	assert.ok(Buffer.byteLength(whole) <= OUTPUT_CAP_BYTES, `${Buffer.byteLength(whole)} bytes`);
	assert.match(whole, /\nview: the last 40000 lines, numbered\nlast 40000 lines of the log — \d+ oldest dropped to fit the output cap of 40 kB/);
	assert.equal(whole.split("\n").filter((l) => /^> +\d+: line /.test(l)).length > 200, true);
	assert.ok(elapsed < 5000, `${elapsed} ms for a 40,000-line tail`);
	const empty = buildkiteLogBody(mk([], buildView([], {})));
	assert.match(empty, /\nlog: 100 bytes · 0 lines \(a trailing empty line counted\) · timestamps and escape sequences removed\nthe log is empty — the job started but wrote nothing\n\[next: buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "jobs"\) lists the build's other jobs\]$/);
	// nothing dropped and failure lines found: the hint offers the narrowing pattern and the other jobs
	const few = buildkiteLogBody(mk(["FAILED tests/x.py::test_a", "FAILED tests/x.py::test_b", "tail"], buildView(["FAILED tests/x.py::test_a", "FAILED tests/x.py::test_b", "tail"], {})));
	assert.match(few, /\n\[next: buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "01a234c0-54e8-4ee1-9c49-ba96e49e5f01", match "<pattern>"\) narrows to one pattern; buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "jobs"\) lists the build's other jobs\]$/);
	assert.match(few, /\nfailure-looking lines — 2 distinct lines of 2 lines:\n> 1: FAILED tests\/x\.py::test_a\n> 2: FAILED tests\/x\.py::test_b\n {2}3: tail\nlast 3 lines of the log:\n {2}1: FAILED tests\/x\.py::test_a\n/);
	const nomatch = buildkiteLogBody(mk(["a"], buildView(["a"], { match: "^zzz" })));
	assert.match(nomatch, /\nview: lines matching the regular expression "[^"]+"[^\n]*\nno line matches "[^"]+"\n\[next: [^\]]*match "<pattern>"\) — nothing matched; widen the pattern\]$/);
});

t("jobs on a build whose listing would exceed the output cap stops at a counted line naming the build page, the hint intact", () => {
	const summary = parseSummary(summaryJson(), T, SUMMARY_URL);
	if (!summary.ok) return assert.fail("summary");
	const many = Array.from({ length: 100 }, (_, i) => ({
		index: i,
		record: rec({ id: `01a234c0-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `job ${twoLetters(i)}`, passed: false, exit_status: -1, finished_at: null, agent_name: null, stack_errored: true, stack_error_detail: `Agent stack rejected the podSpec for ${twoLetters(i)}: ${"detail ".repeat(55)}` }), // started, so each has a log
		outcome: { kind: "errored-before-running" } as Outcome,
	}));
	const body = buildkiteJobsBody({ kind: "jobs", target: T, summary: summary.summary, hasNextPage: false, counts: { passed: 0, didNotPass: 100, inFlight: 0, unknown: 0, superseded: 0 }, listed: many, inFlight: false });
	assert.ok(Buffer.byteLength(body) <= OUTPUT_CAP_BYTES, `${Buffer.byteLength(body)} bytes`);
	const cut = body.match(/^… and (\d+) more listed jobs not shown — the output cap of 40 kB was reached; the build page https:\/\/buildkite\.com\/vllm\/vllm-omni-amd-ci\/builds\/18029 lists them$/m);
	assert.ok(cut !== null, body.split("\n").slice(-3).join("\n"));
	const shown = body.split("\n").filter((l) => /^\d+\. job /.test(l)).length;
	assert.equal(shown + Number(cut![1]), 100);
	assert.equal(body.split("\n").filter((l) => l.startsWith("… and ")).length, 1); // one cut line, then silence
	assert.equal(body.split("\n").filter((l) => /^\d+\. job /.test(l)).at(-1)!.startsWith(`${shown}. `), true);
	assert.match(body, /\n\[next: buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "[0-9a-f-]+"\)(; buildkite\(build "vllm\/vllm-omni-amd-ci#18029", action "log", job "[0-9a-f-]+"\)){4} — and \d+ more listed jobs have a log: the same call with their ids above or on the build page\]$/);
});

t("every refusal carries a next step, and every result ends in its own — the `[next: …]` line is one line", async () => {
	const refusals: Refusal[] = [];
	const push = (r: { ok: false; reason: string; next: string } | { ok: true }): void => {
		if (!r.ok) refusals.push(r);
	};
	push(parseTarget("nonsense"));
	push(validateParams({ build: SHORT, action: "log", match: "(" }));
	push(parseSummary({ number: 1 }, T, SUMMARY_URL));
	push(parseJobsPage({ records: [{}] }, T, JOBS_URL));
	push(resolveJob(T, pageOf(job()), "zzz"));
	push(await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: res(403, "") }).http, undefined));
	push(await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: res(503, "") }).http, undefined));
	push(await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: () => { throw new Error("boom"); } }).http, undefined));
	push(await readBuild({ build: SHORT, action: "log", job: ID1 }, fakeHttp(amdRoutes({ [LOG_URL(ID1)]: res(500, "") })).http, undefined));
	for (const r of refusals) {
		assert.ok(r.reason.length > 0);
		assert.ok(r.next.length > 0, r.reason);
		assert.match(nextHint(r.next), /^\[next: [^\s][^\n]*\]$/);
	}
	assert.ok(refusals.length >= 9);
	const okJobs = await readBuild({ build: SHORT }, fakeHttp(amdRoutes()).http, undefined);
	if (!okJobs.ok || okJobs.result.kind !== "jobs") return assert.fail("jobs");
	assert.match(buildkiteJobsBody(okJobs.result), /\n\[next: [^\n]+\]$/);
	const allPassed = await readBuild({ build: SHORT }, fakeHttp({ [SUMMARY_URL]: json(summaryJson({ state: "passed" })), [JOBS_URL]: json({ has_next_page: false, records: [job()] }) }).http, undefined);
	if (!allPassed.ok || allPassed.result.kind !== "jobs") return assert.fail("jobs");
	assert.equal(buildkiteJobsBody(allPassed.result).includes("[next:"), false); // nothing is left to read
});

await Promise.all(pending);
process.exit(failures === 0 ? 0 : 1);

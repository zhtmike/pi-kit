# Changelog

## 0.14.2 — 2027-01-01

Reference and schema text caught up with the code; no behavior moved.

- **`post` `number` undersold `comment`.** The parameter read "PR number
  (review/comment/reply)", but `comment` posts to `issues/<n>/comments` and
  validates "the PR or issue" — a model reading only the schema could believe
  `comment` cannot target an issue. It now reads "PR/issue number" (+6 bytes
  of description).
- **api.md and the post schema omitted the `main` fallback.** `draft` and
  `post` kind `pr` fall back to `main` when the remote HEAD branch cannot be
  resolved (`defaultBase` — and directly so when no git tree is in reach); the
  `draft` schema already said "else 'main'". The reference's two defaults
  sentences and the `post` schema's `base` now say so too (+13 bytes).
- **Hygiene.** The typecheck job's comment named an `extensions/**` layout
  that does not exist (the host import lives in `src/index.ts`); a three-line
  comment in `envelopes.ts` folded to the two-line WHY rule. CONTRIBUTING
  pins a two-minute budget for `npm test` (the suite runs in about two
  seconds).

## 0.14.1 — 2026-12-31

The post tool refuses the plain disclosure line agents write before posting.

- **Duplicate disclosure lines.** A reply or comment carrying the repo's
  recommended plain line (`AI-assisted reply — pi (…)`) passed validation —
  the detector only matched the `<sub>`-wrapped marker, and reply fields
  (`answers`, `verification`, `reason`) were never checked — so `post`
  appended its own marker on top. The detector now matches plain and
  wrapped reply/review markers, the validator checks reply fields (the
  quoted original stays exempt), and each posted text ends with one marker.
- **Tests.** Identity and post suites cover plain and wrapped markers and
  each reply field; `npm test` and `npx tsc --noEmit` green.

## 0.14.0 — 2026-12-31

Gh-post flags parse what they mean, and `post` owns the PR draft state.

- **A bound `--body-file` no longer fails silently.** The gh-post guards
  now parse each post surface's flags: `--body`/`--body-file` carry prose,
  metadata flags and `--attach <file>` (an upload) ride along without
  affecting the bind, an unknown flag refuses naming itself instead of
  falling through to "has no bind record", and `gh pr review`'s short
  verdict/comment flags (`-a`/`-r`/`-c`) classify like their long forms.
  The bind check also names the real cause when the body file cannot be
  read, the directory is not a git work tree, or the bind record is
  corrupt, and `bind kind=post` resolves a relative `path` against
  `targetDir`/the session cwd rather than the process cwd.
- **Draft PRs.** `post` kind `pr` takes `draft`: on create, `draft: true`
  posts a draft PR; on edit, `draft: true` converts a ready PR to draft and
  `draft: false` marks a draft ready for review (the mutation runs after a
  pre-ask state read, which refuses when the PR already holds the requested
  state; `draft` is exclusive with title/body on edit, and base/head refuse
  on edit). Both ride the `pr` approval action like PR create/edit; bash
  `gh pr ready` stays refuse-tier.
- **Tests.** The classify, post, and format suites cover the flag parse,
  bind-check reasons, and draft transition requests; `npm test` and
  `npx tsc --noEmit` green.

## 0.13.1 — 2026-12-15

State that outlived a session switch — found auditing pi-kit for the
statusbar leak fixed in pi-minimal-dispatch 0.9.1.

- **The exit hook piled up.** `process.on("exit")` was registered inside the
  extension factory, which pi re-invokes on every in-process `/new`,
  `/resume` and `/fork` — one more listener per switch, every one a stale
  closure that re-read the stamp at exit and matched it against its own
  stale sid. Measured under `pi --mode rpc`: 12 listeners after 11 switches,
  1 now. The hook is
  installed once per process; the latest session's hygiene is the one that
  runs.
- **Quit hygiene follows the process, not the sid.** `unlinkIfOurs` matched
  the stamp on session id alone, so after a `/new` that made no gated call
  the stamp kept the old sid and only a stale listener's exit could remove
  it — and a session resumed in a second process could have its stamp
  removed by the first process's quit. The stamp this process wrote — pid,
  host and start token, the row-2 identity — now goes with it whatever sid
  a replacement re-stamped it under; another process's stamp is never
  touched.
- **The `/btw` aside leaves with its session.** `session_shutdown` clears
  the widget wherever there is a UI. The interactive host already cleared
  widgets on a switch; RPC mode does not, so the previous session's aside
  stayed in the client until the next prompt.

## 0.13.0 — 2026-12-15

The titler's and `/btw`'s model calls book their spend into the session; the pi floor is 1.8.0.

- **The paying gap.** Both background calls — one per interactive session
  for the title, one per `/btw` — awaited `streamSimple(...).result()` and
  dropped the `AssistantMessage`'s `usage`: the footer's cost, `/session`'s
  per-model breakdown and every export header under-reported the session by
  exactly what those calls spent, and nothing else in pi could have known.
  pi 1.8.0 added `pi.appendUsage()` for usage a session's messages do not
  carry (pi's own cache warmer writes the same kind of entry). Each finished
  call now hands it one record — `kind: "session_title"` or `"btw"`, the
  answering `provider`/`model`, the call's `usage` whole, no note — and a
  call that spent nothing (zero tokens and zero cost) books nothing.
- **Under the existing guards.** The titler books right after `settle()`:
  an aborted or failed call books what it spent, and a result arriving after
  a session switch books nothing, like its title. `/btw`'s outcome now
  carries the result, and the handler books only while `isCurrent()` holds —
  a call cancelled by a newer `/btw`, a bare `/btw`, or the session's end
  books nothing, its answer landing nowhere either. A record that cannot be
  written (a host without the API, an inactive session) is one `warning`
  notification naming the cause; the title or answer is never lost to it.
  No runtime floor guard: these are soft sections, and a soft section warns.
- **The `/btw` pin, re-stated.** api.md said "no entry of any kind is
  written" and the README "nothing is written" — both meant the main
  conversation, and every concern they list still holds: no message is sent,
  no entry enters the context or the transcript, the run is uninterrupted,
  the cached prefix survives. What the session file now carries is one
  `usage` entry per call — model, tokens, cost, timestamp — which the footer,
  `/session` and export headers count; never the question or the answer.
  Both docs say exactly that.
- **Floor.** `appendUsage` does not exist on pi 1.7.0, so the floor is 1.8.0
  (AGENTS.md, CONTRIBUTING.md, both CI pins); the canary against pi latest
  stays.

## 0.12.1 — 2026-12-10

Session grants are permanent for their session's branch.

- **A quit no longer ends an approval.** The quit handler recorded a clear
  in the session file, so resuming the session — after a quit or a
  signal-driven shutdown — dropped every grant and the owner had to
  re-approve work already approved. Nothing writes a clear now:
  a grant stays in force on its branch across quit, reload, resume, and fork
  (`/new` starts clean), `destructive` included. A fork inherits the grants
  its branch carries; no lifecycle path and no agent action revokes one.
- **A legacy clear is inert.** Session files written under an older version
  carry `cleared` entries — a lifecycle artifact (quit or fork), never an
  owner's revocation; replaying one no longer revokes the grants before it.
  `foldGrants` folds only the active branch — `/tree` to before a grant
  drops it, and back restores it — with the same validation of `granted`.
  The drop holds for the branch you continue on: pi persists the new leaf
  with the next entry, so a navigation not followed by one is in-memory
  only and a later resume reads the file's last leaf.

## 0.12.0 — 2026-12-08

A seventh tool, `buildkite`: read a public Buildkite build without credentials.

- **The paying incidents.** An agent holding a Buildkite build URL could not
  learn which jobs failed and why: Buildkite's REST API, MCP server and `bk`
  serve organization members only (a non-member's token gets `404
  organization not found`), and an earlier session that guessed log routes
  concluded the pages sat behind a login wall — reading the client-rendered
  page's Log In header as one. The public web app's data routes answer anyone:
  the build summary at `…/builds/<n>.json`, the job records at
  `…/builds/<n>/data/jobs.json`, and a job's log at `…/jobs/<id>/download.txt`
  (a 302 to a pre-signed object-store URL). The new tool reads them
  anonymously — the one network call pi-kit makes itself (docs/api.md's
  Non-goals are amended to say so).
- **`jobs` (the default action).** One call returns the build's line and
  every job that did not pass, in build order, with its outcome in plain
  words — failed, soft-failed, timed out, canceled, never ran (an upstream
  job failed), errored before running (with Buildkite's error text, printed
  once per distinct text) — exit status, agent, timing and job id. Counts
  come from the records read, never from the summary's `statistics`, which
  count ignored steps and superseded attempts: build `vllm/vllm-omni#21587`
  holds 62 records for 33 jobs, and the tool lists 29 jobs and reports 29
  superseded attempts where the summary says 65 jobs and 54 failed. A job
  state outside every list is declared on the result's first line and
  counted as unknown — never read as passed or in flight.
- **`log`.** One job's log, cleaned (the APC timestamp prefix and escape
  sequences off; the carriage returns of a progress overwrite handled so the
  log is not blanked) and cut to fit 40 kB: by default the newest 40 distinct
  failure-looking lines with a line of context each, then the last 30 lines —
  read left to right so a line whose passing verdict comes first is never
  selected, while `FAILED tests/x.py::test_parameters_passed_through` is — or
  the lines matching `match`, or the last `tail` lines. The failure line is
  not always near the end: Intel build #14292's `FAIL xpu dispatch (no card)
  (360s, rc=124)` sits 2,507 lines above it, and a 200-line tail shows the
  next session's passing output instead. A job that never started has no log;
  the tool says so instead of showing an empty view.
- **Written for a reader with no session context.** Every result and refusal
  names its build and ends in a ready-to-issue `[next: …]` call: the `log`
  calls of the jobs that did not pass, how to continue past a cap, the
  repeat call on a running build, or — when a build does not exist or its
  pipeline is not public — the membership route. Nothing is read from the
  environment or the config; no config key.
- **Proven by the reader it is written for.** A fresh `zai/glm-5.3-flash`
  session given only a URL and "find out why this build failed" reached the
  nine failing tests of `vllm-omni-amd-ci#18029` in three tool calls and the
  `360s, rc=124` line of `vllm-omni-intel-ci#14292` in two, with no human
  help, then compared neighboring builds unaided. A raised exception name is
  a failure signal only outside a test id (`…[ValueError]`,
  `…RaisesEngineDeadError::test_…` name exceptions without raising one), and
  `Killed` stays capitalized (`test_…[killed-connectors-2]`).

## 0.11.3 — 2026-12-07

Posted references link their destinations — an addressed reply's commit, a
thread's cites — and a reply names its commit once.

- **`Addressed in` now carries a working link.** The reply opener wrote
  the sha in backticks — plain text on GitHub, which autolinks only a
  bare full 40-character sha. The tool now resolves the sha (short or
  full) through the target repo's commits endpoint before the approval
  dialog and posts `Addressed in [`2b00f65`](…/commit/<full sha>):`.
  The same lookup verifies the commit resolves under the target —
  fork-network commits included; a sha no repo in the target's network
  holds refuses naming the repo, instead of posting a link that 404s.
  A `commit` that is not a hex sha refuses at validation.
- **A thread's cites link their files.** A cite rode the thread body as
  plain `path:line` text. Each location now posts as a link —
  `[\`path:line\`](…/blob/<PR head sha>/path#Lline)` — several
  comma-separated, each its own. Before the approval dialog, when
  any thread cites, the tool reads the PR's head sha and page from the
  pulls endpoint; a cite part that is neither `path` nor `path:line`
  refuses at validation.
- **A reply's answer no longer restates its commit.** Replies posted as
  `Addressed in \`8fda69846\`:` followed by `- Answers: Thanks — fixed in
  8fda69846. …` — the opener and the answer named the same commit, and
  the answer opened with an acknowledgement instead of the substance.
  The `answers` description now states the opener owns the commit
  reference (what changed and where; no restatement, no thanks), and an
  `answers` or `verification` naming the addressed commit again — either
  spelling, either prefix length — refuses at validation.

## 0.11.2 — 2026-12-05

The approval dialogs fit the terminal.

- **Every approval dialog is capped at twelve rows.** The commit dialog
  put the whole staged stat and the full message above its choices, and a
  sixteen-file commit with a two-paragraph message ran past the terminal,
  pushing the options off-screen — the owner could not find the accept
  button. pi renders a dialog's text unbounded and its option list last.
  Every dialog now composes within one row budget sized for a 24-row
  terminal: the commit dialog keeps the subject and a note on where the
  body lives and caps the stat, the gated-command dialog caps the
  classifier's reason, `/continue`'s confirm caps the list of interrupted
  calls, and a cut always names how many lines were left out.

## 0.11.1 — 2026-12-05

The `/btw` answer no longer outstays its welcome.

- **The `/btw` widget clears with the next prompt, and says how.** The
  answer stayed until the next `/btw` or a bare one, and nothing on the
  widget said so — the dismissal hint lived only in the usage notice that
  appears after a bare `/btw`. The header now carries `bare /btw clears`,
  and the next prompt that starts a run clears the widget: the aside is
  stale once the owner has moved on. A `/btw` still in flight when the
  prompt submits is not cancelled — its answer lands and then follows the
  same rule — and `agent_settled` stays deliberately unused, since it can
  fire before the answer is read or while the call is in flight.

## 0.11.0 — 2026-12-05

The titler's config is soft, `/btw` answers side questions out of band,
grants replay along the active branch, and `/continue` resumes an interrupted
session; the gates stay hard.

- **Titler config failures no longer fence.** A missing, malformed, or
  invalid `sessionTitle` section — no model included — aborted pi at load
  like a bad gate key. The gates never read the section, so it now turns the
  titler off with one warning at start naming the file, the key, and the
  fix; a pin that is unknown or unauthenticated gets the same warning at
  start (naming `/login`, then `/reload`) instead of one at the first prompt.
  The last layer carrying the section decides it — a valid later section
  repairs an earlier broken one. Unknown keys and bad gate values keep the
  fence and the abort.
- **Session grants replay along the active branch.** The replay folded
  `getEntries()` — every branch of the session file — and never re-ran after
  `/tree`, so a grant made on an abandoned branch covered the active one and
  the footer kept the pre-navigation set. It now folds `getBranch()` at every
  session start and after every `/tree` navigation, under validation (a
  legacy entry with `granted: "push"` or an unknown action name folds
  nothing), and a quit ends grants in time: a `cleared` entry anywhere after
  a grant in file order ends it, so navigating to before a past quit's
  clear restores nothing — `destructive` included.
- **`/btw`: one side question, answered out of band.** `/btw <question>`
  asks one question and shows the answer once below the editor — from a
  snapshot of the active branch's last dozen entries, the live run status
  (how long, which tool call is active), and two read-only probes (`gpu`,
  `cpu`) run from a closed argv table with no shell — and never enters the
  session: no entry, no message, and the main prompt cache intact (a later
  main turn read its cached prefix in the live run). The handler returns
  after the loading line, so an idle prompt is never held; a newer `/btw`
  aborts the older call. `btw` is a soft section like `sessionTitle`:
  `model` has no default — a missing or unresolvable pin turns `/btw` off
  with one warning at start.
- **`/continue`: resume the run a break interrupted.** A TUI lost mid-run or
  a killed process left the session on a tail — a reply that never came,
  tool calls whose results were lost, an aborted turn — with no way forward
  but a fresh prompt typed by hand. `/continue` classifies how the active
  branch ends and resumes it with one hidden custom message (`pi-kit-continue`,
  never rendered, never a user's words), confirming first when tool calls
  were interrupted — the model is told they produced no result and may run
  them again, so the user sees them. pi never re-executes a restored call and
  drops an aborted turn from the context; `/continue` leans on both and
  writes nothing. A completed turn, an empty session, a running or queued
  one is a noop with a notice.

## 0.10.0 — 2026-12-03

The pi floor is 1.7.0, and the approval dialogs say what they are.

- **Breaking: the pi floor is 1.7.0.** pi 1.4.0's RPC mode ignored an
  extension's `ctx.shutdown()` requested at session start (fixed in 1.5.1),
  so a config-fenced RPC session stayed up until the client's next command
  instead of aborting; `blockedKind` is typed since 1.6.1. CI's typecheck
  leg pins pi-coding-agent and pi-ai at 1.7.0 (the canary against `latest`
  stays); machines below the floor run `pi update`.
- **Approval dialogs report `permission`.** The gated-command, commit and
  post dialogs are selects that approve an action, and pi reports a select
  as a question by default. They now pass `blockedKind: "permission"`, so a
  terminal or dashboard that supports program status (OSC 7501) shows them
  as permission requests. tmux and screen receive no reports either way;
  the RPC dialog protocol is unchanged.
- **`draft` takes `targetDir`.** `bind` and `commit` have taken it since
  0.3.2, which let `draft` stay cwd-bound; the first cross-repo PR
  exercise hit that line — the draft landed in the session repo's root
  with a compare URL for the wrong repo. `draft` now resolves `targetDir`
  the same way they do and keys everything off that tree: the file, the
  template, the branches, the push remote, the landed commits.

## 0.9.2 — 2026-12-03

The titler folds into the one entry.

- **`[Extensions]` listed the package twice.** The titler shipped as a second
  manifest entry, so the startup listing read `zhtmike/pi-kit:src,
  zhtmike/pi-kit:src/session-title.ts`, both entries loaded the same config
  file, and the titler's config-error handling leaned on the other entry's
  fence. One glue entry over pure modules is this repo's layout rule; the
  titler's handlers now live in `src/index.ts` beside the tools, over the
  same `loadConfig()` and fence, and `src/session-title.ts` is gone. No
  behavior change.

## 0.9.1 — 2026-12-03

`post`'s parameter descriptions say what the schema wants.

- **Two descriptions read against their own schema.** `cites` is plural but
  takes one string, and its description never said so — a list is the
  natural reading, and the schema's rejection names no remedy. `text`'s
  description called it "the body" while `comment` and `pr` name theirs
  `body`, so the natural call was `body` and only the validation hint
  could redirect it. Both now state the contract up front — `cites` is one
  string, several locations comma-separated; `text` is the review kind's
  prose param, `comment` and `pr` use `body` — and the three validation
  hints say the same. No schema change: the shapes were right, their
  descriptions were not.

## 0.9.0 — 2026-12-03

Sessions name themselves — a second entry titles them from the first prompt.

- **`/resume` listed pasted paragraphs.** A session without a name shows its
  first message, and a first message is often a stack trace or a spec. The new
  entry `src/session-title.ts` makes one background model call on the first
  user prompt of an interactive session and stores the reply as the name
  (`pi.setSessionName`) — never awaited by the run, once per session id per
  process, and never over a name set by hand: checked at trigger and again
  at set time, a `/name` while the call is in flight aborts it, a cleared
  name stays clear. A resumed or forked session is titled from its first
  prompt; print/JSON runs are never titled (the trigger needs a UI).
- **The titling model is the configured one — nothing else.** `sessionTitle.model`
  names it (`"provider/model-id"`); there is no pick and no fallback, and the
  key is required: with the package installed, a config without it throws at
  load like any other config error (fence, abort, the error naming both config
  paths and the key to set). A pin unknown or unauthenticated at call time is
  a warning naming the fix.
- **The request is shaped for a light model.** The configured instructions,
  the cap line, and two message → title examples (English and Chinese — the
  format and the language rule shown, not told) form the system prompt; the
  user turn restates the task beside the prompt, fenced in `<message>` — the
  first prompt often carries instructions of its own, and a small model follows
  the last instruction it sees. Reasoning is asked at `minimal`, and the answer
  is capped at 4 × `maxLength` tokens (pi adds the thinking budget on top);
  no prompt cache is sent, and the call is cut at `timeoutMs`.
- **The reply becomes a plain title.** The first line that still holds text
  once peeled — fences and markdown markers off, then a `Title:`/`标题：`
  label, wrapping quotes, and a leading bullet peeled in rounds, since
  wrappers nest — whitespace collapsed; the sentence period dropped; capped
  at `maxLength` code points, cut back to the last space when one sits past
  the half-way mark. An empty result, an error, or the deadline is one
  warning — the session stays unnamed.
- **Every knob is config, keys whole.** `sessionTitle` joins `pi-kit.json`
  as one key: `model` (required — no default), `maxLength`, `promptChars`,
  `timeoutMs`, `instructions` — a partial object takes defaults, a later
  layer replaces the whole section (and so must carry the model too), unknown
  subkeys and bad values throw naming `sessionTitle.<key>`, the file, and
  the valid shape. A config error registers nothing in the titler; the gate
  entry's fence owns the abort.
- **The fence says why.** A config error now shows its reason in the TUI and
  RPC at session start (an error line, the same text the blocked tool results
  carry). The TUI only acts on a shutdown request after a run settles, so a
  missing required key on first launch would otherwise have read as a hang.

## 0.8.0 — 2026-12-02

The destructive gate is gone — the dialogs stopped too many runs.

- **The destructive tier is dropped from the classifier.** The 0.7.2 fix
taught blanket approvals to name `destructive`, but the dialogs kept
interrupting runs — `git stash drop` in a recovery, `git reset --hard`,
`rebase`, `restore` are routine agent work, and each raised "this can
destroy work — approve?". The gate fired too often for what it caught,
so the owner dropped it. Local work-discard forms (`reset --hard`,
`clean`, `checkout -- <path>`/force/`-B`, `restore` worktree forms,
`stash drop/clear`, `branch -D`, `rebase`, `reflog expire/delete`) ride
allow; force/delete push forms join the push ask row (owner check,
dialog, `push` grants and standing allows); bash `git commit
--amend`/`--no-verify`/`-n` join the bash-commit refusal — the commit
tool is the route, every form. The `destructive` action stays — the
coarse all-gates grant, covering the refuse rows and non-owner pushes —
and the ask/refuse/selfmatch gates are untouched; the claim floor now
stops ask-tier shapes only (the folded rows pass it like every allow
shape).

## 0.7.2 — 2026-11-24

`approve` says what a blanket approval must include.

- **A pre-approved long run stopped at a dialog** — "I have pre-approved
  all gates" was recorded as `commit, push, pr, comment`; a `git stash
  drop` in the recovery then raised the destructive dialog. The
  `destructive` grant is the YOLO switch and recognition is the agent's
  judgment, not a grammar — so the judgment now reads it: `approve`'s
  description says a blanket approval is every action, `destructive`
  included, and its result names the actions left out and what still
  stops the run — a dialog for destructive shapes, a block for refuse
  ones — with a hint to add `destructive` when the approval covered every
  gate.

## 0.7.1 — 2026-11-24

`commit` refuses a message that carries its own AI-assistance disclosure.

- **A landed commit carried the footnote twice** — the body ended with a
  hand-written `AI assistance (pi coding agent, GLM-5.4) was used for this
  change.` above the trailers the tool injects (`AI-assistance:` and
  `Co-authored-by:`) (verl-omni#953, `164a7ea`). `post` owned its
  disclosure since 0.6.0; `commit` now does too: a subject, body, or
  trailer line carrying its own — the footer sentence (`AI assistance … was
  used …`, whatever its purpose), an
  `AI-assistance:` trailer, the agent's own `Co-authored-by` — refuses
  naming the line and the injected trailers; a human co-author's trailer
  passes. The sentence check now matches any purpose ("was used for this
  change" read as a finding before — only "for this review" matched).

## 0.7.0 — 2026-11-24

Thread anchors settle onto the diff; GitHub's error body reaches the result.

- **A thread on an undiffed line reached GitHub and 422'd** — the pre-check
  compared only anchor *paths* against `…/pulls/<n>/files` and dropped the
  `patch` in the same response, so `docs/examples/config.md:3` passed (the
  file was diffed, its hunk at 553-561) and the review died after the
  approval (verl-omni#947). A line outside the file's hunks now settles
  onto the nearest diffed line, the requested `file:line` becoming the
  thread's `cites` when it carried none; the dialog and the result name
  each move (`config.md:553 (was :3)`). A thread in a file with no diffed
  line to anchor — deleted, or removals only — refuses.
- **The 422 said nothing** — the failure line took `stderr || stdout`, but
  `gh api` prints GitHub's JSON error body to stdout and only
  `gh: Unprocessable Entity (HTTP 422)` to stderr, so the field GitHub
  named was discarded and diagnosing took an extra diff read. The failure
  now carries GitHub's body (`Validation Failed — comments[data][line]:
  invalid`) and, for a threaded review's 4xx, the remedy; a file without a
  rendered patch (binary, oversized, a pure rename) stays uncheckable.

## 0.6.0 — 2026-11-23

The review thread contract: the tool owns the disclosure; threads carry
severity, a label, and a cite.

- **A review posted two AI-assistance footnotes** — the review text ended
  with a hand-written footer (`AI assistance (pi, zai/glm-5.4; research
  lanes …) was used for this review.`), `post`'s exact-match check missed
  the variant and appended its own (verl-omni#933). The tool now owns every
  disclosure: a review text or comment body carrying a disclosure line —
  the footer sentence in any wording, a reply marker, an assistance
  heading — refuses naming the line; the exact-match tolerances are gone.
  A finding that merely mentions assistance passes.
- **Inline threads carried no severity** — a reader could not separate
  blocking asks from cleanup without the summary. Every thread passes
  `severity` (`blocking` | `minor`) and opens with it; the verdict and the
  threads agree (`clean` takes no comments; a `blocking` thread refuses
  under `minor`).
- **Finding lettering did not resolve** — the summary's "Fix direction
  (C1–C7)" had no counterpart on the threads, so the lettering was
  rewritten away. `label` is a short finding id the summary refers to — one
  token, unique per review — rendered bold: `**C1** [blocking] ask — fact`.
- **A finding outside the diff was mis-anchored by hand** — GitHub threads
  diffed files only; a finding on `docs/api/reward.rst:104` was anchored
  on a diffed export line with the cite hand-placed in the ask and the
  deviation narrated (verl-omni#925). `cites` names the finding's own
  location and renders between the severity and the ask; before the
  approval dialog, only when there are threads, every anchor path is
  checked against the PR's diff (one `gh api …/files` read) — an anchor
  outside refuses naming `cites` instead of GitHub's 422 after the
  approval.

## 0.5.0 — 2026-11-23

The posting audit: one tool composes and posts every review surface; verdicts standardized.

- **Posting a review took two user asks and the coarse destructive grant** — the only route that could carry inline threads (`gh api POST …/reviews`) was refuse-tier, the suggested `gh pr review --comment --body-file` route cannot carry threads at all, and in repos where `.pi/` is not gitignored every ask-tier route died at the claim floor and `bind(post)` refused — the floors funneled a routine comment post into the all-gates override (observed end-to-end on verl-omni#882). The new `post` tool composes and delivers in one call — a review (the COMMENT event pinned in the payload; it can never approve or reject a PR), a comment, a reply, a PR create/edit — gated on the existing `comment`/`pr` actions: one approval covers it, in any repo, with no bind file and no claim.
- **`review` and `post` duplicated one surface** — review composed texts post recomposed from mirrored params. `review` is deleted; `post` owns composition (verdict line, reply shape, markers, footers). Presentation stays in the conversation; post takes the same structured inputs and composes deterministically — what was approved is what posts.
- **Verdicts are standardized** — kind review picks `clean` | `minor` | `blocking` (register-free glosses; merge directives stay in the free text), kind reply keeps `addressed` | `skipped`; a token in the wrong kind is an error naming both sets.
- The tier widening is deliberate and named in docs/api.md: the raw reviews endpoint stays refuse (it can carry verdict states); post's payload structurally cannot, so it rides the ask ladder.

## 0.4.2 — 2026-11-22

Sequential milestone lanes get the latest verified commit as base.

- **The defect** — `checkout worktree` returned an existing worktree
  as-is, so a second implementation lane on the same session built on a
  stale HEAD: milestone 2's brief described work against code milestone
  1's commit had already changed. A **clean** worktree whose HEAD differs
  from the checkout's is now re-rooted at the checkout's HEAD (the
  session's own scratch tree — a clean reset loses nothing); a dirty one
  is still returned as-is (its edits are unlanded work), and the exists
  body now says which case you got.

## 0.4.1 — 2026-11-22

The ease-of-use audit: the co-author address fixed to the project's
own domain, the commit surface tightened for lanes and duplicate trailers.

- **The co-author address attributed the wrong project** — the domain under
  `Co-authored-by` derived from the model's baseUrl, so commits landed
  `noreply@z.ai` — the model provider's domain, not the harness project's.
  The address is fixed at `noreply@pi.dev` and never degrades to a bare
  name; commits before 0.4.1 carry the provider-domain address, so GitHub
  splits the co-author avatar row across the change.
- **The trailers param invited double attribution** — an agent following
generic conventions could pass its own `AI-assistance:`/`Co-authored-by:`
and double-inject the disclosure. The `trailers` param description now
states the identity trailers are injected automatically — pass only the
rest (deliberately no hard-coded dedup — name-matching heuristics drift
with conventions; the description is the contract).
- **commit could land from a lane** — a dispatched lane could commit directly,
  bypassing the parent-applies-the-patch flow. `commit` now refuses in any
  lane (`PI_MINIMAL_DISPATCH_CHILD`): lanes never land code; the parent
  session applies the patch and lands it through this gate.
- **draft silently dropped a conflicting `assistance` param** — when the
  body already carried the AI-assistance section, the param vanished
  without a word. The conflict now refuses: put the text inside the body's
  own section or drop the param.
- **Smaller** — `bind`'s description states the tree-row rule's operative
  point (your own session's tree row never pays for your own commit —
  dispatch the reviewer lane); the not-in-a-git-tree refusal names the
  remedy (`targetDir` inside the tree, or run from inside it); the claim
  floor's block no longer wraps the inner reason (`claim check failed
  first — …` is gone); the config-fence reason reads `pi-kit config is
  invalid — …`; the blind-probe and empty-sid refusals (claim runner;
  `clean`/`worktree`/`bind`) name the environment defect — report it, do
  not retry.

## 0.4.0 — 2026-11-22

The all-gates override, plus the four-repo cross-audit fixes.

- **The all-gates override** — the owner approves gates wholesale ("I have
  approved all gates") and expects that to mean every operation; the
  `destructive` grant left the refuse rows barred, so "all gates" silently
  wasn't. A session `destructive` grant now covers every shape past ask —
  destructive rows, the refuse rows (bash `git commit`, gh state verbs,
  review verdicts, non-owner pushes) — and waives a gh post's `--body-file`
  bind the way a pre-approved commit already waived its tree bind. Standing
  allows still top out at ask (config-time pre-approval never reaches
  refuse), uncovered refuse reasons name the override
  (`approve(actions: ["destructive"])`), and `selfmatch` stays outside —
  it catches the agent killing its own shell, which no grant means.
- **Draft's hint led into a wall** — `draftNextHint` pointed at
  `gh pr create --body-file` with no bind step, so the hinted command hit
  `postBindRefusal` on first attempt, every time. The hint names the bind
  step; `review` results gain the same post-path hint (write → bind →
  `--body-file`).
- **Bind's sid prose was half wrong** — "the spender's own sid never
  counts" is true of tree rows only; the post path has always accepted the
  composer's row. Description, result body, docs, and the `binds.ts`
  comment now scope it to kind `tree`.
- **Smaller** — anchorless `review` comment (the issue-comment surface:
  `file`/`line` optional but paired, `ask` required); `answers` marked
  required; `commit`'s `[next:]` gains the `checkout clean` close-out;
  description trims across checkout/approve/commit/review (~150 tokens per
  request); the footgun set's rationale documented (`-M`/`-C`/`-f` are
  recoverable force-spellings, `-D` drops unmerged commits);
  `PI_MINIMAL_DISPATCH_CHILD` documented as a cross-package contract;
  AGENTS.md states the non-goals.

## 0.3.3 — 2026-11-22

Tests: the binds ledger gets its own characterization suite.

- **The gap** — `src/binds.ts` was exercised only through `claim.test.ts`'s
  record→find→spend trio; its edge semantics (lock refusal, corrupt-file
  propagation, kind+hash keying, sid exclusion, MAX_ROWS trim, silent row
  drops) had no guard. `tests/binds.test.ts` pins current behavior
  export-by-export (24 tests, temp-rooted, the suite's local-`t` pattern)
  and joins the `npm test` chain.
- **Pinned semantics worth naming** — readBinds normalizes `version` on
  read (a file's `99` never surfaces); `spendBind` never consults `sid`
  (the self-bind guard lives solely in `findBind`); a corrupt binds file
  always throws from record/spend and is never rewritten; an empty
  `recordBinds` still creates the file when absent; read errors beyond
  ENOENT are swallowed — a non-file at the binds path reads as empty
  binds (stamp.ts's readers rethrow; pinned as-is).

## 0.3.2 — 2026-11-22

Cross-repo sessions: `bind` and `commit` take `targetDir`.

- **The defect** — a session rooted in one repo that staged work in
  another (skills fix from a harness-setup session) hit walls in sequence:
  the bash `git commit` refusal points at the `commit` tool, but `commit`
  and `bind` resolved only the session cwd — "nothing staged" in the
  session's repo, no path to the staged one. The claim floor and the
  git/gh bash floor were already per-target (`targetDir` from classified
  commands); the gated tools were the gap.
- **The fix** — both tools take optional `targetDir` (default: the
  session's cwd), expanded as the shell would with a loud block on
  unexpanded residue, exactly the bash floor's vocabulary. `commit`
  ensures the claim in that repo, so the one-editor guarantee rides the
  retarget; `bind` records the row in that repo's `.pi/REVIEW_BINDS.json`.
  Proven end-to-end headless: a bind called with a scratch repo's
  `targetDir` from an unrelated cwd landed the row in the scratch repo's
  `.pi/`, the session repo's binds file untouched.
- `draft` stays cwd-bound (PR scaffolding for the session's own repo);
  `checkout` stays the session-tree tool — cross-repo edits already claim
  per-target through the edit floor.

## 0.3.1 — 2026-11-21

The TUI audit release: every surface states one thing, in the place it
happens.

- **Status bar = session grants only** — the seven other footer labels are
  gone (pending/ours/blocked checkout, standing/session/committed echoes,
  waiting-on-person): speculative, steady-state, or per-op echoes
  duplicating what the on-screen dialog, the blocked tool result, or the
  `[pi-kit: allowed via …]` annotation already carries. The footer renders
  `approved: <actions>` while grants stand, empty otherwise.
- **Missing-bind confirm dialog removed** — an unaudited click-through
  duplicating the approve path that already waives the bind when commit is
  pre-approved. Unbound commits refuse in TUI exactly as headless, with one
  reason naming the reviewer-lane loop (review → bind → re-call; re-review
  after edits until the staged tree matches the bound tree).
- **Record failures at the point of failure** — `approve` errors loudly when
  the session record is unwritable; a dialog whose for-this-session click
  fails to persist annotates the result (approve once + the capped reason)
  instead of writing a footer part.

## 0.3.0 — 2026-11-21

The pi-minimal-dispatch alignment release: one vocabulary, one entry, one
presentation module, lean schemas.

- **Tool renames** — `git_commit`→`commit`, `review_bind`→`bind`,
  `pr_draft`→`draft`, `review_text`→`review` (`checkout`, `approve`
  unchanged): six single-word names on one surface. No aliases — the owner's
  machines are the whole install base; the consumers (harness-setup guide,
  skills repo, local config, installed copy) follow in the same pass.
- **One gate-action vocabulary** — `commit, push, pr, comment, tag, release,
  destructive` now keys approve's params, the session-approval record, the
  footer display, AND `standingAllows` shapes (config files renaming:
  `git_commit`→`commit`, `git push`→`push`, `gh pr create`/`gh pr edit`→`pr`,
  `gh comment`→`comment`, `git tag`→`tag`, `gh release`→`release`).
  Semantic widening, named: `pr` merges `pr_create`+`pr_edit` — one trust
  domain, the PR compose surface, mirroring how `comment` already spans the
  issue/PR prose surfaces; a `pr` grant now covers edit where a create-only
  approval didn't. The shape→action map is one tested function
  (`actionOfShape`) instead of two hand-maintained tables.
- **Layout decoupling** — the three `extensions/` files collapse into one
  glue entry `src/index.ts` (the manifest lists it alone; the claim floor
  registers first, preserving the short-circuit). Untested pure logic moved
  out of extension files: `commitMessage`→`identity.ts` (also fixed: the
  trailer block now blank-separates from the body, so git parses
  `Co-authored-by` as trailers), PR-template discovery→`envelopes.ts`,
  draft's git lookups (head/base/remote/log-range)→`githelp.ts`.
- **New `src/format.ts`** — every composite human-facing text in one pure
  module: tool result bodies, dialog bodies, floor block reasons, footer
  labels, and `[next: …]` hints chaining the workflow (bind names its
  spender, commit names push/draft, draft names the post, worktree names
  working under the returned path). Schema descriptions shrank to the lean
  contract — reviewer-lane policy, bind flows, and dialog orders moved out
  of descriptions (which bill on every request) into runtime refusals and
  hints; docs/api.md stays the full reference and pins the chaining
  convention, not the hint wording.

90 unit tests across nine suites (new: format, identity); npm test and tsc
clean.

## 0.2.4 — 2026-11-21

The footer segment drops its `pi-kit:` prefix — `[checkout: … · approved:
commit, push]`. The part labels carry the domain, and the shape matches
pi-minimal-dispatch's `[lanes: …]`: bracketed segments that read apart on
pi's single shared status line. A new status suite pins the bracketed merge.

## 0.2.3 — 2026-11-21

Pre-approvals go YOLO, per the owner's direction. Every approval dialog
offers "Approve until the session ends" — the destructive dialog included,
where the session choice records one coarse `destructive` grant covering
every destructive shape (still never standing-allowable; refuse-tier
unchanged). A pre-approved commit (standing allow or session grant) waives
the missing-bind confirm outright — the bind row still spends when present,
and the uncovered case keeps the plain-language human confirm.

## 0.2.2 — 2026-11-21

Every human-facing prompt speaks plainly now. The missing-bind fallback
says what is on record (no independent review of this exact final diff —
usually because the diff changed after the reviewer ran), what confirming
means (you personally read the final diff just now), and what Cancel does
(the agent dispatches a reviewer lane, then retries). The ask dialog asks
"approve this command?" instead of naming a tier; the destructive dialog
leads with "this can destroy work" and says plainly that session approvals
never cover it. A stale "like `git add`" claim-floor comparison died in the
code comment and the docs gate list.

## 0.2.1 — 2026-11-21

Session-scoped approval now covers every ask shape: the `approve` vocabulary
gains `comment`, `tag`, and `release`, so `gh comment`, `git tag` write forms,
and `gh release create/upload` dialogs offer "Approve for this session" (and
`standingAllows` gains the `git tag` and `gh release` shape keys). The dead
`humanChannel` helper is gone (the approve tool enforces its channel inline).

## 0.2.0 — 2026-11-21

Both bash-floor classifiers inverted to blacklists (pi-spirit): every
agent-typed git/gh command defaults to allow; only high-risk operations
gate.

- git gated rows: `git commit` bash forms (refuse — the `git_commit` tool
  route), `git push` (ask, owner-checked — unchanged), `git tag` write forms
  (new — ask; list forms flow), and the destructive footgun set
  (`reset --hard`, `clean`, `checkout --`/`.`/`./`/`:/`/force/`-B`, worktree
  `restore`, `stash drop/clear`, `branch -D`, `rebase`,
  amend/`--no-verify`/`-n`, force/delete push, `reflog expire/delete`;
  `restore --staged` alone now flows).
- gh gated rows: the post surfaces (`pr create/edit`, `pr`/`issue comment`,
  `pr review --comment`, `issue create/edit`) keep the bound-`--body-file`
  discipline (ask; inline prose refuses), state verbs and review verdicts
  keep refusing, and `release create/upload` joins at ask (the git-tag
  twin). Everything else — unlisted verbs, `pr checkout`, `gh api` GET and
  non-mutation implicit POST — flows.
- An unknown git/gh global flag asks outright (on git, known valueless
  globals like `-p`/`--paginate` shift bare): no flag's value or subcommand masquerades
  past the gate (`git -p push origin main` and `git --namespace x push`
  both ask). Claim targets and post `--body-file` paths expand
  `~`/`$VAR`/`${VAR}` as the shell would (fixes the `cd ~/repo && git …` and
  `cd $D && git …` false blocks); unexpandable residue blocks loudly.
- Routine local writes no longer stop at the claim floor (`git add`
  included) — the tracked-edit floor and the tools carry the invariant;
  `standingAllows` drops the now-allow-tier `gh api` shape.
- Footer: one-time dialog approvals annotate the tool result instead of
  persisting; session approvals render as action names; the approve record
  now persists the quoted source in its session entry (the audit trail);
  the pi-kit segment self-labels `[pi-kit: …]` on pi's shared footer line.
- Liveness probe closure deduped (claimrun uses stamp's lockProbe); the
  dead input listener is gone.

Heredoc bodies are stdin data — swallowed whole unless the receiver is a
shell (bash/sh/zsh/dash/ksh), whose body keeps classifying line by line
(an identifier-shaped tag is required, so `$((1<<2)) && git push` still
gates); escaped quotes inside double quotes no longer split a quoted
string; gate dialogs preview the command as one capped line (160 chars),
never a screen-covering echo.

78 unit tests across six suites (classify rewritten to the blacklists, new
util suite for expandShellPath); npm test and tsc clean.

## 0.1.0 — 2026-11-21

First cut: the personal hard-boundary package for the pi coding agent — three
extensions, six tools, two floors, one pure core each; no runtime
dependencies beyond the pi host.

- **checkout-claim** — one live session per git work tree: a liveness stamp
  `.pi/OWNER.json` `{sid,pid,host,token}` (uptime-based start token), rows
  0–7 (create / proceed / re-stamp / retain / replace-under-lock), the
  `checkout` tool (status/claim/worktree/clean), and the tracked-edit floor
  that resolves targets through symlinks and consults the tier classifier
  for bash shapes.
- **git-api** — the git/gh approval boundary (session approvals are the agent's judgment recorded through `approve` — no phrase matcher; `git ls-tree` joined the allow row): the tier table (allow / ask /
  destructive / refuse / self-match, per-segment most-restrictive-wins),
  `git_commit` (hooks on, identity trailers, review-bind spend, log
  verification), `review_bind` (tree/post rows, thinking floor), session
  approvals from the TUI typing channel, and per-repo `standingAllows` under
  pi's config overlay convention.
- **review-text** — `pr_draft` (template coverage, AI-assistance section,
  local compare URL) and `review_text` (comment/reply/summary with the
  marker appended); no posting, no network — the no-gh-write environment is
  a first-class mode.

74 unit tests across five plain-node suites; typecheck floors pi 1.4.0 and a
canary against latest. Install: `pi install git:github.com/zhtmike/pi-kit`.

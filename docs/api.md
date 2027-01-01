# pi-kit API reference

Personal hard-boundary tools for the [pi](https://pi.dev) coding agent. One
extension entry (`src/index.ts`): seven single-word tools, two floors, the
session titler, the `/btw` side question, and `/continue`. Git-installed:

```
pi install git:github.com/zhtmike/pi-kit
```

Descriptions are minimal by contract — purpose, workflow skeleton,
non-inferable semantics, unenforceable warnings; the mechanics below are
enforced by runtime errors and chained `[next: …]` result hints, not schema
prose.

## The gate-action vocabulary

One table keys every gated surface — `approve`'s params, the session-approval
record, the footer display, and `standingAllows` shapes:

| action | covers | classifier shape | standing-allowable |
|---|---|---|---|
| `commit` | the `commit` tool's own gate | — (bash `git commit` is refuse-tier) | yes |
| `push` | `git push` (owner-checked under any allow) | `git push` | yes |
| `pr` | PR compose surfaces, create and edit — and `post` kind `pr` | `gh pr create` · `gh pr edit` | yes |
| `comment` | prose on issues/PRs — `pr`/`issue comment`, `pr review --comment`, `issue create/edit` — and `post` kinds `review`/`comment`/`reply` | `gh comment` | yes |
| `tag` | `git tag` write forms | `git tag` | yes |
| `release` | `gh release create/upload` (the git-tag twin) | `gh release` | yes |
| `destructive` | the refuse rows and non-owner pushes (the coarse all-gates grant) | — (per-shape never) | no — session-grantable only |

## Configuration

pi's overlay convention — defaults, then `~/.pi/agent/pi-kit.json`
(`PI_CODING_AGENT_DIR`), then `<project>/.pi/pi-kit.json`; later layers
overwrite keys whole (arrays replace). Any layer may be partial; an unknown
key or an invalid value throws naming the file and the valid choices. A
config error fences the session: every gated operation blocks naming the
error, TUI and RPC show it at start, and the process aborts (RPC at once, the
TUI after the first run settles — pi defers a shutdown request until then;
print/JSON exit 1). One exception: a **soft section** — `sessionTitle` (the
titler) or `btw` (`/btw`) — that is missing, malformed, or invalid turns
that feature off instead, and start shows one warning per off section
naming the file, the key, and the fix. The gates never read a soft
section, so none is weakened by one.

```jsonc
{
	"agentName": "pi",                    // identity in trailers, markers, disclosures
	"ownerLogins": ["zhtmike"],           // logins whose remotes `git push` may resolve to (empty = every push refused)
	"standingAllows": [                   // per-repo pre-approvals, ask-tier actions only
		{ "repo": "zhtmike/skills", "shapes": ["commit", "push"] },
		{ "repo": "*", "shapes": ["comment"] }
	],
	"sessionTitle": {                     // the session titler — one key, replaced whole by a later layer
		"model": "zai/glm-5.3-flash",       // required, no default: without it the titler is off and start warns
		"maxLength": 60,                    // hard cap on the title, in code points
		"promptChars": 2000,                // how much of the first prompt the titling model sees
		"timeoutMs": 20000,                 // the background call's deadline
		"instructions": "You title a coding-agent session from its first user message. …" // the titling model's system message
	},
	"btw": {                            // the /btw side question — a soft section like sessionTitle
		"model": "zai/glm-5.3-flash",       // required, no default: without it /btw is off and start warns
		"timeoutMs": 30000                  // deadline for each side call
	}
}
```

Standing shapes: the ask-tier rows of the table above — `commit`, `push`,
`pr`, `comment`, `tag`, `release`. Destructive and refuse shapes are
rejected at load.
The `git push` owner check (`ownerLogins`) still applies under any standing
allow; a session `destructive` grant overrides it (the all-gates override).

`sessionTitle` is one key — the [session titler](#session-titles)'s whole
section. A later layer's object replaces it whole: fields it leaves out
return to the defaults above, not to the earlier layer (the keys-whole rule
every key follows), and the last layer carrying the section decides it. An
unknown subkey, an invalid value, a non-object, or no model at all turns the
titler off, the warning naming `sessionTitle.<key>`, the file, and the valid
shape — for a missing model, both config paths and the key to set; a later
layer's section carries the model too, or it is dropped with the rest of the
earlier layer's section. A valid later section turns an earlier broken one
on, and the earlier warning is not shown — it describes a section no longer
in force.

`btw` is the other soft section and follows the same rules — one key
replaced whole, `model` required with no default, `timeoutMs` 1–600000 —
and its warning reads `pi-kit: /btw off — …`; while it is off, `/btw`
refuses with that text instead of answering. Each section is decided on its
own layer by layer.

## The checkout claim

One live session per git work tree. The stamp is `.pi/OWNER.json` =
`{sid, pid, host, token}` at the work-tree root; `token` is the process start
token (Linux `/proc/<pid>/stat` field 22 — uptime ticks, immune to
wall-clock steps; elsewhere `ps -o lstart=`). Stamp and bind files are
created only where `.pi/` is gitignored — pi-kit never edits ignore files.

### Tool `checkout`

| action | behavior |
|---|---|
| `status` | stamp state + owner liveness |
| `claim` | take the checkout; replaces only a dead same-host owner |
| `worktree` | the blocked-session escape: returns an existing-or-new detached worktree at `<root>/.pi/worktrees/<sid>`; an existing **clean** worktree whose HEAD differs from the checkout's is re-rooted at the checkout's HEAD (sequential milestone lanes get the latest verified commit as base); a dirty one is returned as-is (its edits are unlanded work); the main checkout's claim is unchanged |
| `clean` | delete exactly `.pi/work/s/<own sid>/` — siblings unreachable, empty sid refuses |

There is no `release` action — the stamp is not a chore the model performs. A
quit or exit unlinks, best-effort, the stamp **this process** wrote — matched
on pid, host and start token, the row-2 identity — so a replacement's
re-stamp under a new sid goes with it and another process's stamp never does,
same sid or not; reload/new/resume/fork keep it (the process stays).

### The claim rows

| row | condition | outcome |
|---|---|---|
| 0 | stamp absent | create (`O_EXCL`) and proceed — unless blind probe/empty sid (write nothing, block) or `.pi/` unignored (block) |
| 1 | our sid | proceed |
| 2 | our pid+token, older sid (session replacement after `/new`…) | re-stamp with the current sid, proceed |
| 3 | other host | block, retain |
| 4 | same host, pid alive, token matches | block, name the owner, name the worktree escape |
| 5 | same host, pid dead or token differs (reused pid) | replace under `.pi/OWNER.lock` |
| 6 | malformed/incomplete stamp | block, retain |
| 7 | liveness unknown | block, retain — unknown is never dead |

### What the floor sees

- `edit`/`write` on **tracked** paths outside `.pi/**` (target resolved through symlinks — an edit under a symlinked install is gated against the source repo's tree), plus `.pi/OWNER.json` (names `checkout`) and `.pi/REVIEW_BINDS.json` (names `bind`). Every other `.pi/**` path passes; untracked writes, non-git trees, `user_bash`, and redirections are not seen (the named tunnel — a shell redirect onto `OWNER.json` rides it).
- bash shapes that are ask-tier: create-or-block the claim **before** the ask dialog (the claim floor registers first). Allow-tier git shapes — `git add`, `git rebase`, `git reset --hard` included — do not stop at the claim floor; a local write into a foreign-held tree is standing-assumption residue (the tracked-edit floor and the tools carry the invariant for the paths that matter).
- A dispatched lane with `edit` granted is gated the same way.

## Git/gh operations

### The tier table

| shape | tier |
|---|---|
| every other agent-typed git command — reads, routine local writes (branch/switch/checkout/stash/merge/pull/`restore --staged`/soft-mixed reset/config/remote/rm/add/worktree/submodule/…), the work-discard forms (`checkout -- <path>`/`.`/`./`/`:/`/force/`-B`, `restore` worktree forms, `reset --hard`, `stash drop`/`clear`, `branch -D`, `rebase`, `clean`, `reflog expire`/`delete`), unlisted subcommands, and relocated (`-C`/`--git-dir`/`GIT_DIR`) or `-c`-configured forms; and every other gh command — all reads/downloads/searches, `pr checkout`, unlisted verbs, and `gh api` GET, implicit POST, or explicit `-X` with no state path and no prose fields | **allow** — no dialog, no claim-floor stop |
| `git push` (force/delete forms included, resolved owner ∈ `ownerLogins`); `git tag` write forms (create/`-f`/`-d`; list forms flow); gh post surfaces — `gh pr create`, `gh pr edit`, `gh pr/issue comment`, `gh pr review --comment`, `gh issue create/edit` (inline prose is refuse below); `gh release create/upload` (the git-tag twin) | **ask** — dialog offers once / for-this-session / refuse; session approvals and `standingAllows` may cover it |
| bash `git commit` in any form (`-m`, `-F`, `-t`, `--amend`, `--no-verify`, `-n`); `git push` to a non-`ownerLogins` (or unparseable — SSH alias, non-GitHub) remote; gh state verbs — `pr merge/close/reopen/ready`, `issue close/reopen/delete`, PR→draft, `release delete/archive`, and the state verbs on any gh noun; `gh pr review --approve/--request-changes`; `gh api` (GET or POST) that merges/closes/submits a review verdict, graphql `mutation`, or prose via `-f body=`; inline gh prose (`--body`, heredoc, `--body-file -`) | **refuse** — no dialog; the reason names `commit` where it exists — covered only by a session `destructive` grant (the all-gates override) |

Closing rules: anything that changes PR/issue state or posts a review verdict
is refuse. A gh post carrying prose is ask **only** with `--body-file` of a
[bound](#tool-bind) file (the `post` tool is the bind-free route — the text
rides the call); inline `--body`, heredocs, and pipes
(`--body-file -`) are refuse naming `--body-file`. The post surfaces parse
their flags: metadata and `--attach <file>` (an upload, never prose) ride
along without affecting the bind, and an unknown flag refuses naming itself
rather than surfacing as a missing bind. Any `-f`/`-F` makes `gh api` a POST
regardless of `-X`. Compound commands evaluate per segment,
most-restrictive-wins; a heredoc body is
stdin data — swallowed whole unless the receiver is a shell (`bash`/`sh`/
`zsh`/`dash`/`ksh`), whose body keeps classifying segment by segment —
an unclosed quote inside such a body (an apostrophe in a comment, say)
swallows the rest of the script into one lump (residue, below). Wrappers (`sudo`,
`env`, `bash -c`, `xargs`, …) classify the inner command; a git or gh
first token that is not a plausible subcommand asks, and an unknown global
flag asks outright — on git, known valueless globals (`-p`/`--paginate`
and friends) shift bare; no flag's value or subcommand masquerades past the
gate. `-C`/`--git-dir`/`GIT_DIR` record
the claim target (`--git-dir`/`GIT_DIR` first, else `-C`, else the cwd after
a leading `cd`) and never change a tier; `-c` and other global flags only
consume their value. Claim targets and post `--body-file` paths expand
`~`/`$VAR`/`${VAR}` as the shell would; unexpandable names (same-line
assignments, `${VAR:-def}`) block loudly at resolution. Bare push resolves
`branch.<name>.pushRemote` → `remote.pushDefault` → `branch.<name>.remote` →
`origin`; a URL argument is parsed itself. `pkill -f`/`pgrep -f` whose
pattern matches the calling shell's own command string blocks with the
remedy: kill by PID from `nvidia-smi --query-compute-apps=pid` /
`pgrep <exact-name>` output, after verifying the PID is not your own shell.

Headless (`--mode json`/`print`, lanes): covered ask-tier shapes proceed (the
result names the approval); uncovered ones block
— approval coverage, not interactivity, is what headless execution needs.

### Session approvals

Recognition is the **session agent's judgment, not a hard-coded grammar**.
When the user's TUI message grants gated actions — a directive ("push it"),
an approval of named verbs, or a blanket approval of the session/gate ("I
have approved the gate", "I have human approved the session") — the agent
calls `approve` with the actions it judged granted and a short quote of
the user's words. Hedges, negations, and questions are not approvals; the agent
decides, and the record is the audit trail. A blanket approval — "all
gates", YOLO, everything — is the whole vocabulary, `destructive`
included: the result names the actions left out, and until `destructive`
is granted a refuse shape still blocks mid-run.

**Tool `approve`** — params: `actions` (the vocabulary table's actions:
`commit`, `push`, `pr`, `comment`, `tag`, `release`, `destructive`),
`source` (the quoted approving words). Records only in the
owner's TUI session (mode `tui`, no child markers — lanes and headless runs
never self-approve; their channel is `standingAllows`; child detection keys
on `PI_MINIMAL_DISPATCH_CHILD=1`, the marker pi-minimal-dispatch sets on its
lanes — renaming it is a cross-package contract). A grant stays in force
on the branch that carries it: it survives compaction, quit, reload, resume,
and fork (session entries), replays at every session start and after every
`/tree` navigation, and shows on the footer as action names
(`approved: commit, push`; the quoted source lives in the session entry —
the audit trail, not the footer). A new session (`/new`) starts with none.
Only a branch move changes the set mid-run — no lifecycle path and no agent
action revokes a grant. The coarse `destructive` grant has the same
lifetime. Dialog "for-this-session" clicks use
the same record. Every approval dialog fits a 24-row terminal: its body
is capped at twelve rows, a named tail saying how much was left out — the
commit dialog shows the subject and the staged stat, the message body
being the landed commit's to read. To a terminal that supports program
status (OSC 7501), every approval dialog reports a permission request,
not a question. A named `commit` or `push` covers every later matching op
for the rest of the branch — new files, public signatures, new
dependencies, >50 lines included. `push` stays
owner-checked except under the coarse grant; refuse-tier shapes are covered only by a session `destructive` grant (the all-gates override — standing allows never reach it), and a covered gh post waives its `--body-file` bind the same way a pre-approved commit waives its bind.

### Tool `bind`

Records that a fresh review ran — the record `commit` (kind `tree`) and gh
posts (kind `post`) spend. Params: `kind` (`tree`/`post`), `path` (post
only), `targetDir` (optional: operate on the repo containing this path —
default: the session's cwd; cross-repo sessions bind the tree they reviewed).
The row carries the **caller's** session id; a tree row never counts for
the spender's own session (a post row spends for its composer too). Refuses at thinking `off`/`minimal`/`low` — a low-thinking
binder reviews nothing. The payer: a reviewer lane dispatched by
commit-gate with the review task in its brief and `bind` in its `tools`
(the dispatch default `read,grep,find,ls` does not include it — the
unbound refusal says so). Rows are hash-keyed; stale unspent rows
accumulate harmlessly.

- kind `tree`: `git write-tree` of the index, re-verified by `commit` immediately before it commits.
- kind `post`: sha256 of the file at `path` (relative paths resolve against `targetDir`, else the session's cwd) — the `--body-file` of the coming gh post. The `post` tool records no row — its call's own bytes are the record.

### Tool `commit`

Commits the staged diff: hooks on (never `--no-verify`), identity trailers
injected (`AI-assistance: <agent> (<model>)` and
`Co-authored-by: <agent> <noreply@pi.dev>` — the harness project's own
domain, fixed rather than derived from the model's baseUrl; commits before
0.4.1 carry the provider-domain address, so GitHub splits the co-author
avatar row across the change), caller trailers ride along — the identity
trailers are injected automatically (the `trailers` param says so; pass
only the rest). The tool owns the disclosure: a subject, body, or trailer
line carrying its own — the footer sentence (`AI assistance … was used
…`, whatever its purpose), an
`AI-assistance:` trailer, the agent's own `Co-authored-by` — refuses
naming the line and the trailers the tool injects, so a landed message
never carries the footnote twice; a human co-author's trailer passes.
It does **not** run the fresh review — `commit-gate` still does,
before this tool is called; its reviewer lane uses the fast read-only
model at high thinking (the judgment model at maximum thinking only for
design-grade artifacts, unsettleable reads, or blocking findings). Params:
`subject`, `body` (optional), `trailers` (optional), `targetDir` (optional:
operate on the repo containing this path — default: the session's cwd; the
claim is ensured in that repo, so a cross-repo session lands where it
staged). Gates,
in order: the checkout claim; a review bind for the staged tree (a
pre-approved commit — standing allow or session grant — waives the missing
bind; otherwise the refusal names the reviewer-lane loop: dispatch a
read-only reviewer lane with bind in its tools, re-call commit, re-review
after further edits until the staged tree matches the bound tree); then an
approval (standing → session → dialog). A dispatched lane is refused
outright — lanes never land code; the parent session applies the patch and
lands it through this gate. On success it verifies the landing commit
in the log and spends the bind row. If a hook mutated the index
mid-commit, the commit lands but the result states the divergence — the
row stays unspent, re-review and re-bind.

## Review surfaces

`draft` composes and checks the PR body; `post` composes and delivers the
review surfaces (a review with inline threads, a comment, a reply, a PR).
Present the composed texts in the conversation — post takes the same
structured inputs, and its composition is deterministic: what was approved
is what posts.

### Tool `draft`

Writes/overwrites `pr_<branch-slug>.md` in the project root. Inputs:
`body` (the model composes it — what/why, root cause, tests+results),
`assistance` (what the agent did, what the human reviewed and stands
behind — appended as the `## AI assistance` section when the body carries
none; a body with no section and no param refuses, and passing `assistance`
while the body already carries the section refuses too — put the text
inside it or drop the param), optional `base`/`head`
(defaults: the remote HEAD branch, else `main` / the current branch), `targetDir` (optional:
operate on the repo containing this path — default: the session's cwd; the
draft lands in that repo's root and reads its template and remote). Where a PR template exists
it is the envelope — a single file (`.github/PULL_REQUEST_TEMPLATE.md`,
`PULL_REQUEST_TEMPLATE.md`, `docs/PULL_REQUEST_TEMPLATE.md`, either case) or
a template directory (`.github/PULL_REQUEST_TEMPLATE/` — `default.md`, else
the first `.md`) — the body must carry the template's headings (any level,
line-exact) or the call refuses naming them. A template that carries its own
AI/assistance section makes filling that section the disclosure: nothing is
appended. Returns the path, the full body, a locally derived compare URL
(`https://github.com/<owner>/<repo>/compare/<base>...<head>`), and the
landed base..head commits for body-sync. An unparseable remote is a loud
error naming the manual path. Overwrite is the update path after new commits
land.

### Tool `post`

One call composes and posts to GitHub through the user's authenticated `gh`
(pi-kit opens no connection of its own for it). The review event is pinned to
`COMMENT` — post never submits an approve or request-changes verdict and
never merges/closes/reopens: those stay refuse-tier, user-only. Draft state
is part of the PR compose surface (kind `pr` `draft`), gated with `pr`;
bash `gh pr ready` stays refuse-tier. The standardized summary verdicts are
prose inside a comment review, never GitHub states — accepting or rejecting
a PR remains a human action.

- kind `review`: `number`, `verdict` (`clean` — "no findings" / `minor` —
  "no blocking findings; everything below is cleanup-grade" / `blocking` —
  "blocking findings below" — register-free severity glosses, fixed),
  `text` (the review's summary below the verdict line: findings, coverage,
  accounting — the review kind's prose param; comment and pr name theirs
  `body`; no disclosure of its own; the footer is the tool's), `comments[]` of
  `{file, line, severity, label?, cites?, ask, fact?}` — inline threads.
  `severity` is `blocking` or `minor` (never `clean` — clean means no
  threads) and opens the thread as `[severity]`; `label` is a short finding
  id the summary text refers to (`C1`) — one token, unique across the
  review — rendered bold before the severity; `cites` is the finding's own
  location when it is outside the diff — one string of `path` or
  `path:line` locations, several comma-separated (any other spelling
  refuses); each renders as a link to its file at the PR head, between
  the severity and the ask.
  The posted summary is the verdict line, the text, and the
  disclosure footer (`AI assistance (<agent>, <model>) was used for this
  review.`); each posted thread body is `**label** [severity] cites — ask —
  fact`, each optional part dropped when absent (the API anchors; a cite is
  the one location that rides the body — linked under the PR's head sha
  and page, read from the pulls endpoint before the ask when a thread
  cites — GitHub threads diffed lines
  only, so a finding elsewhere anchors on the nearest diffed line and
  passes `cites`; before the approval dialog, only when there are
  threads, every anchor is checked against the PR's diff — the files
  endpoint's patches: a path outside refuses naming `cites`, a thread in
  a file with no diffed line — deleted, or removals only — refuses the
  same way, and a line outside the
  file's hunks moves to the nearest diffed line, the requested
  `file:line` becoming its `cites` when it carried none — the dialog and
  the result name each move, `a.md:553 (was :3)`. A file without a
  rendered patch — binary, oversized, a pure rename — is not
  line-checked; GitHub's 422 then surfaces with its error body and the
  remedy). Verdict and threads agree: `clean` takes no comments, a
  `blocking` thread refuses under `minor` (`blocking` with no blocking
  thread stands — a design-level finding lives in the summary). Inline
  threads carry no marker — the review's footer discloses.
- kind `comment`: `number` (PR or issue), `body` — one standalone comment
  (free prose, no disclosure of its own); the
  `<sub>AI-assisted reply — <agent> (<model>)</sub>` marker is appended (a
  standalone comment carries the tool's disclosure).
- kind `reply`: `number`, `inReplyTo` (a review-comment id), `verdict`
  (`addressed`/`skipped`), `quote`, `answers` (what changed and where —
  the opener owns the commit reference: an `answers` or `verification`
  naming the addressed commit again refuses), `commit` (required for
  addressed — the commit's hex sha, short or full; any other spelling
  refuses), `reason` (required for skipped), `verification` — composes
  the reply: the quote as a `>` blockquote (survives collapsed threads),
  `Addressed in [\`<first 7>\`](<the commit's page>):` / `Skipped, with
  reasoning:`, answers and verification as bullets, the marker. Before
  the ask, the tool resolves the sha through the target repo's commits
  endpoint for the link target — GitHub's canonical full-sha page — and
  the lookup verifies the commit exists there; an unresolvable sha
  refuses naming the repo.
  Lands in the thread it answers — never as a top-level comment.
- kind `pr`: create (`title`, `body`, optional `base`/`head` — `owner:branch`
  for fork PRs; defaults: the remote HEAD branch, else `main` / the current
  branch; `draft: true` opens it as a draft), or edit (`number` plus `title` and/or
  `body` — the body-sync flow — or `draft` alone: `true` converts a ready PR
  to draft, `false` marks a draft ready for review; `base`/`head` stay
  create-only). A draft-state edit reads the PR before the ask, refuses
  when it already holds the requested state, and posts the conversion
  mutation. The draft envelope applies at the posting boundary: a body
  missing the template's pinned headings or the AI-assistance section
  refuses — draft is the composer.

Verdict vocabularies are fixed and kind-scoped: `clean`/`minor`/`blocking`
serve kind review, `addressed`/`skipped` serve kind reply — a token in the
wrong kind is an error naming both sets. The tool refuses text it cannot
attribute (unverifiable agent → error; unverifiable model → parenthetical
drops). The tool owns every disclosure: a review text, comment body, or reply
`answers`/`verification`/`reason` carrying a disclosure line — the footer
sentence (`AI assistance … was used …`, whatever its purpose), a reply
marker (wrapped or plain `AI-assisted reply — …` / `AI-assisted review —
…`), an assistance heading; a finding that merely mentions assistance is
not one — refuses naming the line, so the tool's is the only one. A reply
`quote` is exempt: a quoted reply keeps its own marker. A reply still ends
in its own marker exactly once: a quoted marker is the quoted reply's own
and never suppresses it, and a reply already ending in its own marker
never gains a second.

`repo` (`owner/name`) names a target that is not the session's own —
fork→upstream posts pass it; an unresolvable target refuses demanding it.
The result reports what was **submitted** (from the request — response
echoes are not verification) and the returned URL.

Gating: kind `pr` maps to the `pr` action, every other kind to `comment` —
the existing ladder (standing allow keyed on the target repo, session grant,
dialog; headless refuses naming standingAllows). The tier is a deliberate
widening, not a side effect: the raw `gh api` reviews endpoint stays refuse
(it can carry verdict states); post's payload structurally cannot, so it
rides the ask ladder, and the draft-state mutations ride the same `pr`
action as PR create/edit while the bash state verbs stay refuse. post takes
no checkout claim (it writes nothing local) and records no bind row — the
gate works in any repo, including trees where `.pi/` is not ignored. Refuses
at thinking off/minimal/low (a low-thinking poster publishes nothing
unverified) and in dispatched lanes (the parent presents, takes the
approval, and posts).

### Tool `buildkite`

Reads a public Buildkite build without credentials — the one network call
pi-kit makes itself: anonymous GETs to buildkite.com's public data routes.
Written for a reader with no session context (a fast-model lane told only
to find out why a build failed): every result and refusal names its build
and, where a next step exists, ends in a ready-to-issue `[next: …]` call;
nothing refers to an earlier result or to the conversation. The routes are
undocumented, so every response is shape-checked and an unrecognized one
is declared — never an empty job list or a partial answer passed off as
complete. Anonymous access cannot write, and pi-kit's gates own every write
anyway: no retry, cancel, rebuild, annotate.

Params: `build`, `action` (`jobs` — the default — or `log`), and for `log`
`job`, `match`, `tail` — five, no aliases. Output cap 40 kB on every
result. The tool knows no repository's or pipeline's log format, step
labels, scripts or stages; lines specific to a pipeline are reached only
through `match`.

**Target (`build`).** What a user pastes:
`https://buildkite.com/<org>/<pipeline>/builds/<n>` with any trailing path
or `?query`; a `#<job-uuid>` fragment selects that job for `log` (the
address Buildkite gives each job) and any other fragment refuses — or the
short form `<org>/<pipeline>#<n>`, which results print so a follow-up
needs no URL. Slugs are lowercase and the host is buildkite.com, whatever
the spelling pasted. Anything else refuses naming the accepted forms,
before any request. The host is always `https://buildkite.com`: a path
taken from a response (the summary's `build_data_base_path`, a job's
`base_path`) is requested only when it matches the already-validated
slugs, build number and job id exactly — never a host from a response.

**`jobs` (default).** The build's line — short form, state, branch,
commit, pull request when there is one, start and finish; a build that did
not run says so with Buildkite's reason before any count. Then the counts,
disjoint and all taken from the records read (never from the summary's
`statistics`, which count ignored steps and superseded attempts): passed ·
did not pass · in flight · unknown · superseded attempts not listed. Then
every job that did not pass, is in flight or is unknown, in build order:
name, outcome in plain words, exit status (`—` when null), agent, timing,
job id. Passed jobs are counted, not listed. A job that errored before
running carries its error text once per distinct text — the job's own id
inside it does not distinguish it; a later job with the same text reads
"the same error as job N". The listing stops at the output cap with a
counted line naming the build page. Works on a running build.

A job did not pass when it reached a terminal state without being
`finished` with `passed` true, and is not a superseded attempt. Its
outcome is read from the record in this order: *never ran — an upstream
job failed* (`waiting_failed`); *timed out* (`timed_out`); *canceled*
(`canceled`); *errored before running* (`stack_errored`, with its error
text); *soft-failed* (`soft_failed` — the build still passed); *failed*
(`finished`, not passed). *In flight* is `running`, `reserved`,
`scheduled` or `pending`. A state in none of these lists is listed as
*unknown state x*, counted as unknown, and the result's first line says
so — never counted as passed or in flight.

**The attempt rule.** A job record whose `retried_in_job_uuid` is set is a
superseded attempt: excluded from `jobs` (counted in its header), reached
by `log` only when named by id. A build with 62 records for 33 jobs lists
29 jobs and reports 29 superseded — not 58.

**`log`.** One job of that build: the URL fragment's job, else `job` — a
job id (a superseded attempt is reached by id), or a name substring unique
among the build's non-superseded jobs — else, when exactly one job did not
pass, that job; otherwise it refuses and lists the candidates with their
ids and ready-to-issue calls. Each log line's timestamp prefix (an APC
sequence) and escape sequences are removed; the carriage returns of a
progress overwrite are handled — the run before a line end is a
terminator and is dropped, one inside a line starts an overwrite of which
only the segment after the last is kept (a rule that treats every CR as
an overwrite blanks the log). Three views, every printed line clipped at
500 characters and the header counting clipped lines; lines that differ
only in numbers, quoted text or long hex runs are one line, the last
printed with `×N`:

- *Default* (neither `match` nor `tail`): the newest 40 **distinct
  failure-looking lines**, each with its cleaned-line number and one line
  of context before and after; then the last 30 lines of the log. A line
  is read left to right: a passing verdict (`PASSED`, `passed`,
  `--- PASS`, `ok` as whole words — a worker prefix such as `[gw2] ` may
  come first) found before any failure signal makes it a passing line,
  never a failure line; a strong signal first makes it a failure line and
  a passing word later in the line — inside a test's name — does not undo
  that. Strong signals: an uppercase verdict (`FAIL`, `FAILED`,
  `FAILURE`, `ERROR`, `ERRORS`) as a whole word at a line's start (worker
  prefix allowed) or at its end; `Traceback (most recent call last)`; a
  line beginning `E `; a raised exception name (a capitalized
  `…Error`/`…Exception` followed by `:`, `(`, whitespace or the line end —
  never one a test id names inside `[…]` or before `::`) or an `…Error:`
  message; a crash or timeout word (`timed out`, `Timeout`, `Killed`,
  `OOM`, a nonzero `rc=<n>`, `Segmentation fault`, `core dumped`,
  `Aborted`). The header names the rule, so the excerpt reads as a
  heuristic. When the log has no such line, the header says so and the
  view is the tail alone, with a `match` hint.
- *`match`* — a regular expression (JavaScript syntax): the matching
  lines, numbered and grouped.
- *`tail`* — the last `tail` lines, numbered.

More distinct lines than the cap → the oldest are dropped first; when the
output cap is still exceeded, the oldest go again — and the header says
how many of each. The header carries the job's name, id, command, agent,
exit status, the lines (a trailing empty line counted) and the bytes
received — a short read is visible — and which
view was applied. A job that did not start (`started_at` null:
`waiting_failed`, `stack_errored`, a canceled-before-start job) has no
log: `log` says so with the job's outcome (the error text included) and
gives the `jobs` call, instead of an empty view. A log request may answer
302 to a pre-signed object-store URL: exactly one redirect is followed,
and only to an `https:` location; a body whose content type does not
begin with `text/plain` refuses — an HTML page where a log is expected is
a changed route, not a log.

**Not publicly readable.** Buildkite's REST API, MCP server and `bk`
serve organization members only; the public web app's data routes are the
one anonymous way. A summary or jobs response that is a 3xx (these two
requests follow no redirect), a 4xx other than 429, or a 2xx that is not
JSON, is one refusal naming the status and the URL asked: the build does
not exist or its pipeline is not public, and reading a non-public pipeline
needs membership in that Buildkite organization. A 2xx whose JSON lacks a
field or mistypes one refuses as a changed route, naming the field and
what came back. A 429 or a 5xx refuses as transient, naming the status, the
URL, and that the same call can be repeated. Never an empty job list;
never a guess about a login wall — the client-rendered page's Log In
header is not one.

**Fail loudly.** Each request is bounded by a timeout (30 s; 120 s for a
log) and by the tool's abort signal; an expiry names the endpoint. A
network error, an unrecognized shape, a missing field, a job id not in
the build, an invalid regular expression, a parameter the chosen action
does not read (naming the action that reads it), `match` with `tail` —
each refuses, naming what was asked and what came back. An unknown job
state is not a refusal: `jobs` lists it and declares it. A
`has_next_page: true` response is stated — further pages exist and were
not read, the paging parameter being unknown — never passed off as
complete.

**Anonymous and stateless.** Only anonymous GETs to buildkite.com, plus
the one log redirect; nothing is read from the environment or the config,
nothing is stored, no config key. Lanes need `buildkite` in their
`tools` allowlist. Not built: `compare` against a baseline build; stage
timings inside one job's log.

## Session titles

One background model call names an interactive session (TUI and RPC —
print/JSON runs are never titled) from its **first user prompt**, so `/resume`
lists a title instead of a pasted paragraph. `/name` stays the override: the
titler runs only while the session is unnamed, and a name set by hand — before
the call or while it is in flight — wins every time (an in-flight call is
aborted; a cleared name stays clear for the rest of the process).

- **Trigger** — `before_agent_start` for a run started by a user prompt, once
  per session id per process: a failed call is not retried in that process,
  and a later process tries once more only while the session is still
  unnamed. The titled text is the first user message on the active branch —
  a resumed or forked session is titled from its first prompt, not the new
  one — else the prompt starting the run (a fresh session persists it after
  the event).
- **Never blocking** — the call is fired, not awaited; the run starts on
  schedule. `session_shutdown` aborts it, and a result arriving after a
  session switch is discarded — the replaced session's handles are never
  touched. Setting the name mid-run is pi's own `/name` path (a
  `session_info` entry at the current leaf).
- **Model** — `sessionTitle.model` (`"provider/model-id"`, the first `/`
  splits them) and nothing else: no pick, no fallback. It has no default
  ([Configuration](#configuration)): a config with none turns the titler off
  with one warning at start, and so does a pin that is unknown or
  unauthenticated when the session starts — the warning names the fix
  (`pi --list-models`; `/login`, then `/reload`), never a substitute model. The
  call asks for `reasoning: "minimal"` (pi's smallest thinking budget,
  clamped up where a model lacks the level), caps the answer at 4 ×
  `maxLength` tokens (floor 64; pi adds the thinking budget on top), sends no
  cache, and is cut at `timeoutMs`. Its spend is booked into the session
  through `pi.appendUsage` (a `usage` entry pi hides from the transcript and
  the context; the footer, `/session` and export headers count it) once the
  call is still the current session's — an aborted or failed call books what
  it spent, and a result arriving after a session switch books nothing, like
  its title. A record that cannot be written is one `warning` notification
  naming the cause; the title itself is unaffected.
- **The title** — the model's reply is reduced to plain text: the first
  line that still holds text once peeled — fences and markdown markers off,
  then a `Title:`/`标题：` label, wrapping quotes, and a leading bullet peeled
  in rounds, since wrappers nest — whitespace collapsed, the sentence
  period dropped, then capped at `maxLength` code points (cut back to the
  last space when one sits past the half-way mark). The titling model sees
  `instructions`, the code-owned cap line, two message → title examples (the
  format and the language rule shown, not told), and the first `promptChars`
  code points of the prompt fenced in `<message>` with the task restated beside
  it — the first prompt often carries instructions of its own, and a light
  model follows the last instruction it sees. An empty result, an error, or the
  deadline is one `warning` notification naming the cause — the session stays
  unnamed.
- **Config** — the `sessionTitle` section: `model` (required), `maxLength`,
  `promptChars`, `timeoutMs`, `instructions`. A config error in the section
  turns the titler off with a startup warning — it is a soft section
  ([Configuration](#configuration)).

## `/btw`

A user-invoked command: `/btw <question>` asks one side question out of band
and shows the answer once, below the editor. It never touches the main
conversation — no message is sent, no entry enters the context or the
transcript, the main run is not interrupted, and the main prompt cache is
untouched (a separate request with its own small context and
`cacheRetention: "none"`; a later main turn still reads its cached prefix).
The call's usage is booked into the session through `pi.appendUsage` — a
`usage` entry pi hides from the transcript and the context, counted by the
footer, `/session` and export headers; it carries the model, the tokens and
the cost, never the question or the answer. Bare `/btw` clears the widget,
cancels a pending call, and prints the usage.

- **Input** — the question first, then three fenced blocks the code composes:
  the last twelve message-bearing entries of the active branch, one line each
  (user and assistant text, the assistant's tool calls as `name(argument)`,
  tool results as ok/error with their first chars, `!` commands — `!!` ones
  are excluded from the main context and skipped here too — and custom
  messages), oldest dropped first under 6000 characters; the live in-flight
  status — idle, or running for how long with the active tool calls and
  their elapsed time (`agent_start` → `agent_settled`; `agent_end` is not
  final and is not consulted); and the probe output.
- **Probes** — a closed, code-owned read-only table over `pi.exec`: `gpu`
  (`nvidia-smi` utilization, memory, temperature, and the compute apps) and
  `cpu` (`/proc/loadavg` and the processor count). Every row runs on every
  `/btw`, eagerly and in parallel — each step an argv array with no shell, a
  5 s timeout and a 64 KiB output cap, the head of the output kept under
  4 KiB and a kill or nonzero exit named on the command line. The model never
  selects what runs: there is no tool schema and no second call.
- **The call** — one request to `btw.model`, under `btw.timeoutMs`, with the
  titler's `cacheRetention: "none"`, `reasoning: "low"`, and a 1024-token
  answer cap; the system prompt asks for plain text under ~90 words and "not
  determinable" over a guess. The handler returns after setting the loading
  line — pi awaits command handlers, and at idle an awaited side call would
  hold the next prompt — and the call runs detached under `/btw`'s own
  in-flight slot: a newer `/btw`, a bare `/btw`, or the session's end aborts
  the call in flight and a late answer lands nowhere; the titler's slot is
  separate and untouched by either. The spend books only while the call is
  still the slot's: a call cancelled by a newer `/btw`, a bare `/btw`, or the
  session's end books nothing — its answer lands nowhere either. Every
  outcome past the deadline or an error still books what it spent.
- **The widget** — two elements under the key `pi-kit-btw`, placed below the
  editor: a header naming the question (80 chars) with the dismissal hint
  (`bare /btw clears`), then the body — `asking …`, the answer, or the
  failure. No focus steal, no blocked-status report, so it holds while the
  main run streams; it goes when the next prompt starts a run, at the next
  `/btw`, at a bare `/btw`, or when its session shuts down — never at
  `agent_settled`, which can fire before the answer is read or while the call
  is in flight. A `/btw` still
  in flight when the prompt submits is not cancelled: its answer lands and
  then follows the same rule. The string-array widget carries no
  width, so the body's bound is a character cap (720 — about nine rows at 80
  columns) with a truncation marker; the row count is approximate. Failure is
  a body line, never silence: a deadline names `btw.timeoutMs`, an error
  carries the message, an empty reply says so. In RPC mode the same widget
  lines ride `setWidget`.
- **Model** — `btw.model` is the configured one or none, resolved once at
  session start with the titler's resolver; a pin that is unknown or
  unauthenticated turns `/btw` off with the startup warning naming the fix
  (`pi --list-models`; `/login`, then `/reload`).

## `/continue`

A user-invoked command for the session resumed after a break: `/continue`
resumes the run the break interrupted — the TUI lost mid-run, a process
killed, a reply that never came — without a synthetic user message. It reads
how the active branch ends (walking back over labels, model changes,
compaction and branch summaries, and over `!!` commands) and decides:

| the branch ends with | what `/continue` does |
|---|---|
| nothing yet; an assistant reply that completed | noop — a notice says why |
| a user message, a custom message, a `!` command, or tool results answering every call of their assistant message | continue — the turn never got its reply |
| a `length` reply with no tool calls | continue — the reply was cut at the output limit |
| an assistant turn `aborted` or `error` (pi writes this after an Esc during tools: the calls' "Operation aborted" results, then an empty aborted turn) | continue — a notice says pi leaves that turn out of the model's context and resumes from the last valid state |
| tool calls with no result — an assistant whose calls never got results (interrupted on a `toolUse` stop, or cut at the output limit before they ran; pi never rewrites a stop reason), or a leaf result leaving a sibling call unanswered | confirm first: the dialog lists the unanswered calls, because the model is told they produced no result and may run them again |
| a run in progress, or messages queued | noop — a notice says so |

- **The turn** — pi has no zero-message continuation from idle; the one
  starter is a custom message, so `/continue` sends one: `customType`
  `pi-kit-continue`, `display: false`, `triggerTurn: true`. It is pi-kit's
  note naming what happened (never a user's words), hidden in the TUI,
  attributed in the transcript, appended after the cached prefix — the main
  prompt cache survives. The titler ignores custom-started runs; the gates
  and the floors see the new run as any other.
- **Never re-executed** — pi never re-runs a tool call from a restored
  message: at request time it drops an aborted or errored assistant turn
  from the context and gives unanswered calls a synthetic "No result
  provided" error result, so the model decides what to do; the dangling
  note tells it to check the current state before repeating a side effect.
  No synthetic result is written to the session file.
- **Preconditions** — a model must be selected and authenticated (the
  refusal names `/model`, or `/login` then `/reload`); the command is
  interactive only (`ctx.hasUI`).

## Result hints

Tool results chain the workflow with one bracketed `[next: …]` line,
appended only when the named step is real for the caller — `bind` names its
spender, `commit` names the push/draft follow-ups, `draft` names the `post`
step, `checkout
worktree` names working under the returned path, `buildkite` names the
`log` calls of the jobs that did not pass, how to continue past a cap, or
the membership route; `approve`'s body names the
ops still stopping the run, its hint the blanket-approval follow-up when
`destructive` is not among the grants. The convention (not the wording) is the contract;
the texts live in `src/format.ts` under test.

## Status bar

One footer line: `approved: <actions>` while session grants are in force,
empty otherwise — grants render as action names and stay in force across
quit, reload, resume, and fork (rebuilt from the active branch's entries at
session start and after `/tree`; `/new` starts with none, and navigating the
leaf to before a grant drops it — back restores it). The drop holds for the
branch you continue on: pi writes the new leaf with the next entry, so a
navigation not followed by one is in-memory only — a later resume reads the
file's last leaf, and the grant returns. Everything else
lives where it happens: claim blocks and refusals in the blocked tool
result, approval-record failures at the point of failure (the `approve`
tool errors; a dialog whose for-this-session click failed to persist says
so in the result annotation), covered ops in the `[pi-kit: allowed via …]`
result annotation and landed commits in the `commit` result's own body —
the audit line lives in the transcript, never the footer.

## Non-goals

No judgment gating, no MCP, no network of its own beyond the user's gh CLI
(the `post` tool rides its authentication), the titler's and `/btw`'s model
calls, which ride the session's configured providers, and `buildkite`'s
anonymous reads of buildkite.com; no cross-harness
portability, no publish.
The floor is a forgetting backstop, not a sandbox.
Standing-assumption residue, documented rather than gated: git aliases
(`git config --get alias.<word>` shows any that appear), `GIT_CONFIG_*`
injections, exotic plumbing writers (`filter-repo`, `update-ref`,
`replace`, `fast-import`, …), and the whole local force/work-discard
class the allow row names (`rm -f`, `branch -f`/`-M`, `switch -C`, bare
`checkout <file>` without `--` — the bare form is parsing residue,
ambiguous with branch checkout) — whether the reflog retains the prior ref is
recovery luck, not a tier line — and gh run/workflow triggers
(`run cancel/rerun`, `workflow run`) ride the
default-allow; a heredoc fed to a NON-shell interpreter (`python3 - <<EOF`)
is stdin data, swallowed whole — interpreter-side shell-string smuggling is
unseen; inside a shell-fed heredoc body, an unclosed quote (apostrophes in
comments) swallows the remainder past the gate — the no-git-aliases assumption on the owner's machines is
recorded in AGENTS.md.

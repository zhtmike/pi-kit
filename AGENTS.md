# AGENTS.md

Guidance for AI agents working in this repository.

## What this is

`pi-kit` is a personal [pi](https://pi.dev) extensions package (pi ≥ 1.8.0) —
hard-boundary tools for the owner's machines: a checkout claim (one live
session per git work tree), a git/gh approval floor, review-surface
scaffolds, a read-only Buildkite build reader, an automatic session
titler, the `/btw` side question, and `/continue` for a session resumed
after a break. It is git-installed
(`pi install git:github.com/zhtmike/pi-kit`), never published to npm. Read
[docs/api.md](docs/api.md) first — it is the user-facing contract; tool
schemas are the model-facing half of the same contract. When code and docs
disagree, that is a bug in one of them; fix the disagreement, not just the
code. Non-goals (docs/api.md): no judgment gating, no MCP, no network of its
own beyond the user's gh CLI, the titler's and `/btw`'s model calls, and
`buildkite`'s anonymous reads of buildkite.com; no cross-harness
portability, no publish.

Surface discipline: the settled tools are the whole surface — `checkout`,
`approve`, `commit`, `bind`, `draft`, `post`, `buildkite`; the titler adds
no tool, and the user-invoked commands are `/btw` and `/continue`; no new
command, option, state, action or parameter without a payer against
docs/api.md. Tool
descriptions stay lean (purpose, workflow skeleton, semantics the parameter
names don't carry, warnings code cannot enforce) — schema text rides every
request, so a description that grows past that core is a defect; workflow
mechanics ride runtime refusals and the `[next: …]` result hints instead.
Every result or refusal stands on its own: it names its target and, where
a next step exists, gives it without reference to an earlier result (the
fail-loudly rule, extended from refusals to results).
The full reference never enters context.

## Layout

- `src/index.ts` — the ONE manifest entry and all glue: config fence, the claim floor (registered first — its block short-circuits before any ask dialog), the git/gh bash floor, the seven tools, dialogs, quit hygiene, the footer sink, the session titler (one background model call per interactive session, never over a hand-set name), the `/btw` command (a detached side call under its own in-flight slot, answered in a widget), the `/continue` command (one hidden custom message starts the resumed turn)
- `src/title.ts` — the titler's pure core: first-prompt selection, request, model resolution (one resolver for every pinned-model section), title sanitizer
- `src/btw.ts` — `/btw`'s pure core: the branch snapshot, the in-flight tracker, the closed probe table, the request, the widget-line shapers, the in-flight slot
- `src/tail.ts` — `/continue`'s pure core: the tail classifier (answered, truncated, awaiting a reply, dangling calls, interrupted) and the continue/confirm/noop decision
- `src/classify.ts` — the tier table (pure)
- `src/claim.ts` / `src/claimrun.ts` / `src/stamp.ts` — claim rows, runner, stamp/lock IO
- `src/approvals.ts` — the gate-action vocabulary, shape→action map, session-approval record/replay core: `foldGrants` replays the active branch under validation — a grant never expires; the branch alone decides it (pure; recognition is the agent's judgment via `approve`)
- `src/envelopes.ts` — review-surface shapes (verdict vocabularies, markers, footers), PR-template discovery, remote-URL parsing (pure)
- `src/post.ts` — the post tool's pure core: kind validation, text composition, thread anchors settled against the PR diff's hunks, the REST payloads and draft-state GraphQL mutations, the review event pinned to COMMENT (pure)
- `src/buildkite.ts` — the buildkite tool's pure core: target parsing, request URLs, response shape checks, the attempt rule and outcome classification, job resolution, log cleaning and the three views, refusal reasons with next steps; the HTTP call is passed in (pure)
- `src/identity.ts` — agent/model identity, trailers, commit messages, markers, disclosures (pure)
- `src/format.ts` — every composite human-facing text: result bodies, dialog bodies, `[next: …]` hints, footer labels (pure; decision-attached reasons stay with their decisions in claim/classify)
- `src/binds.ts` — `.pi/REVIEW_BINDS.json` under the lock discipline
- `src/config.ts` — pi-convention nested config (defaults → agent dir → project); gate keys throw at load; a soft section (`sessionTitle`, `btw`) turns its feature off with a warning
- `src/githelp.ts` — git shells over `pi.exec` (passed in; host-free module) plus draft's lookups (head/base/remote/log-range)
- `src/status.ts` — the one footer status line, parts merged
- `src/util.ts` — pure helpers (slugify, shell-path expansion, text clipping)
- `src/usage.ts` — the records `pi.appendUsage` takes for the titler's and `/btw`'s background spend (pure)
- `tests/*.test.ts` — plain `node` scripts, no framework; the pure modules under `src/**` import no host package (only `src/index.ts`, the glue entry, does) so the tests run bare

## Working rules

- Fail loudly, never silently fall back: a refusal names the exact fix — the API tool, the config key, the escape action. Wrong input names itself and the valid choices.
- Fail closed at gate and init: a config error registers the blocking handler first, then aborts (`ctx.shutdown()` in TUI/RPC; `process.exit(1)` in print/JSON) — a factory throw would silently drop the extension and leave the process ungated. A soft section's error (the titler's, `/btw`'s) warns at start and turns the section off instead: the gates read none of them.
- Handler registration order inside `src/index.ts` is the short-circuit order — the claim floor registers before the git/gh floor; cross-package order is pi's (loose extensions load first — assumed absent on the owner's machines).
- The bash floors are token-grade, not a shell AST: git and gh both gate by blacklist — only the high-risk rows of docs/api.md gate, everything else allows (an unknown global flag asks). The redirection/script, alias-injection, and exotic-writer tunnels are named in docs/api.md, not "fixed" with a parser.
- Standing assumptions recorded, not enforced: no git aliases on the owner's machines (if one appears, `git config --get alias.<word>` shows the expansion before trusting the aliased command); a human-run `git clean -fdx`/`git stash -u` destroys `.pi/worktrees/*` (nested worktrees are invisible to it).
- Config is pi's overlay convention at both layers (`~/.pi/agent/pi-kit.json`, `.pi/pi-kit.json`); unknown keys and destructive/refuse standing shapes throw at load; a session titler with no model, a malformed section, or a pin that cannot be resolved warns at start and turns the titler off.
- Tabs for indentation; WHY-comments only, two lines max; no PR/issue citations in comments.
- Every behavior change ships with a unit test in the same change; run `npm test` and `npx tsc --noEmit` before declaring done.

## Testing

`npm test` (sixteen plain-node suites on the pure cores) and the typecheck gates
in CI (floor 1.8.0, canary latest). UI/event wiring is proven by live runs —
the proving scenarios live in the repo's design history; when you exercise
one, record what ran in the PR description. A tool written for a reader
with no session context proves it before it lands: a fast-model session
given only the task completes it through the tool alone; what it stumbles
on is a defect of the tool, fixed in the same change.

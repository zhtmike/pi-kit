# pi-kit

Personal hard-boundary tools for the [pi](https://pi.dev) coding agent — one
extension entry: six gated tools over two floors, a read-only Buildkite
build reader, and an automatic session titler. Git-installed, never
published; no runtime dependencies beyond the pi host.

```bash
pi install git:github.com/zhtmike/pi-kit
```

## The tools

Seven single-word names — six gate surfaces and the Buildkite reader:

| tool | what it does |
|---|---|
| `checkout` | one live session per git work tree — status / claim / worktree escape / `clean` (this session's `.pi/work/s/<sid>`) |
| `approve` | record a session approval the agent judged from the user's TUI message (quoted source = the audit trail) |
| `commit` | commit the staged diff: hooks on, identity trailers, the review bind spent, the approval named — a message carrying its own AI-assistance line refuses |
| `bind` | record that a fresh review ran (the staged tree, or a to-be-posted text file) — what `commit` and gh posts spend |
| `draft` | write/overwrite `pr_<branch-slug>.md`: template coverage, AI-assistance section, local compare URL, landed commits |
| `post` | compose and post to GitHub via the user's gh: a COMMENT review with inline threads (verdicts `clean/minor/blocking`; each thread carries `severity`, optional `label`/`cites` (each cite a link to its file at the PR head); a thread anchored outside the file's hunks settles onto the nearest diffed line, citing the requested one), a comment, a reply (`addressed/skipped`), or a PR create/edit (create optionally as draft; edit title/body or convert the draft state with `draft: true/false`) — gated on `comment`/`pr`, no bind file, no claim |
| `buildkite` | read a public Buildkite build without credentials: `jobs` lists the jobs that did not pass (superseded attempts counted, not listed; an unknown state declared); `log` returns one job's log, cleaned — its failure-looking lines and the end by default, else lines matching `match`, else the last `tail` lines — under a 40 kB cap, every result ending in ready-to-issue calls |

## The floors

- **Claim floor** — tracked `edit`/`write` outside `.pi/**` (resolved through
  symlinks) and ask-tier bash shapes meet the claim before anything
  else; a live foreign claim blocks, `checkout worktree` is the escape.
- **Git/gh tier floor** — both gate by blacklist: agent-typed git/gh
  defaults to allow; the high-risk rows only (bash `git commit` → the
  `commit` tool; `git push`, `git tag` writes, gh post surfaces and release
  publishing → ask) gate. Ask-tier needs
  coverage (standing allow, session approval, dialog), refuse shapes block
  naming the fix (a session `destructive` grant covers them — the
  all-gates override). `pkill -f` /
  `pgrep -f` self-match blocks with the kill-by-PID remedy.

Results chain the workflow with one `[next: …]` line — `buildkite`'s
stand on their own, written for a reader with no session context; schema descriptions
stay lean (purpose, skeleton, non-inferable semantics, warnings) — mechanics
ride runtime refusals and the hints, not prose that bills on every request.

## Session titles

The entry also names an interactive session from its first user prompt —
one background model call, never awaited by the run, once per session,
never over a name set by hand — so `/resume` lists a title instead of a
pasted paragraph. `sessionTitle.model` names the titling model and nothing
else (no pick, no fallback); it has no default. A config without it, or a
pin pi cannot resolve, turns the titler off with one warning at start.
The reply is reduced to plain text in the prompt's language, capped at
`sessionTitle.maxLength`.

## `/btw`

`/btw <question>` asks one side question out of band — answered once,
below the editor, from a snapshot of the active branch, the live run
status, and GPU/CPU probes read through a closed, shell-free table — and
never enters the conversation: neither question nor answer is written
anywhere, the main run is untouched, the main prompt cache survives — only
the call's token usage is booked into the session's cost (a hidden entry,
no text). The answer stays until your next prompt,
the next `/btw`, or a bare `/btw`. `btw.model` names the side model with
no default; a missing or unresolvable pin turns `/btw` off with one
warning at start.

## `/continue`

After a break mid-run — the TUI lost, the process killed — `/resume` the
session and `/continue`: it resumes the interrupted turn with one hidden
pi-kit message (never a synthetic user prompt), confirms first when tool
calls were interrupted with their results lost, and does nothing — with a
notice — when the last turn completed or a run is still going.

## Configuration

pi's overlay convention — defaults, then `~/.pi/agent/pi-kit.json`, then
`<project>/.pi/pi-kit.json`; later layers overwrite keys whole:

```json
{
	"agentName": "pi",
	"ownerLogins": ["zhtmike"],
	"standingAllows": [{ "repo": "zhtmike/skills", "shapes": ["commit", "push"] }],
	"sessionTitle": { "model": "zai/glm-5.3-flash", "maxLength": 60 },
	"btw": { "model": "zai/glm-5.3-flash", "timeoutMs": 30000 }
}
```

`standingAllows` shapes and `approve` actions share one vocabulary —
`commit`, `push`, `pr`, `comment`, `tag`, `release` (plus session-only
`destructive` for approve). `sessionTitle` is one key — a later layer
replaces the whole section, unset fields returning to defaults (the other
fields: `promptChars`, `timeoutMs`, `instructions`) — except `model`, which
has no default. A bad gate key fences every gated op and aborts the session
at startup; a bad `sessionTitle` or `btw` section only turns that feature
off, with a warning at start.

Full reference: [docs/api.md](docs/api.md) · repo guide:
[AGENTS.md](AGENTS.md) · contributing: [CONTRIBUTING.md](CONTRIBUTING.md)

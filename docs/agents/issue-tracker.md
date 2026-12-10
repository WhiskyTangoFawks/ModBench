# Issue tracker: GitHub

Issues live as GitHub issues. Use `gh` for all operations.

## The shape of the backlog

Four kinds of open issue, nothing else:

- Epic (`epic` label) — a work plan of several tickets for one spec change, minted by `/to-tickets` and delivered by one `/implement-work-plan` run. Always assigned to a goal or a lane. Its title is the change record's first line. Its body names the spec change's commit, then holds the verification plan, then the run's report, which the run writes as it goes. Future tense; spent when its tickets land and the developer has answered the report. The specs it points at are written before its tickets are built, never updated afterwards to match them.
- Implementation ticket — a slice of a work plan, minted by `/to-tickets`, pointing at the spec lines it makes true. In an epic, it is a native sub-issue with native blocked-by edges. A work plan of one ticket is that ticket alone, delivered by `/implement`: it takes an epic's goal or lane and title, and its body also names the spec change's commit and holds the verification plan and the report.
- Enhancement (`enhancement` label) — a request for new behaviour that no spec draws yet, from the developer or a user. A grill and `/to-spec` turn it into specification and then a work plan, or it closes. It carries no tickets.
- Bug (`bug` label) — code seen to fail: run, it breaks the spec line the bug names. A failure inferred from reading code, a risk, or code whose words disagree with a document is not a bug. Reported by the developer, a user, or an agent with the developer's approval. Triage reproduces it. A bug stands alone, in no epic: it is fixed in the loop, or `/implement` works it as its own ticket. A bug whose fix needs a sentence in `spec/` changed or added goes through grill → `/to-spec` → `/to-tickets` instead.

Every open issue carries one state label (`triage-labels.md`).

A ticket's state, as `/implement-work-plan` keeps it:

- queued: open, `ready-for-agent`, unassigned.
- building: open, assigned: `gh issue edit <n> --add-assignee @me`.
- parked: open, `ready-for-human`, unassigned. Its question goes in the report.
- landed: closed, with the merge commit's SHA as the close comment.

Agents never create issues outside `/to-tickets`, with one exception. In a session the developer is in, an agent files a `bug` the developer approves. The bug goes on the goal the session works toward, labelled `ready-for-agent` when it breaks a spec line and `needs-triage` otherwise. A finding met mid-task is fixed in the same session, reported to the developer in the session summary, or dropped. Only the developer escalates a finding into tracked work: by approving it as a bug, or through grill → `/to-spec` → `/to-tickets`.

## Milestones = goals

A milestone is a plan. An open issue with no milestone is not planned.

- Goal: a numbered milestone, such as `2 — LitR is in Modbench`. Its description states the outcome and the acceptance the developer runs. The number is its priority. A goal closes when its acceptance passes, and the developer tags a release.
- Lane: an unnumbered milestone that never closes. `Upkeep` holds hygiene that serves no goal. `Mutagen Bugs` holds upstream Mutagen defects, paired with the `mutagen` label.

Traverse with `gh`:

- List: `gh api repos/WhiskyTangoFawks/ModBench/milestones --jq '.[] | "\(.title): \(.open_issues)o/\(.closed_issues)c"'`
- A goal's issues: `gh issue list --milestone "2 — LitR is in Modbench"`
- Assign/move: `gh issue edit <n> --milestone "<title>"`

## Conventions

- Create: `gh issue create --title "..." --body "..."` (heredoc for multi-line). Body contains a code span or backtick-quoted identifier (near-universal for a technical issue)? Write it to a file first and pass `--body-file` — an inline `--body "...`code`..."` inside a double-quoted shell string lets the shell read the backticks as command substitution and silently drops or corrupts everything between them.
- Read: `gh issue view <number> --json number,title,body,labels,comments` — never `--comments`, whose GraphQL query still requests the deprecated `projectCards` field and exits 1 in this repo.
- List: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`; add `--label`/`--state` as needed.
- Comment: `gh issue comment <number> --body "..."` — same backtick hazard and same `--body-file` fix as Create.
- Labels: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`. Label strings and roles: `triage-labels.md`.
- `mutagen` label: any issue whose root cause is (or is suspected to be) in Mutagen itself — reported upstream, PR'd upstream, or still being investigated — carries this and sits on the `Mutagen Bugs` milestone. Lets `gh issue list --label mutagen` answer "what's actually Mutagen's problem, not ours" and cross-check against the developer's own open upstream issues/PRs (`gh issue list --repo Mutagen-Modding/Mutagen --author <user>`) before re-investigating something already reported.
- Blocking links: dependency is tracker state, not a label or prose. A ticket body's "Blocked by" section is a human-readable mirror of the native edges, never the source of truth — an edge that exists only in prose is not set. `/to-tickets` publishes tickets in dependency order (blockers first, so every number exists), then sets every edge natively in the same run and reads them back to verify. Link the moment a dependency is known: `gh issue edit <n> --add-blocked-by <m>` (`--remove-blocked-by` to undo); read via `--json blockedBy` (nodes carry `state`). Blocked = any `OPEN` node. If `gh`'s installed version predates the `--add-blocked-by`/`--remove-blocked-by` flags (added after 2.45.0), use the REST endpoint directly instead — version-independent: `gh api repos/<owner>/<repo>/issues/<n>/dependencies/blocked_by --method POST -F issue_id=<numeric id>` (numeric `id`, not the issue number — get it via `gh api repos/<owner>/<repo>/issues/<m> --jq .id`; `-f` sends a string and the endpoint rejects it).
- Close: `gh issue close <number> --comment "..."`

## Pull requests as a triage surface

PRs as request surface: no. (`yes` if external PRs = feature requests; `/triage` reads this flag.)

If `yes`: same labels/states as issues, via `gh pr`:

- Read: `gh pr view <number> --json number,title,body,labels,comments` (same deprecated-`projectCards` failure as `gh issue view --comments`); diff: `gh pr diff <number>`.
- List external PRs: `gh pr list --state open --json number,title,body,labels,author,authorAssociation,comments`; keep `authorAssociation` = `CONTRIBUTOR`/`FIRST_TIME_CONTRIBUTOR`/`NONE`; drop `OWNER`/`MEMBER`/`COLLABORATOR`.
- Comment/label/close: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

Issues/PRs share one number space — a bare number may be either; try `gh pr view <n>`, fall back `gh issue view <n>`.

## When a skill says "publish to the issue tracker"

Only `/to-tickets` (a work plan), run by the developer, publishes. Any other skill's instruction to file an issue is overridden by this repo's no-standing-backlog policy above: report the finding to the developer instead, who may approve it as a bug (above).

## When a skill says "fetch the relevant ticket"

Run `gh issue view <number> --json number,title,body,labels,comments`.

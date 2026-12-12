# Triage Labels

`/triage` and `/to-work-plan` speak in terms of six canonical triage roles. This repo uses one label per role for an issue's state, plus labels for its kind (`issue-tracker.md` § The shape of the backlog).

| Label             | Axis  | Meaning                                                            |
| ----------------- | ----- | ------------------------------------------------------------------ |
| `needs-triage`    | State | Not ready: needs the developer's grill                            |
| `needs-info`      | State | Waiting on the reporter for more information                       |
| `blocked`         | State | Waiting on something no blocked-by edge can name, such as an upstream PR or a release |
| `ready-for-agent` | State | Ready for an agent to pick up and implement                        |
| `help wanted`     | State | `ready-for-contributor`: off the developer's plan, left for an external contributor to claim |
| `ready-for-human` | State | Needs judgment, external access, manual testing or a solo session  |
| `wontfix`         | State | Will not be actioned                                               |
| `epic`            | Kind  | A bounded scope over the specs, sliced into tickets                |
| `enhancement`     | Kind  | A request for new behaviour, not yet a spec                        |
| `bug`             | Kind  | Code seen to fail                                                  |
| `mutagen`         | Gate  | Upstream Mutagen bug, on the `Mutagen Bugs` milestone              |

Every open issue carries exactly one state label. An implementation ticket carries no kind label. When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

## What triage is for here

Work enters the tracker three ways: the developer's pipeline — grill → `/to-spec` (the specification) → `/to-work-plan` (a work plan) — after release, a user's bug or enhancement, and a bug the developer approves an agent filing. It never enters through an agent filing a finding the developer did not approve (`issue-tracker.md`). Triage takes a bug or an enhancement: categorize, verify, and grill its decisions live with the developer. A verdict of "real work, worth doing" ends in the grill pipeline, an immediate in-loop fix, a `ready-for-agent` bug, or a `help wanted` bug, not in a labeled parking state.

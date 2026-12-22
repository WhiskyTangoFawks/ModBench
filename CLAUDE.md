# Modbench and mEdit

Modding IDE for Bethesda plugins: VS Code extension (`modbench/`) + local C# service (`MEditService/`). Architecture: [spec/architecture/](spec/architecture/). Per-module invariants: [modbench/CLAUDE.md](modbench/CLAUDE.md), [MEditService/CLAUDE.md](MEditService/CLAUDE.md).

## Status: pre-alpha, unreleased, zero users

No backwards compatibility: no migrations, no shims, no "existing users" reasoning, no deprecation periods. Rename and delete freely. When an old form has no live consumer, remove it and its tests.

## Tools

```bash
# from MEditService/
dotnet format --verify-no-changes   # style gate
dotnet build -v minimal
dotnet test -v minimal

# from modbench/
npm run lint              # errors fail the build; warnings don't — see eslint.config.mjs
npm run build             # type-check + bundle extension + webview
npm run test:unit         # Vitest, no backend
npm run test:integration  # real VS Code process (~10s), no backend
npm run tools             # release tools: the memory soak
npm run generate-api      # regen api.ts from a backend you run on :5172; agents use /regenerate-api
npm run package           # build alpha .vsix — pinned local @vscode/vsce, no npx

# On Windows the same commands run in PowerShell; from Linux, /windows-vm runs them in a Windows VM.
```

An agent runs each build and test through `.claude/skills/validate/slot-run.sh <command>`, one at a time machine-wide. A hook blocks the bare form.

## The workflow

- Epics, tickets and a run's report: [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md). A release: [docs/agents/release.md](docs/agents/release.md).
- The gates: `bash .claude/skills/validate/run-gates.sh --detach`, then `run-gates.sh --wait` until it prints a verdict (exit 3: wait again). Before a merge to main, CI too: push the branch to origin, then `gh run watch --exit-status` on the run `gh run list --commit <its head>` names. CI runs every gate on Linux and on Windows. Delete the branch from origin once it lands. `/windows-vm` reproduces a Windows failure that CI's log does not explain.
- Acceptance stands the system up through `/acceptance`. Its throwaway instances and the Windows VM are cleared for subagents.
- Lanes: the composition root is one module: `modbench/src/*.ts`, `modbench/package.json` and `MEditService.Http`'s `Program.cs`. `api.ts` is generated: `/regenerate-api`. Run 3 lanes at most.
- In a worktree, symlink `modbench/node_modules` from the main checkout before the first frontend command.

## Resources
- Where a test goes: `spec/architecture/tests.md`. How it is written: CODING_STANDARDS.md § Tests.
- `spec/architecture/target-architecture.md` says how to read the diagrams. A view's specification is its surface in `spec/surfaces/`. A trace in `docs/traces/` is a diagram of how data flows, and holds no contract.
- `spec/adr/` holds the decisions the code only cites. `ls spec/adr` is the index and the file names are the titles; `grep -rn ADR-00nn` finds everything one governs. Read one when a comment, specification or CLAUDE.md line names it, and when a design looks wrong and you are about to route around it.
- `references/` = grep-only local clones, never modified. Load-bearing two: Mutagen (`docs/Big-Cheat-Sheet.md`) and TES5Edit (`wbDefinitionsFO4.pas`: `wbArrayS` = sorted,  `wbArray` = unsorted); also `modorganizer/` (MO2 C++), `SFRecordCompareEngine/`, `vscode-docs`, and `wabbajack/` (prior art for archives and hashing). Gitignored, so absent from every `git worktree`: read it at the main checkout's absolute path; a relative grep from a worktree silently matches nothing.
- `MEditService/vendor/Spriggit` = a git submodule at a pinned Spriggit commit, never modified. A Spriggit package is a tool, not a library. Each game codec compiles that game's Spriggit.Json customization classes, and Mutagen's serialization generator then writes Spriggit's format against Modbench's Mutagen. To change the format, move the submodule's commit.

## The chain of authority

principle > ADR > architecture and surfaces > code. Together they are the specification, in `spec/`. The higher level wins. An epic or ticket sets scope, never behaviour. The divergence registers in `spec/out-of-scope/` rank with the ADR each serves. Check them before you propose a feature.

@spec/principles.md

- Strategy is the developer's; tactics are yours. Code that disagrees with a document is a defect: fix it. A defect an open epic already tracks is left to that epic. Everything the list below does not name is tactical: decide it, and give the reason in the commit message.
- Ask the developer, or park when unattended, when the work does one of these:
  - It adds or changes a gesture, an entry point, or a state, row or status that a view shows and no surface draws.
  - It needs a module or port that `spec/architecture/` does not draw.
  - It needs a reference that `layers.d2` forbids.
  - It moves a responsibility from one box to another.
  - It meets two documents at one level that disagree.
  - It needs a sentence in `spec/` changed to fit the code. Report the sentence as too tactical.
- A copy of another box's code is never the way around one of these; ADR-0014 rejects it.
- Report every conflict: two documents in the chain that disagree about the work. Build to the higher one. A conflict and a park quote the texts at stake, name their levels and say what you built; the developer decides every change to their documents.
- The developer's documents are `spec/` and every `CLAUDE.md`.
- GLOSSARY.md is the developer's modding vocabulary, outside the chain. Specification prose, code and identifiers use its words. A label the user sees uses the reference tool's word. A divergence can make that word mislead, such as "top" in a view whose sort the user can reverse. The label then uses another word, and the register records that divergence. A concept with no word in either is described, never named. When it needs a name, ask the developer.

## Rules that matter
- Generalize across Bethesda games. Modbench's scan holds the game-name literals, and mEdit's holds game namespaces and game-concrete type names; what no scan can hold is a design that assumes one game's shape, so an FO4-concrete path or fixture is a fixture choice and never a platform lock.
- Generalize across mod managers. The game owns the format of `plugins.txt`. The mod manager owns the rest. MO2 is one implementation behind the Instance adapter. A scan holds the names. No scan can catch a design that assumes MO2's shape.
- A plugin is `(origin, filename)` on every seam, payload, map key, tree row and temp path (ADR-0012). Keyed on the filename alone, two plugins that share a filename collapse into one and nothing fails. The backend scan sees only a public `string` member named `…plugin` with no `…origin` beside it; map keys, return values and all of modbench go unchecked.
- Detection of an external change is gated; recovery is not. Anything that holds disk-derived state recovers when a file changed without Modbench's knowledge (ADR-0003).
- A gate is code, and changing it is tactical. A change serves the gate's purpose: the gate still catches every defect it exists to catch.
- A fixture taken from a real mod or from vanilla is committed only after the developer approves it.

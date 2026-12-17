# Move a Wabbajack modlist into Modbench

This page is for the author of a Mod Organizer 2 modlist that Wabbajack publishes. At the end, git holds the modlist, a clone restores it, and Wabbajack still compiles it from the same instance. [Workflows](workflows.md) says how manifests and mod folders sync.

## Steps

1. Clean MO2's executables down to launching the game. Move dev tools, such as xEdit, out of the instance, and make them VS Code user tasks. Wabbajack ships every file in the instance that `compiler_settings.json` does not ignore.
2. Run Git Init Modlist, then Update Manifests.
3. Read the Problems panel. It names each mod that a clone cannot rebuild.
4. Fix each problem, using the sections below. Run Update Manifests again after each fix.
5. Compile with Wabbajack, and fix what it refuses.
6. Commit. Push only what you have permission to publish.

## Avoid republishing other author's work

The repository is public once you push it. Before you commit another author's work:

- Read the mod's Nexus permissions.
- Commit the delta by default: a patch, or a build step that edits the author's file from its download. A delta is safer, and keeps to Nexus's terms.
- Commit a whole plugin only to clean up an old plugin, and only when it still takes its assets and archives from the original mod.
- A configuration file is not content: a custom one ships whole. It stops working when the author's update changes the configuration.

## The repository

- Commit no path that is true only on your machine. Modbench puts a token in place of each path to the instance, game and downloads folders.
- Keep the list's image in the instance, so `ModListImage` gets a path token.
- If the instance already had a repository, search every ref for binaries, not only `main`: `git rev-list --objects --all`. A tag can hold commits that `main` does not reach.

## Mod folders

- MO2's `optional/` folder holds files that were moved by hand out of the author's layout. Install the mod as its author ships it, and exclude each of those files. The manifest records each exclusion.
- A mod whose files come from no download ships only with an Include publisher tag. Once `compiler_settings.json` exists, Wabbajack ignores the `WABBAJACK_*` flags in `meta.ini`. An old list can hold a mod whose flag never reached the file.
- A mod whose whole folder git holds needs no manifest. Update Manifests refuses it.
- A merge that only hid complexity has no reason to stay once git holds the history. Split it back into each author's mod as shipped, and your edits as patches and replacers.

## Mod sources

- A mod you authored keeps its assets in its repository, beside its plugin source. Its manifest names no package: Nexus is where it publishes, not what it is made from.
- To fold a mod source's own repository into the instance repository and keep its history: commit in the mod source, and move its `.git` aside. Then `git merge -s ours --allow-unrelated-histories` its HEAD, and `git read-tree --prefix=source/<name>/` it.
- No gesture turns a mod source back into a downloaded mod. Delete its manifest, upgrade the mod from its download, then run Update Manifests.

## The game

Wabbajack builds the game's files from the player's install, with `UseGamePaths` on. It patches each file from the install's file of the same name. When a list runs an older game version than the current one:

- Steam still serves old versions of the game's depots: `download_depot` in Steam's console fetches them byte for byte. Fetch them before the first Update Manifests on the game's mods. A manifest keeps its depot versions while its files' bytes are unchanged.
- A game that another author's patches downgraded can hold repacked archives. Their entries can match the old version byte for byte, in archives with other bytes.
- An archive entry that the current game dropped has no source. Wabbajack refuses the archive. Make a repack that leaves the entry out, and ignore the original in `compiler_settings.json`.
- An old list's masters and Creation Club plugins can be cleaned copies. Compare a master's record count with the depot's copy before you read a difference as a game version.
- Ship the game's masters as their depots ship them, uncleaned. A cleaned master replaces Bethesda's records, and Mutagen refuses some masters.

## Wabbajack's compile

- Give the CLI the settings file: `wabbajack-cli compile -i <name>.compiler_settings`. Given the instance folder, it infers its own settings and ignores `compiler_settings.json`.
- A new file at the instance root needs an `Ignore` entry, or Wabbajack ships it to players.
- The `.wabbajack` maps each file to its source. Its `modlist` JSON has a `CreateBSA` directive for each archive, and a directive for each entry whose `To` starts with that directive's `TempID`. `FromArchive` takes the entry unchanged from `ArchiveHashPath`: the download's hash, then the path inside it. `PatchedFromArchive` changed the entry, as texture optimization does.

## Repacks

A repack becomes a mod source whose build rebuilds it from its originals. Its source folder holds the build file, the manifest and its directions, so the instance repository holds it, with no remote of its own.

- Put the originals' files in the source folder. Version in Git on the repack as it is tracks its archives as assets, as no package yields them.
- The source folder's manifest records each original's package. Update Manifests finds the download that holds each file's bytes.
- The build file unpacks or copies the entries the repack keeps, packs them under the repack's archive names, and compiles its dummy plugin. A changed entry needs the step that changed it, such as texture optimization run as a task.
- A repack's archive loads with its loader plugin, and wins over the archives of the plugins before it. Every master loads before every non-master, so a loader whose archive must win over a non-master's archive is a non-master. Decide its place by the archive conflicts, not by the name.
- Loose files win over every archive. A repack of loose files loses the conflicts they won: check them before you place the loader.

## Plugins

- A plugin is a master by an `.esm` or `.esl` extension or the Master flag. An `.esp` with only the light flag is not a master: the game loads it after every master, whatever its line in the plugin order.
- A new plugin's line lands at the winning end, in Modbench as in MO2. Place it in its mod's block when it lands.

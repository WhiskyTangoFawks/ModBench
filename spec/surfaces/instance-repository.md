# Instance repository

The instance repository is what git holds of an instance (The repository, story 2). Its gestures are in [commands.md](commands.md). What every view shares is in [common.md](common.md).

Each story cites what decides it. A story that cites nothing is owned here.

## The repository

As a user, I want:

1. The instance folder to be the repository, so a change I make in the mod manager or in Modbench is a working-tree change in Source Control. Cites: ADR-0022
2. The repository to hold what a clone needs to rebuild and publish my modlist, in a mod manager and a game I set up myself. What Modbench writes for this machine alone stays out of it, since no clone has this machine, and that state follows the folders it names as they change. Cites: ADR-0022; ADR-0024; ADR-0003; Minimal by default; Respect the user
3. A clone that runs with no edit on any machine, Windows or Linux. Modbench makes the paths in the files the repository holds by default portable, with no step of mine. Cites: Windows and Linux alike
4. Commit, diff, history, branches and merge to be VS Code's. Modbench adds no gesture for them. Cites: Existing tools
5. A push never to publish a modlist a clone cannot fetch. Cites: Never silently wrong
6. My name and accounts never to reach a remote.
7. A mod, or a mod source, versioned in this repository with no repository of its own. Cites: ADR-0022; Respect the user

## The manifest

A mod's installation files are the downloaded files the mod was installed from, and for a built mod, the one it is published as. As a user, I want:

1. The manifest to be a record that restores its folder's contents from its packages, on any machine. Cites: ADR-0022
2. A change to my modlist to read in a git diff as the change I made, so I review and merge it as source. Cites: Existing tools
3. Restore to write each mod's metadata from its packages as install writes it, so the mod manager sees the mod as installed from them. Cites: Never break the instance for its owner; mods.md, What install does
4. Each package named with where a clone gets it, so a clone fetches what this machine lacks.
5. A manifest to name each of its folder's own files that git does not hold, and each of its packages, even a file no package holds or a package with no host. Each such file and package is a problem (Status, story 2), so nothing a clone cannot rebuild drops out of the manifest. Cites: Never silently wrong
6. A manifest I open to show each value's meaning on hover, and to mark a hand edit its schema refuses as I type, as VS Code does for any JSON file with a schema. Cites: Existing tools; formats/manifest.md
7. Each package to name its version when one is known, so an upgrade reads in a git diff as the versions it moves between.
8. To flag a plugin by setting its flags in its manifest and restoring, so a flag needs no mod source. Cites: ADR-0022
9. A plugin I rename to need no mod source. Cites: ADR-0022
10. Each package's host taken from its downloaded file's own metadata, never the mod's, so stale mod metadata never names a host the file did not come from. Cites: Never silently wrong
11. A file in a mod I ignore, such as one the game rewrites on every run, neither recorded nor touched, so it never reads as changed: update manifest and version in git leave it out, status never reads it as differing, and restore and build neither write nor trash it. Cites: commands.md, One identity
12. The game's files to have the store that holds their bytes as their package's host. Cites: The manifest, story 4
13. In a mod source, a file git ignores at a path no package yields to be neither recorded nor touched, as story 11 says, since there git holds what I choose. Cites: ADR-0022; plugins.md, Version in git, stories 2 and 8

## Status

As a user, I want:

1. Each mod and file in a mod to say, while the instance has a repository, differs when it differs from its manifest, or no manifest when it has none and git does not hold its whole folder, so a change I make to a mod's files reaches the commit. Cites: Never silently wrong
2. Each state in which my modlist would not rebuild my instance as it is, on any machine, in the Problems panel while it holds, on the file it concerns, so nothing I leave unfinished goes unseen. Cites: common, Reporting; Never silently wrong
3. Status to cost only what changed since Modbench last read it on this machine, and a clone to read a file as differing only when its bytes do. Cites: ADR-0003
4. The Mods view's badge to count the mods that say differs or no manifest. Cites: VS Code's view badge
5. A file a clone cannot rebuild to say why: a package holds a file of its name with other bytes, or no package holds its bytes. Cites: Never silently wrong
6. A mod made from more than one package as Information in the Problems panel. It names the packages, says that an upgrade replaces the files of every one, and points at version in git. Cites: mods.md, What install does, story 3; Respect the user
7. An installation file the mod manager names that is missing or unreadable as a Warning in the Problems panel, naming the file and which of the two. Modbench never repairs the name. Cites: common, Reporting; Never silently wrong; Respect the user
8. A file whose manifest changes how the game loads it not to read as differing when that change is its only difference. Cites: ADR-0022

## Git init

As a user, I want:

1. Git init to make the instance folder an instance repository with no prompt, or to adopt the repository it holds and keep its history, remotes and tracked files. It writes no manifest and commits nothing. Cites: catalog `git init`; Existing tools
2. Source Control, while the instance folder holds no repository, to offer git init beside git's own Initialize Repository, and to say that git init keeps the mod folders' files out of git. Cites: VS Code's Source Control welcome content

## Every mod

As a user, I want:

1. Update manifest and restore from manifest to run where I run them: on the folders I select, or with none selected on every manifest in the instance, not only those the Mods view shows.
2. A separator in a selection to stand for its mods, so a collapsed group acts whole. Cites: mods.md, The tree, story 2
3. Progress by mod, with Cancel. Cancel stops after the mod in hand, and the mods that landed stay. Cites: VS Code's progress notification
4. Update manifest and restore to read depot downloads from the folder a setting of this machine names, else from those Modbench finds, so they find a depot download however I set up Steam. Cites: Never silently wrong; commands.md, Refuse, do not repair

## Update manifest

As a user, I want:

1. An update manifest gesture that records a folder git does not hold whole in its manifest, and creates the manifest when the folder has none: a mod's folder, or a mod source. It leaves a built mod's folder to build, which records it. Cites: ADR-0022; ADR-0027
2. Update manifest to write only what changed, so an unchanged mod changes nothing and Source Control holds only what I did. Cites: source.md, The tree, story 2
3. It stages nothing and commits nothing. Cites: Existing tools
4. Update manifest, while it hashes downloaded files, to show progress and to stop when I cancel, keeping each hash it took. A downloaded file whose hash failed is hashed again after a reload of the window, so a tool I fix takes effect.
5. A mod refused, and its manifest left as it was, when telling which package holds a file's bytes needs a package missing from this machine, so a missing downloaded file never reads as files no package holds. Cites: Never silently wrong; Update manifest, story 2
6. Each file of a mod to come from whichever downloaded file holds its bytes, so an installation file the mod manager names that is missing or unreadable never refuses the mod. Cites: Status, story 7
7. Update manifest to keep a package its manifest names until git holds the files the package holds, since committing them makes them the repository's. Cites: ADR-0022
8. The game folder package to name each depot at the Steam install's version, or at a depot download's when only it holds the bytes of some of my mod's files, so a clone fetches a version that rebuilds the mod. Cites: The manifest, stories 4 and 7; Never silently wrong

## Restore from manifest

As a user, I want:

1. Each folder to become what its manifest says, a built mod's by its build, sending each file restore replaces or removes to the trash. A file that already matches is left alone, so a restore after a checkout costs only what the checkout changed. Cites: ADR-0022; commands.md, Confirm what destroys
2. Restore to ask nothing, since the trash takes back each file it replaces or removes. Cites: commands.md, Confirm what destroys
3. A mod source left on its branch when the branch is at the commit the repository pins, so I land on a branch. Cites: ADR-0022; ADR-0003
4. Each package taken from wherever this machine already holds it with the pinned bytes, and fetched only when it does not: an installation file from Nexus, downloaded with my Premium account and refused when it is not the pinned file, or without Premium, its file page opened in my browser for me to download. With Premium, a clone then restores with no Nexus file fetched by hand. Cites: Minimal by default
5. A restore interrupted part way to say so, naming the mods it did not finish. Restoring again is the recovery. Cites: mods.md, What install does, story 5
6. A mod source's repository cloned when it is absent, and never moved when it is at another commit than the one the modlist pins, since my repository is mine to move. Cites: ADR-0003
7. A package this machine lacks whose host is an address, named with that address, so I fetch it by hand. Cites: Deferred, item 2
8. A flag my manifest sets whose FormID range the plugin's records exceed refused, naming why, while the rest of the restore lands. Cites: source.md, Build, story 8; Never silently wrong
9. A game file this machine lacks named with the Steam console command that fetches each depot its package names, at the version it names, and with each place Modbench looked, and taken from any depot download that holds its bytes, so I fetch it by hand and restore again. Cites: Restore from manifest, story 4; Deferred, item 2; Every mod, story 4

## Menus and keys

| Where | Items, in order |
|---|---|
| Mods view, Mod and Separator menus | update manifest · restore from manifest… ([mods.md](mods.md)) |
| Mods view, title bar overflow | update manifest · restore from manifest…, on every manifest |
| Source Control view, title bar overflow | update manifest · restore from manifest…, on every manifest |
| Source Control view, welcome content with no repository | git init (Git init, story 2) |
| Explorer menu, on the manifest in a mod source | update manifest ([source.md](source.md)) |
| Toolbox, Modlist menu | git init, with no repository or one git init has not set up · update manifest · restore from manifest…, on every manifest |

Each item but git init shows while the instance has a repository.

## Reporting

By [common.md](common.md#reporting). As a user, I want:

1. Update manifest's one line when it lands, counting what changed and what a clone cannot rebuild, with each refused mod and each such file in the Output. Cites: Minimal by default
2. The Toolbox's message line to name the gesture and its phase while one runs.

## Deferred

What I expect to need and choose not to build yet, each with why.

1. An official master cleaned with xEdit as a built mod whose build step runs the cleaning on the game's own file, so git holds the process, not a delta. It waits on item 5.
2. Fetching an installation file from a host other than Nexus, or a game's files from its store, such as a Steam depot. Restore from manifest names what it lacks, and I fetch it.
3. Which side changed: a mark of the manifest each folder was last restored from, so a mod reads as changed by a checkout or by me, and a checkout restores in one click. I know whether I pulled or edited.
4. A gesture that validates the modlist and writes nothing, for a CI job. Update manifest's report is the validation.
5. An external tool that needs the load order, such as xEdit, run by a step. It reads a data folder, which holds more than its build reads (source.md, Build, story 23).
6. A count in the status bar of the folders that differ from their manifests, each named in its tooltip, so a folder that is not a mod shows that it differs. A mod's row already says so, and no goal yet needs the rest.
7. Restore as a VS Code task. No chain of mine runs it (commands.md, A task is an entry point for a chain).
8. A build run outside VS Code, for a CI job that publishes the built mod. It needs a host spec/architecture/ does not draw, a load order with no Mod Management to hand it over, and each master's header, which a public runner cannot hold.
9. Telling which depot holds a game file, so update manifest warns when a depot version it names lacks a file my mod takes from the Steam install. A modlist pinned to an old game version is common, but I check such a mod by hand, and a clone's restore names each file the named version lacks.

# Mods

The Mods surface shows the active profile's mod order: its mods, grouped by separators, and the Overwrite folder. Each mod and Overwrite opens into its files, and each file shows whether the game gets it. Its template is MO2's mod list ([ADR-0017](../adr/0017-mo2-is-the-reference-for-mod-management.md)); where it departs, [mo2.md](../out-of-scope/mo2.md) says why. Its gestures are in [commands.md](commands.md) under Mod, Separator and Symbol. What every view shares is in [common.md](common.md). [mods-conflicts.md](mods-conflicts.md) holds the conflict table, which opens from a mod's row in an editor tab.

Each story cites what decides it. A story that cites nothing is owned here.

## The view

A native tree view (commands.md, Where surfaces live). Separators hold the mods they group, and a mod or Overwrite holds its files, so it has Collapse All (Chrome).

The view's description shows how many mods are enabled out of how many are listed, counting the whole list even while a filter is active. Cites: MO2's active-mod counter

The view's badge is the modlist's ([instance-repository.md](instance-repository.md), Status, story 4).

## The tree

As a user, I want:

1. One row for each mod or separator in the active profile's mod order. A mod the mod manager marks unmanaged is not a row. Cites: MO2, which hides unmanaged mods by default
2. Each separator to hold the mods between it and the next separator toward the winning end. Cites: GLOSSARY.md, Mod separator; MO2
3. The mods on the losing side of the first separator to be ungrouped: top-level rows at the losing end of the view. Cites: MO2
4. The Overwrite row pinned at the winning end, outside every separator. Cites: MO2: Overwrite wins over every mod
5. Every row collapsed when the window opens, so the view opens clean. Cites: common, A view, story 4
6. A row with nothing beneath it to show no expander. Cites: VS Code
7. A mod or Overwrite to open into its files as a folder tree: folders first, then files, each by name. Cites: VS Code's Explorer
8. The name of a file the game does not get to be greyed. Cites: MO2
9. Only the mod's own files to show, never a file the mod manager or Modbench keeps beside them. An excluded file shows its name as the mod manager marks it. A folder so marked is excluded with everything in it, and is greyed. Cites: MO2
10. The same grey and badges on the same files in VS Code's Explorer. Cites: VS Code
11. The mods and Overwrite related to my selection in Plugins highlighted ([plugins.md](plugins.md), The highlight), and a collapsed separator highlighted while a mod it holds is highlighted. Cites: MO2
12. My selection and what I expanded to survive a change on disk. Cites: common, A view, story 2
13. An archive to open into its files as a folder does. Its files open read-only, and no gesture that changes or marks a file, such as exclude, ignore or a publisher tag, is offered on them, since Modbench never writes inside an archive. Cites: MO2's archive parsing; commands.md, No dead entries
14. An archive that cannot be read to say so in its row, and why. Cites: Never silently wrong
15. Consecutive separators whose names share a prefix before " - " to sit under a separator group of that prefix, at every level, so a long list folds into a few headings. A separator group has no gesture, and a drop on it is refused, saying why. Cites: GLOSSARY.md, Separator group; Usable first

## A row

### Mod

| Part | What it shows | Cites |
|---|---|---|
| Label | its position in the mod order, zero-padded so every row's number aligns, then the mod's name | MO2 |
| Check box | checked when the mod is enabled | MO2 |
| Description | the version in the mod's metadata, then the mod's status against its manifest ([instance-repository.md](instance-repository.md), Status) | MO2 |
| Icon | one for a mod, and another for a built mod | |
| Indicators | a badge at the right edge, and a colour on the label, for each indicator that holds ([Indicators](#indicators)) | MO2's Conflicts and Flags columns |
| Tooltip | name, version, Nexus mod ID and installation file, each only when known, and, for a built mod, its mod source's repository and that the folder is built from it, then the files its folder lacks | MO2's columns |

### Separator

| Part | What it shows | Cites |
|---|---|---|
| Label | the separator's name, less the prefix of the separator group that holds it | MO2 |
| Check box, icon | none | MO2 draws a separator as a heading |
| Description | none | |

### Separator group

| Part | What it shows | Cites |
|---|---|---|
| Label | the prefix its separators share, less the prefix of the separator group that holds it | |
| Check box, icon, description | none | |

### Overwrite

| Part | What it shows | Cites |
|---|---|---|
| Label | Overwrite | MO2 |
| Description | the number of files it holds, left out when it holds none | |
| Icon | a folder, tinted when it holds files | |
| Tooltip | what Overwrite is: the files tools wrote, and the files moved there, which win over every mod | MO2 |

Overwrite is always a row, even when it holds nothing. It is not a mod: it has no check box and cannot be dragged. Cites: MO2

### File and folder

| Part | What it shows | Cites |
|---|---|---|
| Label | the file's or folder's name | VS Code's Explorer |
| Icon | the file icon theme's icon | VS Code's Explorer |
| Colour | greyed when the game does not get the file (The tree, story 8) | |
| Description | ignored, or differs ([instance-repository.md](instance-repository.md), The manifest, story 11; Status) | |
| Indicators | a badge at the right edge for each publisher tag that covers it ([Indicators](#indicators)) | [publishing.md](publishing.md), Publisher tags |
| Tooltip | the path in its mod, and the file in the game folder that wins over it, if any | |

## Indicators

A mod row carries an indicator for each status that holds, and a folder or file row one for each publisher tag that covers it. A disabled mod carries none but a publisher tag that covers it. Each indicator has a badge and a colour, and my settings switch each on or off. Each colour is a theme colour Modbench contributes. Cites: MO2's Conflicts and Flags columns; editor-conflicts, The colours, story 1

| Indicator | Holds when | Badge | Colour |
|---|---|---|---|
| Overwrites loose files | a loose file of the mod wins over another loose copy | off | off |
| Overwritten loose files | a loose file of the mod loses to another loose copy, and the mod is not Redundant | on | off |
| Overwrites an archive with loose files | a loose file of the mod wins over another mod's archived copy | off | off |
| Archive is overwritten by loose files | an archived file of the mod loses to a loose copy in another mod or Overwrite, and the mod is not Redundant | on | off |
| Overwrites another archive file | an archived file of the mod wins over another mod's archived copy | off | off |
| Overwritten by another archive file | an archived file of the mod loses to another mod's archived copy, and the mod is not Redundant | on | off |
| Redundant | the mod has a file the game could get, and every such file loses to another copy. An archive counts as the files it holds | on | off |
| Contains excluded files | the mod has an excluded file | off | off |
| Update available | the mod's version is older than the newest version check for updates found | on | off |
| Publisher tag | a publisher tag covers the row ([publishing.md](publishing.md), Publisher tags, story 1) | on | off |

Each publisher tag is an indicator of its own, with the badge its publisher declares. The Badge and Colour columns are the defaults. The grey of a file the game does not get is a setting too, on by default. A mod that wins some files and loses others carries both badges. Each indicator's tooltip is its name in this table. Cites: mo2.md, divergences 12 and 28

## A built mod

A built mod's folder is its build's output ([source.md](source.md), Build). As a user, I want:

1. Its row to open into the folder's files as any mod's, since they are what the game gets. The source is in the Explorer and Source Control, and `open source` shows it. Cites: catalog `open source`
2. Rename, exclude, include and my FOMOD choices to change the folder, never the source, and the next build to keep them, so two modlists that pin one mod source choose apart. Cites: ADR-0022; Rename mod, story 5
3. No gesture that changes content the build makes: an edit lands in the source. Cites: ADR-0006; ADR-0007
4. Uninstall to leave the source, so a build makes the mod again. Cites: source.md, Build, story 7
5. Reinstall, so I change my FOMOD choices without touching the mod source. Cites: catalog `reinstall`; mo2.md, divergence 30

## Order and view state

As a user, I want:

1. Losing at the top until I choose otherwise, and a title-bar toggle that flips the whole tree. Cites: MO2's priority sort; common, A view, story 7
2. The name filter to match the name of any row: a separator, a mod, a folder or a file. A row whose name matches shows all its children; otherwise it shows only its matching children, expanded, and one with none is not shown. Overwrite stays, and does not count as a match; its files follow the same rule. Cites: common, The name filter

## States

The states every view shares are in [common.md](common.md#states). As a user, I want:

1. With no mods and no separators, the view's message line to say so and to name the gestures that add a mod.

## Menus and keys

The row menus follow VS Code's groups: open, change, create, source control, copy, then destroy.

| Where | Items, in order |
|---|---|
| Title bar | 1: filter, or clear filter while active. 2: sort direction. Overflow: install… · create empty mod · check for updates, on every mod (I am logged in) · update manifest, on every manifest · restore from manifest…, on every manifest (the instance has a repository). Collapse All last. |
| Mod menu | inline: open source (a built mod). Menu: open folder · open source (a built mod) · open conflicts · referenced by · view on Nexus (the mod has a Nexus mod ID) · enable or disable · move… · rename… · add publisher tag… (the instance has a publisher) · remove publisher tag… (the row holds a publisher tag) · check for updates (the mod has a Nexus mod ID, and I am logged in) · reinstall… (a built mod whose build file has a fomod step) · add separator · create empty mod · install… · version in git… (a mod that is not a built mod) · update manifest (a mod that is not a built mod and whose folder git does not hold whole) · restore from manifest… (the instance has a repository, and git does not hold the mod's whole folder) · copy value · uninstall |
| Separator menu | move… · add separator · rename… · check for updates (I am logged in) · update manifest · restore from manifest… (the instance has a repository) · copy value · delete |
| Overwrite menu | open folder |
| File menu | open folder · referenced by · compare file (a file in a file order conflict, not the winning copy) · go to mod (a file in a file order conflict) · exclude or include (not in an archive) · ignore or unignore (an instance with a repository, not in an archive) · add publisher tag… (the instance has a publisher whose publisher tags mark paths, not in an archive) · remove publisher tag… (the row holds a publisher tag) · copy value |
| Folder menu | open folder · add publisher tag… (the instance has a publisher whose publisher tags mark paths) · remove publisher tag… (the row holds a publisher tag) · copy value |
| Explorer menu, on an archive | open |
| Check box | enable or disable |
| Keys | Space: enable or disable. Delete: uninstall, or delete a separator. F2: rename a mod or a separator. Ctrl+C: copy value. |

As a user, I want:

1. Each menu item to act as the gesture's Argument in the catalog says. Cites: commands.md, Argument
2. Enable or disable, over a selection that mixes enabled and disabled mods, to apply the right-clicked row's direction to every mod. Space takes the focused row's direction. Cites: MO2
3. Delete to act on the selected rows of the focused row's kind: uninstall for mods, delete for separators.
4. A click or double click on a separator, a mod, Overwrite or a folder to do nothing but select it, which highlights its related rows ([plugins.md](plugins.md), The highlight); its expander opens it. A click on a plugin file that has a row in Plugins to act as a click on that row, and on any other plugin file to only select it. A click on any other file opens it as a preview editor. Cites: VS Code's Explorer; plugins.md, Menus and keys, story 2
5. Copy value to copy each selected mod's or separator's name, and each selected file's or folder's path in its mod. Cites: catalog `copy value`
6. Go to mod to select, in this tree, the row it names. Cites: catalog `go to mod`; MO2's Go to...
7. Exclude or include, over a selection that mixes both, to apply the right-clicked row's direction to every file, as enable or disable does. Cites: story 2

## Drag and drop

As a user, I want:

1. To drag mods and separators, one or several. A separator brings every mod it holds. Cites: MO2
2. A drop of mods on a mod to place them directly above it, as shown, in that mod's separator.
3. A drop on a separator to move the mods I dragged into it, as move does (Move, story 1). A separator dropped on a separator lands directly above it, as shown.
4. A drop below the last row to place what I dragged at the bottom of the view, as shown.
5. A drop where what I dragged cannot go to be refused, saying why, as move refuses it: on Overwrite, on a row I am dragging, inside a separator I am dragging, or a separator on a mod. Cites: Refuse, do not repair; MO2 refuses a separator on a mod
6. Nothing from outside the view to drop here: no folder, file or downloaded file. Cites: mo2.md
7. Files and folders not to drag, and nothing to drop on them.

## Pickers, prompts and confirmations

### Move

As a user, I want:

1. For mods, a pick of the places to move to: "Ungrouped", then each separator in the order the view shows them, the current one marked. The mods land at the winning end of that place, so they win over the mods already in it. Cites: catalog `move`, target Option; MO2's Send to Separator
2. For a separator, a pick of the other separators, in the order the view shows them. The separator and its mods land directly above the one I choose, as shown.
3. Esc to move nothing. Cites: Esc changes nothing

### Add separator

As a user, I want:

1. A prompt for the name. Esc or an empty name adds nothing. A name another separator has is refused in the prompt (Rename mod, story 2). Cites: MO2
2. On a mod, the new separator to go directly on the mod's losing side, so the mod and the mods on its winning side in its separator join it. On a separator, on the winning side of that separator's last mod, taking none. Cites: catalog `add`, position; A gesture is atomic

### Rename separator

As a user, I want a prompt filled with the current name. Esc, an empty name or the same name renames nothing. A name another separator has is refused in the prompt (Rename mod, story 2). Cites: MO2

### Rename mod

As a user, I want:

1. A prompt filled with the current name. Esc, an empty name or the same name renames nothing. Cites: MO2
2. A name another mod has, or for a separator another separator, compared without case, refused in the prompt, so Windows and Linux agree. A name with a path separator refused. Every name a gesture here gives a folder follows this rule. Cites: MO2 compares without case; Windows and Linux alike; Refuse, do not repair
3. The mod to keep everything but its name: its place in mod order, its enabled state and its separator in every profile, and all its folder holds. Cites: MO2
4. A rename that renamed the folder and then failed on a profile's mod order to say so, naming the profile. That profile loses the mod's place, and `mod sync` places it as a new folder when the profile is active.
5. Each reference to its folder to follow it, and a built mod's mod source, named for it, with them. Cites: symbols.md, The features, story 6

### Delete separator

As a user, I want one confirmation for the selection that says the mods stay, and which separator they join. Cites: MO2; Confirm what destroys

### Create empty mod and install

As a user, I want:

1. A prompt for the name. A name a mod already has is refused in the prompt, before anything is written (Rename mod, story 2). Cites: MO2
2. Install from the Mods menu to ask first for a file or a folder, then open a file picker or a folder picker. Cites: catalog `install`, Argument
3. The name prompt filled with the file's name without its extension, or the folder's name. Cites: MO2

### What install does

Install is offered here and on [Downloads](downloads.md#the-install-target). As a user, I want:

1. Install never to merge into an existing folder.
2. A new mod to appear at the winning end of the mod order, disabled, as a mod new on disk is.
3. An upgrade to replace the mod's files with the new file's, keeping its folder name and its manifest, and sending each file it replaces or removes to the trash. A built mod refused as the mod to upgrade, naming its build file, since its next build overwrites what an upgrade writes. Cites: ADR-0007; ADR-0027; commands.md, Confirm what destroys; commands.md, Refuse, do not repair
4. An upgrade to keep every value in the mod's metadata that the new file does not know, so an unknown version never blanks a known one. Cites: ADR-0017
5. An upgrade that fails part way to say so, naming the folder and what failed, and not to roll back. Installing again is the recovery.
6. A file or folder that holds a FOMOD to install through the FOMOD installer ([mods-fomod.md](mods-fomod.md)). Cites: MO2
7. Two folders or files of what I install whose paths differ only in case read as one, as Windows reads them. Two files with different content that then fall on one path to refuse the install, naming both. Cites: Windows and Linux alike; MO2; Never silently wrong

### Uninstall

As a user, I want one confirmation for the whole selection, naming the mods and what each loses: its folder goes to the trash, and it loses its place in mod order and its publisher tags. Cites: Confirm what destroys; MO2's recycle bin

### Check for updates

As a user, I want:

1. No prompt. Each mod with a Nexus mod ID asked about, as MO2 does. Cites: MO2
2. The newest version written in the mod's metadata, where MO2 reads it, so MO2 shows the same update. Cites: Never break the instance for its owner
3. A mod with no Nexus mod ID, or one Nexus does not hold, left as it was and named in the Output. Cites: Never silently wrong

### Go to mod

As a user, I want a pick of the mods the file wins over, in mod order, when there are several. Esc selects nothing. Cites: catalog `go to mod`, Options; Esc changes nothing

## Reporting

By [common.md](common.md#reporting). As a user, I want:

1. A FOMOD installed as a plain copy by Manual to raise a notification that its files need arranging by hand, because the installer's own steps did not run, and why. Cites: ADR-0019
2. When `mods/` cannot be listed, the mod order untouched. Cites: common.md, Reporting
3. An uninstall that trashed the folder, and then failed on its line, reported as done, with a line in the Output: `mod sync` drops the line. A separator delete that failed on its line refused: the separator stays, and `mod sync` makes its folder again.
4. An uninstall that landed, and then failed to mark its downloaded file uninstalled, not reported as failed. The failed metadata write is a line in the Output.
5. Check for updates to say in one line how many mods have an update, and how many it could not ask about.

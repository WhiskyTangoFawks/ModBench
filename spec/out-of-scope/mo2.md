# MO2: divergences and omissions

Where MO2 has an answer, Mod Management adopts it ([ADR-0017](../adr/0017-mo2-is-the-reference-for-mod-management.md)). This file lists every place it does not.

What MO2 does: [the surface audit](../../docs/research/mo2-surface-audit.md).

## Omissions by reason

| Reason | Why | Gestures | Examples |
|---|---|---|---|
| VS Code provides it | VS Code already supplies the file tab, Explorer, Open Folder, tasks, settings and the columnless tree ([ADR-0017](../adr/0017-mo2-is-the-reference-for-mod-management.md)). A mod's `meta.ini` stays editable as text. | 28 | Visit the game's Nexus page; Open folders: game, MyGames, INIs, instance, mods, profile, downloads; Switch an instance |
| Manual file management | The operation is a compound file operation. VS Code's file tab and Explorer do it, and Modbench does not abstract the file system away. | 11 | Rename a profile; Remove a profile; Transfer saves |
| An ADR decides it | The read model follows the files, so a list needs no refresh gesture ([ADR-0029](../adr/0029-modbench-reads-and-writes-as-a-language-client-and-server-do.md)). Modbench never assumes it owns a file, so it never deletes one silently ([ADR-0003](../adr/0003-modbench-never-assumes-exclusive-ownership-of-a-file-used-by-another-program.md)). Modbench never sorts the plugin order ([ADR-0026](../adr/0026-modbench-checks-the-plugin-order-against-loots-metadata-and-never-sorts-it.md)). | 3 | Delete orphaned .meta files on refresh, without asking; Refresh the list |
| Platform | MO2 runs programs through a virtual file system. Modbench has no virtual file system. | 1 | Conflicts tab: preview, execute with the virtual file system |
| Scripts, tasks or the agent | The gesture runs an external tool or exports data. A task or the agent does the same job. | 1 | Export to CSV |
| Metadata chrome | The feature annotates or organizes a mod list inside MO2's UI. Separators already organize the list, and nothing in Modbench consumes the rest. | 15 | Endorse, un-endorse or decline to endorse; Start or stop tracking on Nexus; Change categories |
| Backups belong to git | Git tracks the history of a mod, the mod list and the plugin list. A backup is a git action. | 5 | Back up or restore the mod list; Back up or restore the plugin lists; Create a backup of a mod |
| Dead in MO2 | MO2 has it by accident, or it has no working effect there. | 1 | Enable or disable a separator with Space (effect inferred) |
| Maintainer ruling | The maintainer decided the gesture is unnecessary. The gesture name says why. | 12 | Lock or unlock a plugin's load-order slot (sorting rules will be relative) |

## Divergences

Gestures Modbench does differently.

| # | Where | Modbench | MO2 | Why |
|---|---|---|---|---|
| 1 | The top bar | The Toolbox, the container's first view: a small readout of the instance, with the workspace actions in its title bar ([toolbox.md](../surfaces/toolbox.md)) | MO2's top bar | Limitation: VS Code has no container-title contribution point. |
| 2 | Downloads | Starts collapsed. | A tab, always visible | Ruling: Downloads is occasional, unlike Mods and Plugins. |
| 3 | Archives | No Archives view. | An Archives tab | Ruling. |
| 5 | Downloads rows | Excluded rows, when shown, are dimmed | Hidden rows look like the rest | Ruling: show excluded mixes them into the list, and the dim is the only way to tell them apart. |
| 6 | Downloads order | Newest file first | By status, newest first within each | Ruling: the file just downloaded is the one wanted next. |
| 7 | Downloads selection | Several rows selected at once; delete, exclude, include and query info act on the whole selection | One row at a time, plus bulk items: hide or delete all, installed or uninstalled, and query info for every incomplete file | Ruling: selecting several is VS Code's native way to act on many. |
| 8 | Drag indicator | VS Code's tree indicator: onto a row, or between rows | An insertion line | Limitation: a tree view cannot style it. |
| 9 | Conflicts | One table: a row for each file the mod shares, a column for each mod with a copy, coloured as the record panel colours a record order conflict ([mods-conflicts.md](../surfaces/mods-conflicts.md)) | The Information dialog's Conflicts tab: lists of winning, losing and non-conflicting files, and an Advanced list of each file's other mods | Ruling: every copy of a file in one view, read the same way as a record. |
| 10 | Data tab | The Mods tree: each mod opens into its files, and the name filter finds a file at every level ([mods.md](../surfaces/mods.md)) | The Data tab (not audited): the game's Data folder as one merged tree, each path once | Ruling: one tree shows each mod's files; a second tree of the same files is not offered. |
| 11 | Restore hidden files | Select the excluded files in the Mods tree, then include | Restore hidden files, on the mod | Ruling: select all, then include, as for every all variant (commands.md, Principles). |
| 12 | Conflicts and Flags columns | A badge at the mod row's right edge and a colour on its name, each switched in settings, most off by default. A mod that wins and loses carries two badges. Contains excluded files stands for Contains hidden files, and Update available for the Version column in bold ([mods.md](../surfaces/mods.md), Indicators) | Icons in the Conflicts and Flags columns, all shown, with Mixed as one icon of its own; a newer version on Nexus as the Version column in bold | Limitation: a tree view has no columns. Ruling: winning is the ordinary case. In Modbench, hide acts on the view alone (commands.md), so a renamed file is excluded. |
| 13 | Information dialog | No dialog. A mod's files are in the Mods tree, its conflicts in the conflict table, and its Nexus page opens from view on Nexus. A text, INI or image file opens in a VS Code tab. Exclude file keeps a plugin from the game. | One dialog with tabs: Text Files, INI Files, Images, Optional Plugins, Conflicts, Categories, Nexus Info, Notes, Filetree | Ruling: each tab's job has a home of its own. Categories and Notes are Metadata chrome. |
| 14 | FOMOD installer | A page in an editor tab ([mods-fomod.md](../surfaces/mods-fomod.md)). The mod's name comes from install's own prompt. | A modal dialog, with the mod's name in it | Limitation: VS Code has no dialog that shows an option's image beside its groups. |
| 15 | Scripted FOMOD | Refuses, with Manual, on Windows and Linux | A C# script installer runs on Windows, through a second installer plugin | Ruling: Windows and Linux alike. |
| 16 | FOMOD Manual | Installs a plain copy; I arrange the files in the Explorer | Opens the manual installer, a dialog for arranging the files | Manual file management: VS Code's Explorer does it. |
| 17 | Plugin sync | Keeps the line of a plugin a mod's manifest names until I restore the mod | Drops each line whose plugin is not on disk | ADR-0022: a mod is what its manifest says. |
| 18 | Highlight of related rows | VS Code's find highlight on the label, from the view I last selected in. A selected separator stands for its mods, open or collapsed ([plugins.md](../surfaces/plugins.md), The highlight) | A row colour, masters in a colour of their own, and the markers of both lists at once. A selected separator stands for its mods only while collapsed | Limitation: a tree view cannot colour a row's background. Ruling: one highlight answers one selection, and a separator stands for its mods whether open or collapsed. |
| 19 | FOMOD conditions on a program's version | A game program that is missing, or a game program or script extender loader whose version cannot be read, refuses the install and says why. A loader the game folder lacks reads as 0.0.0.0, as in MO2 ([mods-fomod.md](../surfaces/mods-fomod.md), Groups and options, story 3) | Reads each of these as version 0.0.0.0, so a condition on it fails with nothing said | Principle: Never silently wrong. |
| 20 | Fallout 4 VR's script extender | Its loader is `f4sevr_loader.exe` | Looks for `f4se_loader.exe` | Principle: Never silently wrong. |
| 22 | A plugin order that breaks the game's sorting rules | Stays as I set it. Each broken sorting rule shows on its plugin. A drop is refused, never clamped, where it would newly break a rule at Error ([plugins.md](../surfaces/plugins.md), Sorting rules; Drag and drop, story 3) | Moves the plugins with the master flag above those without it, and each plugin below its masters, on every refresh, and says nothing. Clamps a drag to the same rules | Principle: Never silently wrong; Respect the user; commands.md, Principles, Refuse, do not repair. |
| 23 | Delete a downloaded file | Asks nothing: the trash gives the file back | Confirms each delete | Principle: Minimal by default (commands.md, Confirm what destroys). |
| 24 | Hide and Hidden files | Exclude or include, and show excluded | Hide / Un-Hide, and the Hidden files check box | Ruling: in Modbench, hide acts on the view alone (commands.md, Exclude and hide). |
| 25 | Where a new mod lands | At the winning end of the mod order ([mods.md](../surfaces/mods.md), What install does, story 2) | At the priority of the row the gesture started from, or inside the separator it started from; Create empty mod and Install mod inside are on the separator menu | Ruling: deferred. |
| 26 | Archive parsing | Always on, with no setting | An experimental setting, off by default | Principle: Usable first. |
| 27 | Plugins the game loads with no line | Read from the files the game gets when it runs, a Creation Club list a mod deploys included ([plugins.md](../surfaces/plugins.md), The tree, stories 1 and 2) | Reads the game folder alone, so a list a mod deploys leaves its plugins as ordinary rows | Principle: Never silently wrong. |
| 28 | Redundant, for a mod with an archive | Counts the archive as the files it holds ([mods.md](../surfaces/mods.md), Indicators) | Counts the archive file itself as a file the mod provides | Ruling: Redundant answers whether disabling the mod loses anything in game. |
| 29 | A separator's line with no folder | Mod sync makes the folder ([commands.md](../surfaces/commands.md), mod sync) | Refresh drops the line | Limitation: git holds no empty folder, so a clone of the instance repository holds no separator folder. |
| 30 | Reinstall | On a built mod alone: opens its FOMOD installer on its recorded choices, with no Manual, then builds ([mods.md](../surfaces/mods.md), A built mod, story 5) | Reruns the installer from the installation file, with Manual, on any mod installed from one | Principle: Minimal by default. Install over the mod as an upgrade already does it for an installed mod. A plain copy records no choices for the build to keep. |
| 31 | FOMOD conditions in a build | Read the whole plugin order, so a plugin whose mod the restore has not reached yet reads as its line holds it ([source.md](../surfaces/source.md), Build, story 23) | Has no build. Its installer reads a plugin with no file as missing | Principle: Minimal by default. One restore lands the whole modlist. |
| 32 | The log in and log out labels | "Log In to Nexus" and "Log Out of Nexus" | "Enter API Key Manually" and "Disconnect from Nexus", in the settings' Nexus tab | Ruling: MO2's words lean on the Nexus tab around them. In the palette, "Enter API Key Manually" does not say that it logs in to Nexus. |

## Omissions by object

Gestures Modbench does not offer. A gesture ruled out is not in [commands.md](../surfaces/commands.md). Look up the object; the Reason column names the row in the table above.

### Instance

| Gesture | MO2 | Reason |
|---|---|---|
| Visit the game's Nexus page | Toolbar: Visit Nexus (Ctrl+N) | VS Code provides it |
| Open folders: game, MyGames, INIs, instance, mods, profile, downloads | Pane: Open Folders menu | VS Code provides it |
| Switch an instance | Toolbar: Manage Instances | VS Code provides it |
| Connect to Nexus in the browser (a personal API key is the one log in) | Settings: Nexus tab | Maintainer ruling |
| Tools menu | Toolbar: Tools | VS Code provides it |
| Endorse MO2, notifications, update, help | Toolbar | VS Code provides it |
| Create a desktop or start-menu shortcut for an executable | Run box: Shortcut | VS Code provides it |
| Run an executable, and the list of executables | Run box: Run; Toolbar: Executables (Ctrl+E) | VS Code provides it |

### Profile

| Gesture | MO2 | Reason |
|---|---|---|
| Rename a profile | Profiles dialog | Manual file management |
| Remove a profile | Profiles dialog | Manual file management |
| Transfer saves | Profiles dialog | Manual file management |
| Profile-specific saves, game INIs and archive invalidation | Profiles dialog check boxes | Manual file management |
| Manage saves | Saves tab (not audited) | Manual file management |
| Open the Profiles dialog | Toolbar: Profiles (Ctrl+P), combo item Manage | VS Code provides it |
| Back up or restore the mod list | Pane: Create Backup, Restore Backup | Backups belong to git |
| Back up or restore the plugin lists | Plugin list: Backup, Restore | Backups belong to git |

### Mod

| Gesture | MO2 | Reason |
|---|---|---|
| Configure INI tweaks after install | Install: Configure Mod | VS Code provides it |
| Merge an install into an existing mod | Install: Merge | Manual file management |
| Endorse, un-endorse or decline to endorse | Mod list | Metadata chrome |
| Start or stop tracking on Nexus | Mod list | Metadata chrome |
| Sync overwrite to mods | Overwrite row: Sync to Mods... | Manual file management |
| Create a mod from the overwrite content | Overwrite row: Create Mod... | Manual file management |
| Move overwrite content into a mod | Overwrite row: Move content to Mod... | Manual file management |
| Clear overwrite | Overwrite row: Clear Overwrite..., Delete | Manual file management |
| Edit the priority cell | Mod list: F2 | VS Code provides it |
| Move one step with Ctrl+Up or Ctrl+Down (keys follow VS Code, not the template) | Mod list: Ctrl + Up, Ctrl + Down | Maintainer ruling |
| Drop an archive, a folder or another mod's files onto the mod list (nothing drops into Mods from outside) | Mod list: drag and drop | Maintainer ruling |
| Restrict reordering to the priority sort | Mod list: drop refused otherwise | VS Code provides it |
| Rename, delete or add a folder in the overwrite files | Overwrite dialog | Manual file management |
| Edit the version, Nexus id or notes cell | Mod list: inline edit | VS Code provides it |
| Sort by column | Mod list: header | VS Code provides it |
| Group by category or Nexus id | Mod list: group combo | VS Code provides it |
| Show or hide columns | Mod list: header menu | VS Code provides it |
| Filter separators | Mod list: filter widgets | VS Code provides it |
| Filter by category | Mod list: filter widgets | VS Code provides it |
| Clear all filters | Mod list: filter widgets | VS Code provides it |
| Open in Explorer by key or double click | Mod list: Ctrl + Enter, Ctrl + double click | VS Code provides it |
| Conflicts tab: preview, execute with the virtual file system | Information dialog | Platform |
| Export to CSV | Mod list: Export to csv... | Scripts, tasks or the agent |
| Change categories | Mod list: Change Categories | Metadata chrome |
| Set primary category | Mod list: Primary Category | Metadata chrome |
| Remap category from Nexus | Mod list: Remap Category | Metadata chrome |
| Auto-assign categories | Mod list: All Mods menu | Metadata chrome |
| Select or reset mod color | Mod list: Select Color..., Reset Color | Metadata chrome |
| Change versioning scheme | Mod list | Metadata chrome |
| Ignore or un-ignore an update (the badge shows every newer version) | Mod list: Ignore update | Maintainer ruling |
| Filter to the mods with an update (the badge marks each one) | Mod list: filter | Maintainer ruling |
| Ignore missing data | Mod list | Metadata chrome |
| Mark as converted or working | Mod list | Metadata chrome |
| Visit the uploader's profile | Mod list | Metadata chrome |
| Visit a custom URL | Mod list: Visit on host | Metadata chrome |
| Create a backup of a mod | Mod list: Create Backup | Backups belong to git |
| Restore a backup over the mod | Backup row: Restore Backup | Backups belong to git |
| Remove a backup | Backup row: Remove Backup... | Backups belong to git |

### Separator

| Gesture | MO2 | Reason |
|---|---|---|
| Select all mods inside a separator | Mod list: Alt + click (a shift + click in the tree) | VS Code provides it |
| Collapse all, collapse others, expand all | Mod list: row menu | VS Code provides it |
| Expand or collapse one separator | Mod list: Shift + Enter, double click | VS Code provides it |
| Enable or disable a separator with Space (effect inferred) | Mod list: Space | Dead in MO2 |
| Select or reset separator color | Mod list: Select Color..., Reset Color | Metadata chrome |
| Change a separator's categories | Mod list: Change Categories | Metadata chrome |

### Plugin

| Gesture | MO2 | Reason |
|---|---|---|
| Lock or unlock a plugin's load-order slot (sorting rules will be relative) | Plugin list: Lock load order | Maintainer ruling |
| Sort the plugin order with LOOT | Plugin list: Sort | An ADR decides it |
| Edit the priority cell | Plugin list: F2 | VS Code provides it |
| Restrict reordering to the priority or mod-index sort | Plugin list | VS Code provides it |
| Show a plugin's flags and mod index (a plugin the game moves shows a broken sorting rule) | Plugin list: Flags and Mod Index columns; bold, italic and underlined names | Maintainer ruling |

### Downloaded file

| Gesture | MO2 | Reason |
|---|---|---|
| Delete orphaned .meta files on refresh, without asking | Downloads refresh | An ADR decides it |
| Drop an archive or a URL onto the tab | Downloads: drag and drop | VS Code provides it |
| Reveal in Explorer | Downloads: Reveal in Explorer | VS Code provides it |
| Open the meta file, creating it when missing | Downloads: Open Meta File | VS Code provides it |
| Choose columns | Downloads: header menu | VS Code provides it |
| Refresh the list | Downloads: Refresh, watcher | An ADR decides it |
| Visit the uploader's profile | Downloads | Metadata chrome |
| Install by double click or Enter (the row menu is the one entry) | Downloads: double click, Enter | Maintainer ruling |
| Drag a downloaded file onto the mod list to install (the row menu is the one entry) | Downloads: drag out | Maintainer ruling |
| Download from an `nxm://` link (a Premium account downloads through the API) | Downloads, the `nxm://` handler | Maintainer ruling |
| Pause, resume or cancel a download (restore's Cancel stops it) | Downloads | Maintainer ruling |
| Install from a downloaded file that wraps another (I unpack it myself) | Install: the bundle installer plugin | Maintainer ruling |

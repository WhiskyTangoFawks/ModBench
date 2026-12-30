# Toolbox

The Toolbox shows the instance itself: which game it is for and which profile is active. It also shows whether I am logged in to Nexus. It holds the gestures that act on the whole instance. Its template is MO2's top bar and profile combo ([ADR-0017](../adr/0017-mo2-is-the-reference-for-mod-management.md)); where it departs, [mo2.md](../out-of-scope/mo2.md) says why (divergence 1). Its gestures are in [commands.md](commands.md) under Instance, Profile, Modlist and Mod. What every view shares is in [common.md](common.md).

Each story cites what decides it. A story that cites nothing is owned here.

## The view

A native tree view (commands.md, Where surfaces live). It is a readout, not a list: each row is one fact, and a row's click is that fact's gesture. It has no name filter, no sort direction and no Collapse All, and selecting several rows means nothing. A row's click never writes with no prompt, so a stray click changes nothing.

As a user, I want every row to read the instance value, a setting or the Nexus log in, and never to work out a fact for itself, so the Toolbox never disagrees with the views below it.

## Rows

| Row | Description | Icon | Tooltip | Click |
|---|---|---|---|---|
| Game | the game the instance is for, as the mod manager's configuration names it | `$(game)` | the game folder, the game's version, and the script extender's version, or that the game folder holds none, and how many of its files are links, as a deploy into it leaves, which Modbench does not read as the game's own | none |
| Profile | the active profile's name | `$(account)` | "Switch profile" | `switch` |
| Modlist | "no repository", or "repository" ([instance-repository.md](instance-repository.md)) | `$(source-control)` | none | none |
| Deployment | the deployment folder's name, or "no deployment folder" ([deployment-hardlink.md](deployment-hardlink.md)) | `$(rocket)` | the deployment folder, and where deploy writes `plugins.txt` | a folder dialog, whose folder becomes the deployment folder's setting |
| Nexus | "logged in", or "logged out" | `$(cloud)` | while logged out, that the Nexus gestures need a log in | `log in`, while logged out |

As a user, I want the game folder to be the one my setting names, else the one the mod manager's configuration names, else the one Modbench finds on this machine.

## States

The states every view shares are in [common.md](common.md#states). As a user, I want:

1. With no game folder, the Game row to show `$(warning)` and "game folder not found", with a tooltip naming each place Modbench looked and the setting that fixes it.

## Menus and keys

| Where | Items, in order |
|---|---|
| Title bar | 1: refresh. Overflow: open settings. |
| Profile menu | switch |
| Modlist menu | as [instance-repository.md](instance-repository.md), Menus and keys, places it |
| Deployment menu | inline: deploy. Menu: deploy · purge. |
| Nexus menu | log in, or log out while logged in |
| Keys | Enter: the row's gesture, as a click does. |

## Pickers, prompts and confirmations

### Switch profile

As a user, I want a pick of the instance's profiles, the active one marked. Choosing one switches to it. Cites: catalog `switch`; Esc changes nothing

### Log in

As a user, I want:

1. A password prompt for my Nexus API key. Cites: MO2's Enter API Key Manually; Esc changes nothing
2. A key Nexus refuses to be refused in the prompt, so a key I keep is one that works. Cites: Refuse, do not repair
3. The key kept in VS Code's secret storage, for every instance, and never in a setting or the instance, so no commit holds it. Cites: Existing tools

## Reporting

By [common.md](common.md#reporting). As a user, I want:

1. A refresh refused because another window holds the record index to say so, naming the instance, and that closing that window lets refresh run. Cites: catalog `refresh`; Never silently wrong; ADR-0003

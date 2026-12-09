# Index every plugin, filter to the active ones

The record index holds every plugin in the instance, active or not, and every mod source's plugin source, whether or not a build has made its plugin. The Plugins view and the record views show the active plugins. A plugin's source is files in the workspace (ADR-0001), so a file the user opens and VS Code's features over the workspace, such as Go to Symbol, reach it whatever its plugin's state. A load order change then changes a filter and reads no file, so the editor follows it as it happens ([ADR-0002](0002-mod-management-and-editing-are-one-tool.md)).

## Consequences

- A filename no longer names a plugin. Two mods can ship the same filename, and the record index holds both. A plugin is `(origin, filename)`: the file and the folder that provides it.
- A mod source's plugin source stands for the plugin its build makes. A build's cache folder is never read, since its files join the instance only when the build lands (source.md, Build, story 10).

## Alternatives rejected

- Keep the record index in step with the active plugins. Each load order change becomes a file read or a dropped row. A plugin that is not active then needs a second reading path.
- Bare filename as identity. It holds only while one file answers to each name.
- Absolute path as identity. It changes when the instance moves. It leaks the user's filesystem into every wire message.

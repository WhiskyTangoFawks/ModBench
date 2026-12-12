# Publish a mod to Nexus

Nexus's [upload action](https://github.com/Nexus-Mods/upload-action) uploads a zip as a new version of a file on your mod page. Its README covers the API key, the file and the version. Three things it cannot know about a built mod:

- Build the mod in Modbench, not on the runner. A build needs your instance's load order and masters, which a runner does not hold. Build and test the mod, zip it, and hand the zip to the action, for example as a GitHub release asset that the workflow downloads.
- Zip only the files the mod's manifest lists. The mod folder also holds the manifest, `<mod>.manifest.json`, and the mod manager's files, such as MO2's `meta.ini`.
- A mod with a FOMOD releases every option, but the built mod holds only your choices. Zip from a command step before the fomod step, whose tree holds every option, to a file outside the mod folder.

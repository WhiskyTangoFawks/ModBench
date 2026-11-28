# Each process serves what it owns, and mEdit never asks the extension

mEdit serves the record layer and what any archive holds, and the extension serves the file layer, each to every client that asks ([ADR-0013](0013-mod-management-hands-editing-the-load-order.md); [ADR-0016](0016-mod-management-lives-in-the-extension.md)). mEdit never asks the extension. So each answer comes from the process that owns it, and mEdit runs and is tested without the extension ([principles](../principles.md), Orthogonality).

## Alternatives rejected

- mEdit asks the extension for the file layer. mEdit then passes on answers it does not own, and neither process runs without the other.
- The extension hands mEdit the winning copy of every file. It is the second record of the file layer that ADR-0013 rejects, the size of the modlist, and every change to the file layer sends it again.
- The extension is a script's one door, and mEdit sits behind it. Every row a script selects then crosses the extension, and the extension restates mEdit's API for scripts.

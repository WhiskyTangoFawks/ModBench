# Modbench never assumes exclusive ownership of a file used by another program

Any program or the user can change any file Modbench shares with them, at any moment ([principles](../principles.md), Never break the instance for its owner). So every state Modbench derives from such a file validates by the file's content, or by a fact every ordinary write changes, never by trust in its own last write.

## Consequences

- A write that keeps the file's size and puts its old date modified back goes unseen. A fact that linking the file changes would cost every deploy and purge a read of each file it links ([principles](../principles.md), Usable first).
- A rollback never reverts a third party's write. It restores only what the action still owns ([ADR-0007](0007-plugin-edits-are-git-working-tree-changes.md)).

## Alternatives rejected

- Assume ownership: lock the files, or trust the last write. The principle rules it out.
- Detect from the watcher's event list. Events are lossy and Modbench's own writes are in them. The bytes on disk are the only oracle that cannot drift.

/** Answers each of `paths` that VS Code holds unsaved, a link as the file it names. The composition root implements it
 *  over VS Code's open documents, and the Instance adapter asks it before it writes a file (ADR-0029). */
export type HeldUnsaved = (paths: readonly string[]) => Promise<readonly string[]>;

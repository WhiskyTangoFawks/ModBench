import { TreeItem, TreeItemCollapsibleState, ThemeIcon, EventEmitter } from '../../test/support/vscodeMock';

/** The `vscode` module the Toolbox's tree runs against; mock it with
 *  `vi.mock('vscode', async () => (await import('./toolboxVscode')).toolboxVscode())`. */
export const toolboxVscode = () => ({ TreeItem, TreeItemCollapsibleState, ThemeIcon, EventEmitter });

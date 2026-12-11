import * as vscode from 'vscode';
import { failedToLoad } from './readStateShown';

/** The error row (common.md, States, story 2). */
export class ErrorNode extends vscode.TreeItem {
  readonly kind = 'error' as const;
  constructor(message: string) {
    super(failedToLoad(message), vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'error';
    this.tooltip = message;
    this.iconPath = new vscode.ThemeIcon('error');
  }
}

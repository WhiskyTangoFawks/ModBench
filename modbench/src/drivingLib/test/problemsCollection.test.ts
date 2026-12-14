import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../test/support/vscodeHost'));

import * as vscode from 'vscode';
import { host } from '../../test/support/vscodeHost';
import { createProblemsCollection } from '../problemsCollection';
import { handingOneChange } from '../writingGesture';

const idle = { refresh: () => Promise.resolve() };
const problem = (message: string) => new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), message, vscode.DiagnosticSeverity.Warning);
const panel = () => host.problems('modbench-test').map(([path, each]) => [path, each.map(({ message }) => message)]);

describe('a Problems panel collection (common.md, A gesture that writes, story 5)', () => {
  it('stays as it was while a gesture that writes runs, and shows the last write of each file once it ends, before the gesture returns', async () => {
    const problems = createProblemsCollection('modbench-test');
    problems.set(vscode.Uri.file('/a'), [problem('a before')]);
    problems.set(vscode.Uri.file('/b'), [problem('b before')]);

    const during = await handingOneChange(idle, () => {
      problems.set(vscode.Uri.file('/a'), [problem('a halfway')]);
      problems.set(vscode.Uri.file('/a'), [problem('a after')]);
      problems.delete(vscode.Uri.file('/b'));
      problems.set(vscode.Uri.file('/c'), [problem('c after')]);
      return Promise.resolve(panel());
    });

    expect([during, panel()]).toEqual([
      [['/a', ['a before']], ['/b', ['b before']]],
      [['/a', ['a after']], ['/c', ['c after']]],
    ]);
  });

  it('empties only once the gesture ends when cleared while it runs, keeping what was set after the clear', async () => {
    const problems = createProblemsCollection('modbench-test');
    problems.set(vscode.Uri.file('/a'), [problem('a before')]);

    const during = await handingOneChange(idle, () => {
      problems.set(vscode.Uri.file('/b'), [problem('b halfway')]);
      problems.clear();
      problems.set(vscode.Uri.file('/c'), [problem('c after')]);
      return Promise.resolve(panel());
    });

    expect([during, panel()]).toEqual([[['/a', ['a before']]], [['/c', ['c after']]]]);
  });
});

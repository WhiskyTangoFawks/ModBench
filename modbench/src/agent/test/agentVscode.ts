type Held = [{ scheme: string; fsPath: string }, { severity: number; range: { start: { line: number } }; message: string; source?: string; code?: unknown }[]][];
export const diagnosticsHeld = { held: [] as Held, reads: 0 };
export const pathsHeld = { existing: new Set<string>() };
export const fired: { calls: unknown[][]; signals: (AbortSignal | undefined)[]; outcome: unknown; failure: Error | undefined } = { calls: [], signals: [], outcome: undefined, failure: undefined };
/** The `vscode` module the agent server runs against; mock it with
 *  `vi.mock('vscode', async () => (await import('./agentVscode')).agentVscode())`. */
export const agentVscode = () => ({
  languages: { getDiagnostics: () => { diagnosticsHeld.reads += 1; return diagnosticsHeld.held; } },
  Uri: { file: (fsPath: string) => ({ fsPath }) },
  workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { stat: ({ fsPath }: { fsPath: string }) => (pathsHeld.existing.has(fsPath) ? Promise.resolve({}) : Promise.reject(new Error('ENOENT'))) } },
  commands: {
    executeCommand: (command: unknown, call?: unknown, ...rest: unknown[]) => {
      const signed = typeof call === 'object' && call !== null && 'signal' in call;
      fired.signals.push(signed && call.signal instanceof AbortSignal ? call.signal : undefined);
      fired.calls.push([command, signed ? { ...call, signal: undefined } : call, ...rest]);
      return fired.failure ? Promise.reject(fired.failure) : Promise.resolve(fired.outcome);
    },
  },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3, 0: 'Error', 1: 'Warning', 2: 'Information', 3: 'Hint' },
});

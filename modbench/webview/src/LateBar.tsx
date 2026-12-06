/** The progress bar a view draws while it may be late (common.md, States, story 11). */
export function LateBar({ late }: Readonly<{ late: boolean }>) {
  if (!late) return null;
  return <div role="progressbar" aria-label="The instance may be late" style={{ height: 2, background: 'var(--vscode-progressBar-background, #0e70c0)' }} />;
}

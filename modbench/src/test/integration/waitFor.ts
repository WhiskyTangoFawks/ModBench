export async function waitFor<T>(label: string | (() => string), read: () => Promise<T | false | undefined> | T | false | undefined, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${typeof label === 'string' ? label : label()}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

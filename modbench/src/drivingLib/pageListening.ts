/** A page hears a post only once its script listens, so `whenListening` waits for `listens`, which the page's first message
 *  calls. */
export function pageListening(): { listens: () => void; whenListening: (send: () => void) => void } {
  let listens = (): void => undefined;
  const listening = new Promise<void>((resolve) => { listens = resolve; });
  return { listens: () => { listens(); }, whenListening: (send) => { void listening.then(send); } };
}

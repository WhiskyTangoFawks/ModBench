import { describe, it, expect } from 'vitest';
import { parsePlugins, pluginsTextOf } from '../pluginsText';

describe('pluginsTextOf', () => {
  it('writes each entry on a CRLF-ended line, enabled ones marked, and parsePlugins reads it back', () => {
    const entries = [{ name: 'Foo.esp', enabled: true }, { name: 'Bar.esp', enabled: false }];

    const text = pluginsTextOf(entries);

    expect([text, parsePlugins(text)]).toEqual(['*Foo.esp\r\nBar.esp\r\n', entries]);
  });
});

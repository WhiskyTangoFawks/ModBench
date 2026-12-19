import { describe, it, expect } from 'vitest';
import { PLUGINS_FILE_NAME, pluginsBytesOf, pluginsTextFrom } from '../pluginsText';

const EVERY_BYTE = Uint8Array.from({ length: 256 }, (_, byte) => byte);

describe('plugins.txt in Windows-1252, the game\'s encoding', () => {
  it('reads each byte as its Windows-1252 character, a leading UTF-8 BOM as one', () => {
    const text = pluginsTextFrom(PLUGINS_FILE_NAME, Uint8Array.of(0xef, 0xbb, 0xbf, 0x43, 0x61, 0x66, 0xe9, 0x80, 0x9f, 0xef, 0xbb, 0xbf));

    expect(text).toBe('﻿Café€Ÿï»¿');
  });

  it('writes back every byte it read as that byte', () => {
    expect(pluginsBytesOf(pluginsTextFrom(PLUGINS_FILE_NAME, EVERY_BYTE))).toEqual(EVERY_BYTE);
  });

  it('refuses a name Windows-1252 cannot hold, naming the plugin', () => {
    expect(() => pluginsBytesOf('A.esp\r\n東京.esp\r\n')).toThrow('東京.esp');
  });

  it('refuses the bytes of a file of another name, so no plugin\'s bytes come through it', () => {
    expect(() => pluginsTextFrom('Fallout4.esm', Uint8Array.of(0x54, 0x45, 0x53, 0x34))).toThrow('Fallout4.esm is not a plugins.txt');
  });
});

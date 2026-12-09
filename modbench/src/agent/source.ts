import type { PluginAddress } from '../wire/pluginAddress';
// Where a standing line comes from. A reply carries the lines of the sources its tool reads, and no others.
export type Source = 'instance' | 'mEdit' | 'plugins' | 'sortingRules' | 'modList' | 'sourceLanguage' | 'unsavedSource' | 'recordIndex';

/** Keeps the plugins a call asks about: a source's lines about each plugin name only those it keeps. */
export type PluginsAsked = (plugin: PluginAddress) => boolean;

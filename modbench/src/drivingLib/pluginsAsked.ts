import type { PluginAddress } from '../wire/pluginAddress';

/** Keeps the plugins a caller asks about: lines about each plugin name only those it keeps. */
export type PluginsAsked = (plugin: PluginAddress) => boolean;

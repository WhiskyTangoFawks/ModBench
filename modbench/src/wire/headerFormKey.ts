import type { PluginAddress } from './pluginAddress';

// mEdit's key for a Plugin Header, which is no FormKey, so no record can hold it.
const HEADER_PREFIX = 'header:';

export const headerFormKeyOf = ({ name }: PluginAddress): string => `${HEADER_PREFIX}${name}`;

export function headerPluginNameOf(formKey: string): string | undefined {
  return formKey.startsWith(HEADER_PREFIX) ? formKey.slice(HEADER_PREFIX.length) : undefined;
}

/** The FormKey the user reads: a Plugin Header's is object ID 0 of its plugin. */
export function shownFormKey(formKey: string): string {
  const plugin = headerPluginNameOf(formKey);
  return plugin === undefined ? formKey : `000000:${plugin}`;
}

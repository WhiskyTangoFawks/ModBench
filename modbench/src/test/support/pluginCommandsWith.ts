import type { InstanceAdapter } from '../../instanceAdapter/instanceAdapter';
import { pluginCommands, type ActivePlugins, type PluginCommands } from '../../pluginCommands/plugins';

type PluginCommandsClient = Parameters<typeof pluginCommands>[0]['client'];
type PlaceMods = Parameters<typeof pluginCommands>[0]['placeMods'];

/** The instance has no plugin active: each name judges its only plugin. */
export const NO_ACTIVE: ActivePlugins = () => [];

/** Plugin commands bound to `adapter`, a client that answers only what a test fixes, and the flow placing mods as the test makes it. */
export function pluginCommandsWith(
  adapter: InstanceAdapter, client: Partial<PluginCommandsClient> = {}, placeMods?: PlaceMods, activePlugins = NO_ACTIVE,
): PluginCommands {
  const unanswered = () => Promise.reject(new Error('this test fixed no answer'));
  return pluginCommands({
    adapter,
    activePlugins,
    placeMods: placeMods ?? unanswered,
    client: {
      getPlugins: client.getPlugins?.bind(client) ?? unanswered,
      getRenameSourceChanges: client.getRenameSourceChanges?.bind(client) ?? unanswered,
      moveLastWritten: client.moveLastWritten?.bind(client) ?? unanswered,
      getPluginNameReferences: client.getPluginNameReferences?.bind(client) ?? unanswered,
      getPlacedPluginNameReferences: client.getPlacedPluginNameReferences?.bind(client) ?? unanswered,
      getPluginSourceNames: client.getPluginSourceNames?.bind(client) ?? unanswered,
      getCreatablePluginExtensions: client.getCreatablePluginExtensions?.bind(client) ?? unanswered,
      decompileAndRepair: client.decompileAndRepair?.bind(client) ?? unanswered,
    },
  });
}

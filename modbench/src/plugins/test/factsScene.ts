import { type PluginFacts, pluginMetadataFixture } from '../../test/support/fixtures';

export const heldA = (overrides: PluginFacts = {}) => pluginMetadataFixture({ name: 'A.esp', ...overrides });

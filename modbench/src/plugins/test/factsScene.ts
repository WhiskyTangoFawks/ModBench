import { type PluginAnswer, pluginMetadataFixture } from '../../test/support/fixtures';

export const heldA = (overrides: PluginAnswer = {}) => pluginMetadataFixture({ name: 'A.esp', ...overrides });

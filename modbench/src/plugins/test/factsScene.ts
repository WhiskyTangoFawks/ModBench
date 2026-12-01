import type { PluginMetadata } from '../../client';
import { pluginMetadataFixture } from '../../client/test/fixtures';

export const heldA = (overrides: Partial<PluginMetadata> = {}) => pluginMetadataFixture({ name: 'A.esp', ...overrides });

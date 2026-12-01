import type { PluginMetadata } from '../../client';
import { pluginMetadataFixture } from '../../test/support/fixtures';

export const heldA = (overrides: Partial<PluginMetadata> = {}) => pluginMetadataFixture({ name: 'A.esp', ...overrides });

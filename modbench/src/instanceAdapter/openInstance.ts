// The one place the build chooses its mod manager's and its publisher's implementations of the Instance adapter.

import { join } from 'node:path';
import type { InstanceAdapter } from './instanceAdapter';
import { defaultFolders, enabledModsIn, isMo2Instance, mo2InstanceAdapter, type Mo2InstanceOptions } from './mo2/mo2Instance';
import { scriptEnvironmentFile } from './scriptEnvironmentFile';
import { withPublisher } from './publisher';
import { wabbajackPublisher } from './wabbajack/wabbajackPublisher';

export { thisMachine } from './machine';
export { unsavedAskedOf } from './files';

export const isInstance = isMo2Instance;
export function adapterForInstance(options: Mo2InstanceOptions & { scriptEnvironmentFileSetting: () => string | undefined }): InstanceAdapter {
  // The publisher's compiler skips Overwrite's default folder, wherever the settings put Overwrite.
  const publisher = wabbajackPublisher(options.instanceRoot, {
    neverShipped: [defaultFolders(options.instanceRoot).overwrite], enabledMods: enabledModsIn(options.instanceRoot),
  });
  const envFile = scriptEnvironmentFile(options.instanceRoot, options.scriptEnvironmentFileSetting);
  let shown: string | undefined;
  const adapter = withPublisher(mo2InstanceAdapter(options, publisher.configurationFile), publisher, envFile.path, (message) => {
    if (message !== shown) options.fileProblems.set(join(options.instanceRoot, publisher.configurationFile.name), message === undefined ? [] : [{ line: 1, message }]);
    shown = message;
  });
  return { ...adapter, scriptEnvironmentFile: envFile };
}

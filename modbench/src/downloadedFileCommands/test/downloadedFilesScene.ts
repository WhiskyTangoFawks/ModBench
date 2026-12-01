import { downloadedFileCommands } from '../downloads';
import { downloadedFilesOf, fakeInstanceAdapter, readingFixture, type InstanceAnswers } from '../../test/support/fakeInstanceAdapter';

export const commandsOver = (answers: InstanceAnswers = {}) => {
  const fake = fakeInstanceAdapter(readingFixture({ downloadedFiles: downloadedFilesOf('a.7z', 'b.7z', 'foo.7z', 'locked.7z', 'other.7z') }), answers);
  return { fake, commands: downloadedFileCommands(fake.adapter) };
};

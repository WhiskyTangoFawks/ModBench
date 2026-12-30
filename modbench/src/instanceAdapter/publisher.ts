// The Instance adapter as a mod manager's implementation and a publisher's make it together
// (ADR-0024): the mod manager answers everything but the publisher's configuration.

import { UnsavedRefusal, whyLeftBehind } from './files';
import type { ChangeListener, InstanceAdapter, InstanceReading, PublisherConfiguration, PublisherTag, Reread, Subscription } from './instanceAdapter';
import { errorMessage } from '../ports/errorMessage';
import type { Log } from '../ports/log';
import { asLanded, readAs } from '../ports/lastBuilt';
import type { PathSpelling, TokenProgram } from './pathTokens';
import type { EntryNames, EntryReading, HeldTexts } from '../symbolNames/symbolNames';

export type ManagerReading = Omit<InstanceReading, 'publisherConfiguration'>;

export type ManagerAdapter = Omit<InstanceAdapter, 'reading' | 'publisherTags' | 'changePublisherTag' | 'followModFolders' | 'publisherConfigurationRefusal' | 'scriptEnvironmentFile'> & {
  reading(reread?: Reread, landed?: ManagerReading): Promise<ManagerReading>;
  filesKept(): Promise<KeptFiles>;
};

/** A configuration file, from the instance root, and how it spells a path. */
export interface ConfigurationFile {
  readonly name: string;
  readonly spelling: PathSpelling;
  /** What the file holds of this machine alone, blanked when git holds the file, and put back from the text this machine holds. */
  readonly blanked?: (thisMachine: string) => TokenProgram;
}

export interface KeptFiles {
  readonly present: readonly string[];
  /** Whether an entry for this path is dropped once its file is gone: only a manifest Modbench keeps is. */
  readonly dropsWhenGone: (path: string) => boolean;
}

interface NamedSpan {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

export interface Publisher {
  readonly tags: readonly PublisherTag[];
  readonly configurationFile: ConfigurationFile;
  configuration(): Promise<PublisherConfiguration>;
  /** Why the configuration cannot be read, without checking the paths it names. */
  refusal(): Promise<string | undefined>;
  /** Each place the configuration's entries name the folder, at its segment of every entry at or under it, and why the
   *  configuration could not be read. */
  namesFolder(folder: string, held: HeldTexts): Promise<EntryReading>;
  /** The segment of an entry at `offset` of the configuration's `text`, when `folderOf` says the folder it names is at
   *  that path; undefined where `file` is no configuration or no such segment is there. */
  folderAt(file: string, text: string, offset: number, folderOf: (name: string) => Promise<string | undefined>): Promise<NamedSpan | undefined>;
  /** Where the configuration names a profile. */
  readonly profileNames: EntryNames;
  /** Renames each place the configuration names profile `from` to `to`; does nothing when the instance holds none. */
  followProfile(from: string, to: string): Promise<void>;
  changeTag: InstanceAdapter['changePublisherTag'];
  followFolders: InstanceAdapter['followModFolders'];
  /** Lists each kept file in the ignore list, leaving every other entry as written. Rejects, writing nothing, for a
   *  configuration it cannot read; does nothing, and asks for no kept file, when the instance holds none. */
  keepOut(kept: () => Promise<KeptFiles>): Promise<void>;
  /** As `keepOut`, for the loader's own reading, which reads the file next and so is not told of the write. */
  keepOutWithinReading(kept: () => Promise<KeptFiles>): Promise<void>;
  /** Hears each change to the publisher's configuration. */
  subscribe(listener: ChangeListener): Subscription;
}

const withEnvironmentFile = ({ present, dropsWhenGone }: KeptFiles, environmentFile: string): KeptFiles => ({ present: [...present, environmentFile], dropsWhenGone });

export function withPublisher(manager: ManagerAdapter, publisher: Publisher, scriptEnvironmentFilePath: () => string, log: Pick<Log, 'warn'>): Omit<InstanceAdapter, 'scriptEnvironmentFile'> {
  const keptFiles = async (): Promise<KeptFiles> => withEnvironmentFile(await manager.filesKept(), scriptEnvironmentFilePath());
  const afterKeepingOut = async <T>(write: Promise<T>): Promise<T> => {
    const written = await write;
    await publisher.keepOut(keptFiles);
    return written;
  };
  // Told once, and again only when the reason changes (common.md, Reporting).
  let toldRefusal: string | undefined;
  return {
    ...manager,
    entryReferences: {
      listed: (held) => manager.entryReferences.listed(held),
      read: async (entry, held) => {
        const folder = entry.kind === 'mod' ? await manager.modFolderPath(entry.name) : undefined;
        const readings = await Promise.all([
          manager.entryReferences.read(entry, held), folder === undefined ? { references: [], leftOut: [] } : publisher.namesFolder(folder, held), publisher.profileNames.read(entry, held),
        ]);
        return { references: readings.flatMap(({ references }) => references), leftOut: readings.flatMap(({ leftOut }) => leftOut) };
      },
      nameAt: async (file, text, offset) => {
        const named = await manager.entryReferences.nameAt(file, text, offset);
        if (named !== undefined) return named;
        const folder = await publisher.folderAt(file, text, offset, (name) => manager.modFolderPath(name));
        return folder ? { entry: { kind: 'mod', name: folder.name }, start: folder.start, end: folder.end } : publisher.profileNames.nameAt(file, text, offset);
      },
    },
    renameProfile: async (from, to) => {
      const cannotFollow = await manager.renameProfile(from, to);
      try {
        await publisher.followProfile(from, to);
        return cannotFollow;
      } catch (err) {
        return [...cannotFollow, `${publisher.configurationFile.name}: ${whyLeftBehind(err)}`];
      }
    },
    publisherTags: publisher.tags,
    changePublisherTag: (...change) => afterKeepingOut(publisher.changeTag(...change)),
    followModFolders: (moves) => afterKeepingOut(publisher.followFolders(moves)),
    publisherConfigurationRefusal: () => publisher.refusal(),
    reading: async (reread, landed) => {
      const reading = await manager.reading(reread, landed);
      return { ...reading, publisherConfiguration: asLanded(await reading.trustingKept(keptOutConfiguration), landed?.publisherConfiguration) };
    },
    subscribe: (listener) => {
      const heard = [manager.subscribe(listener), publisher.subscribe(listener)];
      return { dispose: () => { for (const subscription of heard) subscription.dispose(); } };
    },
  };

  // The configuration on disk stands while VS Code holds it unsaved (ADR-0029), so only its write is refused.
  async function keptOutConfiguration(): Promise<PublisherConfiguration> {
    try {
      await publisher.keepOutWithinReading(keptFiles);
      toldRefusal = undefined;
    } catch (err) {
      const reason = errorMessage(err);
      if (!(err instanceof UnsavedRefusal)) {
        toldRefusal = undefined;
        return readAs({ kind: 'unreadable', reason }, [reason]);
      }
      if (reason !== toldRefusal) log.warn(`Modbench's files are not kept out of the publisher's configuration: ${reason}`);
      toldRefusal = reason;
    }
    return publisher.configuration();
  }
}

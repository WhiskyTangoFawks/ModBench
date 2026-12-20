import { describe, it, expect, vi } from 'vitest';
import { modOfOriginIn } from '../../test/support/instanceValueFixture';
import { editorVscode } from './editorVscode';
import { sourceModRepositoriesOver } from '..';
import { hostGitDisabled, hostGitOpening, hostWithoutGit } from '../../test/support/hostGitDouble';
import type { HostGit } from '../../ports/repository';
import { settled } from '../../test/support/eventually';

vi.mock('vscode', () => editorVscode);

describe('sourceModRepositoriesOver', () => {
  function setup(
    hostGit: HostGit<string> = hostGitOpening().host,
    { listedSourceMods = ['ModA', 'ModB'], sourceDirs = { ModA: '/source/ModA', ModB: '/source/ModB', ModC: '/source/ModC' } }: {
      listedSourceMods?: Iterable<string>;
      sourceDirs?: Record<string, string>;
    } = {},
  ) {
    const outputChannel = { warn: vi.fn(), error: vi.fn() };
    const repositories = sourceModRepositoriesOver({
      hostGit, outputChannel,
      modOfOrigin: modOfOriginIn(...Object.keys(sourceDirs)),
      listedSourceMods: () => new Set(listedSourceMods), sourceDirs: () => new Map(Object.entries(sourceDirs)),
    });
    return { repositories, outputChannel };
  }

  it('opens the folder of each listed source mod once, and none of an unlisted mod', async () => {
    const git = hostGitOpening();
    const { repositories, outputChannel } = setup(git.host);

    await repositories.registerRepositories();

    expect(git.opened).toEqual(['/source/ModA', '/source/ModB']);
    expect(outputChannel.error).not.toHaveBeenCalled();
  });

  it('opens a folder two listed source mods share once', async () => {
    const git = hostGitOpening();
    const { repositories } = setup(git.host, { sourceDirs: { ModA: '/source/Shared', ModB: '/source/Shared' } });

    await repositories.registerRepositories();

    expect(git.opened).toEqual(['/source/Shared']);
  });

  it('refreshes the repository of the source mod the plugin is in, whatever the case of its origin, and no other', async () => {
    const git = hostGitOpening();
    const { repositories } = setup(git.host);
    await repositories.registerRepositories();

    repositories.refreshSourceControlFor({ name: 'Shared.esp', origin: 'moda' });

    await settled(() => { expect(git.statusRuns('/source/ModA')).toBe(1); });
    expect(git.statusRuns('/source/ModB')).toBe(0);
  });

  it('refreshes nothing for a plugin in a mod that was a source mod at registration and is not now', async () => {
    const git = hostGitOpening();
    const listed = new Set(['ModA', 'ModB', 'ModC']);
    const { repositories, outputChannel } = setup(git.host, { listedSourceMods: listed });
    await repositories.registerRepositories();
    listed.delete('ModC');

    repositories.refreshSourceControlFor({ name: 'Other.esp', origin: 'ModC' });
    await Promise.resolve();

    expect(git.statusRuns('/source/ModC')).toBe(0);
    expect(outputChannel.error).not.toHaveBeenCalled();
  });

  it('refreshes nothing for a plugin whose folder git declined to open', async () => {
    const git = hostGitOpening((root) => root !== '/source/ModA');
    const { repositories, outputChannel } = setup(git.host);
    await repositories.registerRepositories();

    repositories.refreshSourceControlFor({ name: 'Shared.esp', origin: 'ModA' });
    await Promise.resolve();

    expect(git.statusRuns('/source/ModA')).toBe(0);
    expect(outputChannel.error).not.toHaveBeenCalled();
  });

  it('logs a rejected status and does not surface it', async () => {
    const git = hostGitOpening();
    git.failNextStatus('/source/ModA');
    const { repositories, outputChannel } = setup(git.host);
    await repositories.registerRepositories();

    repositories.refreshSourceControlFor({ name: 'Shared.esp', origin: 'ModA' });

    await settled(() => { expect(outputChannel.error).toHaveBeenCalledOnce(); });
  });

  it('warns and logs no error when vscode.git is absent', async () => {
    const { repositories, outputChannel } = setup(hostWithoutGit);

    await repositories.registerRepositories();

    expect(outputChannel.warn).toHaveBeenCalledOnce();
    expect(outputChannel.error).not.toHaveBeenCalled();
  });

  it('logs a registration git refuses, and refreshes nothing after it', async () => {
    const { repositories, outputChannel } = setup(hostGitDisabled);

    await repositories.registerRepositories();
    repositories.refreshSourceControlFor({ name: 'Shared.esp', origin: 'ModA' });
    await Promise.resolve();

    expect(outputChannel.error).toHaveBeenCalledOnce();
  });
});

import { readFileSync } from 'node:fs';
import { present } from '../../ports/present';
import { holds, isRecord, requires } from './manifest';
import { MANIFEST } from './scanSource';

interface ViewsWelcomeEntry { view: string; contents: string; when?: string; }
export interface ViewEntry { id: string; name: string; when?: string; }
export interface MenuEntry { command: string; when: string; group?: string; icon?: string; }
export interface CommandEntry { command: string; title: string; category: string; icon?: string; }
interface KeybindingEntry { command: string; key: string; when: string; mac?: string; args?: unknown; }
interface SettingEntry { description?: string; type?: unknown; default?: unknown; enum?: unknown; scope?: unknown; }
interface ColorEntry { id: string; }
interface CustomEditorEntry { viewType: string; }
interface WalkthroughStep { id: string; title: string; description: string; media: { markdown: string }; completionEvents: string[]; }
interface WalkthroughEntry { id: string; steps: WalkthroughStep[]; }
interface UntrustedWorkspaces { supported: unknown; description?: string; }

interface PackageManifest {
  activationEvents: string[];
  extensionDependencies: unknown;
  capabilities: { untrustedWorkspaces: UntrustedWorkspaces };
  contributes: {
    viewsWelcome: ViewsWelcomeEntry[];
    views: Record<string, ViewEntry[]>;
    menus: Record<string, MenuEntry[]>;
    commands: CommandEntry[];
    keybindings: KeybindingEntry[];
    configuration: { properties: Record<string, SettingEntry> };
    colors: ColorEntry[];
    customEditors: CustomEditorEntry[];
    walkthroughs: WalkthroughEntry[];
  };
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}
function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}
function isArrayOf<T>(value: unknown, isElement: (v: unknown) => v is T): value is T[] {
  return Array.isArray(value) && value.every(isElement);
}
function isRecordOf<T>(value: unknown, isElement: (v: unknown) => v is T): value is Record<string, T> {
  return isRecord(value) && Object.values(value).every(isElement);
}
function isRecordOfArrays<T>(value: unknown, isElement: (v: unknown) => v is T): value is Record<string, T[]> {
  return isRecord(value) && Object.values(value).every((v) => isArrayOf(v, isElement));
}

function isViewsWelcomeEntry(v: unknown): v is ViewsWelcomeEntry {
  return isRecord(v) && isString(v.view) && isString(v.contents) && isOptionalString(v.when);
}
function isViewEntry(v: unknown): v is ViewEntry {
  return isRecord(v) && isString(v.id) && isString(v.name) && isOptionalString(v.when);
}
function isMenuEntry(v: unknown): v is MenuEntry {
  return isRecord(v) && isString(v.command) && isString(v.when) && isOptionalString(v.group) && isOptionalString(v.icon);
}
function isCommandEntry(v: unknown): v is CommandEntry {
  return isRecord(v) && isString(v.command) && isString(v.title) && isString(v.category) && isOptionalString(v.icon);
}
function isKeybindingEntry(v: unknown): v is KeybindingEntry {
  return isRecord(v) && isString(v.command) && isString(v.key) && isString(v.when) && isOptionalString(v.mac);
}
function isSettingEntry(v: unknown): v is SettingEntry {
  return isRecord(v) && isOptionalString(v.description);
}
function isColorEntry(v: unknown): v is ColorEntry {
  return isRecord(v) && isString(v.id);
}
function isCustomEditorEntry(v: unknown): v is CustomEditorEntry {
  return isRecord(v) && isString(v.viewType);
}
function isWalkthroughStep(v: unknown): v is WalkthroughStep {
  return isRecord(v) && isString(v.id) && isString(v.title) && isString(v.description) && isRecord(v.media) && isString(v.media.markdown)
    && isArrayOf(v.completionEvents, isString);
}
function isWalkthroughEntry(v: unknown): v is WalkthroughEntry {
  return isRecord(v) && isString(v.id) && isArrayOf(v.steps, isWalkthroughStep);
}
function capabilitiesOf(raw: unknown): PackageManifest['capabilities'] {
  if (!isRecord(raw) || !isRecord(raw.untrustedWorkspaces) || !isOptionalString(raw.untrustedWorkspaces.description)) {
    throw new Error('Expected package.json capabilities.untrustedWorkspaces to be { supported, description? }.');
  }
  return { untrustedWorkspaces: { supported: raw.untrustedWorkspaces.supported, description: raw.untrustedWorkspaces.description } };
}

function parsePackageManifest(raw: unknown): PackageManifest {
  if (!isRecord(raw) || !isArrayOf(raw.activationEvents, isString)) {
    throw new Error('Expected package.json to have a string[] activationEvents.');
  }
  const { contributes } = raw;
  if (!isRecord(contributes)) throw new Error('Expected package.json to have a contributes object.');
  const { viewsWelcome, views, menus, commands, keybindings, configuration, colors, customEditors, walkthroughs } = contributes;
  if (!isArrayOf(viewsWelcome, isViewsWelcomeEntry)) {
    throw new Error('Expected contributes.viewsWelcome to be an array of { view, contents, when? }.');
  }
  if (!isRecordOfArrays(views, isViewEntry)) {
    throw new Error('Expected contributes.views to be a map of { id, name, when? } arrays.');
  }
  if (!isRecordOfArrays(menus, isMenuEntry)) {
    throw new Error('Expected contributes.menus to be a map of { command, when, group?, icon? } arrays.');
  }
  if (!isArrayOf(commands, isCommandEntry)) {
    throw new Error('Expected contributes.commands to be an array of { command, title, category, icon? }.');
  }
  if (!isArrayOf(keybindings, isKeybindingEntry)) {
    throw new Error('Expected contributes.keybindings to be an array of { command, key, when }.');
  }
  if (!isRecord(configuration) || !isRecordOf(configuration.properties, isSettingEntry)) {
    throw new Error('Expected contributes.configuration.properties to be a map of { description? }.');
  }
  if (!isArrayOf(colors, isColorEntry)) throw new Error('Expected contributes.colors to be an array of { id }.');
  if (!isArrayOf(customEditors, isCustomEditorEntry)) throw new Error('Expected contributes.customEditors to be an array of { viewType }.');
  if (!isArrayOf(walkthroughs, isWalkthroughEntry)) {
    throw new Error('Expected contributes.walkthroughs to be an array of { id, steps: { id, title, media: { markdown }, completionEvents }[] }.');
  }
  const { properties } = configuration;
  return {
    activationEvents: raw.activationEvents,
    extensionDependencies: raw.extensionDependencies,
    capabilities: capabilitiesOf(raw.capabilities),
    contributes: {
      viewsWelcome, views, menus, commands, keybindings,
      configuration: { properties }, colors, customEditors, walkthroughs,
    },
  };
}

export const pkg = parsePackageManifest(JSON.parse(readFileSync(MANIFEST, 'utf8')));

export const groupOf = (entry: MenuEntry): string => (entry.group ?? '').split('@')[0] ?? '';
const orderOf = (entry: MenuEntry): number => Number((entry.group ?? '').split('@')[1] ?? Number.NaN);
const drawOrderKey = (group: string): string => (group === 'navigation' ? '' : group);

/** Each entry's command and group, in the order VS Code draws the menu. */
export const placed = (entries: readonly MenuEntry[]): [string, string][] =>
  [...entries]
    .sort((a, b) => drawOrderKey(groupOf(a)).localeCompare(drawOrderKey(groupOf(b))) || orderOf(a) - orderOf(b))
    .map((e) => [e.command, groupOf(e)]);

export const menuIn = (menu: string, view: string): MenuEntry[] =>
  present(pkg.contributes.menus[menu], `contributes.menus['${menu}']`).filter((e) => requires(e.when, `view == ${view}`));

/** The menu on a row of a view whose context is `viewItem`, its inline actions included. */
export const rowMenuIn = (view: string, viewItem: string): [string, string][] =>
  placed(menuIn('view/item/context', view).filter((e) => holds(e.when, { view, viewItem })));

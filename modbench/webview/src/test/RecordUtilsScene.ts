import { type CompareOverride } from '../types';
import { compareOverride } from './fixtures';
import '@testing-library/jest-dom';

export const copyIn = (plugin: string, extra: Partial<CompareOverride> = {}): CompareOverride =>
  compareOverride({ formKey: '000001:Test.esp', plugin, fields: [], ...extra });

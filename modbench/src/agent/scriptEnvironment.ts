import type { MEditClient } from '../client';
import { terminalsInherit } from './terminalEnvironment';

export const SCRIPT_ENVIRONMENT = {
  name: 'script_environment',
  of: (mEdit: Pick<MEditClient, 'programEnvironment'>): Record<string, string> => mEdit.programEnvironment()?.(terminalsInherit()) ?? {},
};

import { nexusLogin } from '../nexusLogin';
import { acceptingGoodKey, nexusAnswering } from '../../test/support/nexusDouble';

export const live = new AbortController().signal;

export function loginOver() {
  const over = nexusAnswering(acceptingGoodKey);
  return { ...over, commands: nexusLogin(over.nexus) };
}

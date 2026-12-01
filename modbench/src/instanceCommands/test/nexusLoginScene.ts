import { nexusLogin } from '../nexusLogin';
import { acceptingGoodKey, nexusAnswering } from '../../nexus/test/nexusDouble';

export const live = new AbortController().signal;

export function loginOver() {
  const over = nexusAnswering(acceptingGoodKey);
  return { ...over, commands: nexusLogin(over.nexus) };
}

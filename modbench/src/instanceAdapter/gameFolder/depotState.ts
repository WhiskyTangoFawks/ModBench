import { readFile } from 'node:fs/promises';

const MAGIC = 'MO42';
const ID_AT = 8;

/** The ID Steam gives the version the depot download state file at `path` records, as `MO42`, four bytes, and then the version's
 *  manifest ID as a little-endian u64. A file of another shape rejects. */
export async function depotVersionAt(path: string): Promise<string> {
  const bytes = await readFile(path);
  if (bytes.length < ID_AT + 8 || bytes.toString('latin1', 0, 4) !== MAGIC) throw new Error('it is not a depot state Modbench reads');
  return bytes.readBigUInt64LE(ID_AT).toString();
}

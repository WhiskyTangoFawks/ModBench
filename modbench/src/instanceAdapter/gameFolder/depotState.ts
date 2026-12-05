import { readFile } from 'node:fs/promises';
import { errnoCode } from '../../ports/errno';

const MAGIC = 'MO42';

/** The ID Steam gives the version the depot download state file at `path` records, as `MO42` and then the version's manifest ID
 *  as a little-endian u64; none when the file is missing. A file of another shape rejects. */
export async function depotVersionAt(path: string): Promise<string | undefined> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return undefined;
    throw err;
  }
  if (bytes.length < 12 || bytes.toString('latin1', 0, 4) !== MAGIC) throw new Error('it is not a depot state Modbench reads');
  return bytes.readBigUInt64LE(4).toString();
}

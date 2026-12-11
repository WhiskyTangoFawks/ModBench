import { systemTrash } from './instanceAdapter/instanceAdapter';
import { toldAfter } from './repositoriesLib/writesTold';
import type { MoveToTrash } from './ports/trash';

export const moveToTrash: MoveToTrash = (paths) => toldAfter(paths, () => systemTrash(paths));

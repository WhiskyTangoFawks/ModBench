import { type FieldMetadata, type FormKeyResolution } from '../types';
import { fieldMeta } from './fixtures';

export const strMetaModelValue = fieldMeta({ name: 'Name', type: 'string' });

export const intMetaModelValue = fieldMeta({ name: 'Level', type: 'int' });

export const floatMeta = fieldMeta({ name: 'Weight', type: 'float' });

export const boolMeta = fieldMeta({ name: 'Female', type: 'bool' });

export const enumMeta = fieldMeta({
  name: 'Gender', type: 'enum',
  enumMembers: [{ value: 'Male' }, { value: 'Female' }, { value: 'None' }],
});

export const flagMeta = fieldMeta({
  name: 'Flags', type: 'flags',
  enumMembers: [{ value: 'A', bitValue: '1' }, { value: 'B', bitValue: '2' },
    { value: 'C', bitValue: '4' }, { value: 'D', bitValue: '8' }],
});

export const fkMetaModelValue = fieldMeta({ name: 'Owner', type: 'formKey', validFormKeyTypes: ['NPC_'] });

export const structMeta = fieldMeta({
  name: 'Faction', type: 'struct',
  fields: [
    fieldMeta({ name: 'Faction', type: 'formKey', validFormKeyTypes: ['FACT'] }),
    fieldMeta({ name: 'Rank', type: 'int' }),
  ],
});

export const arrayMeta = fieldMeta({
  name: 'Factions', type: 'array', isArray: true,
  elementType: fieldMeta({ name: 'Factions', type: 'int' }),
});

export const resolved: FormKeyResolution = { state: 'ResolvedValidType', recordType: 'NPC_', editorId: 'Dogmeat' };

export const withAlpha = fieldMeta({ name: 'Color', type: 'color', holdsAlpha: true });

export const withoutAlpha = fieldMeta({ name: 'LightningColor', type: 'color', holdsAlpha: false });

export const futureMeta: FieldMetadata = { ...fieldMeta({ name: 'Future', type: 'string' }), type: 'quaternion' };

export const recordFlagsMeta = fieldMeta({
  name: 'MajorRecordFlagsRaw', type: 'int',
  enumMembers: [{ value: 'Deleted', bitValue: '32' }, { value: 'Persistent', bitValue: '1024' }],
});

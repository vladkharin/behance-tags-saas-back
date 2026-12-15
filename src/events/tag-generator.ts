export const TAG_GENERATOR_PATH = '/behance-tag-generator';
export const TAG_GENERATOR_ACTIONS = ['edit', 'copy', 'csv'] as const;
export type TagGeneratorAction = (typeof TAG_GENERATOR_ACTIONS)[number];
export const TAG_GENERATOR_EVENTS = {
  edit: 'TAG_GENERATOR_EDITED',
  copy: 'TAG_GENERATOR_COPIED',
  csv: 'TAG_GENERATOR_CSV_STARTED',
} as const;
export const isTagGeneratorAction = (
  value: unknown,
): value is TagGeneratorAction =>
  typeof value === 'string' &&
  (TAG_GENERATOR_ACTIONS as readonly string[]).includes(value);

export const TAG_GENERATOR_MODES = [
  'description',
  'manual',
  'example',
] as const;
export type TagGeneratorMode = (typeof TAG_GENERATOR_MODES)[number];
export const isTagGeneratorMode = (value: unknown): value is TagGeneratorMode =>
  typeof value === 'string' &&
  (TAG_GENERATOR_MODES as readonly string[]).includes(value);

// Keep the existing identity for clients deployed before mode attribution.
export const tagGeneratorEntity = (mode?: TagGeneratorMode) =>
  mode === undefined ? TAG_GENERATOR_PATH : TAG_GENERATOR_PATH + '#' + mode;

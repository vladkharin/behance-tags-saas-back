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

export const TAG_HELPER_PATH = '/guides/kak-pravilno-podbirat-tegi-na-behance';
export const TAG_HELPER_ACTIONS = ['prepare', 'copy'] as const;
export type TagHelperAction = (typeof TAG_HELPER_ACTIONS)[number];
export const TAG_HELPER_EVENTS = {
  prepare: 'TAG_HELPER_PREPARED',
  copy: 'TAG_HELPER_COPIED',
} as const;
export const isTagHelperAction = (value: unknown): value is TagHelperAction =>
  typeof value === 'string' &&
  (TAG_HELPER_ACTIONS as readonly string[]).includes(value);
export const tagHelperActionForEvent = (name: string): TagHelperAction | null =>
  TAG_HELPER_ACTIONS.find((action) => TAG_HELPER_EVENTS[action] === name) ??
  null;

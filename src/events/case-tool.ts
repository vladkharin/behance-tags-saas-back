import {
  cleanLanding,
  cleanVisitor,
  validSource,
  type AcquisitionEvent,
} from './acquisition';

// Only published tools enter this list. Each path is also an exact public landing.
const TITLE_PATH = '/behance-title-generator';
const DESCRIPTION_PATH = '/behance-description-generator';
const COVER_PATH = '/behance-cover-checker';
const AUDIT_PATH = '/behance-project-audit';
const COMPETITOR_PATH = '/behance-competitor-analysis';
export const CASE_TOOL_PATHS = [
  TITLE_PATH,
  DESCRIPTION_PATH,
  COVER_PATH,
  AUDIT_PATH,
  COMPETITOR_PATH,
] as const;
export type CaseToolPath = (typeof CASE_TOOL_PATHS)[number];
export const CASE_TOOL_MODES = ['custom', 'example'] as const;
export type CaseToolMode = (typeof CASE_TOOL_MODES)[number];
export const CASE_TOOL_EVENTS = {
  revision_compare: 'CASE_TOOL_REVISION_COMPARED',
  revision_copy: 'CASE_TOOL_REVISION_COPIED',
  revision_download: 'CASE_TOOL_REVISION_DOWNLOAD_STARTED',
  generate: 'CASE_TOOL_GENERATED',
  copy: 'CASE_TOOL_COPIED',
  save: 'CASE_TOOL_SAVED',
  to_tags: 'CASE_TOOL_TO_TAGS',
  to_description: 'CASE_TOOL_TO_DESCRIPTION',
  download: 'CASE_TOOL_DOWNLOAD_STARTED',
  check: 'CASE_TOOL_CHECKED',
  recheck: 'CASE_TOOL_RECHECKED',
} as const;
export type CaseToolAction = keyof typeof CASE_TOOL_EVENTS;
export const CASE_TOOL_ACTIONS = Object.keys(
  CASE_TOOL_EVENTS,
) as CaseToolAction[];
const revisions = [
  'revision_compare',
  'revision_copy',
  'revision_download',
] as const;
const commonActions = [
  ...revisions,
  'generate',
  'copy',
  'save',
  'to_tags',
] as const;
const checkActions = [
  ...revisions,
  'check',
  'recheck',
  'download',
  'copy',
] as const;
const actionsByPath: Record<CaseToolPath, readonly CaseToolAction[]> = {
  [TITLE_PATH]: [...commonActions, 'to_description'],
  [DESCRIPTION_PATH]: [...commonActions, 'download'],
  [COVER_PATH]: checkActions,
  [AUDIT_PATH]: checkActions,
  [COMPETITOR_PATH]: checkActions,
};
const reportFields = {
  revision_compare: 'revisionCompared',
  revision_copy: 'revisionCopied',
  revision_download: 'revisionDownloadStarted',
  generate: 'generated',
  copy: 'copied',
  save: 'saved',
  to_tags: 'toTags',
  to_description: 'toDescription',
  download: 'downloadStarted',
  check: 'checked',
  recheck: 'rechecked',
} as const satisfies Record<CaseToolAction, string>;
type ActionCounts = Partial<
  Record<(typeof reportFields)[CaseToolAction], number>
>;
export const isCaseToolAction = (
  path: CaseToolPath,
  value: unknown,
): value is CaseToolAction =>
  actionsByPath[path].some((action) => action === value);
export const isCaseToolPath = (value: unknown): value is CaseToolPath =>
  typeof value === 'string' &&
  (CASE_TOOL_PATHS as readonly string[]).includes(value);
export const isCaseToolMode = (value: unknown): value is CaseToolMode =>
  typeof value === 'string' &&
  (CASE_TOOL_MODES as readonly string[]).includes(value);
export const caseToolEntity = (path: CaseToolPath, mode: CaseToolMode) =>
  path + '#' + mode;

// Visits and actions may arrive out of order. An action alone never creates a visit.
// The same browser may try an example before working on its own project.
export function summarizeCaseTools(
  browserEvents: AcquisitionEvent[],
  internalVisitors: Set<string>,
  since: Date,
  now: Date,
) {
  return CASE_TOOL_PATHS.map((path) => {
    const visits = new Map<string, Date>();
    const modes = CASE_TOOL_MODES.map((mode) => ({
      mode,
      activeVisitors: new Set<string>(),
      actions: actionsByPath[path].map((action) => ({
        name: CASE_TOOL_EVENTS[action],
        field: reportFields[action],
        browsers: new Set<string>(),
      })),
    }));
    for (const event of browserEvents) {
      if (
        event.name !== 'PAGE_VISIT' ||
        event.entityId !== path ||
        event.attributionKind !== 'observed-visit' ||
        event.createdAt < since ||
        event.createdAt > now ||
        event.isInternal ||
        !cleanLanding(event.landingPath) ||
        !validSource(event.source)
      )
        continue;
      const id = cleanVisitor(event.visitorId);
      if (!id || internalVisitors.has(id)) continue;
      const first = visits.get(id);
      if (!first || first > event.createdAt) visits.set(id, event.createdAt);
    }
    for (const event of browserEvents) {
      if (
        event.attributionKind !== 'client-utility' ||
        event.isInternal ||
        event.createdAt > now ||
        !validSource(event.source) ||
        (event.landingPath != null && !cleanLanding(event.landingPath))
      )
        continue;
      const mode = modes.find(
        (row) => caseToolEntity(path, row.mode) === event.entityId,
      );
      if (!mode) continue;
      const id = cleanVisitor(event.visitorId);
      if (!id) continue;
      const first = visits.get(id);
      if (!first || event.createdAt < first) continue;
      const action = mode.actions.find((item) => item.name === event.name);
      if (!action) continue;
      mode.activeVisitors.add(id);
      action.browsers.add(id);
    }
    return {
      path,
      visitors: visits.size,
      modes: modes.map(({ mode, activeVisitors, actions }) => {
        const counts: ActionCounts = {};
        for (const action of actions)
          counts[action.field] = action.browsers.size;
        return { mode, activeVisitors: activeVisitors.size, ...counts };
      }),
    };
  });
}

import {
  cleanLanding,
  cleanVisitor,
  validSource,
  type AcquisitionEvent,
} from './acquisition';

// Only published tools enter this list. Each path is also an exact public landing.
const TITLE_PATH = '/behance-title-generator';
const DESCRIPTION_PATH = '/behance-description-generator';
export const CASE_TOOL_PATHS = [TITLE_PATH, DESCRIPTION_PATH] as const;
export type CaseToolPath = (typeof CASE_TOOL_PATHS)[number];
export const CASE_TOOL_MODES = ['custom', 'example'] as const;
export type CaseToolMode = (typeof CASE_TOOL_MODES)[number];
export const CASE_TOOL_EVENTS = {
  generate: 'CASE_TOOL_GENERATED',
  copy: 'CASE_TOOL_COPIED',
  save: 'CASE_TOOL_SAVED',
  to_tags: 'CASE_TOOL_TO_TAGS',
  to_description: 'CASE_TOOL_TO_DESCRIPTION',
  download: 'CASE_TOOL_DOWNLOAD_STARTED',
} as const;
export type CaseToolAction = keyof typeof CASE_TOOL_EVENTS;
export const CASE_TOOL_ACTIONS = Object.keys(
  CASE_TOOL_EVENTS,
) as CaseToolAction[];
const commonActions = ['generate', 'copy', 'save', 'to_tags'] as const;
const actionsByPath: Record<CaseToolPath, readonly CaseToolAction[]> = {
  [TITLE_PATH]: [...commonActions, 'to_description'],
  [DESCRIPTION_PATH]: [...commonActions, 'download'],
};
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
      generated: new Set<string>(),
      copied: new Set<string>(),
      saved: new Set<string>(),
      toTags: new Set<string>(),
      toDescription: new Set<string>(),
      downloadStarted: new Set<string>(),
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
      const action = actionsByPath[path].find(
        (key) => CASE_TOOL_EVENTS[key] === event.name,
      );
      if (!action) continue;
      mode.activeVisitors.add(id);
      switch (action) {
        case 'generate':
          mode.generated.add(id);
          break;
        case 'copy':
          mode.copied.add(id);
          break;
        case 'save':
          mode.saved.add(id);
          break;
        case 'to_tags':
          mode.toTags.add(id);
          break;
        case 'to_description':
          mode.toDescription.add(id);
          break;
        case 'download':
          mode.downloadStarted.add(id);
          break;
      }
    }
    return {
      path,
      visitors: visits.size,
      modes: modes.map((row) => ({
        mode: row.mode,
        activeVisitors: row.activeVisitors.size,
        generated: row.generated.size,
        copied: row.copied.size,
        saved: row.saved.size,
        toTags: row.toTags.size,
        ...(path === TITLE_PATH
          ? { toDescription: row.toDescription.size }
          : { downloadStarted: row.downloadStarted.size }),
      })),
    };
  });
}

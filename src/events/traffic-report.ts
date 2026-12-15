import { TAG_HELPER_PATH } from './tag-helper';
import {
  cleanLanding,
  cleanVisitor,
  validSource,
  type AcquisitionEvent,
  type AcquisitionUser,
} from './acquisition';
import {
  TAG_GENERATOR_EVENTS,
  TAG_GENERATOR_MODES,
  TAG_GENERATOR_PATH,
  tagGeneratorEntity,
} from './tag-generator';

// Count saved page observations, not requests or unique browser IDs. An
// internal mark takes precedence, even if it arrived on a different event.
export function summarizeTrafficQuality(
  observations: AcquisitionEvent[],
  internalVisitors: Set<string>,
  since: Date,
  now: Date,
) {
  const counts = {
    browser: 0,
    internal: 0,
    bot: 0,
    probe: 0,
    unknown: 0,
    legacy: 0,
  };
  for (const event of observations) {
    if (
      event.name !== 'PAGE_VISIT' ||
      event.createdAt < since ||
      event.createdAt > now
    )
      continue;
    const id = cleanVisitor(event.visitorId);
    if (event.isInternal || (id && internalVisitors.has(id))) counts.internal++;
    else if (event.trafficClass == null) counts.legacy++;
    else if (event.trafficClass === 'bot') counts.bot++;
    else if (event.trafficClass === 'probe') counts.probe++;
    else if (event.trafficClass === 'browser' && id) counts.browser++;
    else counts.unknown++;
  }
  return counts;
}

const emptyCounts = () => ({
  visitors: 0,
  edited: 0,
  copied: 0,
  csvStarted: 0,
  registerClicks: 0,
  registered: 0,
});
type Metric = Exclude<keyof ReturnType<typeof emptyCounts>, 'visitors'>;

function generatorAction(event: AcquisitionEvent) {
  switch (event.name) {
    case TAG_GENERATOR_EVENTS.edit:
      return 'edited';
    case TAG_GENERATOR_EVENTS.copy:
      return 'copied';
    case TAG_GENERATOR_EVENTS.csv:
      return 'csvStarted';
  }
}

// A browser may land elsewhere and copy the default set without editing it.
// Only observed generator visits own attribution. Each action is independent.
export function summarizeTagGenerator(
  browserEvents: AcquisitionEvent[],
  users: AcquisitionUser[],
  internalVisitors: Set<string>,
  since: Date,
  now: Date,
) {
  // Modes overlap. A visitor can use several modes but counts once in totals.
  const modeActions = TAG_GENERATOR_MODES.map((mode) => ({
    mode,
    edited: new Set<string>(),
    copied: new Set<string>(),
    csvStarted: new Set<string>(),
  }));
  const guideVisits = new Map<
    string,
    { at: Date; source: string; clicked: boolean }
  >();
  const visits = new Map<
    string,
    { at: Date; source: string; actions: Set<Metric> }
  >();
  for (const event of browserEvents) {
    const id = cleanVisitor(event.visitorId);
    if (
      !id ||
      internalVisitors.has(id) ||
      event.isInternal ||
      event.name !== 'PAGE_VISIT' ||
      event.attributionKind !== 'observed-visit' ||
      !cleanLanding(event.landingPath) ||
      !validSource(event.source) ||
      event.createdAt < since ||
      event.createdAt > now
    )
      continue;
    if (
      event.entityId === TAG_HELPER_PATH &&
      event.landingPath === TAG_HELPER_PATH &&
      (event.source === 'google' || event.source === 'yandex')
    ) {
      guideVisits.set(id, {
        at: event.createdAt,
        source: event.source,
        clicked: false,
      });
    }
    if (event.entityId !== TAG_GENERATOR_PATH) continue;
    const previous = visits.get(id);
    if (!previous || previous.at > event.createdAt)
      visits.set(id, {
        at: event.createdAt,
        source: event.source,
        actions: new Set(),
      });
  }
  for (const event of browserEvents) {
    if (
      event.isInternal ||
      event.createdAt > now ||
      !validSource(event.source) ||
      (event.landingPath != null && !cleanLanding(event.landingPath))
    )
      continue;
    const id = cleanVisitor(event.visitorId);
    if (!id) continue;
    const guide = guideVisits.get(id);
    if (
      guide &&
      event.name === 'CTA_CLICK' &&
      event.attributionKind === 'client-click' &&
      event.entityId === TAG_HELPER_PATH + '#guide_tags_generator' &&
      event.createdAt >= guide.at
    )
      guide.clicked = true;
    const visit = visits.get(id);
    if (!visit || event.createdAt < visit.at) continue;
    if (
      event.name === 'CTA_CLICK' &&
      event.entityId === TAG_GENERATOR_PATH + '#generator_register' &&
      event.attributionKind === 'client-click'
    ) {
      visit.actions.add('registerClicks');
      continue;
    }
    if (event.attributionKind !== 'client-utility') continue;
    const action = generatorAction(event);
    if (!action) continue;
    const group = modeActions.find(
      (row) => tagGeneratorEntity(row.mode) === event.entityId,
    );
    if (!group && event.entityId !== TAG_GENERATOR_PATH) continue;
    group?.[action].add(id);
    visit.actions.add(action);
  }
  for (const user of users) {
    for (const event of user.productEvents) {
      if (
        event.name !== 'REGISTERED' ||
        event.isInternal ||
        event.attributionKind !== 'observed-visit' ||
        event.createdAt < user.createdAt ||
        event.createdAt > now
      )
        continue;
      const id = cleanVisitor(event.visitorId);
      const visit = id && visits.get(id);
      if (visit && user.createdAt >= visit.at) visit.actions.add('registered');
    }
  }
  const totals = emptyCounts();
  const groups = new Map<string, ReturnType<typeof emptyCounts>>();
  for (const { source, actions } of visits.values()) {
    const group = groups.get(source) ?? emptyCounts();
    groups.set(source, group);
    totals.visitors++;
    group.visitors++;
    for (const action of actions) {
      totals[action]++;
      group[action]++;
    }
  }
  // Click and route telemetry can arrive in either order. Require both
  // observations after the search landing, even when the network reorders them.
  const guideSearch = ['google', 'yandex'].map((source) => {
    const row = { source, visitors: 0, clicked: 0, opened: 0 };
    for (const [id, guide] of guideVisits) {
      if (guide.source !== source) continue;
      row.visitors++;
      if (!guide.clicked) continue;
      row.clicked++;
      const visit = visits.get(id);
      if (visit && visit.at >= guide.at) row.opened++;
    }
    return row;
  });
  return {
    guideSearch,
    totals,
    modes: modeActions.map(({ mode, edited, copied, csvStarted }) => ({
      mode,
      edited: edited.size,
      copied: copied.size,
      csvStarted: csvStarted.size,
    })),
    groups: [...groups]
      .map(([source, counts]) => ({ source, ...counts }))
      .sort(
        (a, b) => b.visitors - a.visitors || a.source.localeCompare(b.source),
      ),
  };
}

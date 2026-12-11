import {
  BehanceProviderError,
  httpFailure,
  projectMetadata,
  type BehanceProjectMetadata,
} from './behance-response';
import { normalizeTags } from './tag-normalization';

export type PublicGallerySnapshot = {
  finalUrl: string;
  canonicals: string[];
  ogUrls: string[];
  titles: string[];
  moduleContainers: number;
  modulesPresent: boolean;
  sidebars: Array<{
    titles: string[];
    tagGroups: Array<
      Array<{
        element: string;
        anchors: Array<{ href: string; label: string }>;
      }>
    >;
    statsContainers: Array<Array<{ label: string; titles: string[] }>>;
  }>;
};

// Puppeteer serializes this function. It reads only visible public project
// metadata, never client-state scripts, cookies, account fields or API tokens.
export function extractPublicGalleryDom(): PublicGallerySnapshot {
  const outsideModules = (node: Element) => !node.closest('#project-modules');
  const modules = Array.from(document.querySelectorAll('#project-modules'));
  return {
    finalUrl: location.href,
    canonicals: Array.from(
      document.head.querySelectorAll('link[rel~="canonical"]'),
    ).map((node) => node.getAttribute('href') || ''),
    ogUrls: Array.from(
      document.head.querySelectorAll('meta[property="og:url"]'),
    ).map((node) => node.getAttribute('content') || ''),
    titles: Array.from(document.querySelectorAll('h1[class*="Project-title-"]'))
      .filter(outsideModules)
      .map((node) => node.textContent || ''),
    moduleContainers: modules.length,
    modulesPresent:
      modules.length === 1 &&
      (modules[0].childElementCount > 0 ||
        Boolean(modules[0].textContent?.trim())),
    sidebars: Array.from(
      document.querySelectorAll('[class*="ProjectInfo-sideBar-"]'),
    )
      .filter(outsideModules)
      .map((sidebar) => ({
        titles: Array.from(
          sidebar.querySelectorAll('h2[class*="ProjectInfo-projectName-"]'),
        ).map((node) => node.textContent || ''),
        tagGroups: Array.from(
          sidebar.querySelectorAll(
            'ul.js-project-tags[class*="ProjectInfo-projectTags-"]',
          ),
        ).map((group) =>
          Array.from(group.children).map((item) => ({
            element: item.tagName,
            anchors: Array.from(
              item.querySelectorAll(
                ':scope > a[class*="ProjectTags-tagLink-"]',
              ),
            ).map((anchor) => ({
              href: anchor.getAttribute('href') || '',
              label: anchor.textContent || '',
            })),
          })),
        ),
        statsContainers: Array.from(
          sidebar.querySelectorAll('[class*="ProjectInfo-projectStats-"]'),
        ).map((container) =>
          Array.from(
            container.querySelectorAll(
              '[role="group"][class*="ProjectInfo-projectStat-"]',
            ),
          ).map((group) => ({
            label: group.getAttribute('aria-label') || '',
            titles: Array.from(group.querySelectorAll('span[title]')).map(
              (span) => span.getAttribute('title') || '',
            ),
          })),
        ),
      })),
  };
}

export function publicGalleryMetadata(
  status: number | null,
  snapshot: PublicGallerySnapshot,
  expectedId: string,
): BehanceProjectMetadata {
  if (status === null || status < 200 || status >= 300)
    throw httpFailure('metadata', status);
  const invalid = () =>
    new BehanceProviderError('metadata', status, 'INVALID_PROJECT_METADATA');
  const galleryId = (raw: string) => {
    try {
      const url = new URL(raw);
      if (
        url.protocol !== 'https:' ||
        !['behance.net', 'www.behance.net'].includes(url.hostname) ||
        url.port ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        return null;
      return (
        url.pathname.match(/^\/gallery\/(\d+)(?:\/[^/]+)?\/?$/)?.[1] || null
      );
    } catch {
      return null;
    }
  };
  const title = (value: string) => value.trim().replace(/\s+/g, ' ');
  if (
    !/^\d+$/.test(expectedId) ||
    galleryId(snapshot.finalUrl) !== expectedId ||
    snapshot.canonicals.length !== 1 ||
    galleryId(snapshot.canonicals[0]) !== expectedId ||
    snapshot.ogUrls.length > 1 ||
    snapshot.ogUrls.some((url) => galleryId(url) !== expectedId) ||
    snapshot.titles.length !== 1 ||
    !title(snapshot.titles[0]) ||
    snapshot.moduleContainers !== 1 ||
    !snapshot.modulesPresent ||
    snapshot.sidebars.length !== 1
  )
    throw invalid();
  const sidebar = snapshot.sidebars[0];
  if (
    sidebar.titles.length !== 1 ||
    title(sidebar.titles[0]) !== title(snapshot.titles[0]) ||
    sidebar.tagGroups.length !== 1
  )
    throw invalid();
  const items = sidebar.tagGroups[0];
  if (items.length > 10) throw invalid();
  const tags = items.map((item) => {
    if (item.element !== 'LI' || item.anchors.length !== 1) throw invalid();
    const anchor = item.anchors[0];
    const names = normalizeTags([anchor.label]);
    if (names.length !== 1) throw invalid();
    try {
      const url = new URL(anchor.href, snapshot.finalUrl);
      const prefix = '/search/projects/';
      if (
        url.protocol !== 'https:' ||
        !['behance.net', 'www.behance.net'].includes(url.hostname) ||
        url.port ||
        url.username ||
        url.password ||
        url.hash ||
        !url.pathname.startsWith(prefix) ||
        [...url.searchParams].length !== 1 ||
        url.searchParams.get('tracking_source') !== 'project_tag' ||
        normalizeTags([
          decodeURIComponent(url.pathname.slice(prefix.length)),
        ])[0] !== names[0]
      )
        throw invalid();
    } catch {
      throw invalid();
    }
    return { title: title(anchor.label) };
  });
  // Counts are optional. Missing, localized/compact, malformed, or ambiguous
  // counters are omitted; they must never overwrite a prior value with zero.
  const stats: BehanceProjectMetadata['stats'] = {};
  const seen = new Set<string>();
  if (sidebar.statsContainers.length === 1) {
    for (const group of sidebar.statsContainers[0]) {
      const match = group.label
        .trim()
        .match(/^(\d+)\s+(views?|appreciations?|comments?)$/i);
      if (!match) continue;
      const label = match[2].toLowerCase();
      const key = label.startsWith('view')
        ? 'views'
        : label.startsWith('appreciation')
          ? 'appreciations'
          : 'comments';
      if (seen.has(key)) {
        delete stats[key];
        continue;
      }
      seen.add(key);
      if (group.titles.length !== 1 || !/^\d+$/.test(group.titles[0])) continue;
      const count = Number(group.titles[0]);
      if (
        !Number.isInteger(count) ||
        count < 0 ||
        count > 2147483647 ||
        count !== Number(match[1])
      )
        continue;
      stats[key] = { all: count };
    }
  }
  return projectMetadata(
    {
      status,
      payload: {
        data: {
          project: {
            id: expectedId,
            name: title(snapshot.titles[0]),
            tags,
            stats,
          },
        },
      },
    },
    expectedId,
  );
}

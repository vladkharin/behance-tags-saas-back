import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import type { PrismaService } from '../prisma/prisma.service';
import { ScraperService } from './scraper.service';
import {
  extractPublicGalleryDom,
  publicGalleryMetadata,
  type PublicGallerySnapshot,
} from './public-gallery';

const ID = '255061209';
const snapshot = () =>
  JSON.parse(
    readFileSync(
      join(__dirname, 'fixtures/public-gallery-255061209.json'),
      'utf8',
    ),
  ) as PublicGallerySnapshot;
const metadata = () => publicGalleryMetadata(200, snapshot(), ID);

describe('Ordinary public gallery metadata', () => {
  afterEach(() => jest.restoreAllMocks());

  it('accepts the saved actual anonymous gallery DOM fields and exact scoped integer counters', () => {
    expect(metadata()).toMatchObject({
      id: ID,
      name: 'BeRanked — A Search Position Dashboard for Designers',
      stats: {
        views: { all: 5 },
        appreciations: { all: 1 },
        comments: { all: 0 },
      },
    });
    expect(metadata().tags).toHaveLength(10);
    expect(metadata().tags.map((tag) => tag.title.toLowerCase())).toContain(
      'product design',
    );
  });

  it('binds by gallery ID while accepting an older slug for the same project', () => {
    const data = snapshot();
    data.finalUrl = `https://www.behance.net/gallery/${ID}/Old-Slug`;
    expect(publicGalleryMetadata(200, data, ID).id).toBe(ID);
  });

  it.each([
    (data: PublicGallerySnapshot) => {
      data.finalUrl = 'https://www.behance.net/gallery/999999/Wrong';
    },
    (data: PublicGallerySnapshot) => {
      data.finalUrl = 'https://www.behance.net/login';
    },
    (data: PublicGallerySnapshot) => {
      data.canonicals = [];
    },
    (data: PublicGallerySnapshot) => {
      data.canonicals.push(data.canonicals[0]);
    },
    (data: PublicGallerySnapshot) => {
      data.canonicals[0] = 'https://example.com/gallery/255061209/Fake';
    },
    (data: PublicGallerySnapshot) => {
      data.ogUrls = ['https://www.behance.net/gallery/999999/Wrong'];
    },
    (data: PublicGallerySnapshot) => {
      data.titles = [' '];
    },
    (data: PublicGallerySnapshot) => {
      data.titles.push('Other heading');
    },
    (data: PublicGallerySnapshot) => {
      data.moduleContainers = 0;
    },
    (data: PublicGallerySnapshot) => {
      data.modulesPresent = false;
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars.push(data.sidebars[0]);
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars[0].titles = ['Related project'];
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars[0].tagGroups = [];
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars[0].tagGroups.push(data.sidebars[0].tagGroups[0]);
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars[0].tagGroups[0][0].anchors[0].href =
        '/search/projects/wrong?tracking_source=project_tag';
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars[0].tagGroups[0][0].anchors[0].href =
        '/search/projects?tools=123';
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars[0].tagGroups[0][0].anchors[0].href =
        'https://example.com/search/projects/ui%20ux?tracking_source=project_tag';
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars[0].tagGroups[0][0].anchors[0].href =
        '/search/projects/ui%20ux?tracking_source=project_tag&tracking_source=project_tag';
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars[0].tagGroups[0][0].anchors[0].href =
        '/search/projects/%zz?tracking_source=project_tag';
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars[0].tagGroups[0][0].anchors.push(
        data.sidebars[0].tagGroups[0][0].anchors[0],
      );
    },
    (data: PublicGallerySnapshot) => {
      data.sidebars[0].tagGroups[0].push(data.sidebars[0].tagGroups[0][0]);
    },
  ])(
    'fails closed for missing, ambiguous or mismatched project metadata',
    (mutate) => {
      const data = snapshot();
      mutate(data);
      expect(() => publicGalleryMetadata(200, data, ID)).toThrow(
        'stage=metadata HTTP 200 reason=INVALID_PROJECT_METADATA',
      );
    },
  );

  it('recognizes an explicitly present empty tag group, separately from a missing group', () => {
    const data = snapshot();
    data.sidebars[0].tagGroups = [[]];
    expect(publicGalleryMetadata(200, data, ID).tags).toEqual([]);
  });

  it.each(
    [
      [{ label: '1.2K views', titles: ['1200'] }],
      [{ label: '5 views', titles: ['5,000'] }],
      [{ label: '5 views', titles: ['6'] }],
      [{ label: '5 views', titles: ['5', '5'] }],
      [{ label: '2147483648 views', titles: ['2147483648'] }],
      [{ label: '5 просмотров', titles: ['5'] }],
      [
        { label: '5 views', titles: ['5'] },
        { label: '5 views', titles: ['5'] },
      ],
    ].map((groups) => ({ groups })),
  )(
    'omits unsupported, invalid or ambiguous optional counters: %j',
    ({ groups }) => {
      const data = snapshot();
      data.sidebars[0].statsContainers = [groups];
      expect(publicGalleryMetadata(200, data, ID).stats).toEqual({});
    },
  );

  it('omits missing or ambiguous stats containers instead of synthesizing zeros', () => {
    const data = snapshot();
    data.sidebars[0].statsContainers = [];
    expect(publicGalleryMetadata(200, data, ID).stats).toEqual({});
    data.sidebars[0].statsContainers = [[], []];
    expect(publicGalleryMetadata(200, data, ID).stats).toEqual({});
  });

  it.each([401, 403, 429])(
    'stops HTTP %i before reading DOM or starting a fallback',
    async (status) => {
      const page = {
        goto: jest
          .fn()
          .mockResolvedValue({ ok: () => false, status: () => status }),
        waitForSelector: jest.fn(),
        evaluate: jest.fn(),
      };
      const service = new ScraperService(
        {} as PrismaService,
        new ConfigService(),
        {} as Queue,
      ) as unknown as {
        fetchProjectStats(
          page: unknown,
          id: string,
          token: string,
          url: string,
        ): Promise<unknown>;
      };
      await expect(
        service.fetchProjectStats(
          page,
          ID,
          'unused-cookie',
          snapshot().finalUrl,
        ),
      ).rejects.toMatchObject({
        stage: 'metadata',
        status,
        reasonCode: 'HTTP_DENIED',
        terminal: true,
      });
      expect(page.goto).toHaveBeenCalledTimes(1);
      expect(page.waitForSelector).not.toHaveBeenCalled();
      expect(page.evaluate).not.toHaveBeenCalled();
    },
  );

  it('uses the public gallery URL without sending a metadata GraphQL request or cookie', async () => {
    const fetch = jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('Live IO forbidden'));
    const page = {
      goto: jest.fn().mockResolvedValue({ ok: () => true, status: () => 200 }),
      waitForSelector: jest.fn().mockResolvedValue(undefined),
      evaluate: jest.fn().mockResolvedValue(snapshot()),
    };
    const service = new ScraperService(
      {} as PrismaService,
      new ConfigService(),
      {} as Queue,
    ) as unknown as {
      fetchProjectStats(
        page: unknown,
        id: string,
        token: string,
        url: string,
      ): Promise<unknown>;
    };
    await expect(
      service.fetchProjectStats(
        page,
        ID,
        'must-not-copy-cookie',
        snapshot().finalUrl,
      ),
    ).resolves.toEqual(metadata());
    expect(page.goto).toHaveBeenCalledWith(snapshot().finalUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    expect(page.evaluate).toHaveBeenCalledWith(extractPublicGalleryDom);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('serializes the DOM extractor without imports and only reads the scoped metadata panel', () => {
    const data = snapshot();
    type Node = {
      textContent?: string;
      tagName?: string;
      childElementCount?: number;
      children?: Node[];
      getAttribute: (name: string) => string | null;
      closest: () => object | null;
      querySelectorAll: (selector: string) => Node[];
    };
    const node = (
      attributes: Record<string, string> = {},
      textContent = '',
      queries: Record<string, Node[]> = {},
      children: Node[] = [],
      insideModules = false,
    ): Node => ({
      textContent,
      children,
      childElementCount: children.length,
      getAttribute: (name) => attributes[name] ?? null,
      closest: () => (insideModules ? {} : null),
      querySelectorAll: (selector) => {
        if (!(selector in queries))
          throw new Error('Unexpected public DOM read');
        return queries[selector];
      },
    });
    const rows = data.sidebars[0].tagGroups[0].map((item) => ({
      ...node({}, '', {
        ':scope > a[class*="ProjectTags-tagLink-"]': item.anchors.map(
          (anchor) => node({ href: anchor.href }, anchor.label),
        ),
      }),
      tagName: 'LI',
    }));
    const stats = data.sidebars[0].statsContainers[0].map((group) =>
      node({ 'aria-label': group.label }, '', {
        'span[title]': group.titles.map((title) => node({ title })),
      }),
    );
    const sidebar = node({}, '', {
      'h2[class*="ProjectInfo-projectName-"]': [node({}, data.titles[0])],
      'ul.js-project-tags[class*="ProjectInfo-projectTags-"]': [
        node({}, '', {}, rows),
      ],
      '[class*="ProjectInfo-projectStats-"]': [
        node({}, '', {
          '[role="group"][class*="ProjectInfo-projectStat-"]': stats,
        }),
      ],
    });
    const document = {
      head: node({}, '', {
        'link[rel~="canonical"]': [node({ href: data.canonicals[0] })],
        'meta[property="og:url"]': [node({ content: data.ogUrls[0] })],
      }),
      querySelectorAll: (selector: string) =>
        ({
          '#project-modules': [node({}, 'Public project content')],
          'h1[class*="Project-title-"]': [
            node({}, data.titles[0]),
            node({}, 'Authored body heading', {}, [], true),
          ],
          '[class*="ProjectInfo-sideBar-"]': [
            sidebar,
            node({}, 'Authored fake sidebar', {}, [], true),
          ],
        })[selector],
    };
    const extract = runInNewContext(`(${extractPublicGalleryDom.toString()})`, {
      document,
      location: { href: data.finalUrl },
    }) as typeof extractPublicGalleryDom;
    expect(JSON.parse(JSON.stringify(extract()))).toEqual(data);
  });
});

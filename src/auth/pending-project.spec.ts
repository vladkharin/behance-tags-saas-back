import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  normalizeBehanceProjectUrl,
  PENDING_PROJECT_URL_MAX_LENGTH,
} from './pending-project';

const fixtures = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/behance-project-url.json'), 'utf8'),
) as { input: unknown; normalized: string | null }[];

describe('Signup Behance project URL contract shared with frontend', () => {
  it.each(fixtures.map((fixture, index) => ({ ...fixture, index })))(
    'normalizes fixture $index',
    ({ input, normalized }) => {
      expect(normalizeBehanceProjectUrl(input)).toBe(normalized);
    },
  );

  it('bounds both the submitted URL and the canonical encoded pathname', () => {
    expect(
      normalizeBehanceProjectUrl(
        `https://behance.net/gallery/123/${'a'.repeat(PENDING_PROJECT_URL_MAX_LENGTH)}`,
      ),
    ).toBeNull();
    expect(
      normalizeBehanceProjectUrl(
        `https://behance.net/gallery/123/${'я'.repeat(500)}`,
      ),
    ).toBeNull();
  });
});

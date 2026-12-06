import { normalizeTags } from './tag-normalization';

describe('Monitoring tag normalization', () => {
  it('uses the same billable key for whitespace, hashtags and case variants', () => {
    expect(
      normalizeTags(
        ['design', '# design', '  DESIGN  ', '  # design  '],
        ['##design', 'web   design'],
      ),
    ).toEqual(['design', 'web design']);
  });
  it('preserves meaningful hashes inside a keyword and ignores blank entries', () => {
    expect(normalizeTags(['C# development', ' ', '#', '###  '])).toEqual([
      'c# development',
    ]);
  });
});

import { CASE_TOOL_PATHS } from './case-tool';
import { parseCtaEntity } from './interactions';

describe.each(['workshop_example', 'workshop_pricing'])('%s', (cta) => {
  it('only accepts anonymous placements on the five tools', () => {
    for (const path of CASE_TOOL_PATHS) {
      expect(parseCtaEntity(path + '#' + cta)).toEqual({ path, cta });
      expect(parseCtaEntity(path + '#' + cta + '#text')).toBeNull();
      expect(parseCtaEntity(path + '?name=x#' + cta)).toBeNull();
    }
    for (const path of ['/', '/demo', '/plans', '/behance-tag-generator']) {
      expect(parseCtaEntity(path + '#' + cta)).toBeNull();
    }
  });
});

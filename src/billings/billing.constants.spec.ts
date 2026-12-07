import { PLANS_CONFIG, FUEL_CONFIG } from './billing.constants';

describe('Billing Constants & Plan Configs', () => {
  it('should maintain exact pricing and tag quotas for subscription plans', () => {
    expect(PLANS_CONFIG.DAILY_FRESH).toBeDefined();
    expect(PLANS_CONFIG.DAILY_FRESH.priceRub).toBe(390);
    expect(PLANS_CONFIG.DAILY_FRESH.priceUsd).toBe(3.99);
    expect(PLANS_CONFIG.DAILY_FRESH.tags).toBe(1500);

    expect(PLANS_CONFIG.PRO_STREAM).toBeDefined();
    expect(PLANS_CONFIG.PRO_STREAM.priceRub).toBe(890);
    expect(PLANS_CONFIG.PRO_STREAM.priceUsd).toBe(8.99);
    expect(PLANS_CONFIG.PRO_STREAM.tags).toBe(6000);
  });

  it('should maintain fuel packs pricing and tag bonuses', () => {
    expect(FUEL_CONFIG['500']).toBeDefined();
    expect(FUEL_CONFIG['500'].priceRub).toBe(149);
    expect(FUEL_CONFIG['500'].priceUsd).toBe(1.49);
    expect(FUEL_CONFIG['500'].tags).toBe(500);

    expect(FUEL_CONFIG['2000']).toBeDefined();
    expect(FUEL_CONFIG['2000'].priceRub).toBe(390);
    expect(FUEL_CONFIG['2000'].priceUsd).toBe(3.99);
    expect(FUEL_CONFIG['2000'].tags).toBe(2000);
  });
  it('uses short, explicit Russian receipt descriptions for all four products', () => {
    expect(PLANS_CONFIG.DAILY_FRESH.label).toContain('30 дней');
    expect(PLANS_CONFIG.PRO_STREAM.label).toContain('30 дней');
    expect(FUEL_CONFIG['500'].label).toContain('500 проверок тегов');
    expect(FUEL_CONFIG['2000'].label).toContain('2000 проверок тегов');
    for (const product of [
      ...Object.values(PLANS_CONFIG),
      ...Object.values(FUEL_CONFIG),
    ]) {
      expect(product.label).toMatch(/^BeRanked /);
      expect(product.label.length).toBeLessThanOrEqual(100);
    }
  });
});

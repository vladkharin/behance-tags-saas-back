export interface PlanConfig {
  priceRub: number;
  priceUsd: number;
  tags: number;
  label: string;
  envOfferKey: string;
}

export interface FuelConfig {
  priceRub: number;
  priceUsd: number;
  tags: number;
  label: string;
  envOfferKey: string;
}

export const PLANS_CONFIG: Record<string, PlanConfig> = {
  DAILY_FRESH: {
    priceRub: 390,
    priceUsd: 3.99,
    tags: 1500,
    label: 'BeRanked Daily Fresh - доступ на 30 дней',
    envOfferKey: 'LAVA_OFFER_ID_DAILY_FRESH',
  },
  PRO_STREAM: {
    priceRub: 890,
    priceUsd: 8.99,
    tags: 6000,
    label: 'BeRanked Pro Stream - доступ на 30 дней',
    envOfferKey: 'LAVA_OFFER_ID_PRO_STREAM',
  },
};

export const FUEL_CONFIG: Record<string, FuelConfig> = {
  '500': {
    priceRub: 149,
    priceUsd: 1.49,
    tags: 500,
    label: 'BeRanked Fuel - 500 проверок тегов',
    envOfferKey: 'LAVA_OFFER_ID_500',
  },
  '2000': {
    priceRub: 390,
    priceUsd: 3.99,
    tags: 2000,
    label: 'BeRanked Fuel - 2000 проверок тегов',
    envOfferKey: 'LAVA_OFFER_ID_2000',
  },
};

// Separate SKUs keep the previous 2000 check receipt and its amount immutable.
// Never infer a USD product from the number of checks or a legacy price.
export const USD_FUEL_CONFIG = [
  {
    target: 'FUEL_USD_2000',
    priceUsd: 5.96,
    tags: 2000,
    envOfferKey: 'LAVA_OFFER_ID_FUEL_USD_2000',
  },
  {
    target: 'FUEL_USD_4000',
    priceUsd: 7.98,
    tags: 4000,
    envOfferKey: 'LAVA_OFFER_ID_FUEL_USD_4000',
  },
] as const;

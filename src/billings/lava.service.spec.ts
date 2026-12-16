import { ConfigService } from '@nestjs/config';
import { ServiceUnavailableException } from '@nestjs/common';
import { LavaService } from './lava.service';
import axios from 'axios';

jest.mock('axios');
const api = jest.mocked(axios);
const offer = '20000000-0000-4000-8000-000000000001';
const invoice = '20000000-0000-4000-8000-000000000002';
const email = 'buyer@example.test';
const env: Record<string, string> = {
  LAVA_SECRET_KEY: 'synthetic-only',
  LAVA_WEBHOOK_LOGIN: 'login',
  LAVA_WEBHOOK_PASSWORD: 'pass',
};
const product = 'BeRanked Fuel USD 2000';
const response = {
  id: invoice,
  status: 'new',
  paymentUrl: 'https://pay.lava.top/synthetic',
};
const details = {
  id: invoice,
  status: 'NEW',
  type: 'INVOICE',
  product: { name: product },
  receipt: { amount: 5.96, currency: 'USD' },
};
const make = (conf = env) =>
  new LavaService({ get: (key: string) => conf[key] } as ConfigService);
const create = (amount = 5.96, currency = 'USD', id = offer) =>
  make().createInvoice(email, id, amount, currency, product);

describe('Lava.top ONE_TIME checkout', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    api.post.mockResolvedValue({ status: 201, data: response });
    api.get.mockResolvedValue({ status: 200, data: details });
  });
  it.each([5, 5.96, 7.98, 10000])(
    'verifies the invoice for %s USD before exposing the link',
    async (amount) => {
      api.get.mockResolvedValue({
        status: 200,
        data: { ...details, receipt: { amount, currency: 'USD', fee: 0.1 } },
      });
      await expect(create(amount)).resolves.toEqual({
        id: invoice,
        url: response.paymentUrl,
      });
      const options = expect.objectContaining({
        maxRedirects: 0,
        headers: expect.objectContaining({ 'X-Api-Key': env.LAVA_SECRET_KEY }),
      });
      expect(api.post).toHaveBeenCalledWith(
        'https://gate.lava.top/api/v3/invoice',
        {
          email,
          offerId: offer,
          currency: 'USD',
          amount,
          periodicity: 'ONE_TIME',
        },
        options,
      );
      expect(api.get).toHaveBeenCalledWith(
        'https://gate.lava.top/api/v2/invoices/' + invoice,
        options,
      );
    },
  );
  it.each(Object.keys(env))('fails closed without %s', async (key) => {
    const s = make({ ...env, [key]: ' ' });
    expect(s.isAvailable(offer, 5.96)).toBe(false);
    await expect(
      s.createInvoice(email, offer, 5.96, 'USD', product),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(api.post).not.toHaveBeenCalled();
  });
  it.each([1.49, 3.99, 4.99, 5.001, 10000.01, NaN, Infinity, -5])(
    'rejects invalid USD amount %s before the request',
    async (amount) => {
      expect(make().isAvailable(offer, amount)).toBe(false);
      await expect(create(amount)).rejects.toThrow(ServiceUnavailableException);
      expect(api.post).not.toHaveBeenCalled();
    },
  );
  it('rejects an invalid offer, currency or buyer', async () => {
    await expect(create(5.96, 'EUR')).rejects.toThrow();
    await expect(create(5.96, 'USD', 'invalid')).rejects.toThrow();
    await expect(
      make().createInvoice('', offer, 5.96, 'USD', product),
    ).rejects.toThrow();
    expect(api.post).not.toHaveBeenCalled();
  });
  it.each([
    { amountTotal: { currency: 'USD', amount: 5.97 } },
    { amountTotal: { currency: 'EUR', amount: 5.96 } },
    { id: '../id' },
    { status: 'completed' },
    { paymentUrl: null },
    { paymentUrl: 'http://pay.lava.top' },
    { paymentUrl: 'https://pay.lava.top.other.test' },
    { paymentUrl: 'https://other.test@pay.lava.top' },
    { paymentUrl: 'javascript:void(0)' },
  ])('rejects invalid invoice or link %#', async (overrides) => {
    api.post.mockResolvedValueOnce({
      status: 201,
      data: { ...response, ...overrides },
    });
    await expect(create()).rejects.toThrow(ServiceUnavailableException);
    expect(api.get).not.toHaveBeenCalled();
  });
  it.each([
    { product: null },
    { product: { name: 'BeRanked Fuel USD 4000' } },
    { id: offer },
    { type: 'SUBSCRIPTION_FIRST_INVOICE' },
    { status: 'COMPLETED' },
    { receipt: null },
    { receipt: { amount: 596, currency: 'USD' } },
    { receipt: { amount: 5.96, currency: 'EUR' } },
  ])('rejects mismatched details %#', async (overrides) => {
    api.get.mockResolvedValueOnce({
      status: 200,
      data: { ...details, ...overrides },
    });
    await expect(create()).rejects.toThrow(ServiceUnavailableException);
  });
  it('allows for slow invoice setup and validates the observed widget format', async () => {
    api.post.mockResolvedValueOnce({
      status: 201,
      data: {
        ...response,
        amountTotal: { currency: 'USD', amount: 5.96 },
        paymentUrl: 'https://app.lava.top/synthetic',
      },
    });
    api.get.mockResolvedValueOnce({
      status: 200,
      data: { ...details, status: 'IN_PROGRESS' },
    });
    await expect(create()).resolves.toMatchObject({ id: invoice });
    expect(api.post.mock.calls[0][2]?.timeout).toBe(20_000);
    expect(api.get.mock.calls[0][1]?.timeout).toBe(8_000);
    expect(api.post).toHaveBeenCalledTimes(1);
  });
  it('does not retry or leak credentials on error', async () => {
    api.post.mockRejectedValueOnce(new Error(env.LAVA_SECRET_KEY));
    await expect(create()).rejects.toThrow(
      'Не удалось проверить счёт Lava.top',
    );
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.get).not.toHaveBeenCalled();
  });
});

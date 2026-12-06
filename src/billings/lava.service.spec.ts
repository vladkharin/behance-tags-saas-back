import { Test, TestingModule } from '@nestjs/testing';
import { LavaService } from './lava.service';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('LavaService', () => {
  let service: LavaService;
  let configService: any;

  beforeEach(async () => {
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'LAVA_SECRET_KEY') return 'mock_lava_key';
        if (key === 'LAVA_WEBHOOK_LOGIN') return 'webhook-login';
        if (key === 'LAVA_WEBHOOK_PASSWORD') return 'webhook-password';
        return null;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LavaService,
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();

    service = module.get<LavaService>(LavaService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should call Lava API and return paymentUrl on success', async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        paymentUrl: 'https://pay.lava.top/invoice/12345',
        id: 'inv_123',
      },
    });

    const url = await service.createInvoice(
      'buyer@example.com',
      'offer_daily',
      3.99,
      'USD',
    );

    expect(mockedAxios.post).toHaveBeenCalledWith(
      'https://gate.lava.top/api/v3/invoice',
      {
        email: 'buyer@example.com',
        offerId: 'offer_daily',
        amount: 3.99,
        currency: 'USD',
        periodicity: 'ONE_TIME',
      },
      expect.objectContaining({
        timeout: 15000,
        headers: expect.objectContaining({
          'X-Api-Key': 'mock_lava_key',
        }),
      }),
    );
    expect(url).toEqual({
      id: 'inv_123',
      url: 'https://pay.lava.top/invoice/12345',
    });
  });

  it.each(['LAVA_SECRET_KEY', 'LAVA_WEBHOOK_LOGIN', 'LAVA_WEBHOOK_PASSWORD'])(
    'rejects invoice creation without %s before making an external request',
    async (missing) => {
      const configured = configService.get.getMockImplementation();
      configService.get.mockImplementation((key: string) =>
        key === missing ? undefined : configured(key),
      );
      await expect(
        service.createInvoice('buyer@example.com', 'offer_daily', 3.99, 'USD'),
      ).rejects.toThrow('Оплата временно недоступна');
      expect(mockedAxios.post).not.toHaveBeenCalled();
    },
  );

  it('should throw error when axios request fails', async () => {
    mockedAxios.post.mockRejectedValueOnce(new Error('Network error'));

    await expect(
      service.createInvoice('buyer@example.com', 'offer_daily', 3.99, 'USD'),
    ).rejects.toThrow('Network error');
  });
});

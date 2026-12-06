import { Test, TestingModule } from '@nestjs/testing';
import { MailService } from './mail.service';
import { ConfigService } from '@nestjs/config';

describe('MailService', () => {
  let service: MailService;
  let config: any;

  beforeEach(async () => {
    config = {
      get: jest.fn((key: string) => {
        if (key === 'SMTP_HOST') return 'smtp.example.com';
        if (key === 'SMTP_PORT') return 587;
        if (key === 'SMTP_USER') return 'user@example.com';
        if (key === 'SMTP_PASS') return 'secret';
        if (key === 'SMTP_FROM') return 'BeRanked <no-reply@beranked.com>';
        return null;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MailService,
        { provide: ConfigService, useValue: config },
      ],
    }).compile();

    service = module.get<MailService>(MailService);
  });

  afterEach(() => jest.restoreAllMocks());

  it('should be defined and initialized', () => {
    expect(service).toBeDefined();
  });

  it('sends or logs verification OTP code successfully', async () => {
    // Mock the transporter's sendMail if initialized
    if ((service as any).transporter) {
      (service as any).transporter.sendMail = jest.fn().mockResolvedValue({ messageId: 'msg-1' });
    }

    const result = await service.sendVerificationCode('test@example.com', '123456', 'Alex');
    expect(result).toBe(true);
  });
  it('uses a bounded HTTPS provider first and persists acceptance without OTP contents', async () => {
    const values: Record<string,string> = {NODE_ENV:'production', RESEND_API_KEY:'test-key', RESEND_FROM:'BeRanked <noreply@example.com>'};
    const events = {record:jest.fn()};
    const mail = new MailService({get:(key: string) => values[key]} as any, events as any);
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ok:true,json:async () => ({id:'email-id'})} as any);
    expect(await mail.sendVerificationCode('owner@example.com','123456')).toBe(true);
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(events.record).toHaveBeenCalledWith('MAIL_ACCEPTED', undefined, undefined, 'resend');
    expect(String(fetchMock.mock.calls[0][1]?.body)).not.toContain('Код подтверждения: 123456');
  });
  it('falls back to SMTP on HTTPS failure and reports total failure honestly', async () => {
    const events = {record:jest.fn()};
    config.get = (key: string) => ({NODE_ENV:'production',SMTP_HOST:'smtp.example.com',SMTP_USER:'owner@example.com',SMTP_PASS:'test-only',RESEND_API_KEY:'test-key'})[key];
    const mail = new MailService(config,events as any);
    jest.spyOn(globalThis,'fetch').mockRejectedValue(new Error('timeout'));
    (mail as any).transporter.sendMail = jest.fn().mockResolvedValue({messageId:'smtp-id'});
    expect(await mail.sendVerificationCode('owner@example.com','123456')).toBe(true);
    expect(events.record).toHaveBeenLastCalledWith('MAIL_ACCEPTED',undefined,undefined,'smtp');
    (mail as any).transporter.sendMail.mockRejectedValue(new Error('connection failed'));
    expect(await mail.sendVerificationCode('owner@example.com','123456')).toBe(false);
    expect(events.record).toHaveBeenLastCalledWith('MAIL_FAILED',undefined,undefined,'all-providers');
  });
  it('does not claim delivery for a malformed provider success', async () => {
    const mail = new MailService({get:(key: string) => ({NODE_ENV:'production',RESEND_API_KEY:'test-key'})[key]} as any);
    jest.spyOn(globalThis,'fetch').mockResolvedValue({ok:true,json:async () => ({})} as any);
    expect(await mail.sendVerificationCode('owner@example.com','123456')).toBe(false);
  });

});

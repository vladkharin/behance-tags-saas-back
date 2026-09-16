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
});

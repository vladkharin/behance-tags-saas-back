import { validate } from 'class-validator';
import { RegisterDto } from '../auth/dto/auth.dto';
import { VisitDto } from './events.controller';
describe('Acquisition boundary DTOs', () => {
  it('accepts legacy clients and optional new client fields including campaign', async () => {
    expect(
      await validate(
        Object.assign(new VisitDto(), {
          visitorId: '11111111-1111-4111-8111-111111111111',
          path: '/',
          source: 'direct',
        }),
      ),
    ).toEqual([]);
    expect(
      await validate(
        Object.assign(new VisitDto(), {
          visitorId: '11111111-1111-4111-8111-111111111111',
          path: '/auth',
          source: 'campaign',
          landingPath: '/guides/case',
          internal: true,
        }),
      ),
    ).toEqual([]);
    expect(
      await validate(
        Object.assign(new RegisterDto(), {
          email: 'person@example.test',
          password: 'password',
          visitorId: '11111111-1111-4111-8111-111111111111',
          acquisitionSource: 'campaign',
          acquisitionLandingPath: '/plans',
          analyticsInternal: true,
        }),
      ),
    ).toEqual([]);
  });
  it('rejects PII/query leakage and non-boolean opt-out values', async () => {
    const errors = await validate(
      Object.assign(new RegisterDto(), {
        email: 'person@example.test',
        password: 'password',
        acquisitionLandingPath: '/auth?token=private',
        analyticsInternal: 'false',
      }),
    );
    expect(errors.map((error) => error.property).sort()).toEqual([
      'acquisitionLandingPath',
      'analyticsInternal',
    ]);
  });
});

import { BasicAuthMiddleware } from './basic-auth.middleware';
import { ConfigService } from '@nestjs/config';

describe('BasicAuthMiddleware', () => {
  let middleware: BasicAuthMiddleware;
  let configService: any;
  let req: any;
  let res: any;
  let next: jest.Mock;

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'BULL_BOARD_USER') return 'boardAdmin';
        if (key === 'BULL_BOARD_PASSWORD') return 'secretPass99';
        return null;
      }),
    };
    middleware = new BasicAuthMiddleware(configService as ConfigService);

    req = {
      headers: {},
    };
    res = {
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      send: jest.fn(),
    };
    next = jest.fn();
  });

  it('returns 401 when authorization header is missing', () => {
    middleware.use(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.send).toHaveBeenCalledWith('Authentication required for Admin area.');
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 401 when authorization header is not Basic', () => {
    req.headers['authorization'] = 'Bearer some_token';
    middleware.use(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 401 when credentials are invalid', () => {
    const creds = Buffer.from('wrongUser:wrongPass').toString('base64');
    req.headers['authorization'] = `Basic ${creds}`;

    middleware.use(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.send).toHaveBeenCalledWith('Invalid admin credentials.');
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next() when credentials match expected configuration', () => {
    const creds = Buffer.from('boardAdmin:secretPass99').toString('base64');
    req.headers['authorization'] = `Basic ${creds}`;

    middleware.use(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
});

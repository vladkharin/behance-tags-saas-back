import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { json } from 'express';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import compression from 'compression';
import { allowedCorsOrigins } from './common/cors';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const configService = app.get(ConfigService);
  const trustedProxies = (
    configService.get<string>('TRUSTED_PROXIES') || 'loopback'
  )
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  app.getHttpAdapter().getInstance().set('trust proxy', trustedProxies);

  // Сжатие ответов API (Gzip / Brotli) для снижения объема трафика клиентам на 75-85%
  app.use(compression());

  app.use(json({ limit: '10mb' }));

  // Глобальная валидация входящих данных через DTO
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  app.enableCors({
    origin: allowedCorsOrigins(process.env),
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
    allowedHeaders: 'Content-Type, Accept, Authorization, x-requested-with',
  });

  const port = configService.get<number>('PORT') || 3000;
  await app.listen(port);
}
bootstrap();

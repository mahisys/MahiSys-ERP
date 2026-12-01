import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { installBigIntJson } from './common/util';
import { startWorker } from './worker';

export async function createApp() {
  installBigIntJson();
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
  app.use(cookieParser());
  app.enableCors({ origin: (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(','), credentials: true });
  return app;
}

async function bootstrap() {
  const app = await createApp();
  const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('MahiSys ERP API').setVersion('0.1').addBearerAuth().build());
  SwaggerModule.setup('docs', app, doc);
  const port = Number(process.env.API_PORT ?? 4000);
  await app.listen(port);
  if (process.env.RUN_WORKER_INLINE !== 'false') startWorker(app);
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ level: 'info', msg: 'api listening', port }));
}

if (require.main === module) bootstrap();

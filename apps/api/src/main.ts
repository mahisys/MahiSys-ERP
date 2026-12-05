import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { installBigIntJson } from './common/util';
import { startWorker } from './worker';
import { mockChannels } from '@mahisys/integrations';

/** Fail fast on missing production configuration (SPEC §14: encrypted secrets, no defaults in prod). */
export function checkProductionEnv(env = process.env): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const problems: string[] = [];
  if (!env.DATABASE_URL) problems.push('DATABASE_URL is not set');
  if (!env.SECRETS_KEY || env.SECRETS_KEY.length < 32) problems.push('SECRETS_KEY must be set (at least 32 characters; e.g. openssl rand -base64 32)');
  if (!env.WEB_ORIGIN) problems.push('WEB_ORIGIN must list the web app origin(s) for CORS and CSRF');
  if ((env.GSP_ADAPTER ?? 'mock') === 'mock' && env.ALLOW_MOCK_ADAPTERS !== 'true') problems.push('GSP_ADAPTER is mock: e-invoices would get fake IRNs. Configure a real GSP or set ALLOW_MOCK_ADAPTERS=true for a demo/staging install');
  const mocks = mockChannels(env).filter((c) => c !== 'email');
  if (mocks.length && env.ALLOW_MOCK_ADAPTERS !== 'true') problems.push(`${mocks.join(' and ')} not configured: tasks, escalations and OTP would never reach people. Configure WHATSAPP_ADAPTER=meta / SMS_ADAPTER=msg91 or set ALLOW_MOCK_ADAPTERS=true for staging`);
  if (env.STORAGE_ADAPTER === 'gcs' && !env.GCS_BUCKET) problems.push('STORAGE_ADAPTER=gcs needs GCS_BUCKET');
  if ((env.STORAGE_ADAPTER ?? 'local') === 'local' && env.K_SERVICE) problems.push('On Cloud Run files must go to Cloud Storage: set STORAGE_ADAPTER=gcs and GCS_BUCKET');
  return problems;
}

export async function createApp() {
  installBigIntJson();
  const problems = checkProductionEnv();
  if (problems.length) {
    // eslint-disable-next-line no-console
    console.error(JSON.stringify({ level: 'fatal', msg: 'refusing to start', problems }));
    throw new Error(`Production configuration incomplete: ${problems.join('; ')}`);
  }
  // rawBody: needed to verify provider webhook signatures (Meta X-Hub-Signature-256).
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'], rawBody: true });
  app.use(cookieParser());
  // Behind Cloud Run / the web forwarder: take the client IP from X-Forwarded-For for audit and rate limits.
  (app.getHttpAdapter().getInstance() as any).set('trust proxy', true);
  app.enableCors({ origin: (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(','), credentials: true });
  return app;
}

async function bootstrap() {
  const app = await createApp();
  const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('MahiSys ERP API').setVersion('0.1').addBearerAuth().build());
  SwaggerModule.setup('docs', app, doc);
  const port = Number(process.env.PORT ?? process.env.API_PORT ?? 4000); // Cloud Run sets PORT
  await app.listen(port);
  if (process.env.RUN_WORKER_INLINE !== 'false') startWorker(app);
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ level: 'info', msg: 'api listening', port }));
}

if (require.main === module) bootstrap();

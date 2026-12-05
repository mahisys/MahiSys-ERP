import { execSync } from 'child_process';
import * as path from 'path';

/** Fresh test database: apply all migrations from scratch once per run. */
export default async function () {
  const url = process.env.TEST_DATABASE_URL ?? 'postgresql://mahisys:mahisys@localhost:5432/mahisys_erp_test';
  process.env.DATABASE_URL = url;
  execSync('npx prisma migrate reset --force --skip-seed --skip-generate', { cwd: path.join(__dirname, '../../../packages/db'), env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
}

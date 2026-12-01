import { PrismaClient } from '../../generated/client';
import { seedMasters } from './masters';

/** `pnpm db:seed` — seeds the demo company into an empty database. */
async function main() {
  const prisma = new PrismaClient();
  const existing = await prisma.company.count();
  if (existing) {
    // eslint-disable-next-line no-console
    console.log('Database already has a company; skipping seed. Reset with `prisma migrate reset` first.');
    return prisma.$disconnect();
  }
  const r = await seedMasters(prisma);
  // eslint-disable-next-line no-console
  console.log(`Seeded ${r.companyId}. Sign in as rahul@precision.example / ${r.password} (owner).`);
  await prisma.$disconnect();
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});

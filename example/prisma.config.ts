import { defineConfig } from 'prisma/config';

const PLACEHOLDER_URL = 'postgresql://localhost:5432/placeholder';

export default defineConfig({
  schema: 'prisma/',
  datasource: { url: process.env.DATABASE_URL ?? PLACEHOLDER_URL },
});

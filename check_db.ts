import 'dotenv/config';
import { db } from './src/db/index.ts';
import { posTransactions } from './src/db/schema.ts';
import { sql } from 'drizzle-orm';

async function mock() {
  const txs = await db.select().from(posTransactions);
  console.log('from db:', txs.length);
}
mock();

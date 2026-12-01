import { eq, desc } from 'drizzle-orm';
import { db } from './src/db/index.js';
import { expenses, balanceSheetEntries, orders, posTransactions, posTransactionItems, inventoryItems } from './src/db/schema.js';

async function test() {
    try {
        console.log("Testing expenses...");
        const exp = await db.select().from(expenses).orderBy(desc(expenses.date));
        console.log("Expenses OK:", exp.length);

        console.log("Testing balanceSheetEntries...");
        const bs = await db.select().from(balanceSheetEntries).orderBy(desc(balanceSheetEntries.date));
        console.log("BalanceSheet OK:", bs.length);
        
        console.log("Testing posTransactions...");
        const pos = await db.select().from(posTransactions);
        console.log("POS OK:", pos.length);
    } catch(e) {
        console.error("ERROR:", e);
    }
}
test();

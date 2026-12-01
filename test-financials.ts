import { db } from "./src/db/index.ts";
import { posTransactions, posTransactionItems, orders, expenses, balanceSheetEntries } from "./src/db/schema.ts";

async function main() {
  try {
    const start = new Date("2026-06-01T00:00:00.000Z");
    const end = new Date("2026-06-30T23:59:59.999Z");
    
    console.log("Fetching data...");
    
    const posTxns = await db.select().from(posTransactions);
    const posTxnItems = await db.select().from(posTransactionItems);
    const bakingOrders = await db.select().from(orders);
    const allExpenses = await db.select().from(expenses);
    const allBSEntries = await db.select().from(balanceSheetEntries);
    
    console.log("Got POS Txns:", posTxns.length);
    console.log("Got POS Txn Items:", posTxnItems.length);
    console.log("Got Orders:", bakingOrders.length);
    console.log("Got Expenses:", allExpenses.length);
    console.log("Got BS Entries:", allBSEntries.length);
    
  } catch (error) {
    console.error("Test Error:", error);
  }
  process.exit(0);
}
main();

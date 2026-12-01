import { db } from "./src/db/index.ts";
import { orders, balanceSheetEntries } from "./src/db/schema.ts";
import { desc } from "drizzle-orm";

async function main() {
  try {
    const allOrders = await db.select().from(orders).orderBy(desc(orders.deliveryDeadline));
    console.log("Orders:", allOrders.length);
  } catch (error) {
    console.error("Orders Error:", error);
  }
  
  try {
    const bs = await db.select().from(balanceSheetEntries);
    console.log("Balance Sheet Entries:", bs.length);
  } catch (error) {
    console.error("BS Error:", error);
  }
  
  process.exit(0);
}
main();

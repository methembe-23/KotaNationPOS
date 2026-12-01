import { eq, desc } from 'drizzle-orm';
import { db } from './src/db/index.js';
import { expenses, balanceSheetEntries, orders, posTransactions, posTransactionItems, inventoryItems } from './src/db/schema.js';

async function generateFinancialReportData(filterStart: Date | null, filterEnd: Date | null) {
    // 1. Fetch sales and costs for POS
    const posTxns = await db.select().from(posTransactions);
    const posTxnItems = await db.select().from(posTransactionItems);
    
    let posTotalRevenue = 0;
    let posTotalCOGS = 0;
    
    // Filter transactions for Income Statement
    const activePosTxns = posTxns.filter(tx => {
      const txDate = new Date(tx.date);
      if (filterStart && filterEnd) {
        return txDate >= filterStart && txDate <= filterEnd;
      }
      return true;
    });

    const activePosTxnIds = new Set(activePosTxns.map(tx => tx.id));

    activePosTxns.forEach(tx => {
      const amt = parseFloat(tx.totalAmount as any || '0');
      const rate = parseFloat(tx.exchangeRate as any || '1');
      if (tx.currency === 'USD') {
        posTotalRevenue += amt;
      } else {
        posTotalRevenue += amt / rate;
      }
    });

    posTxnItems.forEach(item => {
      if (activePosTxnIds.has(item.transactionId)) {
        const qty = parseFloat(item.quantity as any || '0');
        const cogs = parseFloat(item.cogsAtSale as any || '0');
        posTotalCOGS += qty * cogs;
      }
    });

    // 2. Fetch baking orders (Revenue & Receivables)
    const bakingOrders = await db.select().from(orders);
    let bakingTotalRevenue = 0;
    let bakingTotalReceived = 0;
    let bakingAccountsReceivable = 0;

    // For Income Statement (Revenue & Cash Received during the selected month)
    bakingOrders.forEach(o => {
      if (o.status !== 'CANCELLED') {
        const orderDate = new Date(o.orderDate);
        const isWithinPeriod = filterStart && filterEnd 
          ? (orderDate >= filterStart && orderDate <= filterEnd)
          : true;

        const tot = parseFloat(o.totalAmount as any || '0');
        const paid = parseFloat(o.amountPaid as any || '0');

        if (isWithinPeriod) {
          bakingTotalRevenue += tot;
          bakingTotalReceived += paid;
        }

        // Accounts receivable is cumulative "as of" the end of the period
        const isBeforePeriodEnd = filterEnd ? (orderDate <= filterEnd) : true;
        if (isBeforePeriodEnd) {
          bakingAccountsReceivable += (tot - paid);
        }
      }
    });

    // 3. Fetch all expenses
    const allExpenses = await db.select().from(expenses);
    let bakingExpensesTotal = 0;
    let retailExpensesTotal = 0;
    let generalExpensesTotal = 0;

    // Dynamic cash calculations need cumulative values up to end of the period
    let cumulativeBakingExpenses = 0;
    let cumulativeRetailExpenses = 0;
    let cumulativeGeneralExpenses = 0;

    allExpenses.forEach(exp => {
      const expDate = new Date(exp.date);
      const amt = parseFloat(exp.amount as any || '0');

      const isWithinPeriod = filterStart && filterEnd
        ? (expDate >= filterStart && expDate <= filterEnd)
        : true;

      const isBeforePeriodEnd = filterEnd ? (expDate <= filterEnd) : true;

      // P&L (Within Period)
      if (isWithinPeriod) {
        if (exp.branch === 'BAKING') {
          bakingExpensesTotal += amt;
        } else if (exp.branch === 'RETAIL') {
          retailExpensesTotal += amt;
        } else {
          generalExpensesTotal += amt;
        }
      }

      // Cash Calculation (Cumulative up to Period End)
      if (isBeforePeriodEnd) {
        if (exp.branch === 'BAKING') {
          cumulativeBakingExpenses += amt;
        } else if (exp.branch === 'RETAIL') {
          cumulativeRetailExpenses += amt;
        } else {
          cumulativeGeneralExpenses += amt;
        }
      }
    });

    // 4. Inventory valuation
    const invItems = await db.select().from(inventoryItems);
    let bakingInventoryValue = 0;
    let retailInventoryValue = 0;

    invItems.forEach(item => {
      const stock = parseFloat(item.currentStock as any || '0');
      const cogsVal = parseFloat(item.cogs as any || '0');
      const val = stock * cogsVal;
      if (item.branch === 'BAKING') {
        bakingInventoryValue += val;
      } else {
        retailInventoryValue += val;
      }
    });

    // 5. Manual Balance Sheet Entries (Cumulative "as of" end of selected period)
    const manualEntries = await db.select().from(balanceSheetEntries);
    let manualAssetsBaking = 0;
    let manualAssetsRetail = 0;
    let manualAssetsCombined = 0;

    let manualLiabilitiesBaking = 0;
    let manualLiabilitiesRetail = 0;
    let manualLiabilitiesCombined = 0;

    let manualEquityBaking = 0;
    let manualEquityRetail = 0;
    let manualEquityCombined = 0;

    manualEntries.forEach(ent => {
      const entDate = new Date(ent.date);
      const isBeforePeriodEnd = filterEnd ? (entDate <= filterEnd) : true;
      
      if (isBeforePeriodEnd) {
        const amt = parseFloat(ent.amount as any || '0');
        if (ent.type === 'ASSET') {
          if (ent.branch === 'BAKING') manualAssetsBaking += amt;
          else if (ent.branch === 'RETAIL') manualAssetsRetail += amt;
          else manualAssetsCombined += amt;
        } else if (ent.type === 'LIABILITY') {
          if (ent.branch === 'BAKING') manualLiabilitiesBaking += amt;
          else if (ent.branch === 'RETAIL') manualLiabilitiesRetail += amt;
          else manualLiabilitiesCombined += amt;
        } else if (ent.type === 'EQUITY') {
          if (ent.branch === 'BAKING') manualEquityBaking += amt;
          else if (ent.branch === 'RETAIL') manualEquityRetail += amt;
          else manualEquityCombined += amt;
        }
      }
    });

    // 6. Dynamic Cash Calculations (Cumulative up to Period End)
    // Cumulative revenues
    let cumulativePosRevenue = 0;
    let cumulativeBakingReceived = 0;

    posTxns.forEach(tx => {
      const txDate = new Date(tx.date);
      const isBeforePeriodEnd = filterEnd ? (txDate <= filterEnd) : true;
      if (isBeforePeriodEnd) {
        const amt = parseFloat(tx.totalAmount as any || '0');
        const rate = parseFloat(tx.exchangeRate as any || '1');
        if (tx.currency === 'USD') {
          cumulativePosRevenue += amt;
        } else {
          cumulativePosRevenue += amt / rate;
        }
      }
    });

    bakingOrders.forEach(o => {
      if (o.status !== 'CANCELLED') {
        const orderDate = new Date(o.orderDate);
        const isBeforePeriodEnd = filterEnd ? (orderDate <= filterEnd) : true;
        if (isBeforePeriodEnd) {
          cumulativeBakingReceived += parseFloat(o.amountPaid as any || '0');
        }
      }
    });

    const bakingCash = cumulativeBakingReceived - cumulativeBakingExpenses;
    const retailCash = cumulativePosRevenue - cumulativeRetailExpenses;
    const combinedCash = (cumulativePosRevenue + cumulativeBakingReceived) - 
      (cumulativeBakingExpenses + cumulativeRetailExpenses + cumulativeGeneralExpenses);

    return {
      pos: {
        revenue: posTotalRevenue,
        cogs: posTotalCOGS,
        grossProfit: posTotalRevenue - posTotalCOGS,
        expenses: retailExpensesTotal,
        netProfit: posTotalRevenue - posTotalCOGS - retailExpensesTotal,
        cash: retailCash,
        inventoryValue: retailInventoryValue,
        manualAssets: manualAssetsRetail,
        manualLiabilities: manualLiabilitiesRetail,
        manualEquity: manualEquityRetail,
      },
      baking: {
        revenue: bakingTotalRevenue,
        cashReceived: bakingTotalReceived,
        expenses: bakingExpensesTotal,
        netProfit: bakingTotalRevenue - bakingExpensesTotal,
        cash: bakingCash,
        inventoryValue: bakingInventoryValue,
        accountsReceivable: bakingAccountsReceivable,
        manualAssets: manualAssetsBaking,
        manualLiabilities: manualLiabilitiesBaking,
        manualEquity: manualEquityBaking,
      },
      combined: {
        revenue: posTotalRevenue + bakingTotalRevenue,
        cogs: posTotalCOGS,
        grossProfit: (posTotalRevenue + bakingTotalRevenue) - posTotalCOGS,
        expenses: retailExpensesTotal + bakingExpensesTotal + generalExpensesTotal,
        netProfit: (posTotalRevenue + bakingTotalRevenue) - posTotalCOGS - (retailExpensesTotal + bakingExpensesTotal + generalExpensesTotal),
        cash: combinedCash,
        inventoryValue: retailInventoryValue + bakingInventoryValue,
        accountsReceivable: bakingAccountsReceivable,
        manualAssets: manualAssetsRetail + manualAssetsBaking + manualAssetsCombined,
        manualLiabilities: manualLiabilitiesRetail + manualLiabilitiesBaking + manualLiabilitiesCombined,
        manualEquity: manualEquityRetail + manualEquityBaking + manualEquityCombined,
      }
    };
}

async function test() {
    try {
        const data = await generateFinancialReportData(null, null);
        console.log("SUCCESS:", data);
    } catch(e) {
        console.error("ERROR:", e);
    }
}
test();

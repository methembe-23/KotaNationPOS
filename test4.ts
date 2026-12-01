import jwt from 'jsonwebtoken';

export async function debugFetch() {
    const JWT_SECRET = process.env.JWT_SECRET || 'catera_delights_secret_key_123';
    const token = jwt.sign({ userId: 1, email: 'test@test.com', role: 'SUPER_ADMIN' }, JWT_SECRET, { expiresIn: '1d' });
    const headers = { Authorization: `Bearer ${token}` };

    const results: any = {};
    
    try {
        let r1 = await fetch('http://localhost:3000/api/financial/report?month=2026-06', { headers });
        results.report = { status: r1.status, body: await r1.text() };

        let r2 = await fetch('http://localhost:3000/api/expenses', { headers });
        results.expenses = { status: r2.status, body: await r2.text() };

        let r3 = await fetch('http://localhost:3000/api/balance-sheet/entries', { headers });
        results.balanceSheet = { status: r3.status, body: await r3.text() };

        let r4 = await fetch('http://localhost:3000/api/orders', { headers });
        results.orders = { status: r4.status, body: await r4.text() };
        
    } catch(e: any) {
        results.error = e.message;
    }
    
    console.log(JSON.stringify(results, null, 2));
}
debugFetch();

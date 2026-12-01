import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'catera_delights_secret_key_123';
const token = jwt.sign({ userId: 1, email: 'test@test.com', role: 'SUPER_ADMIN' }, JWT_SECRET, { expiresIn: '1d' });

async function testEndpoints() {
    const headers = { Authorization: `Bearer ${token}` };
    
    try {
        let res1 = await fetch('http://localhost:3000/api/financial/report?month=2026-06', { headers });
        console.log("report:", res1.status, await res1.text());

        let res2 = await fetch('http://localhost:3000/api/expenses', { headers });
        console.log("expenses:", res2.status, await res2.text());

        let res3 = await fetch('http://localhost:3000/api/balance-sheet/entries', { headers });
        console.log("balance-sheet:", res3.status, await res3.text());

        let res4 = await fetch('http://localhost:3000/api/orders', { headers });
        console.log("orders:", res4.status, await res4.text());
        
    } catch(e) {
        console.error(e);
    }
}
testEndpoints();

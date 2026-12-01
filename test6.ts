import jwt from 'jsonwebtoken';

export async function testPost() {
    const JWT_SECRET = process.env.JWT_SECRET || 'catera_delights_secret_key_123';
    const token = jwt.sign({ userId: 1, email: 'test@test.com', role: 'SUPER_ADMIN' }, JWT_SECRET, { expiresIn: '1d' });
    const headers = { 
        Authorization: `Bearer ${token}`
    };

    try {
        let r1 = await fetch('http://localhost:3000/api/financial/report?month=undefined', {
            headers
        });
        console.log("GET financial/report:", r1.status, await r1.text());
    } catch(e: any) {
        console.error(e.message);
    }
}
testPost();

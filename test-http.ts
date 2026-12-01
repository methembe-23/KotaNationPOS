import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'catera_delights_secret_key_123';
const token = jwt.sign({ userId: 1, email: "dubememe23@gmail.com", role: "ADMIN" }, JWT_SECRET);

async function main() {
  const headers = { Authorization: `Bearer ${token}` };
  
  const bsRes = await fetch("http://localhost:3000/api/balance-sheet/entries", { headers });
  console.log("BS status:", bsRes.status);
  if (!bsRes.ok) console.log(await bsRes.text());

  const ordRes = await fetch("http://localhost:3000/api/orders", { headers });
  console.log("Orders status:", ordRes.status);
  if (!ordRes.ok) console.log(await ordRes.text());
  
  const expRes = await fetch("http://localhost:3000/api/expenses", { headers });
  console.log("Expenses status:", expRes.status);
  
  const repRes = await fetch("http://localhost:3000/api/financial/report?month=2026-06", { headers });
  console.log("Report status:", repRes.status);
  if (!repRes.ok) console.log(await repRes.text());
  else console.log(await repRes.json());
}
main();

const fs = require('fs');
const buf = fs.readFileSync('public/CD2-192.png');
console.log(buf.slice(0, 8).toString('hex'));

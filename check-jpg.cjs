const fs = require('fs');
const buf = fs.readFileSync('public/CD2.jpg');
console.log(buf.slice(0, 4).toString('hex'));

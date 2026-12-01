const fs = require('fs');
console.log(fs.statSync('public/CD2-192.png').size);
console.log(fs.statSync('public/CD2-512.png').size);

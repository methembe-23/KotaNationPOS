const https = require('https');
https.get('https://catera-delights-914322318483.europe-west2.run.app/CD2-512.png', (res) => {
  console.log('512 status:', res.statusCode);
});
https.get('https://catera-delights-914322318483.europe-west2.run.app/CD2-192.png', (res) => {
  console.log('192 status:', res.statusCode);
});

const fs = require('fs');

function replaceInFile(file, search, replace) {
  let content = fs.readFileSync(file, 'utf8');
  content = content.replace(new RegExp(search, 'g'), replace);
  fs.writeFileSync(file, content);
}

replaceInFile('src/components/Login.tsx', '/CD3.png', '/CD2.jpg');
replaceInFile('src/components/Analytics.tsx', '/CD3.png', '/CD2.jpg');
replaceInFile('src/components/BakingOrders.tsx', '/CD3.png', '/CD2.jpg');
replaceInFile('src/components/Settings.tsx', '/CD3.png', '/CD2.jpg');
replaceInFile('src/App.tsx', '/CD3.png', '/CD2.jpg');
replaceInFile('public/manifest.json', '/CD3.png', '/CD2.jpg');
replaceInFile('index.html', '/CD3.png', '/CD2.jpg');

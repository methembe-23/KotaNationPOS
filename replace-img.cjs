const fs = require('fs');

function replaceInFile(file, search, replace) {
  let content = fs.readFileSync(file, 'utf8');
  content = content.replace(new RegExp(search, 'g'), replace);
  fs.writeFileSync(file, content);
}

replaceInFile('src/components/Login.tsx', '/CD2.jpg', '/CD3.png');
replaceInFile('src/components/POS.tsx', '/CD2.jpg', '/CD3.png');
replaceInFile('src/components/Analytics.tsx', '/CD2.jpg', '/CD3.png');
replaceInFile('src/components/BakingOrders.tsx', '/CD2.jpg', '/CD3.png');
replaceInFile('src/components/Settings.tsx', '/CD2.jpg', '/CD3.png');
replaceInFile('src/App.tsx', '/CD2.jpg', '/CD3.png');
replaceInFile('public/manifest.json', '/CD2.jpg', '/CD3.png');
replaceInFile('index.html', '/CD2.jpg', '/CD3.png');

import fs from 'fs';

const file = 'src/components/POS.tsx';
const content = fs.readFileSync(file, 'utf-8');
const lines = content.split('\n');
const fixedContent = lines.slice(0, 1136).join('\n');
fs.writeFileSync(file, fixedContent);
console.log('Fixed POS.tsx');

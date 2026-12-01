const fs = require('fs');

function fixFile(filename) {
    let content = fs.readFileSync(filename, 'utf8');

    // Remove left-over `} }` and `<div  >` formatting
    content = content.replace(/<div[^>]*\}\s*\}[\s\S]*?>/g, (match) => {
        return match.replace(/\}\s*\}/g, '');
    });
    
    content = content.replace(/<div\s+\}\s+className/g, '<div className');
    content = content.replace(/<div\s+\}\s+key/g, '<div key');

    // Some were like `<div } } key={...}` 
    content = content.replace(/<div[\s\}]*key=/g, '<div key=');
    content = content.replace(/<div[\s\}]*className=/g, '<div className=');
    
    // Check if there are other broken things
    // Let's just fix the exact `<div } }` or `<div }` 
    content = content.replace(/<div[\s\}]+>/g, '<div>');

    fs.writeFileSync(filename, content);
}

fixFile('src/components/POS.tsx');
fixFile('src/components/InventoryManager.tsx');
fixFile('src/components/BakingOrders.tsx');
fixFile('src/components/UserManagement.tsx');
fixFile('src/components/Login.tsx');
fixFile('src/components/FinanceManager.tsx');
console.log('Fixed syntax errors');

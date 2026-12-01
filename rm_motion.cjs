const fs = require('fs');

function processFile(filename) {
    let content = fs.readFileSync(filename, 'utf8');

    // Safe replace: only look within the <motion.div ...> tag
    content = content.replace(/<motion\.div([^>]*?)>/g, (match, innerProps) => {
        // Strip out framer-motion specific props
        let newProps = innerProps
            .replace(/\binitial=\{[^}]+\}/g, '')
            .replace(/\banimate=\{[^}]+\}/g, '')
            .replace(/\bexit=\{[^}]+\}/g, '')
            .replace(/\btransition=\{[^}]+\}/g, '')
            .replace(/\binitial="[^"]+"/g, '')
            .replace(/\banimate="[^"]+"/g, '')
            .replace(/\bexit="[^"]+"/g, '')
            .trim();
        return `<div ${newProps}>`;
    });
    content = content.replace(/<\/motion\.div>/g, '<\/div>');

    fs.writeFileSync(filename, content);
}

processFile('src/components/POS.tsx');
processFile('src/components/InventoryManager.tsx');
processFile('src/components/BakingOrders.tsx');
processFile('src/components/UserManagement.tsx');
processFile('src/components/Login.tsx');
processFile('src/components/FinanceManager.tsx');

function removeMotionImport(filename) {
    let content = fs.readFileSync(filename, 'utf8');
    content = content.replace(/import\s+\{([^}]+)\}\s+from\s+['"]framer-motion['"];?/g, (match, imports) => {
        // keep other imports if any, but usually it's just motion and AnimatePresence
        return ''; 
    });
    content = content.replace(/<AnimatePresence[^>]*>/g, '');
    content = content.replace(/<\/AnimatePresence>/g, '');
    fs.writeFileSync(filename, content);
}

removeMotionImport('src/components/POS.tsx');
removeMotionImport('src/components/InventoryManager.tsx');
removeMotionImport('src/components/BakingOrders.tsx');
removeMotionImport('src/components/UserManagement.tsx');
removeMotionImport('src/components/Login.tsx');
removeMotionImport('src/components/FinanceManager.tsx');

console.log('Safe replace completed.');

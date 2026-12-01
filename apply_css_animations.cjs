const fs = require('fs');

const files = [
    'src/components/POS.tsx',
    'src/components/InventoryManager.tsx',
    'src/components/BakingOrders.tsx',
    'src/components/UserManagement.tsx',
    'src/components/Login.tsx',
    'src/components/FinanceManager.tsx',
    'src/App.tsx'
];

files.forEach(filename => {
    if (!fs.existsSync(filename)) return;
    let content = fs.readFileSync(filename, 'utf8');

    // Add animate-fade to the overlay
    content = content.replace(/className="(fixed inset-0[^"]*bg-black\/[^"]*)"/g, (match, classStr) => {
        if (classStr.includes('animate-fade')) return match;
        return `className="${classStr} animate-fade"`;
    });

    // Add animate-modal to modal contents
    content = content.replace(/className="bg-white\s+(rounded-[a-z0-9]+)\s+(shadow-[a-z0-9]+)([^"]*)"/g, (match, rounded, shadow, rest) => {
        if (rest.includes('animate-modal')) return match;
        // modals usually have these shadows
        if (shadow === 'shadow-xl' || shadow === 'shadow-2xl' || shadow === 'shadow-lg') {
            return `className="bg-white ${rounded} ${shadow}${rest} animate-modal"`;
        }
        return match;
    });

    // POS modals sometimes have 'bg-white rounded-2xl w-full max-w-...'
    content = content.replace(/className="bg-white\s+(rounded-2xl)\s+(w-full[^"]*)"/g, (match, rounded, rest) => {
        if (rest.includes('animate-modal')) return match;
        return `className="bg-white ${rounded} ${rest} animate-modal"`;
    });
    
    // Add animate-list-item to tr elements in POS and lists
    content = content.replace(/<tr key=\{tx\.id\}\s+className="(hover:bg-[^"]*)"/g, '<tr key={tx.id} className="$1 animate-list-item"');
    
    fs.writeFileSync(filename, content);
});

console.log('Applied CSS animations to modals');

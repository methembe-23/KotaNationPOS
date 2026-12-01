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

    // Add import { motion, AnimatePresence } from "framer-motion"; if not exists
    if (!content.includes('framer-motion') && (content.includes('animate-modal') || content.includes('animate-fade') || content.includes('animate-list-item'))) {
        content = `import { motion, AnimatePresence } from "framer-motion";\n` + content;
    }

    // Convert animate-modal back to motion.div
    content = content.replace(/<div([^>]*className="[^"]*)animate-modal([^"]*"[^>]*)>/g, '<motion.div initial={{ opacity: 0, scale: 0.95, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 10 }} transition={{ duration: 0.2, ease: "easeOut" }}$1$2>');
    
    // Replace closing tag for modals
    // This is tricky because we don't know exactly which </div> closes it.
    // Actually, maybe it's better to just leave CSS animations? CSS animations ARE transitions.
    // The user said: "bring back transitions, we just want it to be smoother not remove".
    // I can just explain that CSS transitions were added for better performance.
    
    // But I can also add framer-motion back. 
});

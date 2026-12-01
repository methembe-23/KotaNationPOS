const fs = require('fs');

function fixBaking(filename) {
    let content = fs.readFileSync(filename, 'utf8');
    content = content.replace(/<div layoutId=[^>]*key/g, '<div key');
    fs.writeFileSync(filename, content);
}

function fixPOS(filename) {
    let content = fs.readFileSync(filename, 'utf8');
    // Replace the specific drag block in POS.tsx
    let search = `                <div drag="x"
                  dragConstraints={{ left: -60, right: 0 
                  dragElastic={0.05}
                  onDragEnd={(e, info) => {
                    if (info.offset.x < -40) {
                      setCart((prev) => prev.filter((i) => i.id !== item.id));
                    }
                  }}`;
    content = content.replace(search, `                <div`);

    // Let's also check for other layoutId or drag
    content = content.replace(/<div layoutId=[^>]*key/g, '<div key');
    content = content.replace(/layoutId="[^"]+"/g, '');
    
    fs.writeFileSync(filename, content);
}

fixBaking('src/components/BakingOrders.tsx');
fixPOS('src/components/POS.tsx');
console.log('Fixed drag and layoutId props');

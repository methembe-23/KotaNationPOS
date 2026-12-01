const imageSize = require('image-size');
const sizeOf = imageSize.imageSize || imageSize.default || imageSize;
const fs = require('fs');

const files = ['/app/applet/public/CD2.jpg', '/app/applet/public/CD2.png', '/app/applet/public/CD2-192.png', '/app/applet/public/CD2-512.png'];

files.forEach(f => {
    if (fs.existsSync(f)) {
        const dimensions = sizeOf(f);
        console.log(`${f}: ${dimensions.width}x${dimensions.height}`);
    } else {
        console.log(`${f}: NOT FOUND`);
    }
});

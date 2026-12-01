const { Jimp } = require('jimp');
const fs = require('fs');

async function main() {
  try {
    const image = await Jimp.read('public/NATION.png');
    
    // Resize to fit 58mm thermal printer width (384 dots max -> 200px centered is crisp and clear)
    image.resize({ w: 200 });
    
    // Make sure width is a multiple of 8
    const width = Math.floor(image.bitmap.width / 8) * 8;
    image.crop({ x: 0, y: 0, w: width, h: image.bitmap.height });
    const height = image.bitmap.height;
    
    // Convert to monochrome (grayscale and threshold)
    image.greyscale();
    
    const xL = (width / 8) % 256;
    const xH = Math.floor((width / 8) / 256);
    const yL = height % 256;
    const yH = Math.floor(height / 256);
    
    const bytes = [];
    
    // GS v 0 raster command: 
    // 1D 76 30 m xL xH yL yH d1...dk
    // m=0 (normal mode)
    bytes.push(0x1D, 0x76, 0x30, 0, xL, xH, yL, yH);
    
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x += 8) {
        let b = 0;
        for (let i = 0; i < 8; i++) {
          // getPixelColor returns RGBA in Jimp v0.16.x or object in v1?
          // Using Jimp API... let's just use Jimp v1 methods or standard getPixelColor
          const color = image.getPixelColor(x + i, y);
          // Wait, Jimp v1?
          // Let's use image.bitmap.data for direct access
          const idx = (width * y + (x + i)) << 2;
          const r = image.bitmap.data[idx + 0];
          const g = image.bitmap.data[idx + 1];
          const bl = image.bitmap.data[idx + 2];
          const a = image.bitmap.data[idx + 3];
          
          let brightness = (r + g + bl) / 3;
          if (a < 128) {
             brightness = 255; // transparent is white
          }
          if (brightness < 128) { // Assuming white background and pink/gold logo, threshold < 128 will give dark parts
             b |= (1 << (7 - i)); // Black pixel = 1
          }
        }
        bytes.push(b);
      }
    }
    
    const b64 = Buffer.from(bytes).toString('base64');
    fs.writeFileSync('src/lib/logoEscPos.ts', `export const logoEscPosBase64 = "${b64}";\n`);
    console.log("Generated ESC/POS logo in src/lib/logoEscPos.ts");
  } catch(e) {
    console.error(e);
  }
}

main();

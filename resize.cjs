const { Jimp } = require('jimp');

async function main() {
  try {
    const image = await Jimp.read('public/CD2.jpg');
    
    const img192 = image.clone();
    img192.resize({ w: 192, h: 192 });
    await img192.write('public/CD2-192.png');
    
    const img512 = image.clone();
    img512.resize({ w: 512, h: 512 });
    await img512.write('public/CD2-512.png');
    
    console.log("Images generated successfully!");
  } catch(e) {
    console.error("Error:", e);
  }
}

main();

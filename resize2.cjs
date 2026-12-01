const { Jimp } = require('jimp');

async function main() {
  try {
    const image = await Jimp.read('public/CD2.jpg');
    await image.write('public/CD2.png');
    console.log("CD2.png generated successfully!");
  } catch(e) {
    console.error("Error:", e);
  }
}

main();

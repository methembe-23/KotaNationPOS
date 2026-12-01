const { Jimp } = require('jimp');

async function resize() {
    try {
        console.log("Reading CD2.jpg");
        const image = await Jimp.read('/app/applet/public/CD2.jpg');
        console.log("Read success. Dimensions:", image.bitmap.width, "x", image.bitmap.height);
        
        await image.clone().resize({ w: 192, h: 192 }).write('/app/applet/public/CD2-192.png');
        console.log("Wrote CD2-192.png");
        
        await image.clone().resize({ w: 512, h: 512 }).write('/app/applet/public/CD2-512.png');
        console.log("Wrote CD2-512.png");
    } catch (e) {
        console.error("Error:", e);
    }
}
resize();

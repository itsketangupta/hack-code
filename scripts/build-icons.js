"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const sizes = [16, 24, 32, 48, 64, 128, 256, 1024];
const androidSizes = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };

async function main() {
  const svg = (await fs.readFile(path.join(root, "icon.svg"), "utf8"))
    .replace(/\sfilter="url\(#filter\d+_[a-z]+\)"/g, "");
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "msedge", headless: true });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    async function render(size) {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<html><head><style>html,body{margin:0;background:transparent}svg{display:block;width:100vw;height:100vh}</style></head><body>${svg}</body></html>`);
      return page.screenshot({ omitBackground: true });
    }
    const iconDir = path.join(root, "native", "icons");
    await fs.mkdir(iconDir, { recursive: true });
    const images = new Map();
    for (const size of sizes) images.set(size, await render(size));
    await fs.writeFile(path.join(iconDir, "hack-code.png"), images.get(1024));
    const icoSizes = sizes.filter((size) => size <= 256);
    const header = Buffer.alloc(6 + icoSizes.length * 16);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(icoSizes.length, 4);
    let offset = header.length;
    icoSizes.forEach((size, index) => {
      const image = images.get(size);
      const pos = 6 + index * 16;
      header[pos] = size === 256 ? 0 : size;
      header[pos + 1] = header[pos];
      header.writeUInt16LE(1, pos + 4);
      header.writeUInt16LE(32, pos + 6);
      header.writeUInt32LE(image.length, pos + 8);
      header.writeUInt32LE(offset, pos + 12);
      offset += image.length;
    });
    await fs.writeFile(path.join(iconDir, "hack-code.ico"), Buffer.concat([header, ...icoSizes.map((size) => images.get(size))]));
    for (const [density, size] of Object.entries(androidSizes)) {
      const dir = path.join(root, "native", "android", "app", "src", "main", "res", `mipmap-${density}`);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "hack_code.png"), await render(size));
    }
    console.log("Native icons generated.");
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

#!/usr/bin/env node
// Deterministic generator for original Hippo Code brand SVG, PNG, ICO, and manifest assets.
// Uses pure Node built-ins (zlib + CRC32) with supersampled SDF anti-aliasing so builds need no native image bindings.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

const REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
const OUT_DIR = NodePath.join(REPO_ROOT, "hippo/brand/assets");

const HIPPO_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none">
  <defs>
    <linearGradient id="hippo-bg" x1="64" y1="32" x2="448" y2="480" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1E293B" />
      <stop offset="100%" stop-color="#0B1120" />
    </linearGradient>
    <linearGradient id="hippo-head" x1="256" y1="120" x2="256" y2="340" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#818CF8" />
      <stop offset="100%" stop-color="#6366F1" />
    </linearGradient>
    <linearGradient id="hippo-snout" x1="256" y1="244" x2="256" y2="404" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#E0E7FF" />
      <stop offset="100%" stop-color="#C7D2FE" />
    </linearGradient>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="112" fill="url(#hippo-bg)" stroke="#334155" stroke-width="12" />
  <circle cx="164" cy="146" r="42" fill="#6366F1" />
  <circle cx="348" cy="146" r="42" fill="#6366F1" />
  <circle cx="164" cy="146" r="22" fill="#A5B4FC" />
  <circle cx="348" cy="146" r="22" fill="#A5B4FC" />
  <rect x="132" y="138" width="248" height="190" rx="92" fill="url(#hippo-head)" />
  <circle cx="196" cy="212" r="18" fill="#0F172A" />
  <circle cx="316" cy="212" r="18" fill="#0F172A" />
  <circle cx="202" cy="206" r="6" fill="#FFFFFF" />
  <circle cx="322" cy="206" r="6" fill="#FFFFFF" />
  <rect x="104" y="246" width="304" height="156" rx="76" fill="url(#hippo-snout)" />
  <ellipse cx="194" cy="316" rx="20" ry="26" fill="#1E1B4B" />
  <ellipse cx="318" cy="316" rx="20" ry="26" fill="#1E1B4B" />
</svg>
`;

const MANIFEST_WEBMANIFEST = {
  id: "/",
  name: "Hippo Code",
  short_name: "Hippo Code",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#0b1120",
  theme_color: "#0b1120",
  icons: [
    {
      src: "/favicon-32x32.png",
      sizes: "32x32",
      type: "image/png",
    },
    {
      src: "/apple-touch-icon.png",
      sizes: "180x180",
      type: "image/png",
    },
    {
      src: "/icon-192x192.png",
      sizes: "192x192",
      type: "image/png",
      purpose: "any",
    },
    {
      src: "/icon-512x512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "any",
    },
  ],
};

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mixRgb(c1, c2, t) {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}

function blendOver(dstR, dstG, dstB, dstA, srcR, srcG, srcB, srcA) {
  const a = clamp01(srcA);
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return [0, 0, 0, 0];
  const r = (srcR * a + dstR * dstA * (1 - a)) / outA;
  const g = (srcG * a + dstG * dstA * (1 - a)) / outA;
  const b = (srcB * a + dstB * dstA * (1 - a)) / outA;
  return [r, g, b, outA];
}

function sdCircle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r;
}

function sdEllipse(px, py, cx, cy, rx, ry) {
  const dx = (px - cx) / rx;
  const dy = (py - cy) / ry;
  return (Math.hypot(dx, dy) - 1) * Math.min(rx, ry);
}

function sdRoundBox(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function coverageFromSdf(dist, aaWidth) {
  return clamp01(0.5 - dist / aaWidth);
}

function sampleHippoPixel(nx, ny, aaWidth) {
  // Coordinates in 512x512 virtual canvas.
  const x = nx * 512;
  const y = ny * 512;

  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;

  const paint = (cov, rgb) => {
    if (cov <= 0) return;
    [r, g, b, a] = blendOver(r, g, b, a, rgb[0], rgb[1], rgb[2], cov);
  };

  // Outer badge + subtle slate stroke
  const bgDist = sdRoundBox(x, y, 256, 256, 240, 240, 112);
  const bgGradT = clamp01(((x - 64) * 0.8 + (y - 32)) / 780);
  const bgColor = mixRgb([30, 41, 59], [11, 17, 32], bgGradT);
  paint(coverageFromSdf(bgDist, aaWidth), bgColor);

  const borderDist = Math.abs(bgDist + 3) - 6;
  const borderCov = coverageFromSdf(borderDist, aaWidth) * coverageFromSdf(bgDist - 2, aaWidth);
  paint(borderCov * 0.9, [51, 65, 85]);

  const earLeft = sdCircle(x, y, 164, 146, 42);
  const earRight = sdCircle(x, y, 348, 146, 42);
  paint(coverageFromSdf(Math.min(earLeft, earRight), aaWidth), [99, 102, 241]);

  const innerEarLeft = sdCircle(x, y, 164, 146, 22);
  const innerEarRight = sdCircle(x, y, 348, 146, 22);
  paint(coverageFromSdf(Math.min(innerEarLeft, innerEarRight), aaWidth), [165, 180, 252]);

  // Upper cranium
  const headDist = sdRoundBox(x, y, 256, 233, 124, 95, 92);
  const headT = clamp01((y - 138) / 190);
  paint(coverageFromSdf(headDist, aaWidth), mixRgb([129, 140, 248], [99, 102, 241], headT));

  // Eyes + specular highlight
  const eyeLeft = sdCircle(x, y, 196, 212, 18);
  const eyeRight = sdCircle(x, y, 316, 212, 18);
  paint(coverageFromSdf(Math.min(eyeLeft, eyeRight), aaWidth), [15, 23, 42]);

  const glintLeft = sdCircle(x, y, 202, 206, 6);
  const glintRight = sdCircle(x, y, 322, 206, 6);
  paint(coverageFromSdf(Math.min(glintLeft, glintRight), aaWidth), [255, 255, 255]);

  // Broad hippo snout
  const snoutDist = sdRoundBox(x, y, 256, 324, 152, 78, 76);
  const snoutT = clamp01((y - 246) / 156);
  paint(coverageFromSdf(snoutDist, aaWidth), mixRgb([224, 231, 255], [199, 210, 254], snoutT));

  const nostrilLeft = sdEllipse(x, y, 194, 316, 20, 26);
  const nostrilRight = sdEllipse(x, y, 318, 316, 20, 26);
  paint(coverageFromSdf(Math.min(nostrilLeft, nostrilRight), aaWidth), [30, 27, 75]);

  return [
    Math.round(clamp01(r / 255) * 255),
    Math.round(clamp01(g / 255) * 255),
    Math.round(clamp01(b / 255) * 255),
    Math.round(clamp01(a) * 255),
  ];
}

function renderRgba(size) {
  const data = Buffer.alloc(size * size * 4);
  const subSamples = size <= 32 ? 4 : 2;
  const aaWidth = (512 / size) * 1.1;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;
      for (let sy = 0; sy < subSamples; sy += 1) {
        for (let sx = 0; sx < subSamples; sx += 1) {
          const nx = (px + (sx + 0.5) / subSamples) / size;
          const ny = (py + (sy + 0.5) / subSamples) / size;
          const [sr, sg, sb, sa] = sampleHippoPixel(nx, ny, aaWidth);
          const alphaNorm = sa / 255;
          accR += sr * alphaNorm;
          accG += sg * alphaNorm;
          accB += sb * alphaNorm;
          accA += sa;
        }
      }
      const total = subSamples * subSamples;
      const avgA = accA / total;
      const outIdx = (py * size + px) * 4;
      if (avgA > 0) {
        const alphaNorm = avgA / 255;
        data[outIdx] = Math.min(255, Math.round(accR / total / alphaNorm));
        data[outIdx + 1] = Math.min(255, Math.round(accG / total / alphaNorm));
        data[outIdx + 2] = Math.min(255, Math.round(accB / total / alphaNorm));
        data[outIdx + 3] = Math.min(255, Math.round(avgA));
      } else {
        data[outIdx] = 0;
        data[outIdx + 1] = 0;
        data[outIdx + 2] = 0;
        data[outIdx + 3] = 0;
      }
    }
  }
  return data;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(size, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const idat = NodeZlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function encodeIco(entries) {
  // Modern multi-size ICO wrapping PNG payloads (supported by all browsers & OS loaders).
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(entries.length, 4);

  const dirSize = 16 * entries.length;
  let offset = 6 + dirSize;
  const dirEntries = [];
  const payloads = [];

  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = size >= 256 ? 0 : size;
    dir[1] = size >= 256 ? 0 : size;
    dir[2] = 0; // palette count
    dir[3] = 0; // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    payloads.push(png);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...payloads]);
}

NodeFS.mkdirSync(OUT_DIR, { recursive: true });
NodeFS.writeFileSync(NodePath.join(OUT_DIR, "hippo-mark.svg"), HIPPO_MARK_SVG, "utf8");
NodeFS.writeFileSync(
  NodePath.join(OUT_DIR, "manifest.webmanifest"),
  `${JSON.stringify(MANIFEST_WEBMANIFEST, null, 2)}\n`,
  "utf8",
);

const png16 = encodePng(16, renderRgba(16));
const png32 = encodePng(32, renderRgba(32));
const png48 = encodePng(48, renderRgba(48));
const png180 = encodePng(180, renderRgba(180));
const png192 = encodePng(192, renderRgba(192));
const png512 = encodePng(512, renderRgba(512));

NodeFS.writeFileSync(NodePath.join(OUT_DIR, "favicon-16x16.png"), png16);
NodeFS.writeFileSync(NodePath.join(OUT_DIR, "favicon-32x32.png"), png32);
NodeFS.writeFileSync(NodePath.join(OUT_DIR, "apple-touch-icon.png"), png180);
NodeFS.writeFileSync(NodePath.join(OUT_DIR, "icon-192x192.png"), png192);
NodeFS.writeFileSync(NodePath.join(OUT_DIR, "icon-512x512.png"), png512);
NodeFS.writeFileSync(
  NodePath.join(OUT_DIR, "favicon.ico"),
  encodeIco([
    { size: 16, png: png16 },
    { size: 32, png: png32 },
    { size: 48, png: png48 },
  ]),
);

console.log(`Generated Hippo Code brand assets in ${OUT_DIR}`);

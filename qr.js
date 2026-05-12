"use strict";

const VERSION = 5;
const SIZE = VERSION * 4 + 17;
const DATA_CODEWORDS = 86;
const BLOCK_COUNT = 2;
const DATA_CODEWORDS_PER_BLOCK = 43;
const EC_CODEWORDS_PER_BLOCK = 24;
const MAX_BYTE_LENGTH = 84;

const EXP = new Array(512);
const LOG = new Array(256);

let value = 1;
for (let index = 0; index < 255; index += 1) {
  EXP[index] = value;
  LOG[value] = index;
  value <<= 1;
  if (value & 0x100) value ^= 0x11d;
}
for (let index = 255; index < EXP.length; index += 1) {
  EXP[index] = EXP[index - 255];
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function polyMul(a, b) {
  const out = new Array(a.length + b.length - 1).fill(0);
  for (let i = 0; i < a.length; i += 1) {
    for (let j = 0; j < b.length; j += 1) {
      out[i + j] ^= gfMul(a[i], b[j]);
    }
  }
  return out;
}

function generatorPoly(degree) {
  let poly = [1];
  for (let index = 0; index < degree; index += 1) {
    poly = polyMul(poly, [1, EXP[index]]);
  }
  return poly;
}

const EC_GENERATOR = generatorPoly(EC_CODEWORDS_PER_BLOCK);

function reedSolomon(data) {
  const result = [...data, ...new Array(EC_CODEWORDS_PER_BLOCK).fill(0)];
  for (let index = 0; index < data.length; index += 1) {
    const factor = result[index];
    if (factor === 0) continue;
    for (let genIndex = 0; genIndex < EC_GENERATOR.length; genIndex += 1) {
      result[index + genIndex] ^= gfMul(EC_GENERATOR[genIndex], factor);
    }
  }
  return result.slice(data.length);
}

function pushBits(bits, number, length) {
  for (let offset = length - 1; offset >= 0; offset -= 1) {
    bits.push((number >>> offset) & 1);
  }
}

function encodeData(text) {
  const bytes = [...Buffer.from(String(text), "utf8")];
  if (bytes.length > MAX_BYTE_LENGTH) {
    throw new Error(`QR text is too long; max ${MAX_BYTE_LENGTH} UTF-8 bytes`);
  }

  const bits = [];
  pushBits(bits, 0b0100, 4);
  pushBits(bits, bytes.length, 8);
  for (const byte of bytes) pushBits(bits, byte, 8);

  const capacityBits = DATA_CODEWORDS * 8;
  const terminator = Math.min(4, capacityBits - bits.length);
  for (let index = 0; index < terminator; index += 1) bits.push(0);
  while (bits.length % 8) bits.push(0);

  const codewords = [];
  for (let index = 0; index < bits.length; index += 8) {
    let byte = 0;
    for (let offset = 0; offset < 8; offset += 1) {
      byte = (byte << 1) | bits[index + offset];
    }
    codewords.push(byte);
  }

  const pads = [0xec, 0x11];
  let padIndex = 0;
  while (codewords.length < DATA_CODEWORDS) {
    codewords.push(pads[padIndex % 2]);
    padIndex += 1;
  }

  return codewords;
}

function interleave(codewords) {
  const dataBlocks = [];
  const ecBlocks = [];

  for (let block = 0; block < BLOCK_COUNT; block += 1) {
    const start = block * DATA_CODEWORDS_PER_BLOCK;
    const dataBlock = codewords.slice(start, start + DATA_CODEWORDS_PER_BLOCK);
    dataBlocks.push(dataBlock);
    ecBlocks.push(reedSolomon(dataBlock));
  }

  const out = [];
  for (let index = 0; index < DATA_CODEWORDS_PER_BLOCK; index += 1) {
    for (const block of dataBlocks) out.push(block[index]);
  }
  for (let index = 0; index < EC_CODEWORDS_PER_BLOCK; index += 1) {
    for (const block of ecBlocks) out.push(block[index]);
  }

  return out;
}

function makeMatrix() {
  return {
    modules: Array.from({ length: SIZE }, () => new Array(SIZE).fill(false)),
    reserved: Array.from({ length: SIZE }, () => new Array(SIZE).fill(false)),
  };
}

function inBounds(x, y) {
  return x >= 0 && y >= 0 && x < SIZE && y < SIZE;
}

function setModule(matrix, x, y, dark, reserve = true) {
  if (!inBounds(x, y)) return;
  matrix.modules[y][x] = Boolean(dark);
  if (reserve) matrix.reserved[y][x] = true;
}

function addFinder(matrix, x, y) {
  for (let dy = -1; dy <= 7; dy += 1) {
    for (let dx = -1; dx <= 7; dx += 1) {
      const xx = x + dx;
      const yy = y + dy;
      if (!inBounds(xx, yy)) continue;

      const inside = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
      const dark =
        inside &&
        (dx === 0 ||
          dx === 6 ||
          dy === 0 ||
          dy === 6 ||
          (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
      setModule(matrix, xx, yy, dark);
    }
  }
}

function addAlignment(matrix, centerX, centerY) {
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const distance = Math.max(Math.abs(dx), Math.abs(dy));
      setModule(matrix, centerX + dx, centerY + dy, distance !== 1);
    }
  }
}

function addFunctionPatterns(matrix) {
  addFinder(matrix, 0, 0);
  addFinder(matrix, SIZE - 7, 0);
  addFinder(matrix, 0, SIZE - 7);
  addAlignment(matrix, 30, 30);

  for (let index = 8; index < SIZE - 8; index += 1) {
    const dark = index % 2 === 0;
    setModule(matrix, index, 6, dark);
    setModule(matrix, 6, index, dark);
  }

  for (let index = 0; index <= 8; index += 1) {
    if (index !== 6) {
      setModule(matrix, 8, index, false);
      setModule(matrix, index, 8, false);
    }
  }
  for (let index = 0; index < 8; index += 1) {
    setModule(matrix, SIZE - 1 - index, 8, false);
    setModule(matrix, 8, SIZE - 1 - index, false);
  }

  setModule(matrix, 8, VERSION * 4 + 9, true);
}

function maskBit(x, y) {
  return (x + y) % 2 === 0;
}

function addData(matrix, codewords) {
  const bits = [];
  for (const codeword of codewords) pushBits(bits, codeword, 8);

  let bitIndex = 0;
  let upward = true;
  for (let right = SIZE - 1; right >= 1; right -= 2) {
    if (right === 6) right -= 1;

    for (let vertical = 0; vertical < SIZE; vertical += 1) {
      const y = upward ? SIZE - 1 - vertical : vertical;
      for (let column = 0; column < 2; column += 1) {
        const x = right - column;
        if (matrix.reserved[y][x]) continue;

        const bit = bitIndex < bits.length ? bits[bitIndex] : 0;
        bitIndex += 1;
        setModule(matrix, x, y, Boolean(bit) !== maskBit(x, y));
      }
    }

    upward = !upward;
  }
}

function bchFormatBits(formatData) {
  let value = formatData << 10;
  const generator = 0x537;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((value >>> bit) & 1) value ^= generator << (bit - 10);
  }
  return ((formatData << 10) | value) ^ 0x5412;
}

function addFormatInfo(matrix) {
  const ecLevelM = 0b00;
  const mask0 = 0b000;
  const bits = bchFormatBits((ecLevelM << 3) | mask0);

  for (let index = 0; index < 15; index += 1) {
    const dark = ((bits >>> index) & 1) === 1;

    if (index < 6) setModule(matrix, 8, index, dark);
    else if (index < 8) setModule(matrix, 8, index + 1, dark);
    else setModule(matrix, 8, 14 - index, dark);

    if (index < 8) setModule(matrix, SIZE - 1 - index, 8, dark);
    else setModule(matrix, 8, SIZE - 15 + index, dark);
  }
}

function qrMatrix(text) {
  const codewords = interleave(encodeData(text));
  const matrix = makeMatrix();
  addFunctionPatterns(matrix);
  addData(matrix, codewords);
  addFormatInfo(matrix);
  return matrix.modules;
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function qrSvg(text, { quiet = 4 } = {}) {
  const modules = qrMatrix(text);
  const dimension = SIZE + quiet * 2;
  const rects = [];

  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      if (modules[y][x]) rects.push(`M${x + quiet},${y + quiet}h1v1h-1z`);
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dimension} ${dimension}" role="img" aria-label="${escapeXml(text)}" shape-rendering="crispEdges">`,
    `<rect width="${dimension}" height="${dimension}" fill="#fff"/>`,
    `<path d="${rects.join("")}" fill="#000"/>`,
    `</svg>`,
  ].join("");
}

module.exports = { qrSvg, qrMatrix };

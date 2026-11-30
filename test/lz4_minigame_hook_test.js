// The Tropical and Glacier LZ4 helper converts outgoing ghosts in minigames as well as Playdates.
// node test/lz4_minigame_hook_test.js [stock Tropical or Glacier ROM]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../device/rom-patches/experimental-lz4/patch.js');

const helper = fs.readFileSync(path.join(__dirname, '../device/rom-patches/experimental-lz4/helper.bin'));
const xip = offset => 0x100F7000 + offset;
function branchTarget(bytes, at, address) {
  const h1 = bytes.readUInt16LE(at), h2 = bytes.readUInt16LE(at + 2);
  assert.equal(h1 & 0xF800, 0xF000);
  assert.equal(h2 & 0xD000, 0x9000, 'b.w');
  const s = (h1 >> 10) & 1, i1 = ~((h2 >> 13) & 1 ^ s) & 1, i2 = ~((h2 >> 11) & 1 ^ s) & 1;
  let imm = s << 24 | i1 << 23 | i2 << 22 | (h1 & 0x3FF) << 12 | (h2 & 0x7FF) << 1;
  if (s) imm -= 1 << 25;
  return address + 4 + imm;
}

assert.equal(helper.toString('latin1', 0x104, 0x108), 'PLPD');
assert.equal(helper.toString('latin1', 0x118, 0x11C), 'PLMG');
// Each replayed minigame prologue resumes right after the four replaced bytes.
assert.equal(helper.readUInt32LE(0x11C), 0xB086B580);
assert.equal(branchTarget(helper, 0x120, xip(0x120)), 0x1008DDD4);
assert.equal(helper.readUInt32LE(0x124), 0xB086B580);
assert.equal(branchTarget(helper, 0x128, xip(0x128)), 0x1008DE88);
for (const name of ['helper-gen1.bin', 'helper-jade.bin']) {
  const legacy = fs.readFileSync(path.join(__dirname, '../device/rom-patches/experimental-lz4', name));
  assert(!legacy.includes(Buffer.from('PLMG')), name + ' has no minigame callbacks to hook');
}

if (process.argv[2]) {
  const stock = new Uint8Array(fs.readFileSync(process.argv[2]));
  const installed = L.patch(stock, L.embedded(stock), null, false).rom;
  assert(L.isInstalled(installed) && !L.updateNeeded(installed));
  for (const [site, entry] of [[0x9EDD0, 0x110], [0x9EE84, 0x114]])
    assert.equal(branchTarget(Buffer.from(installed), site, 0x10000000 + site - 0x11000), xip(entry));
  // A ROM from the previous helper has no minigame branches and is refreshed on export.
  const previous = new Uint8Array(installed);
  previous.set(stock.subarray(0x9EDD0, 0x9EDD4), 0x9EDD0);
  previous.set(stock.subarray(0x9EE84, 0x9EE88), 0x9EE84);
  assert(L.updateNeeded(previous));
  assert.deepEqual(Buffer.from(L.refresh(previous, L.embedded(previous))), Buffer.from(installed));
  // Only ROMs that store LZ4 cells take the update.
  const C = require('../src/core.js');
  assert(L.usesLz4(installed) && !L.usesLz4(stock));
  const restored = new Uint8Array(previous);
  const length = C.arcParse(stock, C.ASSET_BASE).length;
  restored.set(stock.subarray(C.ASSET_BASE, C.ASSET_BASE + length), C.ASSET_BASE);
  assert(L.isInstalled(restored) && !L.usesLz4(restored) && !L.updateNeeded(restored));
  const kept = L.refresh(restored, L.embedded(restored));
  assert.deepEqual(Buffer.from(kept.subarray(0x9EDD0, 0x9EDD4)), Buffer.from(stock.subarray(0x9EDD0, 0x9EDD4)));
  assert.deepEqual(Buffer.from(kept.subarray(0x9EE84, 0x9EE88)), Buffer.from(stock.subarray(0x9EE84, 0x9EE88)));
}
console.log('PASS: LZ4 helper hooks both minigame senders' + (process.argv[2] ? ' and installs on the given ROM' : ''));

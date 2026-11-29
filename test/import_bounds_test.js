const assert = require('node:assert/strict');
const { test } = require('node:test');
const { arcBuild, arcParse, packJoin, packSplit, zipBuild, zipRead } = require('../src/core');

test('ARC directories and sprite indexes fit their enclosing data', () => {
  const original = Uint8Array.of(1, 2, 3, 4);
  const arc = arcBuild([original]);
  assert.equal(arcParse(arc, 0).ents.length, 1);
  const count = arc.slice();
  new DataView(count.buffer).setUint32(12, 10, true);
  assert.throws(() => arcParse(count, 0), /directory/);
  assert.throws(() => arcParse(arc.subarray(0, -1), 0), /directory/);
  const sharedRange = arcBuild([original, original]);
  const directory = new DataView(sharedRange.buffer);
  directory.setUint32(28, 8, true);
  assert.throws(() => arcParse(sharedRange, 0), /entry bounds/);

  const pack = packJoin([original, original]);
  assert.deepEqual(packSplit(pack), [original, original]);
  const index = pack.slice();
  new DataView(index.buffer).setUint32(4, 4, true);
  assert.throws(() => packSplit(index), /entry bounds/);
});

test('ZIP validates sizes and checksums and skips unneeded entries before decoding', async () => {
  const wanted = { name: 'sprite.png', data: Uint8Array.of(1, 2, 3, 4) };
  const extra = { name: 'extra.dat', data: Uint8Array.of(5, 6, 7, 8) };
  const zip = zipBuild([wanted, extra]);
  const limits = { bytes: zip.length, entries: 2, memberBytes: 4 };
  assert.deepEqual(await zipRead(zip), [wanted, extra]);
  assert.deepEqual(await zipRead(zip, null, limits, name => name === wanted.name), [wanted]);
  await assert.rejects(zipRead(zip, null, { ...limits, memberBytes: 3 }), /limit/);
  await assert.rejects(zipRead(zip, null, { ...limits, entries: 1 }), /limit/);
  const corrupt = zip.slice();
  corrupt[30 + wanted.name.length] ^= 1;
  await assert.rejects(zipRead(corrupt), /Invalid ZIP entry/);
  await assert.rejects(zipRead(zip.subarray(0, -1)), /not a ZIP/);
});

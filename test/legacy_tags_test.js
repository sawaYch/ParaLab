// ParaLab 0.2.179 renamed its PMX and PXML markers to PL. Check that new files use
// the new markers and that files from 0.2.178 and earlier are still read.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../src/feld.js');
const S = require('../src/saves.js');
const ML = require('../src/mylab.js');
const V = require('../src/visit.js');

const text = value => Buffer.from(value, 'latin1');
const root = path.join(__dirname, '..');

test('reads Menu version and build tags written before and after the rename', () => {
  const menu = (tag) => Uint8Array.from(Buffer.concat([Buffer.alloc(64), text(tag + '\0'), Buffer.alloc(64)]));
  assert.equal(F.menuVersion(menu('PLVER:0.2.179'), 0, 200), '0.2.179');
  assert.equal(F.menuVersion(menu('PMXVER:0.2.178'), 0, 200), '0.2.178');
  for (const tag of ['PLBLD:0.2.179', 'PMXBLD:0.2.178']) {
    const artifact = Buffer.alloc(96);
    artifact.write(tag, 64);
    assert.equal(F.menuPayload(Uint8Array.from(artifact)).length, 64, tag);
  }
});

test('Paradise backups carry PLBE and still accept the PMXE trailer', () => {
  const page = new Uint8Array(0x1000).fill(7);
  const pages = new Map([[S.region(1)[0], page]]);
  const backup = S.paraEncode(pages, 1, null, 1234);
  const trailer = backup.length - 16;
  assert.equal(Buffer.from(backup.subarray(trailer, trailer + 4)).toString('latin1'), 'PLBE');
  assert.equal(S.paraDecode(backup).edition, 1);
  backup.set(text('PMXE'), trailer);
  assert.equal(S.paraDecode(backup).edition, 1);
});

test('My Lab save backups use PLMLSAVE and still read PXMLSAVE', () => {
  const page = new Uint8Array(0x1000);
  page.fill(3, 8);
  const backup = ML.saveBackup(page, V);
  assert.equal(Buffer.from(backup.subarray(0, 8)).toString('latin1'), 'PLMLSAVE');
  const current = ML.readBackup(backup, V);
  backup.set(text('PXMLSAVE'));
  assert.deepEqual(ML.readBackup(backup, V), current);
  backup.set(text('PMXLSAVE'));
  assert.throws(() => ML.readBackup(backup, V), /Invalid My Lab save backup/);
});

test('My Lab on Paradise port marker is recognized in both spellings', () => {
  const rom = new Uint8Array(0x1000000).fill(0xFF);
  for (const marker of ['PLMLABP1', 'PXMLABP1']) {
    rom.set(text(marker), ML.PARADISE_PORT_MARKER_OFFSET);
    assert.equal(ML.hasParadisePortMarker(rom), true, marker);
  }
  rom.set(text('PXMLABP2'), ML.PARADISE_PORT_MARKER_OFFSET);
  assert.equal(ML.hasParadisePortMarker(rom), false);
});

test('release device binaries no longer write the old markers', () => {
  // Readers may keep the old values as comparisons; writers must not emit old tags.
  const read = name => fs.readFileSync(path.join(root, name));
  for (const name of ['device/menu/feld.bin', 'device/menu/feldc.bin', 'device/menu/feld-mylab.bin', 'device/menu/feld-mylab-paradise.bin']) {
    const menu = read(name);
    assert(menu.includes(text('PLVER:')) && !menu.includes(text('PMXVER:')), name + ' version tag');
    assert(!menu.includes(text('PMXFONT')) && !menu.includes(text('PMXBLD:')), name + ' font and build tags');
    for (const word of ['PMXL', 'PMXM', 'PMXR', 'PMXS', 'PMXF']) assert(!menu.includes(text(word)), name + ' ' + word);
  }
  const stub = read('device/menu/stub_feld_tpl.bin');
  for (const word of ['PMXL', 'PMXM', 'PMXR']) assert(!stub.includes(text(word)), 'stub ' + word);
  assert(read('device/menu/feld-mylab-hook.bin').includes(text('PLMLCOLD')));
  for (const name of ['device/flash-tool/flashapp.bin', 'device/flash-tool/flashapp-mylab.bin', 'device/flash-tool/flashapp-mylab-bootstrap.bin',
    'device/flash-tool/flashapp-mylab-read-only.bin', 'device/flash-tool/flashapp-mylab-paradise.bin']) {
    const tool = read(name);
    assert(tool.includes(text('PLMLVER1')) && !tool.includes(text('PXMLVER1')), name);
    for (const capability of ['PXMLSD01', 'PXMLBS01', 'PXMLRO01']) assert(!tool.includes(text(capability)), name + ' ' + capability);
  }
});

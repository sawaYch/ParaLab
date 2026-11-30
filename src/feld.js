/*
 * Paramix Studio: Paramix menu in the ROM (field switch, items, Tamapoints).
 *
 * A small program in the ROM, launched like the emulator and DOOM through the stub
 * (hold A and C on the home screen). It can
 *   - switch the field (Land/Water/Sky or Tropical/Glacier), each field with
 *     its own save, which is packed into a slot when switching,
 *   - put items into the bag and set Tamapoints (as in the TamaParadise app),
 *   - launch an installed program (DOOM, TamaEmu).
 * Anything that depends on the edition lives in the program's settings block and is
 * set here (profiles below, measured on the factory images).
 *
 * Location in flash:
 *   without DOOM: program and catalog from 0x0B1000, slots behind the character data
 *   with DOOM:    program, catalog and slots in the free end of the DOOM program region
 */
(function (root) {
'use strict';

const XIP_DEC = 0x11000;
const xip = (off) => 0x10000000 + off - XIP_DEC;
const APP_OFF = 0xA0000, STUB_OFF = 0xB0000, FELD_OFF = 0xB1000, FELD_END = 0xC0000;
const MENU_FONT_B64 = '__FELD_FONT_B64__';
const MENU_TITLE_B64 = '__FELD_TITLE_B64__';
const DOOM_CODE = 0xB1000, DOOM_SAVE = 0x10E000;
const SLOT_BASE = 0x830000, SLOT_SIZE = 0x58000, GUEST_OFF = 0x940000;
const FELD_MAGIC = 0x444C4546, SLOT_MAGIC = 0x544C5346, CAT_MAGIC = 0x54414350, PMXC = 0x43584D50, PDMC = 0x434D4450;
const PH_RING = 0x77777771, PH_APP = 0x1234ABCD, PH_FELD = 0x6789EF01, PH_AUTO = 0x66666661, PH_ORIG = [0x22222221, 0x33333331, 0x44444441, 0x55555551];
const HOOK_OFF = [0x40, 0x46, 0x4C, 0x52];
const F_FIELDS = 1, F_BAG = 2, F_TAMA = 4, F_SAVES = 8, F_LAUNCH = 16;
const F_RESIDENT_BANKS = 0x4000;
const F_KEEP_AWAKE = 0x8000;
const F_RING = 0x80, F_NO_SHORTCUT = 0x2000; // persisted opt-out; the A+C menu remains enabled
const F_BOOK6 = 256; // native Tama File has the three additional regions
const F_BOOK_SKY = 0x10000; // Jade Forest's separate Sky Tama File
const F_NEON_TRAVEL = 0x20000, F_SINGLE_SLOT_TOYS = 0x40000;
const F_EGG_HUNT = 0x80000;
const F_POINTS_LOCK = 0x100000;
const F_APPS = 512;  // ordinary launcher menu without legacy Paradise save tools
const F_NEON_TAMA = 0x800;
const F_NEON_EDIT = 1024;
const F_NEON_SAVES = 0x1000, NEON_ACTIVE_MAGIC = 0x5641534E;
const SWITCH_JOURNAL_MAGIC = 0x4A575350;
const NEON_SLOT_OFF = 0xD25000, NEON_SLOT_SIZE = 0x20000, NEON_SLOT_COUNT = 3;
const neonSlotRange = () => [NEON_SLOT_OFF - 0x2000, NEON_SLOT_OFF + NEON_SLOT_COUNT * NEON_SLOT_SIZE];
const NEON_BOOT = 0x2B0CC, NEON_BOOT_GUARD = 0x380;
const NEON_BOOT_ORIGINAL = Uint8Array.of(0x80, 0xB5, 0x86, 0xB0, 0x04, 0x90, 0x03, 0x91);
/* GPLAY (1.7.2 test14): play time in DOOM, Wolfenstein, Game Boy and Master System earns Tamapoints (the programs read
 * this flag from the menu's settings block, see emu/src/emu/gplay.h). Only in a ROM with the Paradise. */
const F_GPLAY = 64, GPLAY = true;
/*
 * Launcher ROM (1.6.8): the handlers of every scene after the setup point to the stub's launch entry
 * (+0x20), so the menu comes up instead of the game. The setup scenes below stay. The original handlers
 * are kept in the stub page at +0x400 ("PLNC", count, then per scene: table offset, four handlers).
 */
const LAUNCH_ENTRY = 0x20, LREC_OFF = 0x400, LREC_MAGIC = 0x434E4C50;
// Only the game's own scenes (home, care, events, lab, shop, space); the setup and everything not clearly part of the
// game stay (also SETTING_*: the clock after "continue" may use it). Measured in the Paradise emulator (1.6.8): the four
// handlers 8 bytes behind a scene's name belong to the NEXT scene of the table (the setup runs, in this naming,
// OSEWAGAME_03, STARTUP, CORRECTTIME, LANGUAGE, DATETIME, BIRTHDAY, i.e. really STARTUP, INITIAL_LOGO, LANGUAGE,
// DATETIME, BIRTHDAY, PLANETNAME). So scene N is redirected in the entry of the scene before it.
const LAUNCH_SCENE = /^PSID_(HOME|HOME_\w+|OSEWA_\w+|CELL_STATUS|LABOMENU\w*|LBMENU_\w+|INFO_\w+|SHOP_\w+|BOOK_\w+|HELP_\w+|EVENT_\w+|LABOGAME_\w+|OSEWAGAME_\w+|TAMASPACE_\w+)$/;
const isHandler = (v) => v >= 0x10000000 && v < 0x10100000 && (v & 1) === 1;
/*
 * Per redirected scene a block of 52 bytes in the trampoline pages (behind the menu program): table offset, the four
 * original handlers, then four trampolines "ldr.w r12, <original>; b.w <stub + 0x2C>". The stub starts the menu only
 * once the Paradise has a save, otherwise it jumps to r12 (the original), so a setup after a reset finishes normally.
 * The stub page holds at +0x400: "PLNC", count, offset of the trampoline pages.
 */
const LCHECK_ENTRY = 0x2C, TBLK = 52;
function launchScenes(tab) {
  const ent = Object.entries(tab).sort((x, y) => x[1] - y[1]), r = [];
  for (let i = 1; i < ent.length; i++) if (LAUNCH_SCENE.test(ent[i][0])) r.push(ent[i - 1][1]);
  return r;
}
function launchSize(out, tab) { return page(TBLK * launchScenes(tab).filter((o) => [0, 1, 2, 3].every((k) => isHandler(u32(out, o + 12 + 4 * k)))).length); }
/** Thumb-2 b.w from address `from` to `to` (both in the XIP window): two halfwords */
function bw(from, to) {
  const off = to - (from + 4), S = off < 0 ? 1 : 0, imm = off >>> 1;
  const imm11 = imm & 0x7FF, imm10 = (imm >>> 11) & 0x3FF, I2 = (imm >>> 21) & 1, I1 = (imm >>> 22) & 1;
  const J1 = (~I1 ^ S) & 1, J2 = (~I2 ^ S) & 1;
  return [0xF000 | (S << 10) | imm10, 0x9000 | (J1 << 13) | (J2 << 11) | imm11];
}
const AWAKE_HOOK = 0xF00, AWAKE_MAGIC = 0x314B5741, AWAKE_SAVE = 0xFC0;
// Native sleep-window routine and the separate call that starts a baby nap.
// Entries use offsets relative to the XIP window.
const AWAKE_PROFILES = {
  gen1: [0x6B854, 0xF00D9007, 0xEC16, 0x5BE10, 0xE035],
  jade: [0x6F720, 0xF00E9007, 0xED20, 0x5F27C, 0xE035],
  gen3: [0x7DC1C, 0xF0139007, 0x10812, 0x69218, 0xE043],
  neon: [0x7D758, 0xF0159007, 0x1171C, 0x68158, 0xE043],
};
function linkedBranch(from, to) {
  const [lo, hi] = bw(from, to);
  return (lo | ((hi | 0x4000) << 16)) >>> 0;
}

const NEON_TRAVEL_SITE = 0x29CD0, NEON_TRAVEL_HELPER = 0xF80;
function neonTravelPatch(rom, stub, restore = false, probe = false) {
  const site = NEON_TRAVEL_SITE, at = stub + NEON_TRAVEL_HELPER;
  const stageCheck = 0xBFC82803; // cmp r0, #3; it gt
  const branch = linkedBranch(xip(site), xip(at));
  const optionAddress = 0x18000290 + 0xFC4;
  const magic = 0x3156544E; // NTV1
  if (u32(rom, site - 4) !== 0x0082F3C0 || u32(rom, site + 6) !== 0x1068F643 ||
      u32(rom, site) !== (restore ? branch : stageCheck) ||
      u16(rom, site + 4) !== (restore ? 0xBF00 : 0x2201)) return false;
  if (restore) {
    if (u32(rom, at + 0x14) !== optionAddress || u32(rom, at + 0x18) !== magic) return false;
  } else if (!probe) {
    const labels = 'PLANET TRAVEL ON\0PLANET TRAVEL OFF\0';
    if (!isFF(rom, at, 0x1C + labels.length)) return false;
    // r0 is the growth stage, r2 starts at zero. Replay the original
    // comparison for other stages and for saves without the opt-in marker.
    const code = [
      0x2803, 0xDD06, // cmp r0, #3; ble done
      0x2805, 0xDC03, // cmp r0, #5; bgt locked
      0x4802, 0x7800, // ldr r0, optionAddress; ldrb r0, [r0]
      0x28B6, 0xD000, // cmp r0, #0xb6; beq done
      0x2201, 0x4770, // locked: movs r2, #1; done: bx lr
    ];
    code.forEach((word, i) => w16(rom, at + 2 * i, word));
    w32(rom, at + 0x14, optionAddress);
    w32(rom, at + 0x18, magic);
    for (let i = 0; i < labels.length; i++) rom[at + 0x1C + i] = labels.charCodeAt(i);
  }
  if (probe) return true;
  w32(rom, site, restore ? stageCheck : branch);
  w16(rom, site + 4, restore ? 0x2201 : 0xBF00);
  return true;
}
function keepAwakePatch(rom, stub, profile, restore = false, probe = false) {
  const at = stub + AWAKE_HOOK, entry = AWAKE_PROFILES[profile];
  if (!entry && (!restore || probe)) return false;
  if (!entry) throw new Error('Keep awake hook does not match this ROM');
  const [window, windowTail, nap, setter, napTail] = entry;
  const windowSite = XIP_DEC + window, napSite = XIP_DEC + nap;
  const windowOriginal = 0xB088B580;
  const [lo, hi] = bw(xip(windowSite), xip(at));
  const windowBranch = (lo | (hi << 16)) >>> 0;
  const napOriginal = linkedBranch(xip(napSite), 0x10000000 + setter);
  const napBranch = linkedBranch(xip(napSite), xip(at + 0x14));
  const matches = u32(rom, windowSite + 4) === windowTail &&
    u16(rom, napSite - 2) === 0x201A && u16(rom, napSite + 4) === napTail &&
    u32(rom, windowSite) === (restore ? windowBranch : windowOriginal) &&
    u32(rom, napSite) === (restore ? napBranch : napOriginal);
  const optionAddress = CARE_PROFILES[profile].settings + AWAKE_SAVE;
  const setterAddress = (0x10000000 + setter) | 1;
  const installed = matches && u32(rom, at + 0x24) === optionAddress &&
    u32(rom, at + 0x28) === setterAddress && u32(rom, at + 0x2C) === AWAKE_MAGIC;
  if (probe) return restore ? installed : matches;
  if (restore) {
    if (!installed) throw new Error('Keep awake hook does not match this ROM');
  } else {
    if (!matches || !isFF(rom, at, 0x63)) return false;
    // The saved marker makes the normal sleep window return false and skips
    // the baby-nap event setter. Without it, resume both original routines.
    const code = [0x4908, 0x7809, 0x29A7, 0xD101, 0x2000, 0x4770, 0xB580, 0xB088, 0, 0,
      0x4903, 0x7809, 0x29A7, 0xD001, 0x4902, 0x4708, 0x4770, 0xBF00];
    code.forEach((halfword, i) => w16(rom, at + 2 * i, halfword));
    bw(xip(at + 0x10), xip(windowSite + 4)).forEach((halfword, i) => w16(rom, at + 0x10 + 2 * i, halfword));
    w32(rom, at + 0x24, optionAddress);
    w32(rom, at + 0x28, setterAddress);
    w32(rom, at + 0x2C, AWAKE_MAGIC);
    // Fixed-width menu labels, read directly from the launcher flash page.
    const labels = 'AWAKE ON\0\0AWAKE OFF\0AFFECTS GROWTH\0';
    for (let i = 0; i < labels.length; i++) rom[at + 0x40 + i] = labels.charCodeAt(i);
  }
  w32(rom, windowSite, restore ? windowOriginal : windowBranch);
  w32(rom, napSite, restore ? napOriginal : napBranch);
  return true;
}
function keepAwakeSupport(rom, menu) {
  return keepAwakePatch(rom, menu?.stubOff ?? 0, edition(rom)?.profile.name,
    !!(menu?.flags & F_KEEP_AWAKE), true);
}
const CARE_OFFSET = 0xC00, CARE_RECORD = 0x40, CARE_MAGIC = 0x45524143, CARE_OPTIONS_MAGIC = 0x32524143;
const CARE_STORAGE_MAGIC = 0x33524143;
const CARE_AUTOPILOT_PATCH = 1, CARE_FUEL_PATCH = 2, CARE_NO_LEGACY = 4, CARE_FUEL_ENTRY = 0x68;
const CARE_PROFILES = {
  gen1: { layout: 0, settings: 0x18000B9C, fuelOffset: 0x11F,
    tick: [0x22800, 0xB0D0B580, 0x914E904F, 0xFE7BF067], fuel: [0x67730, 0xF8ADB083, 0xF640000A, 0xF6C130A0] },
  jade: { layout: 1, settings: 0x18000B9C, fuelOffset: 0x123,
    tick: [0x229A0, 0xB0D0B580, 0x914E904F, 0xF837F06C], fuel: [0x6AAD8, 0xF8ADB083, 0xF640000A, 0xF6C130A0] },
  gen3: { layout: 2, settings: 0x18000BE4, fuelOffset: 0x12F,
    tick: [0x244BC, 0xB0CEB580, 0x914C904D, 0xFC5BF07D], fuel: [0x73748, 0xF8ADB083, 0xF640000A, 0xF6C130E8] },
  neon: { layout: 3, settings: 0x18000290, fuelOffset: 0x12F,
    tick: [0x2533C, 0xB0CEB580, 0x914C904D, 0xF96AF07F], fuel: [0x72284, 0xF8ADB083, 0xF240000A, 0xF6C12094] },
};
const TOY_MODE_HELPER = 0xE60, TOY_MODE_SAVE = 0xFCC, TOY_MODE_MAGIC = 0x31594F54;
const TOY_MODE_PROFILES = {
  gen1: [0x4D85C, 0x0540F8D0, 0x00C0F244],
  jade: [0x4F804, 0x0540F8D0, 0x00C0F244],
  gen3: [0x54FCC, 0x0544F8D0, 0x1084F244],
  neon: [0x55692, 0x0544F8D0, 0x009CF643],
};
const TOY_MODE_ORIGINAL = 0x28038AC0;
const TOY_MODE_LABELS = '1-SLOT TOYS ON\0' + '1-SLOT TOYS OFF\0' + 'AFFECTS PLAY\0';
const TOY_MODE_SIZE = 0x20 + TOY_MODE_LABELS.length;
function singleSlotToysPatch(rom, stub, profile, restore = false, probe = false) {
  const entry = TOY_MODE_PROFILES[profile];
  if (!entry) return false;
  const [site, before, after] = entry, at = stub + TOY_MODE_HELPER;
  const branch = linkedBranch(xip(site), xip(at));
  const settings = CARE_PROFILES[profile].settings + TOY_MODE_SAVE;
  const matches = u32(rom, site - 4) === before && u32(rom, site + 4) === 0xE7FFD110 &&
    u32(rom, site + 8) === after && u32(rom, site) === (restore ? branch : TOY_MODE_ORIGINAL);
  if (!matches || (restore && (u32(rom, at + 0x18) !== settings || u32(rom, at + 0x1C) !== TOY_MODE_MAGIC))) return false;
  if (probe) return true;
  if (restore) {
    w32(rom, site, TOY_MODE_ORIGINAL);
    return true;
  }
  if (!isFF(rom, at, TOY_MODE_SIZE)) return false;
  // Normal placement consumes the original comparison flags. Only the
  // placement scene reads the override; rendering and scripts use the item as-is.
  const code = [
    0x8AC0, 0x2804, 0xD104, // ldrh r0,[r0,#22]; cmp r0,#4; bne original comparison
    0x4904, 0x7809, 0x29D3, // ldr r1,settings; ldrb r1,[r1]; cmp r1,#0xd3
    0xBF08, 0x2003,         // it eq; moveq r0,#3
    0x2803, 0x4770,         // cmp r0,#3; bx lr
  ];
  code.forEach((word, i) => w16(rom, at + 2 * i, word));
  w32(rom, at + 0x18, settings);
  w32(rom, at + 0x1C, TOY_MODE_MAGIC);
  for (let i = 0; i < TOY_MODE_LABELS.length; i++) rom[at + 0x20 + i] = TOY_MODE_LABELS.charCodeAt(i);
  w32(rom, site, branch);
  return true;
}
function singleSlotToysSupport(rom, menu) {
  return singleSlotToysPatch(rom, menu?.stubOff ?? 0, edition(rom)?.profile.name,
    !!(menu?.flags & F_SINGLE_SLOT_TOYS), true);
}
// The hunt reads the time bucket once, then reads the found flags three
// times while counting and building candidates. Its later writes stay native.
const HUNT_OPTIONS = 0x270, HUNT_SAVE = 0xFD0, HUNT_MARK = 0xA9;
const HUNT_LABELS = 'HUNT AT NIGHT ON\0HUNT AT NIGHT OFF\0REPEAT HUNT ON\0REPEAT HUNT OFF\0';
const HUNT_PROFILES = {
  gen1: [0x3AE8C, 0x0EFA8, [0x3B034, 0x3B20E, 0x3B234], [0x9960, 0x9B61, 0x9A61]],
  jade: [0x3CE3C, 0x0F0B4, [0x3CFE8, 0x3D1BE, 0x3D1E6], [0x9960, 0x9B61, 0x9A61]],
  gen3: [0x4223A, 0x10C18, [0x42410, 0x42642, 0x4266A], [0x9976, 0x9B77, 0x9A77]],
  neon: [0x42A4C, 0x11B24, [0x42B76, 0x42CFA, 0x42D22], [0x9978, 0x9B79, 0x9A79]],
};
function eggHuntPatch(rom, stub, profile, restore = false, probe = false) {
  const spec = HUNT_PROFILES[profile];
  if (!spec) return false;
  const [time, clock, reads, loads] = spec;
  const readRegs = [0, 2, 1], shifts = [0x40C8, 0x40DA, 0x40D1];
  const sites = [time, ...reads].map(off => XIP_DEC + off);
  const at = stub + HUNT_OPTIONS;
  const originals = [linkedBranch(xip(sites[0]), 0x10000000 + clock),
    ...loads.map((word, i) => word | (shifts[i] << 16))];
  const branches = sites.map((site, i) => linkedBranch(xip(site), xip(at + 16 * i)));
  if (sites.some((site, i) => u32(rom, site) !== (restore ? branches[i] : originals[i]) ||
      u16(rom, site + 4) !== [0xF88D, 0x07C0, 0xF002, 0xF001][i])) return false;

  if (probe && !restore) return true;
  const helper = new Uint8Array(0x48 + HUNT_LABELS.length);
  const emit = (off, code) => code.forEach((word, i) => w16(helper, off + 2 * i, word));
  // At night the hunt sees a valid time bucket. When off, tail-call the native classifier.
  emit(0, [0x490F, 0x7809, 0x2900 | HUNT_MARK, 0xD101, 0x2000, 0x4770, 0x490D, 0x4708]);
  loads.forEach((load, i) => {
    const off = 16 * (i + 1);
    const scratch = (load >> 8) & 7; // This register gets reloaded from the stack below.
    // Repeat mode treats previously found entries as available for this round.
    emit(off, [0x4800 | (scratch << 8) | ((0x40 - off - 4) >> 2),
      0x7840 | (scratch << 3) | scratch, 0x2800 | (scratch << 8) | HUNT_MARK,
      0xBF08, 0x2000 | (readRegs[i] << 8), load, shifts[i], 0x4770]);
  });
  w32(helper, 0x40, CARE_PROFILES[profile].settings + HUNT_SAVE);
  w32(helper, 0x44, (0x10000000 + clock) | 1);
  for (let i = 0; i < HUNT_LABELS.length; i++) helper[0x48 + i] = HUNT_LABELS.charCodeAt(i);
  if (restore ? !helper.every((byte, i) => rom[at + i] === byte) : !isFF(rom, at, helper.length)) return false;
  if (probe) return true;
  if (!restore) rom.set(helper, at);
  sites.forEach((site, i) => w32(rom, site, restore ? originals[i] : branches[i]));
  return true;
}
const POINTS_LOCK_HELPER = 0xEB0, POINTS_LOCK_SAVE = 0xFD2;
const POINTS_LOCK_PROFILES = {
  gen1: [0xD442, 0xF230, 0xB0],
  jade: [0xD6AA, 0xF33C, 0xB0],
  gen3: [0xF232, 0x10E58, 0xBC],
  neon: [0xFC42, 0x11D64, 0xBC],
};
function pointsLockPatch(rom, stub, profile, restore = false, probe = false) {
  const spec = POINTS_LOCK_PROFILES[profile];
  if (!spec) return false;
  const [adjust, spend, points] = spec;
  const sites = [adjust, spend].map(off => XIP_DEC + off);
  const at = stub + POINTS_LOCK_HELPER, original = (points << 16) | 0xF8C1;
  const jump = (from, to) => {
    const [lo, hi] = bw(xip(from), xip(to));
    return (lo | (hi << 16)) >>> 0;
  };
  const branches = [jump(sites[0], at), jump(sites[1], at + 24)];
  const preceding = [0x0100F6C1, 0x1A800000 | points];
  const following = [0x4770B004, 0xF88D2001];
  if (sites.some((site, i) => u32(rom, site) !== (restore ? branches[i] : original) ||
      u32(rom, site + 4) !== following[i])) return false;
  if (u32(rom, sites[0] - 4) !== preceding[0] || u32(rom, sites[1] - 4) !== preceding[1] ||
      u16(rom, sites[1] - 6) !== 0xF8D1) return false;

  if (probe && !restore) return true;
  const helper = new Uint8Array(44);
  // Adjust: the game has already computed the capped result. Suppress a
  // smaller balance when locked, then run the original leaf epilogue.
  const code = [0x4A09, 0x7812, 0x2ABA, 0xD103, 0xF8D1, 0x2000 | points, 0x4290, 0xD301,
    0xF8C1, points, 0xB004, 0x4770,
    // Spend: the game already checked affordability. Preserve its success
    // return, item/transaction effects, and original link register.
    0x4B03, 0x781B, 0x2BBA, 0xD001, 0xF8C1, points];
  code.forEach((word, i) => w16(helper, 2 * i, word));
  w32(helper, 36, jump(at + 36, sites[1] + 4));
  w32(helper, 40, CARE_PROFILES[profile].settings + POINTS_LOCK_SAVE);
  if (restore ? !helper.every((byte, i) => rom[at + i] === byte) : !isFF(rom, at, helper.length)) return false;
  if (probe) return true;
  if (!restore) rom.set(helper, at);
  sites.forEach((site, i) => w32(rom, site, restore ? original : branches[i]));
  return true;
}
function gameplayPatchSupport(rom, menu) {
  const profile = edition(rom)?.profile.name, stub = menu?.stubOff ?? 0, flags = menu?.flags ?? 0;
  return (profile === 'neon' && neonTravelPatch(rom, stub, !!(flags & F_NEON_TRAVEL), true) ? F_NEON_TRAVEL : 0) |
    (eggHuntPatch(rom, stub, profile, !!(flags & F_EGG_HUNT), true) ? F_EGG_HUNT : 0) |
    (pointsLockPatch(rom, stub, profile, !!(flags & F_POINTS_LOCK), true) ? F_POINTS_LOCK : 0);
}
const CARE_B64 = '__FELD_CARE_B64__';
function careOptions(rom, menu) {
  if (!menu) return 0;
  const at = menu.stubOff + CARE_OFFSET;
  if (u32(rom, at + CARE_RECORD) !== CARE_MAGIC) return 0;
  const magic = u32(rom, at + 0x58);
  return magic === CARE_STORAGE_MAGIC || magic === CARE_OPTIONS_MAGIC
    ? u32(rom, at + 0x5C) & (CARE_AUTOPILOT_PATCH | CARE_FUEL_PATCH) : CARE_AUTOPILOT_PATCH;
}
function careBookOverlap(rom, menu) {
  return !!(menu && ((menu.flags & F_BOOK_SKY) ||
    ((menu.flags & F_BOOK6) && u32(rom, menu.stubOff + 0x304) <= 3)));
}
function careUsesLegacyStorage(rom, menu) {
  return !!menu && u32(rom, menu.stubOff + CARE_OFFSET + 0x58) !== CARE_STORAGE_MAGIC;
}
function careSiteMatches(rom, [off, original, ...tail], helper) {
  return tail.every((word, i) => u32(rom, off + 4 * (i + 1)) === word)
    && (helper === undefined ? u32(rom, off) === original :
      bw(xip(off), xip(helper)).every((word, i) => u16(rom, off + 2 * i) === word));
}
function careSupport(rom, menu) {
  const profile = CARE_PROFILES[edition(rom)?.profile.name];
  if (!profile) return 0;
  const installed = careOptions(rom, menu), at = menu ? menu.stubOff + CARE_OFFSET : undefined;
  if (!careSiteMatches(rom, profile.tick, installed ? at : undefined)) return 0;
  return CARE_AUTOPILOT_PATCH | (careSiteMatches(rom, profile.fuel,
    installed & CARE_FUEL_PATCH ? at + CARE_FUEL_ENTRY : undefined) ? CARE_FUEL_PATCH : 0);
}
function careInstall(rom, stub, profile, options, bookOverlap) {
  const { layout, settings, tick, fuel, fuelOffset } = CARE_PROFILES[profile];
  if (!careSiteMatches(rom, tick) || (options & CARE_FUEL_PATCH && !careSiteMatches(rom, fuel)))
    throw new Error('Optional care patches do not match this firmware');
  const bytes = CARE_B64.startsWith('__')
    ? (typeof require === 'undefined' ? null : require('node:fs').readFileSync(__dirname + '/../device/menu/paradise-care.bin'))
    : b64(CARE_B64);
  const at = stub + CARE_OFFSET;
  if (!bytes || u32(bytes, CARE_RECORD) !== CARE_MAGIC || u32(bytes, 0x58) !== CARE_STORAGE_MAGIC ||
      bytes.length > 0x1000 - CARE_OFFSET ||
      !isFF(rom, at, bytes.length)) throw new Error('Paradise care helper does not fit the menu launcher');
  const code = new Uint8Array(bytes);
  w32(code, 0x44, tick[0]);
  w32(code, 0x48, settings);
  w32(code, 0x4C, layout);
  w32(code, 0x50, tick[1]);
  bw(xip(at + 0x54), xip(tick[0] + 4)).forEach((word, i) => w16(code, 0x54 + 2 * i, word));
  w32(code, 0x5C, options | (bookOverlap ? CARE_NO_LEGACY : 0));
  w32(code, 0x60, options & CARE_FUEL_PATCH ? fuel[0] : 0);
  w32(code, 0x64, settings + fuelOffset);
  rom.set(code, at);
  bw(xip(tick[0]), xip(at)).forEach((word, i) => w16(rom, tick[0] + 2 * i, word));
  if (options & CARE_FUEL_PATCH)
    bw(xip(fuel[0]), xip(at + CARE_FUEL_ENTRY)).forEach((word, i) => w16(rom, fuel[0] + 2 * i, word));
}
function careStrip(rom, stub) {
  const at = stub + CARE_OFFSET;
  if (u32(rom, at + CARE_RECORD) !== CARE_MAGIC) return;
  const profile = Object.values(CARE_PROFILES).find(({ layout, settings, tick }) =>
    layout === u32(rom, at + 0x4C) && tick[0] === u32(rom, at + 0x44) &&
    settings === u32(rom, at + 0x48) && tick[1] === u32(rom, at + 0x50));
  const options = careOptions(rom, { stubOff: stub });
  if (!profile || !careSiteMatches(rom, profile.tick, at) || ![1, 2, 3].includes(options) ||
      (options & CARE_FUEL_PATCH && (profile.fuel[0] !== u32(rom, at + 0x60) ||
        !careSiteMatches(rom, profile.fuel, at + CARE_FUEL_ENTRY))))
    throw new Error('Paradise care hook does not match this ROM');
  w32(rom, profile.tick[0], profile.tick[1]);
  if (options & CARE_FUEL_PATCH) w32(rom, profile.fuel[0], profile.fuel[1]);
}

function neonGuard(rom, stub, enable) {
  const guard = stub + NEON_BOOT_GUARD;
  const writeBranch = (out, off, from, to) => bw(xip(from), xip(to)).forEach((h, i) => w16(out, off + 2 * i, h));
  const branch = new Uint8Array(4);
  writeBranch(branch, 0, NEON_BOOT, guard);
  if (!NEON_BOOT_ORIGINAL.subarray(4).every((b, i) => rom[NEON_BOOT + 4 + i] === b))
    throw new Error('Neon save boot routine does not match this ROM');
  const before = enable ? NEON_BOOT_ORIGINAL.subarray(0, 4) : branch;
  if (!before.every((b, i) => rom[NEON_BOOT + i] === b)) throw new Error('Neon save boot hook does not match this ROM');
  if (!enable) { rom.set(NEON_BOOT_ORIGINAL, NEON_BOOT); return; }
  // Preserve the native entry's registers and two overwritten instructions.
  // The six journal checks mirror switch_record() in the firmware menu.
  const code = Uint8Array.from((
    '0fb4104810490268914215d1c9434268914211d10d49826891420dd1c943' +
    'c268914209d10169022906d8c9434269914202d10fbc000000000fbc80b5' +
    '86b00000000000bf000000000000000000000000').match(/../g), x => parseInt(x, 16));
  if (!isFF(rom, guard, code.length)) throw new Error('Neon save boot helper does not fit the launcher');
  writeBranch(code, 0x34, guard + 0x34, stub + LAUNCH_ENTRY);
  writeBranch(code, 0x3E, guard + 0x3E, NEON_BOOT + 4);
  const [journal] = neonSlotRange();
  w32(code, 0x44, 0x60000000 + journal);
  w32(code, 0x48, SWITCH_JOURNAL_MAGIC);
  w32(code, 0x4C, journal);
  rom.set(code, guard);
  rom.set(branch, NEON_BOOT);
}
function launchRedirect(out, tab, stubOff, tOff) {
  const list = launchScenes(tab).filter((o) => [0, 1, 2, 3].every((k) => isHandler(u32(out, o + 12 + 4 * k))));
  if (list.length > 200) throw new Error('too many scenes');
  out.fill(0xFF, tOff, tOff + page(TBLK * list.length));
  list.forEach((o, i) => {
    const b = tOff + TBLK * i;
    w32(out, b, o);
    for (let k = 0; k < 4; k++) {
      w32(out, b + 4 + 4 * k, u32(out, o + 12 + 4 * k));
      const t = b + 20 + 8 * k, lit = b + 4 + 4 * k, imm = ((t + 4) & ~3) - lit;   // literal behind: ldr.w r12, [pc, #-imm]
      w16(out, t, 0xF85F); w16(out, t + 2, 0xC000 | imm);
      const [h1, h2] = bw(xip(t + 4), xip(stubOff) + LCHECK_ENTRY); w16(out, t + 4, h1); w16(out, t + 6, h2);
      w32(out, o + 12 + 4 * k, xip(t) | 1);
    }
  });
  const at = stubOff + LREC_OFF;
  out.fill(0xFF, at, stubOff + 0x1000);
  w32(out, at, LREC_MAGIC); w32(out, at + 4, list.length); w32(out, at + 8, tOff);
}
/** Undo launchRedirect (the record in the stub page and the trampoline pages). */
function launchRestore(out, stubOff) {
  const at = stubOff + LREC_OFF;
  if (u32(out, at) !== LREC_MAGIC) return false;
  const n = Math.min(u32(out, at + 4), 200), tOff = u32(out, at + 8);
  if (tOff < 0x90000 || tOff + TBLK * n > 0x110000) return false;
  for (let i = 0; i < n; i++) { const b = tOff + TBLK * i, o = u32(out, b); for (let k = 0; k < 4; k++) w32(out, o + 12 + 4 * k, u32(out, b + 4 + 4 * k)); }
  out.fill(0xFF, tOff, tOff + page(TBLK * n));
  out.fill(0xFF, at, at + 12);
  return true;
}
/** Is the ROM a launcher ROM (menu with the launch flag)? */
function isLaunch(rom, tpl) { const f = feldFind(rom, tpl); return !!f && f.version >= 2 && (f.flags & F_LAUNCH) !== 0; }
// Six fields (six.js): helper page at 0x10F000, set byte in the settings block
const SIX_OFF = 0x10F000, SIX_MAGIC = 0x31584953, SIX_FLAG = 0xF04, CODE_END = 0x10F000;
const isSix = (rom) => rom.length > SIX_OFF + 4 && u32(rom, SIX_OFF) === SIX_MAGIC;
/* 1.7.2: lab games per start field (six fields version 7): a fresh field from the menu gets its game family
   in the settings byte 0xF05 (0 Tropical/Glacier, 1 Land/Water/Sky, 2 Forest = Jade Forest). Switching the
   field in the game leaves the byte alone. */
const FELD_GAMES = true, SIX_GAMES_FAM = 0xF05;
const sixGames = (rom) => FELD_GAMES && isSix(rom) && u32(rom, SIX_OFF + 4) >= 7 && (u32(rom, SIX_OFF + 32) & 4) === 4;

const rgb = (r, g, b) => ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
/*
 * Editions. ID page: word 0 = ID, footer u16 h0, u16 h1, C minus ID,
 * inverse. Factory settings (0xEFE000/0xEFF000): zeros and these bytes, plus the
 * checksum, which the program computes itself. Bag and money as in the app.
 */
const ED_GEN3_4 = 7;
const PROFILES = [
  { name: 'gen1', idPage: 0xD49000, edIds: [1, 2, 3], ids: [1, 2, 3], names: ['LAND', 'WATER', 'SKY'], h: [1, 4], c: 0x70169E2C,
    cols: [rgb(80, 200, 60), rgb(40, 120, 255), rgb(120, 210, 255)], fieldByte: 439,
    common: [[8, 0x11], [16, 0xc0], [17, 0xa8], [168, 1], [576, 0x3f], [577, 0x1f], [1856, 1]],
    field: [[[4, 0x0c], [170, 2], [439, 0]], [[4, 4], [170, 1], [439, 1]], [[4, 4], [170, 1], [439, 2]]],
    bag: [0xb4, 0x240, 0x740], tama: 0x104, level: 0x7C },
  // Jade Forest: one ID (4), three fields in the save (byte 443): LAND, WATER, FOREST (texts 14 to 16 in the ROM).
  // 1.6.9: the block has 4 bytes more from about 0xf8 on (the firmware's offsets from 0x114 are 4 higher than Land's):
  // the bag list is at 0x244 and its amounts at 0x744 (count getter LDR [r0,#0x740] from block + 4), the money stays at 0xb4
  { name: 'jade', idPage: 0xD49000, edIds: [4], ids: [0, 0, 0], names: ['LAND', 'WATER', 'FOREST'], h: [2, 0], c: 0x849633DB,
    cols: [rgb(80, 200, 60), rgb(40, 120, 255), rgb(60, 190, 110)], fieldByte: 443,
    common: [[4, 4], [8, 17], [16, 192], [17, 168], [168, 1], [170, 3], [580, 63], [581, 31], [1860, 1]],
    field: [[[443, 0]], [[443, 1]], [[443, 2]]], bag: [0xb4, 0x244, 0x744], tama: 0x108, level: 0x7C },
  // Tropical and Glacier: same firmware, three fields (byte 499): TROPICAL, ICE (Glacier), FOREST
  // 1.7.6 GEN3_ID4 (User: Forest and Sky kept the ID of the save before, the special characters there never came): the
  // Tropical/Glacier firmware takes the ID 4, 5 or 6 and makes the home of it (1/5 first, 2/6 second, 3/4 third), so
  // Forest and Sky get the ID 4. Read back, such a page counts as edition 7 (Tropical/Glacier family, third home).
  { name: 'gen3', idPage: 0xD29000, edIds: [5, 6, ED_GEN3_4], ids: [5, 6, 4], names: ['TROPICAL', 'GLACIER', 'FOREST'], h: [3, 1], c: 0x96CB83B8,
    cols: [rgb(255, 150, 60), rgb(150, 220, 255), rgb(60, 190, 110)], fieldByte: 499,
    common: [[4, 4], [8, 17], [12, 109], [13, 1], [16, 192], [17, 168], [180, 1], [182, 1], [624, 62], [625, 31], [1904, 1]],
    field: [[[499, 0]], [[499, 1]], [[499, 2]]], bag: [0xc0, 0x270, 0x770], tama: 0x114, level: 0x88 },
  // Neon saves rotate across five pages and use a new galaxy layout.
  { name: 'neon', idPage: 0xD85000, edIds: [8], ring: true, ids: [0, 0, 0], names: ['COSMIC PLANET', 'NEW TAMAGOTCHI PLANET', 'TAMAGOTCHI PLANET'], h: [4, 0], c: 0x99431749,
    cols: [rgb(255, 150, 60), rgb(150, 220, 255), rgb(60, 190, 110)],
    common: [], field: [], bag: [0xC0, 0x284, 0x784], fieldByte: 0x207, tama: 0x114 },
];
const NAMES = { 1: 'Land', 2: 'Water', 3: 'Sky', 4: 'Jade Forest', 5: 'Tropical', 6: 'Glacier', 7: 'Tropical/Glacier', 8: 'Neon Planets' };
/* Tropical/Glacier with six fields: the second three are slots 0..2 with the set byte 1. */
function profileOf(rom, p) {
  if (!isSix(rom)) return p;
  const g = PROFILES[0];
  if (p.name === 'gen3') {
    const fam = sixGames(rom) ? [0, 0, 2, 1, 1, 1] : null, field = p.field.concat(p.field.map((f) => f.concat([[SIX_FLAG, 1]])));
    return Object.assign({}, p, {
      ids: p.ids.concat(p.ids), names: p.names.concat(g.names), cols: p.cols.concat(g.cols),
      field: fam ? field.map((f, i) => f.concat([[SIX_GAMES_FAM, fam[i]]])) : field, six: SIX_FLAG, sixMap: [0, 1, 2, 255, 3, 4, 5, 255],
    });
  }
  // Jade Forest: Sky is slot 1 (Water) with the set byte
  if (p.name === 'jade') return Object.assign({}, p, {
    ids: p.ids.concat([0]), names: p.names.concat(['SKY']), cols: p.cols.concat([g.cols[2]]),
    field: p.field.concat([[[p.fieldByte, 1], [SIX_FLAG, 1]]]), six: SIX_FLAG, sixMap: [0, 1, 2, 255, 0, 3, 2, 255],
  });
  return p;
}
const cap = (s) => s.charAt(0) + s.slice(1).toLowerCase();
const NEON_FIELD_NAMES = ['Cosmic Planet', 'New Tamagotchi Planet', 'Tamagotchi Planet'];
const NEON_MENU_NAMES = ['COSMIC', 'NEW TAMA', 'TAMA PLANET'];

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
function w16(b, o, v) { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; }
function w32(b, o, v) { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; }
function isFF(b, a, n) { for (let i = a; i < a + n; i++) if (b[i] !== 0xFF) return false; return true; }
const page = (n) => (n + 0xFFF) & ~0xFFF;
function b64(s) {
  if (typeof atob === 'function') { const t = atob(s); const o = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) o[i] = t.charCodeAt(i); return o; }
  return new Uint8Array(Buffer.from(s, 'base64'));
}
function findWord(b, v, from = 0, to = b.length) { for (let i = from; i + 4 <= to; i += 2) if (u32(b, i) === v) return i; return -1; }

/** Edition of the ROM: { profile, id } or null. */
function edition(rom) {
  // 1.7.3 test11: the ID page with a fitting footer first, Tropical/Glacier before Land (a Glacier was read as Land:
  // at 0xD49000 it has save data whose first word can be 1..6); without a footer the first word as before
  // 1.7.3 test13: a clean ROM keeps its ID page at CLEAN_ID (top, so 0xD49000 does not split the room for programs)
  for (const at of [null, CLEAN_ID]) for (const p of PROFILES.slice().reverse()) {
    const a = at || p.idPage;
    if (a + 0x1000 > rom.length) continue;
    const id = u32(rom, a), k = u32(rom, a + 0xFF8);
    if (((k + id) >>> 0) !== p.c || u32(rom, a + 0xFFC) !== (~k >>> 0)) continue;
    if (p.ring) {
      if (id === 7) return { profile: p, id: 8, at: a };
    } else if (id === 4 && p.name === 'gen3') return { profile: p, id: ED_GEN3_4, at: a };
    else if (id !== ED_GEN3_4 && p.edIds.includes(id)) return { profile: p, id, at: a };
  }
  for (const p of PROFILES) {
    const id = u32(rom, p.idPage);
    if (!p.ring && id !== ED_GEN3_4 && p.edIds.includes(id)) return { profile: p, id, at: p.idPage };
  }
  return null;
}
/** Family of an edition ID (same firmware, only the active field differs): 'gen1' (Land, Water, Sky), 'jade', 'gen3'. */
function familyOf(id) { const p = PROFILES.find((q) => q.edIds.includes(id)); return p ? p.name : null; }
/** Edition ID (1 Land ... 8 Neon Planets) or 0. */
function feldId(rom) { const e = edition(rom); return e ? e.id : 0; }
/** Does this edition have native fields backed by a known save profile? */
function canFields(rom) { const e = edition(rom); return !!(e && e.profile.ids.length); }
/** The fields of this ROM (names). */
function fieldNames(rom) { const e = edition(rom); return e?.id === 8 ? NEON_FIELD_NAMES.slice() : e ? profileOf(rom, e.profile).names.map(cap) : []; }
/** Text rows for Paradise fields, ordered by the Menu field profiles. */
function fieldNameRows(rom, includeExtra = isSix(rom)) {
  const e = edition(rom);
  if (!e || e.profile.ring) return [];
  if (includeExtra && e.profile.name === 'jade') return [14, 15, 16, 66];
  if (includeExtra && e.profile.name === 'gen3') return FIELD_TEXT.slice();
  return FIELD_TEXT.slice(0, e.profile.ids.length);
}
/** Active field (name), read from the save. */
function fieldNow(rom) {
  const e = edition(rom); if (!e) return '';
  const P = profileOf(rom, e.profile);
  if (e.id === 8) {
    const S = root.ParaLabSaves || (typeof require !== 'undefined' ? require('./saves.js') : null);
    const ring = new Map();
    for (let a = 0xD86000; a < 0xD8B000; a += 0x1000) ring.set(a, rom.subarray(a, a + 0x1000));
    const set = S && S.neonSettings(ring);
    return NEON_FIELD_NAMES[set?.page[P.fieldByte]] || NAMES[e.id];
  }
  if (!P.ids.length) return NAMES[e.id];
  let f = rom[0xEFE000 + P.fieldByte];
  if (P.six && f < 4) f = P.sixMap[(rom[0xEFE000 + P.six] === 1 ? 4 : 0) + f];
  return f < P.names.length ? cap(P.names[f]) : NAMES[e.id];
}

/** Program in the ROM: 0 none, 1 DOOM, 2 emulator (TamaEmu, T7Emu or T18Emu, see emuType). */
function appKind(rom) {
  if (u32(rom, APP_OFF + 0x140) === 0x37584D50) return 2;   // "PMX7": T7Emu
  if (u32(rom, APP_OFF + 0x140) === 0x38584D50) return 2;   // "PMX8": T18Emu
  if (u32(rom, APP_OFF + 0x140) === 0x31584D50) return 2;   // "PMX1": V1Emu (1.6.8)
  if (u32(rom, APP_OFF + 0x140) !== PMXC) return 0;
  for (let i = 0x140; i < 0x400; i += 4) if (u32(rom, APP_OFF + i) === PDMC) return 1;
  return 2;
}

/*
 * Where is the stub? Normally at 0x0B0000 (shared with the emulator and DOOM).
 * In editions whose firmware code still occupies that spot (Tropical, Glacier),
 * right after the code in the first free region below 0x110000.
 */
/** Shared with paradise-zh-patcher: a complete erase page, never save-pool
 * padding. Validate the marker before trusting or reallocating this region. */
function languagePatchPages(rom) {
  const pages = [];
  for (let p = 0x90000; p < 0x110000; p += 0x1000) {
    const magic = String.fromCharCode(...rom.subarray(p + 0x80, p + 0x88));
    if (magic !== 'ZHLANG01' && magic !== 'ZHLANG02') continue;
    const version = magic === 'ZHLANG02' ? 2 : 1;
    let sum = 0; for (let i = 0; i < 0x80; i++) sum += rom[p + i];
    let valid = u32(rom, p + 0x88) === version && u32(rom, p + 0x8C) === p && u32(rom, p + 0x98) === 0x1000 &&
      u32(rom, p + 0x94) < (version === 1 ? 3 : 4) && u32(rom, p + 0x9C) === sum;
    if (version === 1) valid = valid && u32(rom, p + 36) === u32(rom, p + 0x90);
    else {
      const flags = u32(rom, p + 0xA0), label = u32(rom, p + 0xA4), stub = u32(rom, p + 0xA8);
      let metaSum = 0; for (let i = 0; i < 0xAC; i++) metaSum += rom[p + i];
      valid = valid && flags > 0 && flags <= 3 && u32(rom, p + 0xAC) === metaSum;
      valid = valid && (flags & 1 ? u32(rom, p + 36) === u32(rom, p + 0x90) : u32(rom, p + 0x90) === 0xFFFFFFFF);
      valid = valid && (flags & 2 ? label === u32(rom, p + 36 + (flags & 1 ? 12 : 0)) && stub >= 0x90000 && stub < 0x110000 && !(stub & 4095) : label === 0xFFFFFFFF && stub === 0);
    }
    if (!valid)
      throw new Error('damaged language-patch reservation; refusing to overwrite it');
    pages.push(p);
  }
  return pages;
}
function freeStubOff(rom, codeEnd, programSize) {
  const fitsFixed = STUB_OFF + 0x1000 + programSize <= Math.min(FELD_END, codeEnd);
  if (fitsFixed && isFF(rom, STUB_OFF, 0x1000 + programSize)) return STUB_OFF;
  let p = codeEnd;
  while (p > 0x90000 && isFF(rom, p - 0x1000, 0x1000)) p -= 0x1000;
  return p === STUB_OFF && !fitsFixed ? p + 0x1000 : p;
}
function feldAt(rom, stubOff, ph) {
  const v = u32(rom, stubOff + ph);
  if (v < 0x10000000 || v >= 0x11000000) return null;
  const off = v - 0x10000000 + XIP_DEC;
  const c = off + 0x140;
  if (off + 0x200 > rom.length || u32(rom, c) !== FELD_MAGIC) return null;
  const version = u32(rom, c + 4);
  const f = { off, stubOff, version, slotOff: u32(rom, c + 8), slotSize: u32(rom, c + 12), nslots: u32(rom, c + 16), flags: F_FIELDS, catOff: 0, catN: 0 };
  if (version >= 2) { f.flags = u32(rom, c + 36); f.catOff = u32(rom, c + 272); f.catN = u32(rom, c + 276); }
  if (f.flags & F_RING) {
    // Official 1.7.6 uses this bit for the Neon ring. Those menus have no
    // fork flags. Earlier forks set it for the optional shortcut instead.
    const neon = u32(rom, c + 28) === 0xD85000;
    if (!neon || ((f.flags & F_APPS) && !(f.flags & F_NO_SHORTCUT))) {
      const code = rom.subarray(off, Math.min(off + 0x10000, rom.length));
      const legacy = !neon || new TextDecoder().decode(code).includes('PMXVER:1.7.5-');
      if (legacy) f.flags = (f.flags & ~F_RING) | F_NO_SHORTCUT;
    }
  }
  f.slotOff2 = version >= 4 ? u32(rom, c + 364) : 0; f.slotN1 = version >= 4 ? u32(rom, c + 368) : 0;
  f.poolExtraOff = version >= 11 ? u32(rom, c + 612) : 0;
  f.poolExtraPages = version >= 11 ? u32(rom, c + 616) : 0;
  f.poolGaps = [];
  if (version >= 12) {
    if (c + 640 > rom.length) return null;
    const slots = Array.from({ length: f.nslots <= 6 ? f.nslots : 0 }, (_, i) => [slotAddr(f, i), slotAddr(f, i) + f.slotSize]);
    for (let i = 0; i < 2; i++) {
      const start = u32(rom, c + 624 + i * 8), count = u32(rom, c + 628 + i * 8);
      if (!start && !count) continue;
      const end = start + count * 0x1000;
      const limit = f.flags & F_RESIDENT_BANKS ? 0xD01000 : 0xD28000;
      if (f.nslots !== 6 || !(f.flags & F_FIELDS) || !count || start % 0x1000 ||
          (i === 0 ? start < f.off + u32(rom, c + 620) || end > CODE_END : start < SLOT_BASE || end > limit) ||
          slots.some(([a, b]) => start < b && end > a)) return null;
      f.poolGaps.push([start, end]);
    }
  }
  if ((f.flags & F_NEON_SAVES) && (f.slotOff !== NEON_SLOT_OFF || f.slotSize !== NEON_SLOT_SIZE ||
      f.nslots !== NEON_SLOT_COUNT || f.slotOff2 || f.slotN1 || f.poolExtraOff || f.poolExtraPages)) return null;
  if ((f.poolExtraOff || f.poolExtraPages) && (!poolExtraValid(f) || c + 620 > rom.length)) return null;
  return f;
}
/** Flash address of slot i (from menu version 4 the slots can lie in two regions). */
function slotAddr(f, i) { return f.slotOff2 && f.slotN1 && i >= f.slotN1 ? f.slotOff2 + (i - f.slotN1) * f.slotSize : f.slotOff + i * f.slotSize; }
/** Is the menu installed? Returns { off, stubOff, version, slotOff, slotSize, nslots, flags, catOff, catN } or null. */
function feldFind(rom, tpl) {
  const ph0 = findWord(tpl, PH_FELD);
  if (ph0 < 0) return null;
  // older stubs: menu address at 0xF0 (up to 1.2.6), 0x118 (1.2.7) and 0x148 (1.6.0 to 1.6.7)
  for (const ph of [...new Set([ph0, 0xF0, 0x118, 0x148])]) {
    const f = feldAt(rom, STUB_OFF, ph);
    if (f) return f;
    for (let p = 0x90000; p < 0x110000; p += 0x1000) { const g = p !== STUB_OFF && feldAt(rom, p, ph); if (g) return g; }
  }
  return null;
}

function menuVersion(rom, off, size = 0x10000) {
  return new TextDecoder().decode(rom.subarray(off, off + size))
    .match(/(?:PLVER|PMXVER):([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\x00/)?.[1] || '';
}

function menuPayload(artifact) {
  const tail = String.fromCharCode(...artifact.subarray(-32));
  return /^(?:PLBLD|PMXBLD):[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\x00+$/.test(tail)
    ? artifact.subarray(0, -32) : artifact;
}

// Older Menu builds used the ParaLab web release number for their display.
// Keep those bytes when the rebuilt program differs only in version strings.
function preserveMenuVersion(rom, rebuilt, off, size = 0x10000) {
  const oldVersion = menuVersion(rom, off, size), newVersion = menuVersion(rebuilt, off, size);
  if (!oldVersion || oldVersion === newVersion || oldVersion.length !== newVersion.length) return;
  const before = rom.subarray(off, off + size), after = rebuilt.subarray(off, off + size);
  if (before.length !== after.length) return;
  const oldTag = new TextEncoder().encode(oldVersion + '\0'), newTag = new TextEncoder().encode(newVersion + '\0');
  for (let i = 0; i < after.length; i++) {
    if (after[i] === newTag[0] && after[i + newTag.length - 1] === 0 &&
        newTag.every((byte, j) => after[i + j] === byte && before[i + j] === oldTag[j])) {
      i += newTag.length - 1;
    } else if (after[i] !== before[i]) return;
  }
  rebuilt.set(before, off);
  return true;
}

/** More programs of the menu (version 5): { name0, apps: [{ src, name }] } (empty without). */
function feldApps(rom, tpl) {
  const f = feldFind(rom, tpl), r = { name0: '', apps: [] };
  if (!f || f.version < 5) return r;
  const c = f.off + 0x140, str = (o) => { let t = ''; for (let k = 0; k < 12 && rom[o + k]; k++) t += String.fromCharCode(rom[o + k]); return t; };
  r.name0 = str(c + 380);
  const n = Math.min(u32(rom, c + 392), f.version >= 8 ? 12 : 6);
  for (let i = 0; i < n; i++) { const o = i < 6 ? c + 396 + 16 * i : c + 504 + 16 * (i - 6); r.apps.push({ src: u32(rom, o), name: str(o + 4) }); }
  // 1.6.9 test13 (version 9): main program of the start device out of the list, start when switched on
  if (f.version >= 9) { r.v9 = true; r.mainSrc = u32(rom, c + 600); r.auto = (u32(rom, c + 604) & 1) === 1; r.noClock = (u32(rom, c + 604) & 2) === 2; }   // 1.7.3 test7: clean ROM, clock not asked at the start
  if (f.version >= 7) r.dl = u32(rom, c + 500);   // test20: the flash app of the start device (DOWNLOAD)
  return r;
}
/** Saved slots (raw bytes) of a ROM with the menu, for moving them over. */
/*
 * Saved fields and the shared pool (1.2.12). The header page of field i sits at the start
 * of its slot. Older menus put the packed data right after it; from 1.2.12 the header says
 * "POOL" (word 5) and lists the pool pages (word 6 = count, u16 list at 2032). The pool is
 * every slot page except the header pages, numbered slot by slot.
 */
const POOL_MAGIC = 0x4C4F4F50, DPG_OFF = 2032, DPG_MAX = 1024;
const SLOT_TIME_MAGIC = 0x43544D50, SLOT_TIME_OFF = 4080;
function poolPages(f) { return f.slotSize / 0x1000 - 1; }
function poolExtraValid(f) {
  const a=f.poolExtraOff||0, n=f.poolExtraPages||0;
  return Number.isInteger(a) && Number.isInteger(n) && a>=0xF00000 && a<0xFF0000 && a%0x1000===0 && n>0 && n<=Math.floor((0xFF0000-a)/0x1000);
}
function poolCount(f) {
  return f.nslots * poolPages(f) + (poolExtraValid(f) ? f.poolExtraPages : 0) +
    (f.poolGaps || []).reduce((count, [a, b]) => count + (b - a) / 0x1000, 0);
}
function poolAddr(f, k) {
  const n = poolPages(f), base = f.nslots * n;
  if (k < base) return slotAddr(f, Math.floor(k / n)) + (k % n + 1) * 0x1000;
  let offset = (k - base) * 0x1000;
  if (poolExtraValid(f)) {
    if (offset < f.poolExtraPages * 0x1000) return f.poolExtraOff + offset;
    offset -= f.poolExtraPages * 0x1000;
  }
  for (const [a, b] of f.poolGaps || []) {
    if (offset < b - a) return a + offset;
    offset -= b - a;
  }
}
function slotRanges(f) {
  const ranges=Array.from({length:f.nslots},(_,i)=>[slotAddr(f,i),slotAddr(f,i)+f.slotSize]);
  if(f.flags & F_NEON_SAVES) ranges.push([f.slotOff-0x2000,f.slotOff]);
  if(poolExtraValid(f)) ranges.push([f.poolExtraOff,f.poolExtraOff+f.poolExtraPages*0x1000]);
  ranges.push(...(f.poolGaps || []));
  return ranges;
}
function neonActive(rom, f) {
  const at = f.slotOff - 0x1000, slot = u32(rom, at + 8);
  return u32(rom, at) === NEON_ACTIVE_MAGIC && u32(rom, at + 4) === (~NEON_ACTIVE_MAGIC >>> 0)
    && slot < f.nslots && u32(rom, at + 12) === (~slot >>> 0) ? slot : -1;
}
function neonSwitchPending(rom, f, base = 0) {
  const magic = SWITCH_JOURNAL_MAGIC, address = f.slotOff - 0x2000, at = address - base, slot = u32(rom, at + 16);
  return u32(rom, at) === magic && u32(rom, at + 4) === (~magic >>> 0) &&
    u32(rom, at + 8) === address && u32(rom, at + 12) === (~address >>> 0) &&
    slot < f.nslots && u32(rom, at + 20) === (~slot >>> 0);
}
/** Read slot i with read(addr, len) (sync, or async with slotReadAsync). { head, field, bytes, stream } or null. */
function slotParse(f, i, head) {
  if (u32(head, 0) !== SLOT_MAGIC) return null;
  const field = u32(head, 4), bytes = u32(head, 12);
  if (field < 1 || field > 6 || u32(head, 8) > 500) return null;
  const pool = u32(head, 20) === POOL_MAGIC, nd = pool ? u32(head, 24) : 0, np = poolCount(f), list = [];
  if (pool) {
    if (nd > DPG_MAX || bytes > nd * 0x1000) return null;
    for (let k = 0; k < nd; k++) { const x = head[DPG_OFF + 2 * k] | (head[DPG_OFF + 2 * k + 1] << 8); if (x >= np) return null; list.push(poolAddr(f, x)); }
  } else if (bytes > f.slotSize - 0x1000) return null;
  return { head, field, bytes, pool, list, b: slotAddr(f, i) };
}
function slotFill(p, chunk, k) { p.stream.set(chunk.subarray(0, Math.min(chunk.length, p.bytes - k * 0x1000)), k * 0x1000); }
function slotRead(rom, f, i) {
  const p = slotParse(f, i, rom.subarray(slotAddr(f, i), slotAddr(f, i) + 0x1000));
  if (!p) return null;
  p.stream = new Uint8Array(p.bytes);
  if (p.pool) p.list.forEach((a, k) => slotFill(p, rom.subarray(a, a + 0x1000), k));
  else p.stream.set(rom.subarray(p.b + 0x1000, p.b + 0x1000 + p.bytes));
  return p;
}
async function slotReadAsync(read, f, i, progress) {
  const head = new Uint8Array(await read(slotAddr(f, i), 0x1000));
  const p = slotParse(f, i, head);
  if (!p) {
    if (head.length !== 0x1000 || u32(head, 0) === SLOT_MAGIC) throw new Error('stored save header damaged');
    return null;
  }
  p.stream = new Uint8Array(p.bytes);
  const total = p.pool ? p.list.length * 0x1000 : (p.bytes + 0xFFF) & ~0xFFF;
  progress?.(0, total);
  if (p.pool) {
    for (let k = 0; k < p.list.length; k++) {
      slotFill(p, await read(p.list[k], 0x1000), k);
      progress?.((k + 1) * 0x1000, total);
    }
  } else {
    p.stream.set((await read(p.b + 0x1000, total, progress)).subarray(0, p.bytes));
  }
  return p;
}
function packedSlotPage(save, index) {
  const start = index * 0x1000, data = new Uint8Array(0x1000).fill(0xFF);
  data.set(save.stream.subarray(start, Math.min(save.bytes, start + 0x1000)));
  return data;
}
function poolRequirements(saved, nslots) {
  const core = root.ParaLabCore || (typeof require !== 'undefined' && require('./core.js'));
  const pages = new Map(), requirements = [];
  let count = 0;
  for (const save of saved || []) {
    if (save.index < 0 || save.index >= nslots) continue;
    for (let i = 0; i * 0x1000 < save.bytes; i++) {
      const data = packedSlotPage(save, i), hash = core.crc32(data);
      const sameHash = pages.get(hash);
      if (sameHash?.some(other => data.every((value, k) => value === other[k]))) continue;
      if (sameHash) sameHash.push(data);
      else pages.set(hash, [data]);
      count++;
    }
    requirements.push({ index: save.index, count });
  }
  return requirements;
}
function storedSlotError(profile, neon, index, cause, capacity) {
  const error = new Error(neon ? 'stored save ' + (index + 1) + ' does not fit here' :
    'the stored save of ' + cap(profile.names[index]) + ' does not fit here', { cause });
  error.code = capacity ? 'slotPoolFull' : cause?.code;
  error.p = { f: index + 1, ...capacity };
  return error;
}
/**
 * Write a saved field into slot i of image out (pool format). used: Set of pool pages taken
 * by fields already placed. Returns the written addresses; throws if the pool is full.
 */
function slotPlace(out, f, i, s, used) {
  const n = poolCount(f), nd = Math.ceil(s.bytes / 0x1000), pages = [], own = i * poolPages(f);
  if (nd > DPG_MAX) throw new Error('the stored saves do not fit into the room for the fields');
  // Plan before writing. Only identical complete pages may share an allocation;
  // used pages are immutable, including pages referenced by another save.
  const pending = new Map(), added = new Set();
  for (let k = 0; k < nd; k++) {
    const pg = packedSlotPage(s, k);
    let found = -1;
    for (const x of [...used, ...added]) {
      const data = pending.get(x) || out.subarray(poolAddr(f, x), poolAddr(f, x) + 0x1000);
      let same = true; for (let q = 0; q < 0x1000; q++) if (data[q] !== pg[q]) { same = false; break; }
      if (same) { found = x; break; }
    }
    if (found < 0) {
      for (let r = 0; r < n; r++) { const x = (own + r) % n; if (!used.has(x) && !added.has(x)) { found = x; break; } }
      if (found < 0) {
        const error = new Error('the stored saves do not fit into the room for the fields');
        error.code = 'slotPoolFull';
        throw error;
      }
      added.add(found); pending.set(found, pg);
    }
    pages.push(found);
  }
  const h = new Uint8Array(0x1000).fill(0xFF);
  h.set(s.head.subarray(0, DPG_OFF));
  // Imported UART saves carry clock origins outside the pool-page table.
  h.set(s.head.subarray(SLOT_TIME_OFF, 0x1000), SLOT_TIME_OFF);
  w32(h, 4, i + 1); w32(h, 20, POOL_MAGIC); w32(h, 24, nd); w32(h, 28, 0);
  pages.forEach((x, k) => { h[DPG_OFF + 2 * k] = x & 255; h[DPG_OFF + 2 * k + 1] = x >> 8; });
  const b = slotAddr(f, i), written = [b];
  for (const [x, pg] of pending) { const a = poolAddr(f, x); out.set(pg, a); used.add(x); written.push(a); }
  out.set(h, b);
  return written;
}

// ---------------------------------------------------------------- one stored save as pages (1.6.8)
/* The menu packs every page with LZSS: flag byte for 8 entries (bit = reference), reference = 2 bytes
 * ((distance-1)<<4 | (length-3)), length field 15: one more byte added to 18 (up to 273). Same as device/menu/main.c. */
function lzUnpack(inp, n) {
  const out = new Uint8Array(0x1000); let i = 0, o = 0;
  while (o < 0x1000) {
    if (i >= n) throw new Error('stored save damaged');
    const f = inp[i++];
    for (let b = 0; b < 8 && o < 0x1000; b++) {
      if (f & (1 << b)) {
        if (i + 2 > n) throw new Error('stored save damaged');
        const v = inp[i] | (inp[i + 1] << 8); i += 2;
        const off = (v >> 4) + 1; let len = (v & 15) + 3;
        if ((v & 15) === 15) { if (i >= n) throw new Error('stored save damaged'); len += inp[i++]; }
        if (off > o || o + len > 0x1000) throw new Error('stored save damaged');
        for (let k = 0; k < len; k++, o++) out[o] = out[o - off];
      } else { if (i >= n) throw new Error('stored save damaged'); out[o++] = inp[i++]; }
    }
  }
  if (i !== n) throw new Error('stored save damaged');
  return out;
}
function lzPack(p) {
  const out = [], head = new Int32Array(4096).fill(-1), prev = new Int32Array(4096).fill(-1);
  const h = (i) => ((p[i] * 1089 + p[i + 1] * 33 + p[i + 2]) & 4095);
  let i = 0, fpos = 0, bit = 8;
  while (i < 0x1000) {
    if (bit === 8) { fpos = out.length; out.push(0); bit = 0; }
    let best = 0, boff = 0;
    if (i + 3 <= 0x1000) {
      let j = head[h(i)], tries = 0;
      while (j >= 0 && tries < 48) {
        let l = 0; while (l < 273 && i + l < 0x1000 && p[j + l] === p[i + l]) l++;
        if (l > best) { best = l; boff = i - j; if (l === 273) break; }
        j = prev[j]; tries++;
      }
    }
    const step = best >= 3 ? best : 1;
    if (best >= 3) {
      const ln = best - 3; out[fpos] |= 1 << bit;
      if (ln < 15) { const v = ((boff - 1) << 4) | ln; out.push(v & 255, v >> 8); }
      else { const v = ((boff - 1) << 4) | 15; out.push(v & 255, v >> 8, ln - 15); }
    } else out.push(p[i]);
    bit++;
    for (let k = 0; k < step; k++, i++) if (i + 3 <= 0x1000) { const x = h(i); prev[i] = head[x]; head[x] = i; }
  }
  return Uint8Array.from(out);
}
/** Pages of a stored save (from slotRead/slotReadAsync): Map address -> 4 KB. */
function slotClock(p, h) {
  if (u32(h, SLOT_TIME_OFF) !== SLOT_TIME_MAGIC) return p;
  const from = u32(h, SLOT_TIME_OFF + 4), to = u32(h, SLOT_TIME_OFF + 8);
  if (u32(h, SLOT_TIME_OFF + 12) !== ((SLOT_TIME_MAGIC ^ from ^ to) >>> 0)) throw new Error('stored save clock damaged');
  const crc = () => {
    let c = 0;
    for (let i = 4; i < p.length; i++) { c ^= p[i]; for (let b = 0; b < 8; b++) c = c & 1 ? (c >>> 1) ^ 0xA001 : c >>> 1; }
    return c;
  };
  const c = crc(), days = u32(p, 12), sec = u32(p, 16), base = days * 86400 + sec + from - to;
  if (u16(p, 0) !== c || u16(p, 2) !== (~c & 0xFFFF) || days > 40000 || sec >= 86400 || base < 0 || base > 0xFFFFFFFF) throw new Error('stored save clock damaged');
  w32(p, 12, Math.floor(base / 86400)); w32(p, 16, base % 86400);
  const next = crc(); w16(p, 0, next); w16(p, 2, ~next);
  return p;
}
function slotPages(s, resolveClock = true) {
  const np = u32(s.head, 8), pages = new Map(); let pos = 0, sum = 0;
  for (let k = 0; k < s.bytes; k++) sum = (sum + s.stream[k]) >>> 0;
  if (np > 500 || sum !== u32(s.head, 16)) throw new Error('stored save damaged');
  for (let k = 0; k < np; k++) {
    const pg = u16(s.head, 32 + 4 * k), n = u16(s.head, 34 + 4 * k);
    if (!n || pos + n > s.bytes || (k && pg <= u16(s.head, 28 + 4 * k))) throw new Error('stored save damaged');
    const addr = pg * 0x1000, p = lzUnpack(s.stream.subarray(pos, pos + n), n);
    pages.set(addr, resolveClock && (addr === 0xEFE000 || addr === 0xEFF000) ? slotClock(p, s.head) : p); pos += n;
  }
  if (pos !== s.bytes) throw new Error('stored save damaged');
  return pages;
}
function slotExportPages(pages, head) {
  const result = new Map(pages);
  if (u32(head, SLOT_TIME_OFF) !== SLOT_TIME_MAGIC) return result;
  for (const address of [0xEFE000, 0xEFF000]) {
    const data = pages.get(address);
    if (data && !data.every(byte => byte === 255)) result.set(address, slotClock(Uint8Array.from(data), head));
  }
  return result;
}
/** A save (Map address -> 4 KB, only pages from..to that are not empty) packed like the menu does, for slotPlace. */
function slotBuild(pages, i, from, to, sourceHead, extra = []) {
  const head = new Uint8Array(0x1000).fill(0xFF), parts = []; let np = 0, bytes = 0, sum = 0;
  if (sourceHead) head.set(sourceHead.subarray(SLOT_TIME_OFF), SLOT_TIME_OFF);
  for (const a of [...pages.keys()].sort((x, y) => x - y)) {
    const d = pages.get(a);
    if (((a < from || a >= to) && !extra.some(([start, end]) => a >= start && a < end)) || d.length !== 0x1000 || d.every((v) => v === 0xFF)) continue;
    if (np >= 500) throw new Error('save too big for a slot');
    const c = lzPack(d); parts.push(c);
    w16(head, 32 + 4 * np, a >>> 12); w16(head, 34 + 4 * np, c.length); np++;
    bytes += c.length; for (const v of c) sum = (sum + v) >>> 0;
  }
  const stream = new Uint8Array(bytes); let o = 0; for (const c of parts) { stream.set(c, o); o += c.length; }
  w32(head, 0, SLOT_MAGIC); w32(head, 4, i + 1); w32(head, 8, np); w32(head, 12, bytes); w32(head, 16, sum);
  return { head, field: i + 1, bytes, stream };
}
/** Pool pages used by the stored saves (heads: slot index -> header page or null), except slot skip. */
function poolUsed(f, heads, skip) {
  const used = new Set();
  heads.forEach((h, j) => {
    if (j === skip || !h) return;
    const p = slotParse(f, j, h);
    if (!p) {
      if (h.length !== 0x1000 || u32(h, 0) === SLOT_MAGIC) throw new Error('stored save header damaged');
      return;
    }
    if (p.pool) for (let k = 0; k < u32(h, 24); k++) used.add(h[DPG_OFF + 2 * k] | (h[DPG_OFF + 2 * k + 1] << 8));
    else for (let k = 0; k < Math.ceil(p.bytes / 0x1000); k++) used.add(j * poolPages(f) + k);
  });
  return used;
}
/** Field number a settings block (4 KB) stands for, -1 unknown. */
function fieldOfSettings(rom, p) {
  const e = edition(rom); if (!e || !p) return -1;
  const P = profileOf(rom, e.profile);
  let f = p[P.fieldByte];
  if (P.six && f < 4) f = P.sixMap[(p[P.six] === 1 ? 4 : 0) + f];
  return f < P.names.length ? f : -1;
}
/**
 * The save slots of the menu for the Studio (1.6.8): { f, saves (numbered saves or one per field), live (slot of the
 * save now in use, it is not stored in a slot), list: [{ i, used }] } or null without slots.
 */
function saveSlots(rom, tpl) {
  const f = feldFind(rom, tpl);
  if (!f || !(f.flags & F_FIELDS) || f.nslots < 1) return null;
  const saves = f.version >= 6 && (f.flags & F_SAVES) !== 0 && f.nslots >= 2, list = [];
  for (let i = 0; i < f.nslots; i++) list.push({ i, used: !!slotParse(f, i, rom.subarray(slotAddr(f, i), slotAddr(f, i) + 0x1000)) });
  let live = -1;
  if (f.flags & F_NEON_SAVES) live = neonActive(rom, f);
  else if (saves) {
    const v = rom[0xEFE000 + 0xF06];
    if (v >= 1 && v <= f.nslots) live = v - 1; else { const fr = list.find((x) => !x.used); live = fr ? fr.i : 0; }
  } else live = fieldOfSettings(rom, rom.subarray(0xEFE000, 0xEFF000));
  return { f, saves, live, list };
}
function feldSlots(rom, tpl) {
  const f = feldFind(rom, tpl);
  if (!f || !(f.flags & F_FIELDS)) return [];
  const out = [];
  if (f.flags & F_NEON_SAVES) {
    out.neonActive = neonActive(rom, f);
    if (out.neonActive < 0 || neonSwitchPending(rom, f)) throw new Error('finish Neon save recovery on the device before rebuilding the menu');
  }
  for (let i = 0; i < f.nslots; i++) {
    if (i === out.neonActive) continue;
    const s = slotRead(rom, f, i);
    if (!s) continue;
    // Slot ID: from menu version 3 the field number + 1, before that (v0.9.4/v0.9.5) the edition ID
    out.push(Object.assign(s, { index: f.version >= 3 ? s.field - 1 : i }));
  }
  return out;
}

// ---------------------------------------------------------------- catalog
/*
 * Items from the user's own image, as in the TamaParadise app (Bilder.kt):
 * picture table found by its shape, item table (46-byte records), English
 * text table found by its marker words. Name = text number in the record plus one.
 */
const SATZ = 46, CH_A = 318;
const SONDER = { 305: ' ', 317: ' ', 375: '&', 376: "'", 381: '.', 370: '!', 388: '?', 382: '/' };
for (let i = 0; i < 10; i++) SONDER[306 + i] = String(i);   // 1.6.8: digits (names changed in the Studio)
const WORTE = ['FOOD', 'SNACKS', 'OUTSIDE TOY', 'LAB LOG', 'MILK'];
/*
 * The image table of the ROM. Only searched inside the asset archive (from 0x111000 to
 * its end): programs built in by the Studio (DOOM, TamaEmu) contain tables that look
 * alike, and DOOM sits before the archive's image table.
 */
function bildTabelle(d) {
  const end = Math.min(d.length, assetEnd(d));
  for (let o = 0x111000; o + 4 < end; o += 4) {
    const e0 = u32(d, o);
    if (e0 < 0x1000 || e0 > 0x8000 || e0 % 4) continue;
    let prev = e0, ok = true;
    for (let i = 1; i < 60; i++) { const w = u32(d, o + 4 * i); if (w <= prev || w > 0x1000000) { ok = false; break; } prev = w; }
    if (!ok) continue;
    const k = o + e0;
    if (k + 24 >= d.length) continue;
    const g = u32(d, k), p = u32(d, k + 20);
    if (p > 24 && p < g && g >= 1 && g <= 0x20000 && p % 8 === 0 && d[k + 8] > 0 && d[k + 9] > 0) return o;
  }
  return -1;
}
function itemTabelle(d, nb) {
  let best = -1, bn = 0;
  for (let o = 0; o + SATZ < d.length; o += 2) {
    const k0 = u16(d, o);
    if (k0 < 5001 || k0 > 9999) continue;
    const seen = new Set(); let n = 0;
    while (n < 400 && o + n * SATZ + 5 < d.length) {
      const k = u16(d, o + n * SATZ), b = u16(d, o + n * SATZ + 4);
      if (k < 5001 || k > 9999 || b >= nb || seen.has(k)) break;
      seen.add(k); n++;
    }
    if (n > bn) { bn = n; best = o; }
    if (n > 8) o += n * SATZ - 2;
  }
  return [best, bn];
}
function zeichenkette(d, t, n) {
  const ab = u16(d, t + 2 * n);
  if (ab <= 0 || ab > 0x8000) return '';
  let o = t + 2 * ab, s = '';
  while (s.length < 40) {
    const c = u16(d, o);
    if (c === 0) break;
    if (c >= CH_A && c < CH_A + 26) s += String.fromCharCode(65 + c - CH_A);
    else if (SONDER[c] !== undefined) s += SONDER[c];
    else return '';
    o += 2;
  }
  return s.trim();
}
function wort3(d, t, n) {
  const ab = u16(d, t + 2 * n);
  if (ab <= 0 || ab > 0x8000) return false;
  for (let k = 0; k < 3; k++) { const c = u16(d, t + 2 * ab + 2 * k); if (c < CH_A || c >= CH_A + 26) return false; }
  return true;
}
function textTabelle(d) {
  let best = -1, bp = 0;
  for (let o = 0; o < d.length - 8; o += 2) {
    const n = u16(d, o);
    if (n < 100 || n > 4000 || !(u16(d, o + 2) > n && u16(d, o + 4) > u16(d, o + 2) && u16(d, o + 6) > u16(d, o + 4)) || !wort3(d, o, 1)) continue;
    let prev = n, ok = true;
    for (let i = 1; i < Math.min(n, 200); i++) { const w = u16(d, o + 2 * i); if (w < prev || w > 0x8000) { ok = false; break; } prev = w; }
    if (!ok) continue;
    let p = 0; for (let k = 1; k < 120; k++) if (WORTE.includes(zeichenkette(d, o, k))) p++;
    if (p > bp) { bp = p; best = o; }
  }
  return bp >= 2 ? best : -1;
}
/*
 * Byte sum of an item picture entry, as the menu computes it after copying the entry
 * to RAM (header, sub-image table, palette, pixel data of all sub-images). 0 = unknown.
 */
function picSum(d, P, pic) { const i = picInfo(d, P, pic); return i ? i.sum : 0; }
/* Where the picture entry lies in flash, its length, byte sum and first word (or null). */
function picInfo(d, P, pic) {
  const n = u32(d, P) / 4; if (pic >= n) return null;
  const e = P + u32(d, P + 4 * pic); if (e & 3) return null;
  const flags = d[e + 4], bpp = d[e + 5], sw = d[e + 8], sh = d[e + 9];
  if (bpp > 3 || !sw || !sh) return null;
  const iw = d[e + 12] || 1, ih = d[e + 13] || 1, cnt = iw * ih, bits = 1 << bpp, mask = (1 << bits) - 1;
  const need = (sw * sh * bits + 7) >> 3, po = u16(d, e + 18), px = u16(d, e + 20);
  let end = px + 8 * cnt;
  for (let c = 0; c < cnt; c++) {
    let x;
    if (flags & 0x60) { const w = u32(d, e + px + 8 * c), off = w & 0x7FFFFFFF, ln = u32(d, e + px + 8 * c + 4); x = px + off + ((w & 0x80000000) ? need : ln); }
    else x = px + (c + 1) * need;
    if (x > end) end = x;
  }
  end = Math.max(end, po + 2 * (mask + 1));
  if (end > 12288 || e + end > d.length) return null;
  let sum = 0; for (let i = 0; i < end; i++) sum += d[e + i];
  return { addr: e, len: end, sum: (sum & 0xFFFF) || 1, head: u32(d, e) };
}
const NEON_ITEM_LIMITS = [0, 10, 10, 10, 10, 5, 5, 5, 1];
function neonBagLayout(d) {
  const save = root.ParaLabSaves || (typeof require !== 'undefined' ? require('./saves.js') : null);
  return !!save?.neonSaveLayout(d) && u32(d, 0x8F61C) === 0xF88DB081
    && u32(d, 0x8F648) === 0x0780F8D0 && u32(d, 0x8F670) === 0x08C0F8D0
    && NEON_ITEM_LIMITS.every((limit, type) => d[0xA6738 + type] === limit);
}
/** The data pack stores halfword offsets. Its item table is entry 10. */
function packedItemTable(d, count) {
  const base = 0x111000;
  if (u32(d, base) !== 0x32435241 || u32(d, base + 12) !== 3) return [-1, 0];
  const pack = base + u32(d, base + 20), size = u32(d, base + 28);
  if (u32(d, base + 16) || pack < base + 64 || pack + size > assetEnd(d) || pack + size > d.length) return [-1, 0];
  const start = 2 * u32(d, pack + 40), end = 2 * u32(d, pack + 44);
  if (!count || start < 48 || end > size || end - start !== count * SATZ) return [-1, 0];
  return [pack + start, count];
}
/** Catalog: [{ id, fixed, pic, sum, name }] ascending, only groups 5 to 8. */
function itemCatalog(d) {
  const bt = bildTabelle(d);
  if (bt < 0) return [];
  const editionId = edition(d)?.id;
  const neon = editionId === 8;
  const imported = u32(d, 0x107FD0) === 0x31495A4E;
  const importedCount = [0, 305, 305, 305, 333, 400, 400, 400][editionId];
  const [it, n] = neon || imported ? packedItemTable(d, neon ? 406 : importedCount) : itemTabelle(d, u32(d, bt) / 4);
  if (it < 0 || n < 100) return [];
  const tt = textTabelle(d);
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = it + i * SATZ, id = u16(d, o);
    if (id < (neon ? 5000 : 5001) || id > 8999) continue;
    const max = neon ? NEON_ITEM_LIMITS[d[o + 22]] : 0;
    if ((neon && !max) || (imported && !d[o + 22])) continue;
    const pic = u16(d, o + 4) || (imported ? u16(d, o + 6) : 0);
    const pi = (neon || imported) && !pic ? null : picInfo(d, bt, pic);
    out.push({ id, max, fixed: u16(d, o + 24) === 0xFFFF, pic, sum: pi ? pi.sum : 0, at: pi, text: u16(d, o + 2) + 1, name: tt >= 0 ? zeichenkette(d, tt, u16(d, o + 2) + 1) : '' });
  }
  out.sort((a, b) => a.id - b.id);
  out.pack = bt;
  return out;
}
/*
 * Characters for the TAMA menu (1.6.8): baby, kid, young and adult of the character table with their
 * English names. fixed 2, stage, field = index + 1 in the menu's field list (P.names), 0 = none.
 */
const FIELD_DEFAULT = new Set(['LAND', 'WATER', 'SKY', 'FOREST', 'TROPICAL', 'ICE', 'GLACIER']);
/** Text numbers of the field names (1.6.8): the three fields at 14..16, the further ones of six fields at 64..66 */
const FIELD_TEXT = [14, 15, 16, 64, 65, 66];
const TYPE_NAMES = { 1: 'LAND', 2: 'WATER', 3: 'SKY', 4: 'FOREST', 5: 'TROPICAL', 6: 'GLACIER' };
const TPRV_MAGIC = 0x56525054, TPRV_RECORD = 72;
function byteSum(b) { let s = 0; for (const v of b) s += v; return (s & 65535) || 1; }
/* References only: selected compressed cells/palettes stay in the ROM archive.
 * The renderer needs neither game RAM nor calls into firmware code. */
function characterPreviewData(d, C, ctx) {
  const entry = ctx.root.ents[1];
  // ARC may include up to three alignment bytes in clen. This is ordinary
  // uncompressed storage, including ROMs rebuilt by the Studio.
  if (entry.flags || (entry.clen !== entry.ulen && entry.clen !== ((entry.ulen + 3) & ~3))) return new Map();
  const pack = 0x111000 + ctx.root.ents[1].offset;
  const chars = C.characterSprites(ctx);
  if (!chars.length) return new Map();
  const poses = new Map(), groups = new Set(ctx.groups), layers = C.paraLayers(ctx.files[0]);
  if (!layers) return new Map();
  for (const f of layers.frames) {
    const b = f.find(l => groups.has(l.img)); if (!b) continue;
    const e = f.find(l => l.img === b.img + 1), m = f.find(l => l.img === b.img + 2); if (!e || !m) continue;
    const prev = poses.get(b.img), neutral = e.sub === 0 && m.sub === 0;
    if (prev && (prev.neutral || !neutral)) continue;
    poses.set(b.img, { neutral, bs: b.sub, es: e.sub, ms: m.sub, ex: e.x - b.x, ey: e.y - b.y, mx: m.x - b.x, my: m.y - b.y });
  }
  const palette = C.characterPaletteVariants(ctx.entries);
  const variants = palette ? {
    addr: pack + u32(ctx.files[1], palette.index * 4) + palette.offset, sum: byteSum(palette.bytes),
  } : null;
  const part = (i, sub) => {
    const e = ctx.entries[i]; if (!e) return null;
    const h = C.spriteHeader(e);
    if (h.bpp !== 2 || h.iw !== 1 || h.ih !== 1 || sub >= h.numSprites || h.sw > 64 || h.sh > 64) return null;
    const base = pack + u32(ctx.files[1], i * 4), raw = h.sw * h.sh / 2;
    let off = h.pixOffset + sub * raw, len = raw, flags = h.flags;
    if (flags & 0x60) {
      const v = u32(e, h.pixOffset + sub * 8);
      off = h.pixOffset + (v & 0x7FFFFFFF); len = v >>> 31 ? raw : u32(e, h.pixOffset + sub * 8 + 4);
      if (v >>> 31) flags &= ~0x60;
    }
    if (!len || len > 12288 || off + len > e.length || h.palOffset + 32 > e.length) return null;
    return { addr: base + off, len, raw, pal: base + h.palOffset, w: h.sw, h: h.sh,
      flags: (flags & 0xE4) | h.bpp, tr: h.transp, sum: byteSum(e.subarray(off, off + len)), palSum: byteSum(e.subarray(h.palOffset, h.palOffset + 32)) };
  };
  const out = new Map();
  function add(id, indices, subs, pose) {
    const parts = indices.map((index, i) => part(index, subs[i]));
    if (parts.every(Boolean) && [pose.ex, pose.ey, pose.mx, pose.my].every(n => Math.abs(n) <= 64)) {
      out.set(id, { parts, pose, variants });
    }
  }
  for (const c of chars) {
    const g = c.group, p = poses.get(g);
    if (p) add(c.id, [g, g + 1, g + 2], [p.bs, p.es, p.ms], p);
  }

  // Remapped Neon sprites may share slots with legacy characters. The
  // native neutral animation frame identifies each layer independently.
  if (ctx.editionId !== 8) {
    for (const c of C.charTable(ctx.files[0])) {
      if (c.id >= 9000 || c.field < 7 || c.field > 9 || c.stage < 3 || c.stage > 5) continue;
      const neutral = layers.frameAt(54 * c.animation + 1);
      if (!neutral) continue;
      const [b, e, m] = [0, 1, 15].map(type => neutral.find(layer => layer.type === type && layer.sub === 0));
      if (!b || !e || !m) continue;
      add(c.id, [b.img, e.img, m.img], [b.sub, e.sub, m.sub],
        { ex: e.x - b.x, ey: e.y - b.y, mx: m.x - b.x, my: m.y - b.y });
    }
  }
  return out;
}
function charCatalog(d, P, withPreview = false) {
  const C = typeof ParaLabCore !== 'undefined' ? ParaLabCore : (typeof require !== 'undefined' ? require('./core.js') : null);
  if (!C) return [];
  let ctx; try { ctx = C.openRom(d); } catch (e) { return []; }
  const tt = textTabelle(d), out = [], previews = withPreview ? characterPreviewData(d, C, ctx) : new Map();
  const nt = root.ParaLabNeonTransplant || (typeof require !== 'undefined'
    ? require('../device/rom-patches/experimental-neon/transplant.js') : null);
  const imported = nt?.installed(d);
  const gen3Book = P.name === 'gen3' && imported;
  for (const c of C.charTable(ctx.files[0])) {
    if (c.id < 1001 || c.id > 4999 || c.stage < 2 || c.stage > 5 || (c.stage !== 2 && !C.FIELD_NAMES[c.field])) continue;
    const nm = (tt >= 0 ? zeichenkette(d, tt, c.name) : '') || ('NO. ' + c.id);
    const fi = P.name === 'neon' || (imported && c.field >= 7) ? c.field - 1
      : gen3Book && c.field > 0 ? [0, 3, 4, 5, 2, 0, 1][c.field]
      : P.names.indexOf(TYPE_NAMES[c.field]);
    out.push({ id: c.id, fixed: 2, pic: 0, sum: (c.stage & 255) | ((fi + 1) << 8), at: null, name: nm.replace(/\s+/g, ' '), preview: previews.get(c.id) });
  }
  return out;
}
/** Characters the TAMA menu offers (for the Studio's save editor too): [{ id, stage, field, name }] */
function characters(d) {
  const e = edition(d); if (!e) return [];
  const P = profileOf(d, e.profile);
  return charCatalog(d, P).map((c) => ({ id: c.id, stage: c.sum & 255, field: (c.sum >> 8) - 1, name: c.name }));
}
function saveEditorRoster(rom, editionId, menu, names, assets = rom) {
  const id = editionId, neon = id === 8, six = id >= 5 && id <= 7;
  const sky = !!(menu?.flags & F_BOOK_SKY);
  const book6 = !!(menu?.flags & F_BOOK6);
  const version = book6 ? u32(rom, menu.stubOff + 0x304) : 0;
  const imported = version === 3 ? 6 : version >= 4 ? 3 : 0;
  const groups = assets && !neon ? characters(assets) : [];
  const fields = neon ? 3 : imported ? imported + 3 : sky ? book6 ? 7 : 4 : book6 ? names.length : 3;
  const results = [];
  for (let field = 0; field < fields; field++) {
    const extraSky = sky && field === (book6 ? 6 : 3);
    const extraNeon = imported && field >= imported && field < imported + 3;
    const max = neon ? field === 0 ? 22 : 21 : extraNeon ? field === imported + 1 ? 38 : 24 : 22;
    const group = groups.filter(entry => entry.stage >= 3 && entry.field === (extraSky ? 3 : extraNeon ? 6 + field - imported : field));
    const neonPointer = neon && assets ? u32(assets, 0xB0A28 + 8 * field) - 0x10000000 + XIP_DEC : 0;
    const nativeNeon = neonPointer > 0 && neonPointer + 2 * max <= assets.length && u32(assets, 0xB0A2C + 8 * field) === max;
    if (!neon && assets && group.length !== max) continue;
    if (id <= 3 && !assets) continue;
    const from = neon ? 0x94 + 4 * field : extraSky ? 0xF80 : extraNeon ? 0xF98 + 8 * (field - imported) :
      id <= 3 ? 0x88 : field < 3 ? (six ? 0x94 : 0x88) + 4 * field : 0xF80 + 4 * (field - 3);
    const title = extraSky ? 'Sky' : extraNeon ? NEON_FIELD_NAMES[field - imported] : names[field];
    for (let index = 0; index < max; index++) {
      const character = group[index]?.id ?? (nativeNeon ? u16(assets, neonPointer + index * 2) : null);
      const bit = from * 8 + (id <= 3 ? character % 1000 : index);
      results.push({ bit, viewed: bit + 8 * (extraNeon ? 24 : !neon && field >= 3 ? 12 : 16),
        id: character, index, field, title, extension: !neon && field >= 3 });
    }
  }
  return results;
}
/*
 * Catalog: 8 byte header, 28 bytes per entry, then "PEXT" and 12 bytes per entry:
 * flash address of the picture entry, its length, byte sum, first word. The menu
 * reads the picture straight from there (no lookup in the ROM's image table).
 * On Neon, the upper nibble of the picture word holds the native item limit.
 */
const EXT_MAGIC = 0x54584550;
function catalogBlob(cat, residents) {
  const x = 8 + 28 * cat.length;
  const previews = cat.filter(c => c.preview), end = x + 4 + 12 * cat.length;
  const previewEnd = end + (previews.length ? 24 + TPRV_RECORD * previews.length : 0);
  const b = new Uint8Array(previewEnd + (residents?.length || 0));
  if (residents) b.set(residents, previewEnd);
  w32(b, x, EXT_MAGIC);
  cat.forEach((c, i) => { const o = x + 4 + 12 * i; if (c.at) { w32(b, o, c.at.addr); w16(b, o + 4, c.at.len); w16(b, o + 6, c.at.sum); w32(b, o + 8, c.at.head); } });
  w32(b, 0, CAT_MAGIC); w32(b, 4, cat.length);
  cat.forEach((c, i) => {
    const o = 8 + 28 * i, nm = c.name.slice(0, 20);
    w16(b, o, c.id); b[o + 2] = c.fixed === 2 ? 2 : c.fixed ? 1 : 0; b[o + 3] = nm.length; w16(b, o + 4, c.pic | ((c.max || 0) << 12)); w16(b, o + 6, c.sum || 0);
    for (let k = 0; k < nm.length; k++) b[o + 8 + k] = nm.charCodeAt(k);
  });
  if (previews.length) {
    w32(b, end, TPRV_MAGIC); w32(b, end + 4, 1); w32(b, end + 8, TPRV_RECORD); w32(b, end + 12, previews.length);
    const variants = previews[0].preview.variants;
    w32(b, end + 16, variants ? variants.addr : 0); w32(b, end + 20, variants ? variants.sum : 0);
    previews.forEach((c, i) => {
      const o = end + 24 + TPRV_RECORD * i, p = c.preview;
      w16(b, o, c.id);
      p.parts.forEach((v, j) => {
        const q = o + 4 + 20 * j;
        w32(b, q, v.addr); w16(b, q + 4, v.len); w16(b, q + 6, v.raw); w32(b, q + 8, v.pal);
        b[q + 12] = v.w; b[q + 13] = v.h; b[q + 14] = v.flags; b[q + 15] = v.tr;
        w16(b, q + 16, v.sum); w16(b, q + 18, v.palSum);
      });
      [p.pose.ex, p.pose.ey, p.pose.mx, p.pose.my].forEach((v, j) => w16(b, o + 64 + j * 2, v & 65535));
    });
  }
  return b;
}

// ---------------------------------------------------------------- install and remove
function doomCodeEnd(rom) {
  let e = DOOM_SAVE;
  while (e > DOOM_CODE && rom[e - 1] === 0xFF) e--;
  return page(e);
}
function assetEnd(rom) { return 0x111000 + 16 + u32(rom, 0x111000 + 8); }

// During the vanilla active-Tama rebuild, retain the settings' eyes, breeding
// generation and color for Paramix's pending marker (0xFF000000 in record zero's length).
// The original native generator and its subsequent flag clearing stay in place.
const APPEARANCE_REBUILD = [
  [0x41E84, '41f69c30c1f60000b0f805000009c007e8b1ffe740f6a031c1f60001b1f80401a1f806010120a1f80e0191f8190140f01f0081f81901', '41f69c31', 'de02', 'f861'],
  [0x43E8C, '41f69c30c1f60000b0f805000009c007e8b1ffe740f6a031c1f60001b1f80801a1f80a010120a1f8120191f81d0140f01f0081f81d01', '41f69c31', 'de02', 'f461'],
  [0x48A50, '41f6e430c1f60000b0f805000009c007e8b1ffe740f6e831c1f60001b1f81401a1f816010120a1f81e0191f8290140f01f0081f82901', '41f6e431', 'dc02', 'e861'],
  [0x4902C, '41f29020c1f60000b0f805000009c007e8b1ffe740f29421c1f60001b1f81401a1f816010120a1f81e0191f8290140f01f0081f82901', '41f29021', 'e402', 'e861'],
].map(([off, stock, flag, record, delta]) => {
  const bytes = (hex) => Uint8Array.from(hex.match(/../g), (b) => parseInt(b, 16));
  // Test the original rebuild flag, then the pending marker. On an ordinary
  // rebuild, copy body to eyes, set breeding generation to 1 and use the default color.
  const patched = bytes(flag + 'c1f600014879c0061fd54ef20c12c6f2' + record +
    '1268b2f17f4f0bd0a1f6' + delta + '0888488001204881487d40f01f00487500bf00bf');
  return { off, stock: bytes(stock), patched };
});
function neonAppearance(rom) {
  const table = 0xAE954;
  if (feldId(rom) !== 8 || u32(rom, table) !== 0x60E4E000 ||
      u32(rom, table + 4) !== 0x60D8F000 || u32(rom, table + 8) !== 0x60E52000) return null;
  const { off, stock, patched } = APPEARANCE_REBUILD[3];
  if (stock.every((byte, i) => rom[off + i] === byte)) return 'stock';
  if (patched.every((byte, i) => rom[off + i] === byte)) return 'patched';
  return null;
}
function appearanceRebuild(rom, install) {
  for (const { off, stock, patched } of APPEARANCE_REBUILD) {
    if (off === 0x4902C && !neonAppearance(rom)) continue;
    const before = install ? stock : patched;
    if (!before.every((byte, i) => rom[off + i] === byte)) continue;
    rom.set(install ? patched : stock, off);
    return;
  }
}

/** Remove the menu (program, catalog, slots, stub). Call feldSlots() first if the saves should be kept. */
function feldStrip(rom, emb, E) {
  const S = root.ParaLabSettings || (typeof require !== 'undefined' ? require('./settings.js') : null);
  const H = root.ParaLabHomeMenu || (typeof require !== 'undefined' ? require('./home_menu.js') : null);
  const Six = root.ParaLabSix || (typeof require !== 'undefined' ? require('./six.js') : null);
  const withoutHome = H ? H.stripEntry(rom) : rom;
  const out = new Uint8Array(S ? S.stripEntry(withoutHome) : withoutHome);
  const f = feldFind(out, emb.stub);
  if (!f) return out;
  if (Six) Six.sixBookStrip(out, f.stubOff);
  appearanceRebuild(out, false);
  careStrip(out, f.stubOff);
  if (f.flags & F_KEEP_AWAKE) keepAwakePatch(out, f.stubOff, edition(out)?.profile.name, true);
  if ((f.flags & F_SINGLE_SLOT_TOYS) && !singleSlotToysPatch(out, f.stubOff, edition(out)?.profile.name, true))
    throw new Error('Single-slot outdoor toys patch does not match this ROM');
  if ((f.flags & F_NEON_TRAVEL) && !neonTravelPatch(out, f.stubOff, true))
    throw new Error('Neon Planets travel hook does not match this ROM');
  if ((f.flags & F_EGG_HUNT) && !eggHuntPatch(out, f.stubOff, edition(out)?.profile.name, true))
    throw new Error('Egg hunt patch does not match this ROM');
  if ((f.flags & F_POINTS_LOCK) && !pointsLockPatch(out, f.stubOff, edition(out)?.profile.name, true))
    throw new Error('Points lock patch does not match this ROM');
  const tab = E.sceneTable(out);
  launchRestore(out, f.stubOff);   // start device: scene handlers back, trampolines gone (before the menu area is erased)
  const prev = f.stubOff === STUB_OFF ? E.installedOrigs(out, tab) : [0, 1, 2, 3].map((k) => u32(out, f.stubOff + 0x94 + 4 * k));
  // Program and catalog
  const size = f.version >= 11 || (f.flags & F_APPS) ? u32(rom, f.off + 0x140 + 620) : 0;
  const validSize = size > 0 && size <= 0x10000 && size % 0x1000 === 0 && f.off + size <= 0x110000;
  if ((f.flags & F_APPS) && !validSize) throw new Error('invalid launcher program size');
  let end = f.off + (validSize ? size : f.version >= 2 ? 0x8000 : 0x4000);
  if (f.catOff > f.off && u32(rom, f.catOff) === CAT_MAGIC) {
    let ce = f.catOff + 8 + (f.version >= 3 ? 28 : 24) * f.catN;
    if (u32(rom, ce) === EXT_MAGIC) ce += 4 + 12 * f.catN;
    if (u32(rom, ce) === TPRV_MAGIC && u32(rom, ce + 4) === 1 && u32(rom, ce + 8) === TPRV_RECORD && u32(rom, ce + 12) <= 256) ce += 24 + TPRV_RECORD * u32(rom, ce + 12);
    if (u32(rom, ce) === 0x31435352 && u32(rom, ce + 8) === 0x104 && u32(rom, ce + 4) <= 256)
      ce += 16 + 0x104 * u32(rom, ce + 4);
    // A large catalog may live behind the asset archive, separately from code.
    if (f.catOff >= page(assetEnd(rom)) && ce <= rom.length) {
      out.fill(0xFF, f.catOff, page(ce));
      if (f.stubOff === STUB_OFF && f.off < FELD_END) end = FELD_END;
    }
    else end = Math.max(end, page(ce));
  }
  if (f.slotOff > f.off && f.slotOff < end) end = f.slotOff;
  end = Math.min(end, f.stubOff === STUB_OFF && f.off < FELD_END ? FELD_END : (isSix(out) ? CODE_END : 0x110000));
  out.fill(0xFF, f.off, end);
  // Slots: never erase into the character data
  if (f.nslots && f.slotSize) {
    if (f.slotOff2 && f.slotN1) {
      for (let i = 0; i < f.nslots; i++) { const b = slotAddr(f, i); if (b >= page(assetEnd(out)) || b < 0x111000) out.fill(0xFF, b, b + f.slotSize); }
    } else {
      const from = f.slotOff < 0x800000 ? f.slotOff : Math.max(f.slotOff, page(assetEnd(out)));
      out.fill(0xFF, from, f.slotOff + f.nslots * f.slotSize);
    }
  }
  if(poolExtraValid(f)) out.fill(0xFF,f.poolExtraOff,f.poolExtraOff+f.poolExtraPages*0x1000);
  for (const [start, end] of f.poolGaps) out.fill(0xFF, start, end);
  if (f.flags & F_NEON_SAVES) {
    neonGuard(out, f.stubOff, false);
    out.fill(0xFF, f.slotOff - 0x2000, f.slotOff);
  }
  // the flash app of the start device (version 7)
  if (f.version >= 7) { const d = u32(out, f.off + 0x140 + 500); if (d >= 0x10000000 && d < 0x11000000) { const o = d - 0x10000000 + XIP_DEC; if (o >= 0x111000 && o + 0x10000 <= out.length) out.fill(0xFF, o, o + 0x10000); } }
  if (prev) {
    if (f.stubOff === STUB_OFF && appKind(out) && emb.oldStub) return E.installApp(out, out.slice(APP_OFF, APP_OFF + 0x10000), emb.oldStub, { keep: true });   // 1.6.8: before, this freed the blocks of T18Emu
    prev.forEach((v, k) => w32(out, tab.PSID_HOME + 12 + 4 * k, v));
    out.fill(0xFF, f.stubOff, f.stubOff + 0x1000);
  }
  return out;
}

/* A six-field ROM owns the rain/game payload at F00000. Reserve only the
 * trailing erased pages after every referenced cell, restoration table and
 * non-erased byte, never an interior hole or the FF0000 rescue region. */
function sixPoolTail(rom, limit = 0xFF0000) {
  const a=0xF00000,z=limit;
  if(u32(rom,a)!==0x42584953) return null;
  const n=u32(rom,a+4), data=a+8+n*260;
  if(!n || n>256 || data>z) return null;
  const pack=0x111000+u32(rom,0x111000+36);
  if(pack<0x111000 || pack+4>rom.length) return null;
  let end=data;
  for(let k=0;k<n;k++){
    const o=a+8+k*260,id=u32(rom,o);
    if(pack+id*4+4>rom.length) return null;
    const h=pack+u32(rom,pack+id*4),pix=h+u16(rom,h+20);
    if(h<pack || pix<pack || pix+64*8>rom.length) return null;
    for(let t=0;t<64;t++){
      const r=u32(rom,o+4+t*4);if(r===0xFFFFFFFF)continue;
      const len=u32(rom,pix+t*8+4),at=data+r;
      if(!len || at<data || at>=z || len>z-at) return null;
      end=Math.max(end,at+len);
    }
  }
  const S=root.ParaLabSix||(typeof require!=='undefined'?require('./six.js'):null),info=S&&S.sixInfo(rom);
  if(!info || info.kind!=='gen3') return null;
  if(info.games){
    const rest=info.gamesRest;
    if(rest<a || rest+4>z) return null;
    const count=u32(rom,rest);
    if(count>1024 || rest+4+count*16>z) return null;
    end=Math.max(end,rest+4+count*16);
  }
  for(let p=z;p>end;p--)if(rom[p-1]!==255){end=Math.max(end,p);break;}
  end=page(end);
  return end<z?{poolExtraOff:end,poolExtraPages:(z-end)/0x1000}:null;
}
function planSixSlots(rom, nslots, code, assets, minSize, includeGaps, tail) {
  const [codeStart, codeEnd] = code, [assetStart, assetEnd] = assets;
  const slotsIn = ([start, end], size) => Math.max(0, Math.floor((end - start) / size));
  for (let slotSize = SLOT_SIZE; slotSize >= minSize; slotSize -= 0x1000) {
    const codeSlots = Math.min(nslots, slotsIn(code, slotSize)), assetSlots = nslots - codeSlots;
    if (slotsIn(assets, slotSize) < assetSlots) continue;
    const slotOff = codeSlots ? codeStart : assetStart;
    const slotOff2 = codeSlots && assetSlots ? assetStart : 0;
    const poolGaps = includeGaps ? [
      [codeStart + codeSlots * slotSize, codeEnd],
      [assetStart + assetSlots * slotSize, assetEnd]
    ].map(([start, end]) => {
      let freeEnd = start;
      while (freeEnd < end && isFF(rom, freeEnd, 0x1000)) freeEnd += 0x1000;
      return freeEnd > start ? [start, freeEnd] : [0, 0];
    }) : [];
    const geometry = { nslots, slotOff, slotSize, slotOff2, slotN1: codeSlots, ...tail,
      poolGaps: poolGaps.filter(([start]) => start) };
    if (Array.from({ length: nslots }, (_, i) => slotAddr(geometry, i)).some(at => !isFF(rom, at, slotSize)))
      continue;
    return { ...geometry, gapDescriptors: poolGaps };
  }
  return null;
}
/**
 * Install the menu into an image without a menu (after emulator/DOOM).
 * opts: { fields, bag, appsOnly }, saved: feldSlots() of the source ROM,
 * emb: { feld, stub } (embedded), E: ParaLabEmu. Returns a new image.
 */
function feldApply(rom, opts, saved, emb, E) {
  if (rom.length !== 0x1000000) throw new Error('the Paradise image must be 16 MB');
  const payload = menuPayload(emb.feld);
  const out = new Uint8Array(rom);
  const S = root.ParaLabSettings || (typeof require !== 'undefined' ? require('./settings.js') : null);
  const H = root.ParaLabHomeMenu || (typeof require !== 'undefined' ? require('./home_menu.js') : null);
  const Six = root.ParaLabSix || (typeof require !== 'undefined' ? require('./six.js') : null);
  if (S) S.inspect(out); // validate existing Language helpers even when the shortcut is disabled
  const shortcutPage = H && opts.paralabShortcut !== false && !opts.launch && !opts.clean ? H.planPage(out) : null;
  if (shortcutPage !== null) out.set(S.prepareLabel(out).rom);
  const legacyLz = root.ParaLabLegacyLz4 || (typeof require !== 'undefined' ? require('../device/rom-patches/experimental-lz4/patch.js') : null);
  const lz4Page = legacyLz?.isInstalled(out) ? legacyLz.helperPage : CODE_END;
  const neonGrowth = root.ParaLabNeonTransplant || (typeof require !== 'undefined' ? require('../device/rom-patches/experimental-neon/transplant.js') : null);
  const neonGrowthPage = neonGrowth && (neonGrowth.installed(out) || neonGrowth.itemsInstalled(out)) ? neonGrowth.growthPage : CODE_END;
  const lab = root.ParaLabLabRelease || (typeof require !== 'undefined' ? require('./lab_release') : null);
  const specialFood = root.ParaLabSpecialFood?.inspect(out);
  const residentBanks = root.ParaLabResidentBanks || (typeof require !== 'undefined' ? require('./paradise_resident_banks.js') : null);
  const banks = residentBanks?.inspect(out);
  const languagePages = languagePatchPages(out);
  const codeEnd = Math.min(CODE_END, lz4Page, neonGrowthPage, ...languagePages,
    shortcutPage ?? CODE_END, lab?.codePage(out) ?? CODE_END, specialFood?.page ?? CODE_END, banks?.page ?? CODE_END);
  if (feldFind(out, emb.stub)) throw new Error('the menu is already built in');
  const ed = edition(out);
  if (!ed) throw new Error('edition not recognised');
  const P = profileOf(out, ed.profile);
  const launch = !!opts.launch;
  const keepAwake = !launch && !opts.clean && !!opts.keepAwake;
  const singleSlotToys = !launch && !opts.clean && !!opts.singleSlotToys;
  const canPatchGameplay = !launch && !opts.clean;
  const eggHunt = canPatchGameplay && !!opts.eggHunt;
  const neonTravel = canPatchGameplay && !!opts.neonTravel;
  const pointsLock = canPatchGameplay && !!opts.pointsLock;
  const care = launch || opts.clean ? 0 :
    (opts.autopilot ? CARE_AUTOPILOT_PATCH : 0) | (opts.infiniteFuel ? CARE_FUEL_PATCH : 0);
  const neonLaunch = P.ring && launch;
  const neonSaves = P.ring && !!opts.fields && !launch;
  const neonBag = P.ring && !!opts.bag && !launch;
  const appsOnly = P.ring && !launch && (!!opts.appsOnly || neonSaves || neonBag || !!opts.neonTama || !!care || keepAwake || singleSlotToys || eggHunt || neonTravel || pointsLock);
  const save = (appsOnly || neonLaunch) && (root.ParaLabSaves || (typeof require !== 'undefined' ? require('./saves.js') : null));
  const neonEdit = save && save.neonSaveLayout(out);
  const neonTama = appsOnly && !!opts.neonTama;
  if ((keepAwake || singleSlotToys) && P.ring && !neonEdit) throw new Error('Neon Planets save layout does not match this firmware');
  if (neonTama && (!neonEdit || !neonAppearance(out))) throw new Error('Neon Planets appearance routine does not match this firmware');
  if (neonSaves && !neonEdit) throw new Error('Neon Planets save layout does not match this firmware');
  if (neonBag && (!neonEdit || !neonBagLayout(out))) throw new Error('Neon Planets item save layout does not match this firmware');
  if (neonLaunch && (!neonEdit || findWord(emb.stub, PH_RING) < 0)) throw new Error('Neon Planets launcher requires the settings ring');
  if (P.ring && (opts.tama || opts.gplay)) throw new Error('use the Neon Planets menu tools');
  const v6 = u32(emb.feld, findWord(emb.feld, FELD_MAGIC) + 4) >= 6;
  const book9 = !launch && !!neonGrowth?.installed(out);
  if (book9) neonGrowth.fixLayerIndices(out);
  const gplay = GPLAY && !!opts.gplay && !launch && !opts.clean; const fields = !!opts.fields && !launch, bag = !!opts.bag && !launch, tama = !!opts.tama && v6 && !launch, saves = fields && v6 && opts.saves !== false;
  if (care & CARE_AUTOPILOT_PATCH && !(tama || neonTama)) throw new Error('Autopilot requires the Tama Editor');
  if (!fields && !bag && !tama && !gplay && !launch && !appsOnly && !book9 && !care && !keepAwake && !singleSlotToys && !eggHunt && !neonTravel && !pointsLock) throw new Error('nothing chosen');
  if (launch && (u32(emb.stub, LAUNCH_ENTRY) !== 0x4C01B672 || (u32(emb.stub, LCHECK_ENTRY) & 0xF800) !== 0xF000)) throw new Error('launcher template does not fit');   // cpsid i; ldr r4, feld_src / b.w lcheck
  const tab = E.sceneTable(out);
  if (!tab.PSID_HOME) throw new Error('home screen not found');
  const prev = E.installedOrigs(out, tab);
  const kind = appKind(out), fsz = page(payload.length);
  const stubOff = prev || kind ? STUB_OFF : freeStubOff(out, codeEnd, fsz);
  if (!prev && !isFF(out, stubOff, 0x1000)) throw new Error('no room for the launcher');
  const catList = bag ? itemCatalog(out) : [];
  if (neonBag && (!catList.length || new Set(catList.map(c => c.id)).size !== catList.length || catList.some(c => c.pic >= 0x1000))) {
    throw new Error('Neon Planets item catalog does not match this firmware');
  }
  if (tama || neonTama || book9 || (neonEdit && !launch)) {
    const chars = charCatalog(out, P, tama || neonTama);
    if (neonTama && !chars.some(c => c.preview)) throw new Error('Neon Planets character preview data is missing');
    catList.push(...(neonEdit && !neonTama ? chars.filter(c => (c.sum >> 8) >= 7) : chars));
    catList.sort((a, b) => a.id - b.id);
  }
  const residentEditor = (tama || neonTama) && !opts.clean && !launch;
  const PRes = opts.residentCatalog !== false && residentEditor && root.ParaLabResidents;
  const residentCatalog = PRes ? PRes.catalog(out, root.ParaLabCore) : null;
  const cat = bag || tama || neonTama || book9 || (neonEdit && !launch) ? catalogBlob(catList, residentCatalog) : new Uint8Array(0);
  const csz = page(cat.length);
  const doom = kind === 1;
  const doomEnd = Math.min(DOOM_SAVE, ...languagePages);
  let prog = doom ? doomCodeEnd(out) : stubOff + 0x1000;
  // DOOM with T18Emu as a further program (start device, 1.6.8): its flash part at 0x0F0000 lies in DOOM's free end
  const tsz = launch ? launchSize(out, E.sceneTable(out)) : 0;   // start device: trampoline pages behind the menu
  if (doom) while (prog + fsz + csz + tsz <= doomEnd && !isFF(out, prog, fsz + csz + tsz)) prog += 0x1000;
  let codeCat = csz, catOff = cat.length ? prog + fsz : 0, catEnd = 0;
  const progEnd = Math.min(stubOff === STUB_OFF ? FELD_END : CODE_END, codeEnd);
  const planArchiveCatalog = () => {
    // Keep the emulator save region at C0000 intact. Put references in unused
    // flash behind assets, reserving them before allocating any save slots.
    const start = Math.max(SLOT_BASE, page(assetEnd(out))), end = start + csz;
    const t18low = kind === 2 && E.t18Low && u32(out, 0xA0140) === 0x38584D50 ? E.t18Low(out) : 0;
    const guestLow = kind === 2 ? (u32(out, 0xA0140) === PMXC ? Math.min(u32(out, 0xA0148), GUEST_OFF) : t18low || GUEST_OFF) : P.idPage - 0x1000;
    return end <= Math.min(banks ? 0xD01000 : P.idPage - 0x1000, guestLow, opts.appsLow || 0x1000000) &&
      isFF(out, start, csz) ? [start, end] : null;
  };
  if (!doom && cat.length && prog + fsz + csz + tsz > progEnd) {
    const archive = planArchiveCatalog();
    if (!archive) throw new Error('no room for the menu catalog');
    [catOff, catEnd] = archive;
    codeCat = 0;
  }

  const nslots = neonSaves ? NEON_SLOT_COUNT : fields ? P.ids.length : 0;
  let slotOff = 0, slotSize = 0, slotOff2 = 0, slotN1 = 0;
  let poolGaps = [];
  const configVersion = u32(payload, findWord(payload, FELD_MAGIC) + 4);
  const sixStandalone = fields && P.six && !kind && !launch && !opts.appsLow && !opts.apps?.length;
  const tail = sixStandalone && configVersion >= 11 ? sixPoolTail(out, banks ? 0xFB7000 : 0xFF0000) : null;
  if (doom) {
    if (prog + fsz + csz + tsz > doomEnd) throw new Error('no room for the menu next to DOOM and the language patch');
    if (fields) {
      slotOff = prog + fsz + csz;
      slotSize = Math.floor((doomEnd - slotOff) / nslots / 0x1000) * 0x1000;
      if (slotSize < 0x8000) throw new Error('no room for the saves next to DOOM');
    }
  } else {
    if (prog + fsz + codeCat + tsz > Math.min(stubOff === STUB_OFF ? FELD_END : CODE_END, codeEnd)) throw new Error('menu program too big for the reserved language-patch layout');
    if (!isFF(out, prog, fsz + codeCat + tsz)) throw new Error('the area for the menu is in use');
    if (neonSaves) {
      const [from, to] = neonSlotRange();
      if (Math.max(page(assetEnd(out)), catEnd) > from || !isFF(out, from, to - from))
        throw new Error('the reserved Neon save area is in use');
      slotOff = NEON_SLOT_OFF; slotSize = NEON_SLOT_SIZE;
    } else if (fields && P.six) {
      const assetStart = page(assetEnd(out)), assetLimit = banks ? 0xD01000 : P.idPage - 0x1000;
      const minSize = banks ? 0x2000 : 0x10000;
      const includeGaps = sixStandalone && P.idPage === 0xD29000 && configVersion >= 12;
      const plan = (catalogInCode, catalogEnd) => planSixSlots(out, nslots,
        [page(prog + fsz + catalogInCode), codeEnd],
        [Math.max(assetStart, catalogEnd), assetLimit], minSize, includeGaps, tail);
      let geometry = plan(codeCat, catEnd);
      const requirements = poolRequirements(saved, nslots);
      const need = requirements.at(-1)?.count || 0;
      if (codeCat && (!geometry || poolCount(geometry) < need)) {
        const archive = planArchiveCatalog();
        const alternative = archive && plan(0, archive[1]);
        if (alternative && (!geometry || poolCount(alternative) > poolCount(geometry))) {
          geometry = alternative;
          [catOff, catEnd] = archive;
          codeCat = 0;
        }
      }
      if (!geometry) throw new Error('no room for the saves');
      const available = poolCount(geometry), blocked = requirements.find(slot => slot.count > available);
      if (blocked) throw storedSlotError(P, false, blocked.index, undefined, { need: need * 4, available: available * 4 });
      ({ slotOff, slotSize, slotOff2, slotN1, gapDescriptors: poolGaps } = geometry);
    } else if (fields) {
      slotOff = Math.max(SLOT_BASE, page(assetEnd(out)), catEnd);
      // the emulator's firmware starts at 0x940000, a big one (P's, 4U+) already at 0x840000 (1.3.2)
      // T18Emu (1.5.1) puts its firmware from the top down: the saves get the room below its lowest block
      const T18 = 0x38584D50, t18low = u32(out, 0xA0140) === T18 && E && E.t18Low ? E.t18Low(out) : 0;
      const limit0 = kind === 2 ? (u32(out, 0xA0140) === PMXC ? Math.min(u32(out, 0xA0148), GUEST_OFF) : t18low ? Math.min(t18low, P.idPage - 0x1000) : GUEST_OFF) : P.idPage - 0x1000;
      const limit = opts.appsLow ? Math.min(limit0, opts.appsLow) : limit0;
      if (limit - slotOff < nslots * 0x10000) throw new Error('no room for the field saves next to this emulator firmware');
      // all the room up to the emulator or the device's save area (1.2.11; before at most 0x58000 each)
      slotSize = Math.floor((limit - slotOff) / nslots / 0x1000) * 0x1000;
      if (slotSize < 0x10000) throw new Error('no room for the saves');
    }
  }
  const tOff = page(prog + fsz + codeCat);
  const fs = { slotOff, slotSize, slotOff2, slotN1, poolExtraOff:0, poolExtraPages:0, ...tail };
  fs.poolGaps = poolGaps.filter(([start]) => start);
  if (fields) for (let i = 0; i < nslots; i++) if (!isFF(out, slotAddr(fs, i), slotSize)) throw new Error('the area for the saves is in use');
  // Program with settings
  const f = new Uint8Array(payload);
  const ci = findWord(f, FELD_MAGIC);
  if (ci < 0 || u32(f, ci + 4) < 3) throw new Error('settings block of the menu missing');
  const template = u32(f, ci + 620);
  if (neonSaves ? template !== 0x3256534E : appsOnly && template !== 0x4E535650 && template !== 0x3256534E)
    throw new Error('menu program too old for Neon Planets');
  w32(f, ci + 8, slotOff); w32(f, ci + 12, slotSize); w32(f, ci + 16, nslots);
  w32(f, ci + 20, P.idPage + 0x1000); w32(f, ci + 24, P.six || neonSaves ? 0xF00000 : 0x1000000);
  w32(f, ci + 28, P.idPage);   // ID page (1.2.2 to 1.2.11 lost this line: Tropical/Glacier wrote the ID to 0xD49000)
  w32(f, ci + 32, stubOff); w32(f, ci + 36, (fields ? F_FIELDS : 0) | (bag ? F_BAG : 0) | (tama ? F_TAMA : 0) | (saves ? F_SAVES : 0) | (launch ? F_LAUNCH : 0) | (gplay ? F_GPLAY : 0) | (appsOnly ? F_APPS : 0) | (neonEdit ? F_NEON_EDIT : 0) | (neonTama ? F_NEON_TAMA : 0) | (P.ring ? F_RING : 0) | (opts.paralabShortcut === false ? F_NO_SHORTCUT : 0) | (banks ? F_RESIDENT_BANKS : 0));
  if (appsOnly || u32(f, ci + 4) >= 11) w32(f, ci + 620, fsz);
  if (neonSaves) w32(f, ci + 36, u32(f, ci + 36) | F_NEON_SAVES | F_SAVES);
  w32(f, ci + 40, P.c); w16(f, ci + 44, P.h[0]); w16(f, ci + 46, P.h[1]);
  // 1.6.8: a field renamed in the Studio (text table) shows its new name in the menu too
  const shownName = (i) => {
    const x = (opts.fieldNames || [])[i];
    if (appsOnly) return (x && x.toUpperCase() !== NEON_FIELD_NAMES[i]?.toUpperCase() ? x.slice(0, 11) : NEON_MENU_NAMES[i]) || '';
    return (x && !FIELD_DEFAULT.has(x) ? x.slice(0, 11) : P.names[i]) || '';
  };
  w32(f, ci + 48, P.ids.length);
  for (let i = 0; i < 4; i++) {
    w32(f, ci + 52 + 4 * i, P.ids[i] || 0);
    const nm = shownName(i);
    for (let k = 0; k < 12; k++) f[ci + 68 + 12 * i + k] = k < nm.length ? nm.charCodeAt(k) : 0;
    w32(f, ci + 116 + 4 * i, P.cols[i] || 0xFFFF);
  }
  for (let k = 0; k < 16; k++) { const p = P.common[k]; w16(f, ci + 132 + 4 * k, p ? p[0] : 0); f[ci + 134 + 4 * k] = p ? p[1] : 0; f[ci + 135 + 4 * k] = 0; }
  for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) {
    const p = (P.field[i] || [])[k], o = ci + 196 + 16 * i + 4 * k;
    w16(f, o, p ? p[0] : 0); f[o + 2] = p ? p[1] : 0; f[o + 3] = 0;
  }
  w32(f, ci + 260, P.bag[0]); w32(f, ci + 264, P.bag[1]); w32(f, ci + 268, P.bag[2]);
  w32(f, ci + 272, catOff); w32(f, ci + 276, cat.length ? u32(cat, 4) : 0);
  w32(f, ci + 280, P.fieldByte); w32(f, ci + 284, bag && catList.pack > 0 ? catList.pack : 0);
  if (P.six) {
    if (u32(f, ci + 4) < 4) throw new Error('menu program too old for six fields');
    w32(f, ci + 288, P.six);
    for (let i = 4; i < 6; i++) {
      w32(f, ci + 292 + 4 * (i - 4), P.ids[i] || 0);
      const nm = shownName(i);
      for (let k = 0; k < 12; k++) f[ci + 300 + 12 * (i - 4) + k] = k < nm.length ? nm.charCodeAt(k) : 0;
      w32(f, ci + 324 + 4 * (i - 4), P.cols[i] || 0xFFFF);
      for (let k = 0; k < 4; k++) { const p = (P.field[i] || [])[k], o = ci + 332 + 16 * (i - 4) + 4 * k; w16(f, o, p ? p[0] : 0); f[o + 2] = p ? p[1] : 0; f[o + 3] = 0; }
    }
    w32(f, ci + 364, slotOff2); w32(f, ci + 368, slotOff2 ? slotN1 : 0);
    P.sixMap.forEach((v, k) => { f[ci + 372 + k] = v; });
  }
  // more programs (1.6.0, version 5): name of the stub's program and the list the menu can start
  if (u32(f, ci + 4) >= 5) {
    const nm = (opts.name0 || '').slice(0, 12);
    for (let k = 0; k < 12; k++) f[ci + 380 + k] = k < nm.length ? nm.charCodeAt(k) : 0;
    const max = u32(f, ci + 4) >= 8 ? 12 : 6, apps = (opts.apps || []).slice(0, max);   // 1.6.8 (version 8): 12
    if ((opts.apps || []).length > max) throw new Error('at most ' + max + ' more programs');
    w32(f, ci + 392, apps.length);
    for (let i = 0; i < max; i++) {
      const a = apps[i], o = i < 6 ? ci + 396 + 16 * i : ci + 504 + 16 * (i - 6);
      w32(f, o, a ? a.src : 0);
      for (let k = 0; k < 12; k++) f[o + 4 + k] = a && k < a.name.length ? a.name.charCodeAt(k) : 0;
    }
  } else if (opts.apps && opts.apps.length) throw new Error('menu program too old for more programs');
  if(u32(f,ci+4)>=11){w32(f,ci+612,fs.poolExtraOff);w32(f,ci+616,fs.poolExtraPages);}
  for (const [i, [start, end]] of poolGaps.entries()) {
    w32(f, ci + 624 + i * 8, start);
    w32(f, ci + 628 + i * 8, (end - start) / 0x1000);
  }
  // TAMA menu (1.6.8, version 6): where the pet and the planet level lie in the settings block
  if (u32(f, ci + 4) >= 6) { w32(f, ci + 492, tama || neonTama || book9 ? P.tama : 0); w32(f, ci + 496, tama || book9 ? P.level : 0); }
  // DOWNLOAD in the start device (1.6.8, version 7): the flash app placed by appsPlace
  if (u32(f, ci + 4) >= 7) w32(f, ci + 500, launch && opts.dl ? opts.dl : 0);
  else if (launch && opts.dl) throw new Error('menu program too old for the start device');
  // 1.6.9 test13 (version 9): the main program of the start device (one of the list, shown first) and its autostart
  if (u32(f, ci + 4) >= 9) { w32(f, ci + 600, launch && opts.mainSrc ? opts.mainSrc : 0); w32(f, ci + 604, launch && opts.auto ? 1 : 0); }
  out.set(f, prog);
  if (cat.length) out.set(cat, catOff);
  // carry over saved slots (the active field lives in the save itself)
  if (fields) { const used = new Set(), g = Object.assign({ nslots }, fs);
    for (const s of saved || []) {
      const i = s.index;
      if (i < 0 || i >= nslots) continue;
      try { slotPlace(out, g, i, s, used); }
      catch (cause) { throw storedSlotError(P, neonSaves, i, cause); }
    } }
  if (neonSaves) {
    const at = slotOff - 0x1000, active = saved?.neonActive ?? 0;
    w32(out, at, NEON_ACTIVE_MAGIC); w32(out, at + 4, ~NEON_ACTIVE_MAGIC);
    w32(out, at + 8, active); w32(out, at + 12, ~active);
  }
  // Stub
  const origs = prev || [0, 1, 2, 3].map((k) => u32(out, tab.PSID_HOME + 12 + 4 * k));
  const st = new Uint8Array(emb.stub);
  const put = (ph, v) => { let n = 0; for (let i = 0; i + 4 <= st.length; i += 2) if (u32(st, i) === ph) { w32(st, i, v); n++; } if (n !== 1) throw new Error('launcher template does not fit'); };
  put(PH_APP, kind ? xip(APP_OFF) : 0);
  put(PH_FELD, xip(prog));
  PH_ORIG.forEach((ph, k) => put(ph, origs[k]));
  { const ia = findWord(st, PH_AUTO); if (ia >= 0) w32(st, ia, 0); }   // autostart off, the Studio sets it at the end
  { const ir = findWord(st, PH_RING); if (ir >= 0) w32(st, ir, P.ring ? 0x60000000 + P.idPage + 0x1000 : 0); }   // 1.7.6 RING_CHECK: start device on Neon, any page of the ring is a save
  out.fill(0xFF, stubOff, stubOff + 0x1000);
  out.set(st, stubOff);
  if (neonSaves) neonGuard(out, stubOff, true);
  HOOK_OFF.forEach((h, k) => w32(out, tab.PSID_HOME + 12 + 4 * k, (xip(stubOff) + h) | 1));
  if (launch) launchRedirect(out, tab, stubOff, tOff);
  else {
    const regions = Six?.sixBookApply(out, stubOff);
    if (regions) {
      const bookFlags = (regions === 4 ? 0 : F_BOOK6) |
        (P.name === 'jade' && regions !== 6 ? F_BOOK_SKY : 0);
      w32(out, prog + ci + 36, u32(out, prog + ci + 36) | bookFlags);
    }
  }
  if (tama || neonTama) appearanceRebuild(out, true);
  if (care) careInstall(out, stubOff, P.name, care, careBookOverlap(out, { stubOff, flags: u32(out, prog + ci + 36) }));
  if (keepAwake) {
    if (!keepAwakePatch(out, stubOff, P.name)) throw new Error('Keep awake hook does not match this ROM');
    w32(out, prog + ci + 36, u32(out, prog + ci + 36) | F_KEEP_AWAKE);
    w32(out, prog + ci + 492, P.tama);
  }
  if (singleSlotToys) {
    if (!singleSlotToysPatch(out, stubOff, P.name)) throw new Error('Single-slot outdoor toys patch does not match this ROM');
    w32(out, prog + ci + 36, u32(out, prog + ci + 36) | F_SINGLE_SLOT_TOYS);
    w32(out, prog + ci + 492, P.tama);
  }
  if (neonTravel) {
    if (!neonEdit || !neonTravelPatch(out, stubOff)) throw new Error('Planet Travel patch does not match this ROM');
    w32(out, prog + ci + 36, u32(out, prog + ci + 36) | F_NEON_TRAVEL);
    w32(out, prog + ci + 492, P.tama);
  }
  if (eggHunt) {
    if ((P.ring && !neonEdit) || !(u32(payload, ci + 36) & F_EGG_HUNT) || !eggHuntPatch(out, stubOff, P.name))
      throw new Error('Egg Hunt patch does not match this ROM');
    w32(out, prog + ci + 36, u32(out, prog + ci + 36) | F_EGG_HUNT);
    w32(out, prog + ci + 492, P.tama);
  }
  if (pointsLock) {
    if (!(P.ring ? neonEdit : bag)) throw new Error('Points Lock requires the on-device Points menu');
    if (!(u32(payload, ci + 36) & F_POINTS_LOCK) || !pointsLockPatch(out, stubOff, P.name))
      throw new Error('Points Lock patch does not match this ROM');
    w32(out, prog + ci + 36, u32(out, prog + ci + 36) | F_POINTS_LOCK);
  }
  // The compiler can place this string at any byte offset after the version tag.
  const fontVersion = new TextDecoder().decode(f).match(/(?:PLFONT|PMXFONT)([123])\x00/)?.[1];
  if (fontVersion) {
    const font = MENU_FONT_B64.startsWith('__') && typeof require !== 'undefined'
      ? Uint8Array.from(require('node:fs').readFileSync(__dirname + '/../device/menu/src/feld/font.h', 'utf8').match(/0x[0-9a-f]{2}/gi), hex => Number(hex))
      : b64(MENU_FONT_B64);
    const at = stubOff + (fontVersion === '3' ? 0x9C8 : fontVersion === '2' ? 0x9D0 : 0x900);
    if (font.length !== 386 || !isFF(out, at, font.length))
      throw new Error('the Menu font does not fit the launcher');
    out.set(font, at);
    if (fontVersion !== '1') {
      const title = MENU_TITLE_B64.startsWith('__') && typeof require !== 'undefined'
        ? Uint8Array.from(require('node:fs').readFileSync(__dirname + '/../device/menu/src/feld/title_rows.h', 'utf8')
            .match(/0x[0-9a-f]{2}/gi), Number)
        : b64(MENU_TITLE_B64);
      if (title.length !== 182) throw new Error('Invalid Menu title font');
      const older = fontVersion === '2', dest = at + font.length;
      if (!isFF(out, dest, older ? 156 : title.length)) throw new Error('Menu title font does not fit');
      out.set(older ? title.subarray(0, 21) : title, dest);
      if (older) out.set(title.subarray(47), dest + 21);
    }
  }
  return shortcutPage === null ? out : H.apply(out, stubOff, shortcutPage);
}

/*
 * 1.7.2 CLEAN_ROM: a ROM without the Paradise. The boot ROM of the chip starts our menu straight away: an unencrypted
 * load table at 0 (a copy of the device's own with LOAD_CFG bit 0 off, as the rescue start at 0xFFE000, confirmed on
 * the device) loads the menu (0x0B1000, as in every Paramix ROM) into the PRAM; the menu sets up clock, pins and
 * display itself. Programs go back through the routine at flash 0x110568 (the firmware's restart, the programs call
 * it at 0x100FF568 with the window at 0x60011000): here it starts the menu through the stub. The menu keeps the clock
 * in its own sector (0x0C0000). Kept from the device: only the ID page (its edition and identity, so the Studio and
 * the flasher know the device). Everything else of the 16 MB is free for programs, besides the rescue start.
 */
const CLEAN_ID = 0xEFD000;   // 1.7.3 test13: the ID page of a clean ROM (below the kept Paradise settings pages)
const CLEAN_ROM = true, F_CLEAN = 32, CLOCK_SEC = 0xC0000, CLEAN_SHIM = 0x110568, CLEAN_LO = 0x10000, CLEAN_HI = 0xFF0000;
/** Areas a clean ROM keeps for itself (programs must not go there). */
function cleanReserved() {
  return [[0, CLEAN_LO], [STUB_OFF, CLOCK_SEC + 0x1000], [CLEAN_SHIM & ~0xFFF, (CLEAN_SHIM & ~0xFFF) + 0x1000], [CLEAN_ID, 0xF00000], [CLEAN_HI, 0x1000000]];
}
function crc32z(b, a, n) {
  let c = 0xFFFFFFFF;
  for (let i = a; i < a + n; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); }
  return (c ^ 0xFFFFFFFF) >>> 0;
}
/** Is this a ROM without the Paradise (made by cleanApply)? */
function isClean(rom) { return !!cleanInfo(rom); }
/** Menu place and clock sector of a clean ROM: { feld, clock } or null. */
function cleanInfo(rom) {
  if (!rom || rom.length !== 0x1000000 || String.fromCharCode(...rom.subarray(0, 8)) !== 'SONIXDEV') return null;
  const a = u32(rom, 0x10) - 0x60000000;
  if (a !== FELD_OFF) return null;
  const ci = findWord(rom.subarray(a, a + 0x10000), FELD_MAGIC);
  if (ci < 0 || !(u32(rom, a + ci + 36) & F_CLEAN)) return null;
  return { feld: a, clock: u32(rom, a + ci + 4) >= 10 ? u32(rom, a + ci + 608) : CLOCK_SEC };
}
/** Empty 16 MB with the device's ID page (from its own ROM src); the rest comes from appsPlace and cleanApply. */
function cleanBase(src) {
  const ed = edition(src);
  if (!ed) throw new Error('edition not recognised');
  const out = new Uint8Array(0x1000000).fill(0xFF);
  out.set(src.subarray(ed.at, ed.at + 0x1000), CLEAN_ID);   // 1.7.3 test13: at the top (was its own place 0xD49000/0xD29000)
  out.set(src.subarray(0, 0x1000), 0);   // the load table, made ours in cleanApply
  return out;
}
/** Menu, stub, restart routine and load table into a clean ROM (programs already placed). opts: apps, dl, mainSrc, auto;
 * spot: { feld, clock } (the usual places when left out). */
function cleanApply(rom, opts, emb) {
  const out = new Uint8Array(rom);
  const sp = opts.spot || { feld: FELD_OFF, clock: CLOCK_SEC }, FO = sp.feld;
  if (String.fromCharCode(...out.subarray(0, 8)) !== 'SONIXDEV') throw new Error('load table missing');
  const ed = edition(out); if (!ed) throw new Error('edition not recognised');
  const f = new Uint8Array(menuPayload(emb.feld)), ci = findWord(f, FELD_MAGIC);
  if (ci < 0 || u32(f, ci + 4) < 10) throw new Error('menu program too old for a ROM without the Paradise');
  if (f.length > 0xE000) throw new Error('menu program too big');
  // settings: no fields, items or Tama; the programs, DOWNLOAD, the clock sector
  for (let k = 8; k < 36; k += 4) w32(f, ci + k, 0);
  w32(f, ci + 28, CLEAN_ID); w32(f, ci + 32, STUB_OFF); w32(f, ci + 36, F_LAUNCH | F_CLEAN);
  w32(f, ci + 48, 0); w32(f, ci + 272, 0); w32(f, ci + 276, 0); w32(f, ci + 288, 0); w32(f, ci + 284, 0);
  { const nm = (opts.app && opts.name0 || '').slice(0, 12); for (let k = 0; k < 12; k++) f[ci + 380 + k] = k < nm.length ? nm.charCodeAt(k) : 0; }
  const max = 12, apps = (opts.apps || []).slice(0, max);
  if ((opts.apps || []).length > max) throw new Error('at most ' + max + ' more programs');
  w32(f, ci + 392, apps.length);
  for (let i = 0; i < max; i++) {
    const a = apps[i], o = i < 6 ? ci + 396 + 16 * i : ci + 504 + 16 * (i - 6);
    w32(f, o, a ? a.src : 0);
    for (let k = 0; k < 12; k++) f[o + 4 + k] = a && k < a.name.length ? a.name.charCodeAt(k) : 0;
  }
  w32(f, ci + 492, 0); w32(f, ci + 496, 0);
  w32(f, ci + 500, opts.dl || 0);
  w32(f, ci + 600, opts.mainSrc || 0); w32(f, ci + 604, (opts.auto ? 1 : 0) | (opts.noClock ? 2 : 0));
  w32(f, ci + 608, sp.clock);
  const size = page(f.length);
  out.fill(0xFF, FO, FO + size); out.set(f, FO);
  // stub: only its start entry is used (no home screen hooks)
  const st = new Uint8Array(emb.stub);
  const put = (ph, v) => { let n = 0; for (let i = 0; i + 4 <= st.length; i += 2) if (u32(st, i) === ph) { w32(st, i, v); n++; } if (n !== 1) throw new Error('launcher template does not fit'); };
  put(PH_APP, opts.app || 0); put(PH_FELD, xip(FO)); PH_ORIG.forEach((ph) => put(ph, 0));
  { const ia = findWord(st, PH_AUTO); if (ia >= 0) w32(st, ia, 0); }
  { const ir = findWord(st, PH_RING); if (ir >= 0) w32(st, ir, 0); }
  if (u32(st, 0x0C) !== 0x4604B672) throw new Error('launcher template does not fit');   // cpsid i; mov r4, r0 (start_src)
  out.fill(0xFF, STUB_OFF, STUB_OFF + 0x1000); out.set(st, STUB_OFF);
  // the restart routine the programs call: ldr r0, [menu]; ldr r1, [start_src]; bx r1
  const r = CLEAN_SHIM;
  out.fill(0xFF, r & ~0xFFF, (r & ~0xFFF) + 0x1000);
  w16(out, r, 0x4801); w16(out, r + 2, 0x4902); w16(out, r + 4, 0x4708); w16(out, r + 6, 0xBF00);
  w32(out, r + 8, xip(FO)); w32(out, r + 12, (xip(STUB_OFF) + 0x0C) | 1);
  // the load table: the menu, not encrypted
  const t = out.subarray(0, 0x1000);
  w32(t, 0x08, u32(t, 0x08) & ~1);
  w32(t, 0x10, 0x60000000 + FO);
  w32(t, 0x14, size);
  w32(t, 0x24, crc32z(out, FO, size));
  t.fill(0, 0x80, 0x84);
  return out;
}

const FELD_B64 = '__FELD_B64__', FELD_STUB_B64 = '__FELD_STUB_B64__', FELDC_B64 = '__FELDC_B64__';
function embedded() {
  if (FELD_B64.startsWith('__')) return null;
  return { feld: b64(FELD_B64), stub: b64(FELD_STUB_B64), feldc: FELDC_B64.startsWith('__') ? null : b64(FELDC_B64) };   // feldc: CLEAN_ROM
}

function emuType(rom) { const m = u32(rom, APP_OFF + 0x140); return m === 0x37584D50 ? 't7' : m === 0x38584D50 ? 't18' : m === 0x31584D50 ? 'v1' : m === PMXC && appKind(rom) === 2 ? 'tama' : ''; }
root.ParaLabFeld = { F_KEEP_AWAKE, F_NEON_TRAVEL, F_SINGLE_SLOT_TOYS, F_EGG_HUNT, F_POINTS_LOCK, gameplayPatchSupport, keepAwakeSupport, singleSlotToysSupport, poolCount, slotRanges, sixPoolTail, F_RING, F_RESIDENT_BANKS, F_NO_SHORTCUT, F_APPS, F_NEON_EDIT, F_NEON_TAMA, F_NEON_SAVES, CARE_AUTOPILOT_PATCH, CARE_FUEL_PATCH, careOptions, careSupport, neonSlotRange, neonActive, neonSwitchPending, neonAppearance, neonBagLayout, languagePatchPages, F_GPLAY, GPLAY, CLEAN_ROM, F_CLEAN, CLOCK_SEC, cleanReserved, cleanInfo, cleanBase, cleanApply, isClean, saveSlots, fieldOfSettings, lzPack, lzUnpack, slotPages, slotExportPages, slotBuild, poolUsed, slotParse, FIELD_TEXT, characters, saveEditorRoster, F_TAMA, F_SAVES, F_LAUNCH, isLaunch, launchRestore, emuType, familyOf, isSix, slotAddr, slotReadAsync, slotPlace, poolAddr, textTabelle, zeichenkette, edition, feldId, canFields, fieldNames, fieldNow, feldFind, feldSlots, feldStrip, feldApply, feldApps, appKind, itemCatalog, embedded, NAMES, F_FIELDS, F_BAG };
if (typeof module !== 'undefined') module.exports = root.ParaLabFeld;
root.ParaLabFeld.menuPayload = menuPayload;
root.ParaLabFeld.menuVersion = menuVersion;
root.ParaLabFeld.careUsesLegacyStorage = careUsesLegacyStorage;
root.ParaLabFeld.careBookOverlap = careBookOverlap;
root.ParaLabFeld.fieldNameRows = fieldNameRows;
root.ParaLabFeld.preserveMenuVersion = preserveMenuVersion;
})(typeof window !== 'undefined' ? window : globalThis);

#ifndef GROWTH_SPECIES_SP
#define GROWTH_SPECIES_SP 0xc8
#define GROWTH_CARE_SP 0x38
#endif

.syntax unified
.thumb
.cpu cortex-m3

.section .text.header,"ax"
.global neon_growth_header
neon_growth_header:
  .word 0x5747524E             @ NRGW
  .word 6                      @ resolve the resident eye part for imported youngsters
  .word neon_growth_hook - neon_growth_header
  .word neon_growth_config - neon_growth_header

.section .text.hook,"ax"
.thumb_func
.global neon_growth_hook
neon_growth_hook:
  push {r0,r2,r3,lr}           @ r0 is the native settings payload
  ldrh.w r1,[sp,#(GROWTH_SPECIES_SP + 16)]         @ species selected by the original growth routine
  ldr r2,[sp,#(GROWTH_CARE_SP + 16)]            @ original adult lineage and care index
  bl neon_growth_pick
  strh.w r0,[sp,#(GROWTH_SPECIES_SP + 16)]         @ later native growth calls reuse this species
  mov r1,r0
  pop {r0,r2,r3,pc}           @ return the selected species in r1

#ifdef GROWTH_FOOD_HISTORY
#ifndef GROWTH_FOOD_ACCEPT
#define GROWTH_FOOD_ACCEPT 0x10010289
#define GROWTH_FOOD_REJECT 0x1001033b
#endif
#ifdef GROWTH_INLINE_FOOD
#define FOOD_CHARACTER_SP 0x44
#define FOOD_KIND_SP 0x48
#define FOOD_ITEM_SP 0x4c
#undef GROWTH_FOOD_ACCEPT
#undef GROWTH_FOOD_REJECT
#define GROWTH_FOOD_ACCEPT 0x1000e765
#define GROWTH_FOOD_REJECT 0x1000e817
#else
#define FOOD_CHARACTER_SP 0x2c
#define FOOD_KIND_SP 0x30
#define FOOD_ITEM_SP 0x34
#endif
.org 0x30
.thumb_func
neon_food_hook:
  ldr r0,[sp,#FOOD_CHARACTER_SP] @ reproduce the two displaced instructions
  ldrh r0,[r0,#0xe]
  subs r2,r0,#7
  cmp r2,#2
  bhi 1f
  ldr r1,[sp,#FOOD_KIND_SP]
  ldr r2,[sp,#FOOD_ITEM_SP]
  ldrh r2,[r2]
  push {r3,lr}
  bl neon_food_kind
  cbz r0,2f
  str r0,[sp,#(FOOD_KIND_SP + 8)]
  ldr lr,=GROWTH_FOOD_ACCEPT @ increment the native food counter
  pop {r3}
  add sp,#4
  bx lr
2:ldr lr,=GROWTH_FOOD_REJECT @ skip straight to the other meal effects
  pop {r3}
  add sp,#4
1:bx lr
.ltorg
#endif

/* Keep the original eye layer when drawing an imported youngster's own
 * field animation. Shared animations use the resident eye sprites. */
.org 0x90
.thumb_func
neon_field_eye_hook:
  ldrh.w r12,[sp,#0xe6]      @ body animation used by the sprite renderer
  push {r0}
  ldr r0,neon_eye_range
  uxth r0,r0
  cmp r12,r0
  blo neon_cached_eye
  ldr r0,neon_eye_range
  cmp r12,r0,lsr #16
  bhs neon_cached_eye
  pop {r0}
  ldr r12,=GROWTH_DEFAULT_EYE
  bx r12
neon_cached_eye:
  pop {r0}
  b neon_resident_eye
.ltorg
.org 0xd0
neon_eye_range:
  .word 0

/* The native save builder subtracts the first body sprite ID from each pose's
 * sprite ID. Import deduplication can make these IDs nonconsecutive, while
 * the separately copied eye sprites are still in resident parts 1 and 4.
 * The renderer reads only the first halfword of the returned layer. */
.thumb_func
neon_resident_eye:
  push {r4,r5,r6,lr}
  mov r4,r1                 @ native pose index
  ldr r5,[r0]               @ resident appearance record
  ldr r12,=GROWTH_CACHED_EYE
  blx r12
  cbz r0,3f
  cmp r4,#54
  bhs 3f
  ldrh r5,[r5,#0xe]        @ species that supplies the resident eyes
  ldr r1,=neon_growth_config
  movs r2,#15              @ three Kids followed by twelve Young species
1:ldrh r6,[r1],#2
  cmp r5,r6
  beq 2f
  subs r2,#1
  bne 1b
3:pop {r4,r5,r6,pc}
2:adr r0,neon_eye_parts
  cmp r4,#30               @ poses 30–53 use the small sprite set
  it hs
  addhs r0,#2
  b 3b
.balign 4
neon_eye_parts:
  .hword 1,4
.ltorg

#ifdef GROWTH_CELL_ICONS
/* These two history renderers receive the three legacy accumulator slots.
 * The general lookup also accepts raw Neon indices from the native tables. */
.section .cellicons,"ax"
.thumb_func
.global neon_cell_icon
neon_cell_icon:
  cmp r0,#27
  it hs
  movhs r0,#0
  adr r1,neon_cell_pictures
  ldrh r0,[r1,r0,lsl #1]
  bx lr
.org 0x10
.thumb_func
.global neon_history_cell_icon
neon_history_cell_icon:
  cmp r0,#2
  bhi neon_cell_icon
  push {r2,r3}
  ldr r1,=0x18000CFC          @ active character ID
  ldrh r1,[r1]
  adr r2,neon_history_species
  movs r3,#0
1:ldrh r12,[r2,r3,lsl #1]
  cmp r12,r1
  beq 2f
  adds r3,#1
  cmp r3,#15
  blo 1b
  b 3f
2:movs r1,#5
  udiv r3,r3,r1
  add r3,r3,r3,lsl #1
  adds r0,#18
  add r0,r3
3:pop {r2,r3}
  b neon_cell_icon
.ltorg
.org 0x50
neon_cell_pictures:
  .space 54
.org 0x88
neon_history_species:
  .space 30
#endif

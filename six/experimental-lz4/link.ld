ENTRY(lz4_enter)
SECTIONS {
  . = 0x100F7000;
  .text : {
    KEEP(*(.text.hooks))
    . = 0x100F7100;
    KEEP(*(.text.playdate))
    *(.text*) *(.rodata*)
  }
  /DISCARD/ : { *(.ARM.exidx*) *(.ARM.extab*) *(.comment) *(.note*) }
}

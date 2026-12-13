/* ch32v003_uaps.ld - Memory Map: 2KB Bootloader | 10KB VM | 4KB User Bytecode */
ENTRY( InterruptVector )

MEMORY
{
    FLASH_VM (rx)   : ORIGIN = 0x08000800, LENGTH = 10K
    FLASH_USER (r)  : ORIGIN = 0x08003000, LENGTH = 4K
    RAM (xrw)       : ORIGIN = 0x20000000, LENGTH = 2K
}

SECTIONS
{
    .init :
    {
        _sinit = .;
        . = ALIGN(4);
        KEEP(*(SORT_NONE(.init)))
        . = ALIGN(4);
        _einit = .;
    } >FLASH_VM AT>FLASH_VM

    .text :
    {
        . = ALIGN(4);
        *(.text)
        *(.text.*)
        *(.rodata)
        *(.rodata.*)
        . = ALIGN(4);
        _etext = .;
    } >FLASH_VM AT>FLASH_VM

    .dalign : { . = ALIGN(4); PROVIDE(_data_vma = .); } >RAM AT>FLASH_VM
    .data :
    {
        . = ALIGN(4);
        PROVIDE(_data_lma = LOADADDR(.data));
        *(.data .data.*)
        . = ALIGN(4);
        PROVIDE(_edata = .);
    } >RAM AT>FLASH_VM

    .bss :
    {
        . = ALIGN(4);
        PROVIDE(_sbss = .);
        *(.bss .bss.*)
        *(COMMON)
        . = ALIGN(4);
        PROVIDE(_ebss = .);
    } >RAM AT>FLASH_VM

    PROVIDE(_eusrstack = ORIGIN(RAM) + LENGTH(RAM));
}

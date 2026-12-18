/* ch32v003_uaps.ld - Memory Map: 12KB startup + VM | 4KB User Bytecode */
ENTRY( uaps_start )

PROVIDE(uaps_user_flash_base = 0x08003000);
ASSERT(uaps_user_flash_base >= 0x08003000 && uaps_user_flash_base <= 0x08003400 &&
       (uaps_user_flash_base & 63) == 0, "Invalid UAPS user Flash boundary")

MEMORY
{
    FLASH_VM (rx)   : ORIGIN = 0x08000000, LENGTH = uaps_user_flash_base - 0x08000000 - 64
    FLASH_RECORD (r) : ORIGIN = uaps_user_flash_base - 64, LENGTH = 64
    FLASH_USER (r)  : ORIGIN = uaps_user_flash_base, LENGTH = 0x08004000 - uaps_user_flash_base
    RAM (xrw)       : ORIGIN = 0x20000000, LENGTH = 2K
}

SECTIONS
{
    /* Enter the physical address before ch32fun executes PC-relative gp setup.
       A reset can start at the zero alias of the application Flash. */
    .entry (READONLY) : {
        uaps_start = .;
        LONG(0x080012b7) /* lui t0, 0x08001 */
        LONG(0x80028067) /* jalr zero, -2048(t0) */
    } >FLASH_VM
    /* Keep the R02 reset vector location. Use the gap for USB and constants. */
    .usb : {
        *(.text.vector_handler)
        *(.uaps_early .uaps_early.*)
        *(.rodata .rodata.*)
        . = ALIGN(4);
    } >FLASH_VM
    ASSERT(InterruptVector == 0x08000800, "Unexpected vector location")
    .init 0x08000800 :
    {
        _sinit = .;
        . = ALIGN(4);
        KEEP(*(SORT_NONE(.init)))
        . = ALIGN(4);
        _einit = .;
    } >FLASH_VM

    ASSERT(LOADADDR(.init) == ADDR(.init), "Vector LMA mismatch")
    .text :
    {
        . = ALIGN(4);
        *(.text)
        *(.text.*)
        *(.usb_late)
        *(.rodata)
        *(.rodata.*)
        . = ALIGN(4);
        _etext = .;
    } >FLASH_VM

    .dalign : { . = ALIGN(4); PROVIDE(_data_vma = .); } >RAM AT>FLASH_VM
    .data :
    {
        . = ALIGN(4);
        PROVIDE(_data_lma = LOADADDR(.data));
        __global_pointer$ = . + 0x3fc;
        *(.data .data.* .sdata .sdata.* .srodata*)
        . = ALIGN(4);
        PROVIDE(_edata = .);
    } >RAM AT>FLASH_VM

    .bss :
    {
        . = ALIGN(4);
        PROVIDE(_sbss = .);
        *(.bss .bss.* .sbss .sbss.*)
        *(COMMON)
        . = ALIGN(4);
        PROVIDE(_ebss = .);
    } >RAM AT>FLASH_VM

    ASSERT(_ebss <= 0x20000600, "Less than 512 bytes for stack")
    PROVIDE(_eusrstack = ORIGIN(RAM) + LENGTH(RAM));
}

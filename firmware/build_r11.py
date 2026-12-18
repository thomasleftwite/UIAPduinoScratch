"""Build UAPS firmware. Requires UIAP_HID 1.2.13 and ch32fun."""
import argparse, json, hashlib, subprocess, tempfile, shutil
from pathlib import Path

fw = Path(__file__).resolve().parent
p = argparse.ArgumentParser()
p.add_argument("ch32fun", type=Path, help="directory containing ch32fun.c")
p.add_argument("output", type=Path)
p.add_argument("--package", type=Path, default=Path.home()/"AppData/Local/Arduino15/packages/UIAP_HID")
p.add_argument("--release", type=int, choices=(11, 12, 13, 14, 15, 16, 17, 18), default=11)
p.add_argument("--user-base", type=lambda value: int(value, 0), default=0x08003000)
args = p.parse_args()
if not 0x08003000 <= args.user_base <= 0x08003400 or args.user_base % 64:
    p.error("--user-base must be a 64-byte boundary between 0x08003000 and 0x08003400")
if args.release in (11, 16, 17, 18) and args.user_base != 0x08003000:
    p.error("This release requires the 4 KB layout")
firmware_size = args.user_base - 0x08000000
core = args.package/"hardware/ch32v/1.2.13/cores/arduino"
tools = args.package/"tools/xpack-riscv-none-elf-gcc/14.2.0-2/bin"
out = args.output.resolve()
out.mkdir(exist_ok=True, parents=True)
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    for name in ("rv003usb.c","rv003usb.S","rv003usb.h","tinyusb_hid.h"):
        shutil.copyfile(core/name,root/name)
    cfg = (core/"usb_config.h").read_text(encoding="utf8").split("#elif defined(UIAP_COMPOSITE_HID)")[0]
    # Standalone 72-byte feature report, no Arduino EXTI dispatcher.
    cfg = cfg[:cfg.index("#define RV003_ADD_EXTI_MASK")] + cfg[cfg.index("#ifndef __ASSEMBLER__"):]
    for old,new in [("HID_REPORT_COUNT( 32 )","HID_REPORT_COUNT( 72 )"),("0x29, 0x00","0x22, 0x00"),("UIAPduino WebHID\"",f"UIAPduino UAPS R{args.release}\""),("WOHID000",f"UAPS00{args.release}")]:
        assert old in cfg, old
        cfg=cfg.replace(old,new)
    if args.release >= 16:
        cfg = cfg.replace('#define ENDPOINTS 2', '#define ENDPOINTS 3')
        cfg = cfg.replace(f'UIAPduino UAPS R{args.release}', f'UIAPduino UAPS HID R{args.release}').replace(f'UAPS00{args.release}', f'UAPSH0{args.release}')
        cfg = cfg.replace('static const uint8_t config_descriptor[] = {',
            '#include "keyboard_descriptor.h"\n'
            'static const uint8_t config_descriptor[] UAPS_EARLY_USB = {')
        cfg = cfg.replace('0x22, 0x00,  // wTotalLength', '0x3b, 0x00,  // wTotalLength')
        cfg = cfg.replace('0x01,        // bNumInterfaces', '0x02,        // bNumInterfaces')
        endpoint = '7, 0x05, 0x81, 0x03, 0x08, 0x00, 10,'
        cfg = cfg.replace(endpoint, endpoint + """
        9, 4, 1, 0, 1, 0x03, 0x00, 0x00, 0,
        9, 0x21, 0x10, 0x01, 0x00, 0x01, 0x22, sizeof(keyboard_hid_desc), 0x00,
        7, 0x05, 0x82, 0x03, 0x08, 0x00, 10,
""")
        cfg = cfg.replace('descriptor_list[] =', 'descriptor_list[] UAPS_EARLY_USB =')
        cfg = cfg.replace('{0x00000300,', '{0x00012200, keyboard_hid_desc, sizeof(keyboard_hid_desc)},\n    {0x00000300,')
    (root/"usb_config.h").write_text(cfg+"\n#endif\n#endif\n",encoding="utf8")
    (root/"ch32v003fun.h").write_text('#include "ch32fun.h"\n')
    def run(tool,*argv):
        subprocess.run([tools/("riscv-none-elf-"+tool+".exe"),*argv],check=True,cwd=root)
    elf=f"r{args.release}.elf"
    map_file=f"r{args.release}.map"
    run("gcc","-march=rv32ec","-mabi=ilp32e","-DCH32V003=1","-DUAPS_HID","-DRV003USB_USE_REBOOT_FEATURE_REPORT=0","-Oz","-fno-inline-small-functions","-flto","-fno-fat-lto-objects",
        "-ffunction-sections","-fdata-sections","-fno-builtin","-nostdlib","-msmall-data-limit=0",
        "-g", f"-DUAPS_RELEASE={args.release}",
        *(["-DUAPS_BUZZER"] if args.release >= 13 else []),
        *(["-DUAPS_SERVO"] if 14 <= args.release <= 15 else []),
        *(["-DUAPS_SONAR"] if args.release == 15 else []),
        *(["-DUAPS_KEYBOARD"] if args.release >= 16 else []),
        *(["-DUAPS_MOUSE"] if args.release >= 17 else []),
        *(["-DUAPS_SPI", "-msave-restore"] if args.release == 18 else []),
        f"-DUAPS_USER_FLASH_BASE={args.user_base:#x}u",
        "-I.", "-I",fw,"-I",args.ch32fun.resolve(),
        f"-Wl,--defsym=uaps_user_flash_base={args.user_base:#x},--gc-sections,-Map={map_file}",
        "-T",fw/"r11.ld",
        args.ch32fun.resolve()/"ch32fun.c",fw/"vm.c",fw/"hal_ch32v003.c",fw/"flash_proto.c",
        fw/"run_hid.c","rv003usb.c","rv003usb.S","-lgcc","-o",elf)
    run("size",elf)

    raw = root/"vm.bin"
    run("objcopy","-O","binary",elf,raw)
    data=raw.read_bytes()
    if not 0 < len(data) <= firmware_size - 64:
        raise ValueError("Firmware overlaps the update record")
    assert data[:8]==bytes.fromhex("b712000867800280") and data[2048]==0x6f
    assert 0x08000008 <= int.from_bytes(data[0x850:0x854],"little") < 0x08000800
    image = data.ljust(firmware_size, b"\xff")
    sha256 = hashlib.sha256(image).hexdigest()
    name = f"UIAPduinoXcratch_R{args.release}.bin"
    print(len(data), sha256)
    (out/name).write_bytes(image)
    shutil.copyfile(root/elf, out/elf)
    shutil.copyfile(root/map_file, out/map_file)
    (out/f"r{args.release}.json").write_text(json.dumps({
        "release": args.release, "filename": name, "bytes": firmware_size,
        "sha256": sha256, "userBase": args.user_base,
        "userBytes": 0x08004000 - args.user_base, "span": len(data)
    }, indent=2)+"\n", encoding="utf8")

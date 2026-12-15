"""Build R11 without connecting to hardware. Requires UIAP_HID 1.2.13 and ch32fun."""
import argparse, hashlib, subprocess, tempfile, shutil
from pathlib import Path

fw = Path(__file__).resolve().parent
p = argparse.ArgumentParser()
p.add_argument("ch32fun", type=Path, help="directory containing ch32fun.c")
p.add_argument("output", type=Path)
p.add_argument("--package", type=Path, default=Path.home()/"AppData/Local/Arduino15/packages/UIAP_HID")
args = p.parse_args()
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
    for old,new in [("HID_REPORT_COUNT( 32 )","HID_REPORT_COUNT( 72 )"),("0x29, 0x00","0x22, 0x00"),("UIAPduino WebHID\"","UIAPduino UAPS R11\""),("WOHID000","UAPS0011")]:
        assert old in cfg, old
        cfg=cfg.replace(old,new)
    (root/"usb_config.h").write_text(cfg+"\n#endif\n#endif\n",encoding="utf8")
    (root/"ch32v003fun.h").write_text('#include "ch32fun.h"\n')
    def run(tool,*argv):
        subprocess.run([tools/("riscv-none-elf-"+tool+".exe"),*argv],check=True,cwd=root)
    elf="r11.elf"
    run("gcc","-march=rv32ec","-mabi=ilp32e","-DCH32V003=1","-DUAPS_HID","-DRV003USB_USE_REBOOT_FEATURE_REPORT=0","-Oz","-fno-inline-small-functions","-flto","-fno-fat-lto-objects",
        "-ffunction-sections","-fdata-sections","-fno-builtin","-nostdlib","-msmall-data-limit=0",
        "-I.", "-I",fw,"-I",args.ch32fun.resolve(),"-T",fw/"r11.ld","-Wl,--gc-sections",
        args.ch32fun.resolve()/"ch32fun.c",fw/"vm.c",fw/"hal_ch32v003.c",fw/"flash_proto.c",
        fw/"run_hid.c","rv003usb.c","rv003usb.S","-lgcc","-o",elf)
    run("size",elf)
    shutil.copyfile(root/elf,out/elf)
    raw = root/"vm.bin"
    run("objcopy","-O","binary",elf,raw)
    data=raw.read_bytes()
    assert 0<len(data)<=12288
    assert data[:8]==bytes.fromhex("b712000867800280") and data[2048]==0x6f
    assert 0x08000008 <= int.from_bytes(data[0x850:0x854],"little") < 0x08000800
    image=data.ljust(12288,b"\xff")
    print(len(data),hashlib.sha256(image).hexdigest())
    (out/"UIAPduinoXcratch_R11.bin").write_bytes(image)

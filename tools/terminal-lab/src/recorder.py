import os
import sys
import termios
import tty

path, setup = sys.argv[1], sys.argv[2].encode().decode("unicode_escape").encode("latin-1")
old = termios.tcgetattr(0)
tty.setraw(0)
log = open(path, "ab", buffering=0)
os.write(1, setup + b"RECORDING\r\n")
try:
    while True:
        data = os.read(0, 65536)
        if not data or data == b"\x1b[quit~":
            break
        log.write(data.hex().encode() + b"\n")
finally:
    os.write(1, b"\x1b[?1l\x1b>\x1b[?2004l")
    termios.tcsetattr(0, termios.TCSADRAIN, old)

import collections
import errno
import fcntl
import json
import os
import pty
import pwd
import re
import select
import signal
import socket
import struct
import sys
import termios
import threading
import time

RING_BYTES = 2 * 1024 * 1024
CHUNK_BYTES = 64 * 1024
PART_BYTES = 16 * 1024
FLIGHT_BYTES = 256 * 1024
INPUT_BYTES = 1024 * 1024
FRAME_BYTES = 4 * 1024 * 1024
STUCK_SECONDS = 20
LOOK_SOON = 0.15
LOOK_LATER = 2.0
DRAIN_SECONDS = 0.3
DRAIN_MOST = 5.0
KILL_SECONDS = 3.0
REDRAW_SECONDS = 0.08
COLLECT_SECONDS = 60 * 60
ALONE_SECONDS = 14 * 24 * 60 * 60
HEAD = struct.Struct(">cI")
MODE = re.compile(rb"\x1b(?:\[\?([0-9;]{1,64})([hl])|([=>])|(c)|(\[!p))")
TORN = re.compile(rb"\x1b(?:\[(?:\?[0-9;]{0,64}|!)?)?\Z")
SCREENS = (47, 1047, 1049)
MOUSE = (9, 1000, 1002, 1003)
MOUSE_WAYS = (1005, 1006, 1015, 1016)
TOGETHER = (SCREENS, MOUSE, MOUSE_WAYS)
FULL_SCREEN = 1049
WRAP = 7
KEYPAD = 66
ON_FIRST = (7, 25)
PASSING = (3, 1048, 2026)


def frame(kind, body):
    return HEAD.pack(kind, len(body)) + body


def told(kind, value):
    return frame(kind, json.dumps(value).encode())


class Frames:
    def __init__(self):
        self.held = bytearray()

    def feed(self, data):
        self.held += data
        while len(self.held) >= HEAD.size:
            kind, size = HEAD.unpack_from(self.held)
            if size > FRAME_BYTES:
                raise ValueError("frame too long")
            if len(self.held) < HEAD.size + size:
                return
            body = bytes(self.held[HEAD.size : HEAD.size + size])
            del self.held[: HEAD.size + size]
            yield kind, body


class Modes:
    def __init__(self):
        self.on = {}
        self.keypad = False
        self.wrap = True
        self.torn = b""

    def copy(self):
        other = Modes()
        other.on = dict(self.on)
        other.keypad = self.keypad
        other.wrap = self.wrap
        other.torn = self.torn
        return other

    def feed(self, data):
        data = self.torn + data
        torn = TORN.search(data)
        self.torn = torn.group(0) if torn else b""
        for found in MODE.finditer(data):
            numbers, way, keypad, full, soft = found.groups()
            if numbers is not None:
                for number in numbers.split(b";"):
                    if number:
                        self.turn(int(number), way == b"h")
            elif keypad is not None:
                self.keypad = keypad == b"="
            else:
                if full or not self.inside_program():
                    self.wrap = True
                left = () if full else SCREENS + MOUSE + MOUSE_WAYS
                self.on = {number: on for number, on in self.on.items() if number in left}
                self.keypad = False

    def inside_program(self):
        return any(self.on.get(screen) for screen in SCREENS)

    def turn(self, number, on):
        if number == KEYPAD:
            self.keypad = on
            return
        if number == FULL_SCREEN:
            if not on:
                self.on[WRAP] = self.wrap
            elif not self.inside_program():
                self.wrap = self.on.get(WRAP, True)
        for group in TOGETHER:
            if number in group:
                for other in group:
                    self.on.pop(other, None)
        self.on.pop(number, None)
        self.on[number] = on

    def preamble(self):
        out = [b"\x1b[?%dh" % n for n in SCREENS if self.on.get(n)]
        for number, on in self.on.items():
            if number in SCREENS or number in PASSING:
                continue
            if on != (number in ON_FIRST):
                out.append(b"\x1b[?%d%s" % (number, b"h" if on else b"l"))
        if self.keypad:
            out.append(b"\x1b=")
        return b"".join(out)


class Ring:
    def __init__(self, size):
        self.parts = collections.deque()
        self.first_size = size
        self.start = 0
        self.end = 0
        self.before = Modes()

    def size_mark(self, size):
        self.parts.append(size)

    def add(self, data):
        last = self.parts[-1] if self.parts else None
        if isinstance(last, bytearray) and len(last) < PART_BYTES:
            last += data
        else:
            self.parts.append(bytearray(data))
        self.end += len(data)
        while self.end - self.start > RING_BYTES:
            part = self.parts.popleft()
            if isinstance(part, tuple):
                self.first_size = part
            else:
                self.before.feed(bytes(part))
                self.start += len(part)

    def since(self, offset):
        gap = not self.start <= offset <= self.end
        size = self.first_size
        modes = self.before.copy()
        first = None
        frames = []
        at = self.start
        for part in self.parts:
            if isinstance(part, tuple):
                if first is None and (gap or at < offset):
                    size = part
                else:
                    frames.append(frame(b"s", b"%d %d" % part))
                continue
            begin = at
            at += len(part)
            if first is None:
                if gap:
                    skip = safe_start(part) if self.start > 0 else 0
                    modes.feed(bytes(part[:skip]))
                elif at <= offset:
                    continue
                else:
                    skip = offset - begin
                if skip == len(part):
                    continue
                first = begin + skip
                part = part[skip:]
                if gap:
                    frames.append(frame(b"m", modes.preamble()))
            frames.append(frame(b"o", bytes(part)))
        if first is None:
            first = self.end
        return gap, first, size, frames


def safe_start(part):
    line = part.find(b"\n")
    mark = part.find(b"\x1b")
    if line < 0 and mark < 0:
        return len(part)
    if mark >= 0 and (line < 0 or mark < line):
        return mark
    return line + 1


def set_size(fd, size):
    cols, rows = size
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def start_shell(cwd, size, mask):
    master, slave = pty.openpty()
    set_size(slave, size)
    modes = termios.tcgetattr(slave)
    modes[0] |= getattr(termios, "IUTF8", 0o40000)
    termios.tcsetattr(slave, termios.TCSANOW, modes)
    name = os.ttyname(slave)
    user = pwd.getpwuid(os.getuid())
    shell = user.pw_shell or "/bin/sh"
    env = dict(os.environ)
    env.pop("OLDPWD", None)
    env.update(TERM="xterm-256color", COLORTERM="truecolor", SHELL=shell, SSH_TTY=name, PWD=cwd)
    if not any(env.get(key) for key in ("LC_ALL", "LC_CTYPE", "LANG")):
        env["LC_CTYPE"] = "C.UTF-8"
    pid = os.fork()
    if pid:
        os.close(slave)
        return master, pid
    try:
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        for fd in range(3):
            os.dup2(slave, fd)
        os.closerange(3, 1024)
        os.umask(mask)
        for number in range(1, signal.NSIG):
            if number not in (signal.SIGKILL, signal.SIGSTOP):
                try:
                    signal.signal(number, signal.SIG_DFL)
                except (OSError, ValueError, RuntimeError):
                    pass
        signal.pthread_sigmask(signal.SIG_SETMASK, [])
        os.chdir(cwd)
        os.execve(shell, ["-" + os.path.basename(shell)], env)
    except BaseException as problem:
        os.write(2, ("cannot start %s: %s\r\n" % (shell, problem)).encode())
    os._exit(127)


class Client:
    def __init__(self, link):
        self.link = link
        self.frames = Frames()
        self.out = bytearray()
        self.greeted = False
        self.sent = 0
        self.acked = 0
        self.moved = time.monotonic()
        self.told = False

    def tell(self, data):
        if not self.out:
            self.moved = time.monotonic()
        self.out += data


class Holder:
    def __init__(self, folder, cwd, size, mask):
        self.folder = folder
        self.size = size
        self.ring = Ring(size)
        self.input = bytearray()
        self.client = None
        self.code = None
        self.ended = 0.0
        self.spoke = 0.0
        self.master, self.pid = start_shell(cwd, size, mask)
        os.set_blocking(self.master, False)
        self.open = True
        self.info = None
        self.look_at = 0.0
        self.redraw_at = None
        self.kill_at = None
        self.closing = False
        self.seen = time.monotonic()
        self.finished = None
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.listener.bind("s")
        self.listener.listen(4)
        self.listener.setblocking(False)
        self.woken, waker = os.pipe()
        os.set_blocking(self.woken, False)
        os.set_blocking(waker, False)
        signal.set_wakeup_fd(waker, warn_on_full_buffer=False)
        signal.signal(signal.SIGCHLD, lambda *_: None)
        signal.signal(signal.SIGTERM, lambda *_: self.close())

    def full(self):
        client = self.client
        return (
            client is not None
            and client.greeted
            and not self.closing
            and len(client.out) + client.sent - client.acked > FLIGHT_BYTES
        )

    def run(self):
        while self.finished is None:
            reads = [self.listener, self.woken]
            writes = []
            if self.open and not self.full():
                reads.append(self.master)
            if self.open and self.input:
                writes.append(self.master)
            client = self.client
            if client is not None:
                if len(self.input) < INPUT_BYTES:
                    reads.append(client.link)
                if client.out:
                    writes.append(client.link)
            ready, able, _ = select.select(reads, writes, [], self.patience())
            if self.woken in ready:
                try:
                    os.read(self.woken, 4096)
                except OSError:
                    pass
            if self.master in able:
                self.feed_shell()
            if self.open and self.master in ready:
                self.read_shell()
            if client is not None and client.link in able:
                self.feed_client(client)
            if client is not None and client is self.client and client.link in ready:
                self.read_client(client)
            if self.listener in ready:
                self.accept()
            self.tick()

    def patience(self):
        now = time.monotonic()
        waits = [30.0]
        if self.client is not None:
            waits.append(self.look_at - now)
            if self.client.out:
                waits.append(self.client.moved + STUCK_SECONDS - now)
        for moment in (self.redraw_at, self.kill_at):
            if moment is not None:
                waits.append(moment - now)
        if self.code is not None and self.open and not self.full():
            waits.append(self.drained_at() - now)
        return max(0.0, min(waits))

    def drained_at(self):
        return min(max(self.ended, self.spoke) + DRAIN_SECONDS, self.ended + DRAIN_MOST)

    def tick(self):
        now = time.monotonic()
        if self.code is None:
            pid, status = os.waitpid(self.pid, os.WNOHANG)
            if pid:
                self.code = os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status)
                self.ended = now
        if self.code is not None and self.open and not self.full() and now >= self.drained_at():
            self.shut()
        if self.code is not None and not self.open:
            self.leave(now)
        if self.kill_at is not None and now >= self.kill_at:
            self.kill_at = None
            if self.code is None:
                self.signal_all(signal.SIGKILL)
        if self.redraw_at is not None and now >= self.redraw_at:
            self.redraw_at = None
            if self.open:
                set_size(self.master, self.size)
        client = self.client
        if client is None:
            if now - self.seen > ALONE_SECONDS and self.code is None and not self.closing:
                self.close()
            return
        if client.out and now - client.moved > STUCK_SECONDS:
            self.drop(client)
            return
        if client.greeted and self.open and now >= self.look_at:
            self.look_at = now + LOOK_LATER
            self.look()

    def leave(self, now):
        client = self.client
        if client is not None and client.greeted:
            if not client.told:
                client.told = True
                client.tell(told(b"x", {"code": self.code}))
            if not client.out:
                self.finished = True
        elif self.closing or now - self.ended > COLLECT_SECONDS:
            self.finished = True

    def look(self):
        busy, name, cwd = False, None, None
        try:
            group = os.tcgetpgrp(self.master)
            busy = group != self.pid
            with open("/proc/%d/comm" % (group if busy else self.pid)) as file:
                name = file.read().strip()
        except OSError:
            pass
        try:
            cwd = os.readlink("/proc/%d/cwd" % self.pid)
        except OSError:
            pass
        info = {"busy": busy, "name": name, "cwd": cwd}
        if info != self.info:
            self.info = info
            self.client.tell(told(b"n", info))

    def read_shell(self):
        try:
            data = os.read(self.master, CHUNK_BYTES)
        except OSError as problem:
            if problem.errno in (errno.EAGAIN, errno.EINTR):
                return
            data = b""
        if not data:
            self.shut()
            return
        self.ring.add(data)
        self.spoke = time.monotonic()
        client = self.client
        if client is not None and client.greeted:
            client.tell(frame(b"o", data))
        self.look_at = min(self.look_at, self.spoke + LOOK_SOON)

    def feed_shell(self):
        try:
            done = os.write(self.master, self.input[:CHUNK_BYTES])
        except OSError as problem:
            if problem.errno in (errno.EAGAIN, errno.EINTR):
                return
            self.input.clear()
            return
        del self.input[:done]

    def feed_client(self, client):
        try:
            done = client.link.send(client.out[:CHUNK_BYTES])
        except OSError as problem:
            if problem.errno in (errno.EAGAIN, errno.EINTR):
                return
            self.drop(client)
            return
        del client.out[:done]
        client.sent += done
        client.moved = time.monotonic()

    def read_client(self, client):
        try:
            data = client.link.recv(CHUNK_BYTES)
        except OSError as problem:
            if problem.errno in (errno.EAGAIN, errno.EINTR):
                return
            data = b""
        if not data:
            self.drop(client)
            return
        self.seen = time.monotonic()
        try:
            for kind, body in client.frames.feed(data):
                self.obey(client, kind, body)
        except (ValueError, IndexError):
            self.drop(client)

    def obey(self, client, kind, body):
        if kind == b"i":
            self.input += body
            self.look_at = min(self.look_at, time.monotonic() + LOOK_SOON)
        elif kind == b"a":
            client.acked = max(client.acked, int(body))
            client.moved = time.monotonic()
        elif kind == b"s":
            cols, rows = (int(word) for word in body.split())
            self.resize((cols, rows))
        elif kind == b"r" and self.open:
            cols, rows = self.size
            set_size(self.master, (cols, max(1, rows - 1)))
            self.redraw_at = time.monotonic() + REDRAW_SECONDS
        elif kind == b"k":
            self.close()
        elif kind == b"h":
            self.greet(client, int(body))

    def greet(self, client, offset):
        gap, first, size, frames = self.ring.since(offset)
        hello = {"gap": gap, "from": first, "end": self.ring.end, "cols": size[0], "rows": size[1]}
        self.info = None
        self.look_at = 0.0
        client.tell(told(b"h", hello))
        for part in frames:
            client.tell(part)
        client.greeted = True

    def resize(self, size):
        if size == self.size or not self.open:
            return
        self.size = size
        self.ring.size_mark(size)
        set_size(self.master, size)
        client = self.client
        if client is not None and client.greeted:
            client.tell(frame(b"s", b"%d %d" % size))

    def accept(self):
        try:
            link, _ = self.listener.accept()
        except OSError:
            return
        link.setblocking(False)
        if self.client is not None:
            self.drop(self.client)
        self.client = Client(link)
        self.seen = time.monotonic()

    def drop(self, client):
        client.link.close()
        if self.client is client:
            self.client = None

    def signal_all(self, number):
        groups = {self.pid} if self.code is None else set()
        if self.open:
            try:
                groups.add(os.tcgetpgrp(self.master))
            except OSError:
                pass
        for group in groups:
            try:
                os.killpg(group, number)
            except OSError:
                pass

    def close(self):
        if self.closing:
            return
        self.closing = True
        self.signal_all(signal.SIGHUP)
        self.signal_all(signal.SIGCONT)
        self.kill_at = time.monotonic() + KILL_SECONDS

    def shut(self):
        if self.open:
            self.open = False
            os.close(self.master)


def daemon(folder, cwd, size, mask):
    ready, tell = os.pipe()
    if os.fork():
        os.close(tell)
        answer = os.read(ready, 4096)
        if answer != b"ok":
            sys.stderr.write(answer.decode("utf-8", "replace") or "the holder did not start")
            os._exit(66)
        return
    os.setsid()
    if os.fork():
        os._exit(0)
    os.close(ready)
    try:
        quiet = os.open("/dev/null", os.O_RDWR)
        for fd in range(3):
            os.dup2(quiet, fd)
        with open("pid", "w") as file:
            file.write("%d\n" % os.getpid())
        holder = Holder(folder, cwd, size, mask)
        os.write(tell, b"ok")
        os.close(tell)
    except BaseException as problem:
        os.write(tell, str(problem).encode()[:2000])
        os._exit(66)
    try:
        holder.run()
    finally:
        for name in ("s", "pid", "holder.py"):
            try:
                os.unlink(os.path.join(folder, name))
            except OSError:
                pass
        try:
            os.rmdir(folder)
        except OSError:
            pass
        os._exit(0)


def attach():
    link = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        link.connect("s")
    except OSError:
        os._exit(68)

    def up():
        while True:
            data = os.read(0, CHUNK_BYTES)
            if not data:
                break
            link.sendall(data)
        os._exit(0)

    def down():
        while True:
            data = link.recv(CHUNK_BYTES)
            if not data:
                break
            while data:
                data = data[os.write(1, data) :]
        os._exit(0)

    def guarded(work):
        try:
            work()
        except BaseException:
            pass
        os._exit(0)

    threading.Thread(target=guarded, args=(up,), daemon=True).start()
    guarded(down)


def main(words):
    folder = words[1]
    os.chdir(folder)
    if words[0] == "start":
        daemon(folder, words[2], (int(words[3]), int(words[4])), int(words[5], 8))
    attach()


if __name__ == "__main__":
    main(sys.argv[1:])

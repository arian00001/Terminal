#!/usr/bin/env python3
import base64
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios


def set_winsize(fd: int, rows: int, cols: int) -> None:
    rows = max(4, min(rows, 500))
    cols = max(10, min(cols, 500))
    winsize = struct.pack("HHHH", rows, cols, 0, 0)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main() -> None:
    cwd = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
    rc_path = sys.argv[2] if len(sys.argv) > 2 else ""
    cols = int(sys.argv[3]) if len(sys.argv) > 3 else 100
    rows = int(sys.argv[4]) if len(sys.argv) > 4 else 28

    if not os.path.isdir(cwd):
        cwd = os.getcwd()

    pid, master_fd = pty.fork()
    if pid == 0:
        os.chdir(cwd)
        env = os.environ.copy()
        env["TERM"] = "xterm-256color"
        env["COLORTERM"] = "truecolor"
        env["ARIAN_VERSION"] = "1.0.0"
        env["ARIAN_WORKSPACE"] = cwd
        env["HISTCONTROL"] = "ignoreboth"
        # Prevent Python/Node from buffering stdout in PTY
        env["PYTHONUNBUFFERED"] = "1"
        args = ["/bin/bash"]
        if rc_path and os.path.isfile(rc_path):
            args.extend(["--rcfile", rc_path])
        args.append("-i")
        os.execvpe("/bin/bash", args, env)
        return

    set_winsize(master_fd, rows, cols)

    def handle_sigterm(_signum, _frame):
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass

    signal.signal(signal.SIGTERM, handle_sigterm)

    stdin_fd = sys.stdin.fileno()
    stdin_buf = b""
    stdin_open = True

    try:
        while True:
            read_fds = [master_fd]
            if stdin_open:
                read_fds.append(stdin_fd)
            try:
                rlist, _, _ = select.select(read_fds, [], [], 0.25)
            except InterruptedError:
                continue

            if master_fd in rlist:
                try:
                    data = os.read(master_fd, 16384)
                except OSError:
                    data = b""
                if not data:
                    break
                emit({"t": "o", "d": base64.b64encode(data).decode("ascii")})

            if stdin_fd in rlist:
                try:
                    chunk = os.read(stdin_fd, 65536)
                except OSError:
                    chunk = b""
                if not chunk:
                    stdin_open = False
                else:
                    stdin_buf += chunk
                    while b"\n" in stdin_buf:
                        line, stdin_buf = stdin_buf.split(b"\n", 1)
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            msg = json.loads(line.decode("utf-8"))
                            mtype = msg.get("t")
                            if mtype == "i":
                                raw = base64.b64decode(msg.get("d", ""))
                                if raw:
                                    os.write(master_fd, raw)
                            elif mtype == "r":
                                c = int(msg.get("cols", 100))
                                r = int(msg.get("rows", 28))
                                set_winsize(master_fd, r, c)
                            elif mtype == "k":
                                sig_name = msg.get("sig", "SIGTERM")
                                sig = getattr(signal, sig_name, signal.SIGTERM)
                                os.kill(pid, sig)
                        except Exception:
                            pass

            # Check if child exited
            try:
                waited_pid, status = os.waitpid(pid, os.WNOHANG)
                if waited_pid == pid:
                    # Drain any remaining output
                    while True:
                        try:
                            r2, _, _ = select.select([master_fd], [], [], 0.02)
                            if not r2:
                                break
                            rem = os.read(master_fd, 16384)
                            if not rem:
                                break
                            emit({"t": "o", "d": base64.b64encode(rem).decode("ascii")})
                        except OSError:
                            break
                    exit_code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else 0
                    emit({"t": "e", "code": exit_code})
                    return
            except ChildProcessError:
                break
    finally:
        try:
            os.close(master_fd)
        except OSError:
            pass

    emit({"t": "e", "code": 0})


if __name__ == "__main__":
    main()

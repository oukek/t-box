import ctypes as c
import json
import os
import subprocess as sp
import sys
import time
from pathlib import Path

if not __debug__ or len(sys.argv) != 3:
    raise SystemExit("Run with the lab process PID and lab command directory")
pid = int(sys.argv[1])
root = Path(sys.argv[2]).resolve()


def process(p):
    return sp.check_output(["ps", "-p", str(p), "-o", "comm="], text=True).strip()


if root.name != "ark-lab" or not process(pid).endswith(
    ("/mac.app/Contents/MacOS/Lab", "/ios.app/Lab")
):
    raise SystemExit("Only a freshly launched WebViewLab is supported")


def wait(name, timeout=25):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if (root / name).exists():
            return json.loads((root / name).read_text())
        time.sleep(0.02)
    raise TimeoutError("timeout " + name)


def cmd(s, timeout=20):
    (root / "out").unlink(missing_ok=True)
    (root / "new").write_text(s)
    (root / "new").rename(root / "cmd")
    if not s.startswith("loop"):
        return wait("out", timeout)


# macOS rusage_info_v2: UUID followed by eight 64-bit fields through ri_phys_footprint.
usage = c.CDLL(None).proc_pid_rusage


def mem(p):
    buf = (c.c_uint64 * 40)()
    if usage(p, 2, c.byref(buf)) != 0:
        return 0
    return round(buf[9] / 1048576, 2)


def emit(label, *args):
    print(label, *args, flush=True)


def add(i):
    start = time.monotonic()
    (root / f"ready{i}").unlink(missing_ok=True)
    (root / f"dead{i}").unlink(missing_ok=True)
    cmd(f"add {i}")
    if i:
        wait(f"ready{i}", 45)
    return round((time.monotonic() - start) * 1000)


def measure(label):
    time.sleep(1.5)
    ids = cmd("pids 0")
    assert len(set(ids.values())) == len(ids) and min(ids.values()) > 0
    m = [mem(pid), mem(ids["0"])] + [mem(x) for k, x in sorted(ids.items()) if k != "0"]
    emit(label, ids, m, round(sum(m), 1))
    return ids


def check(i, value, count):
    r = cmd(f"read {i}")
    emit("state", i, r)
    assert r[:2] == [value, count]


def terminate():
    ids = cmd("pids 0")
    p = ids["1"]
    assert list(ids.values()).count(p) == 1 and p > 1
    name = process(p)
    assert name.endswith("com.apple.WebKit.WebContent") and ids == cmd("pids 0"), name
    t = time.monotonic()
    os.kill(p, 9)
    wait("dead1")
    emit("dead", p, round((time.monotonic() - t) * 1000))


def recover():
    cmd("drop 1")
    emit("restore-ms", add(1))
    time.sleep(0.5)
    check(1, "147+53", 1)
    check(2, "3.1400", 1)


def sample_windows():
    add(0)
    waitUntil = time.monotonic() + 45
    while cmd("pids 0")["0"] == 0 and time.monotonic() < waitUntil:
        time.sleep(0.2)
    measure("base")
    for i in range(1, 9):
        emit("add", i, add(i))
        if i in (1, 2, 4, 8):
            before = measure(str(i))
    for i in range(8, 2, -1):
        cmd(f"drop {i}")
    measure("released")
    time.sleep(3)
    emit("old", [mem(before[str(i)]) for i in range(3, 9)])
    emit("fresh-ms", add(3))
    cmd("drop 3")
    hits = cmd("compose 0")
    emit("hits", hits)
    assert hits == [2, 1, -2, 1, 2]
    time.sleep(0.3)
    emit("edit", cmd("edit 1"), cmd("edit 2"))
    time.sleep(0.7)


sample_windows()
check(1, "147+53", 1)
check(2, "3.1400", 1)
baseline = measure("before")
emit("host", cmd("read 0"))
terminate()
emit("host", cmd("read 0"))
check(2, "3.1400", 1)
recover()
(root / "spinning1").unlink(missing_ok=True)
(root / "loopDone").unlink(missing_ok=True)
cmd("loop 1")
wait("spinning1")
time.sleep(1)
t = time.monotonic()
emit("loop-host", cmd("read 0"))
check(2, "3.1400", 1)
emit("roundtrip-ms", round((time.monotonic() - t) * 1000))
assert not (root / "loopDone").exists()
terminate()
recover()
cmd("drop 1")
emit("eviction-restore-ms", add(1))
time.sleep(0.5)
check(1, "147+53", 1)
final = measure("after")
assert all(baseline[k] == final[k] for k in ["0", "2"])


ids = cmd("pids 0")
add(4)
time.sleep(0.8)
print("pristine", cmd("read 4"))
(root / "spinning1").unlink(missing_ok=True)
(root / "loopDone").unlink(missing_ok=True)
cmd("loop 1")
wait("spinning1")
time.sleep(2)
print("cpu", sp.check_output(["ps", "-p", str(ids["1"]), "-o", "%cpu="], text=True))
print("host-click", cmd("read 0"))
print("input", cmd("touch 4"))
time.sleep(0.4)
check(2, "3.1400", 1)
print("input after", cmd("read 4"))
assert wait("point4")["windowState"]["value"] == "927"
check(4, "927", 0)
assert not (root / "loopDone").exists()
wait("loopDone", 16)
assert cmd("read 1")[:2] == ["147+53", 1]
cmd("drop 4")
assert cmd("pids 0") == ids
print("pass")

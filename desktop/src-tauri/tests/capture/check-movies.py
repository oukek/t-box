"""Decode the production writer's synthetic samples. No numpy or live audio required."""
import array
import cmath
import json
import math
import os
from pathlib import Path
import subprocess
import sys

root = Path(sys.argv[1])
paths = sorted([*root.glob("hevc-*.mp4"), *root.glob("h264-*.mp4")])
assert len(paths) == 16, paths


def run(*args):
    return subprocess.check_output(args, stderr=subprocess.PIPE)


def energy(signal, hz):
    rotation = cmath.exp(2j * math.pi * hz / 48000)
    size = len(signal)
    value = 0j
    phase = 1 + 0j
    for sample in signal:
        value += phase * sample
        phase *= rotation
    return abs(value) * 2 / size


for path in paths:
    codec, fps, mode = path.stem.split("-")
    fps = int(fps)
    info = json.loads(run("ffprobe", "-v", "error", "-show_streams", "-of", "json", path))
    streams = info["streams"]
    assert len(streams) == (1 if mode == "none" else 2)
    video = streams[0]
    assert video["codec_name"] == codec and video["color_space"] == "bt709"
    assert [video["width"], video["height"]] == [642, 360]
    assert int(video["nb_frames"]) == fps * 2 and video["avg_frame_rate"] == f"{fps}/1"
    # Every encoded frame must hide the red fixture under a black mask.
    # A red frame sent while paused must never reach the file.
    decoded = run("ffmpeg", "-v", "error", "-i", path, "-vf", "crop=140:100:70:40", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
    size = 140 * 100 * 3
    assert len(decoded) == size * fps * 2
    for i in range(fps * 2):
        start = i * size
        protected = start + 3 * (30 * 140 + 55)
        clear = start + 3 * (60 * 140 + 125)
        assert max(decoded[protected:protected+3]) < 13, (path, i)
        assert decoded[clear] > 215 and 48 < decoded[clear+1] < 112, (path, i, decoded[clear:clear+3])
    if mode != "none":
        audio = streams[1]
        assert audio["codec_name"] == "aac" and audio["sample_rate"] == "48000"
        assert audio["channels"] == 2 and abs(float(video["duration"]) - float(audio["duration"])) < 0.035
        pcm = array.array("f", run("ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", "48000", "-f", "f32le", "-"))
        assert abs(len(pcm) - 96_000) < 1600
        for chunk in [pcm[4800:43200], pcm[52800:91200]]:
            for hz, audible in [(440, mode in ("both", "system")), (880, mode in ("both", "mic")), (2250, False)]:
                amplitude = energy(chunk, hz)
                assert (amplitude > 0.09 if audible else amplitude < 0.012), (path, hz, amplitude)
    print(path.name, os.stat(path).st_size, "bytes", "passed")
print("matrix · 16 MP4 files · 1440 decoded frames · no paused frames/tones · source isolation passed")

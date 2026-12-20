"""Check every flash, masking block and tone boundary from EncodingProbe's paced writer."""
import json
from pathlib import Path
import re
import subprocess
import sys

path = Path(sys.argv[1])
duration = int(sys.argv[2]) if len(sys.argv) > 2 else 1800


def run(*arguments):
    return subprocess.check_output(arguments, stderr=subprocess.PIPE)


info = json.loads(run("ffprobe", "-v", "error", "-show_streams", "-of", "json", path))
video, audio = info["streams"]
assert video["codec_name"] == "hevc" and audio["codec_name"] == "aac"
assert int(video["nb_frames"]) == 30 * duration and video["avg_frame_rate"] == "30/1"
assert (video["width"], video["height"], audio["sample_rate"]) == (1280, 720, "48000")
assert abs(float(video["duration"]) - duration) < 0.04
assert abs(float(audio["duration"]) - duration) < 0.04

# Decode to two tiny luma tiles per frame, keeping the test's own memory bounded.
tiles = run("ffmpeg", "-xerror", "-v", "error", "-i", path, "-an", "-filter_complex",
            "[0:v]split=2[a][b];[a]crop=64:64:982:418,scale=2:2:flags=area,format=gray[flash];"
            "[b]crop=64:64:74:70,scale=2:2:flags=area,format=gray[mask];[flash][mask]hstack",
            "-fps_mode", "passthrough", "-f", "rawvideo", "-")
assert len(tiles) == duration * 30 * 8, len(tiles)
for frame in range(duration * 30):
    offset = frame * 8
    on = frame % 30 < 6
    assert (tiles[offset] > 230 if on else tiles[offset] < 16), (frame, tiles[offset])
    assert tiles[offset + 2] < 16, ("unmasked", frame, tiles[offset + 2])

# A 200 ms burst starts with the white flash each second. Validate the skipped
# pause as well as long-term clock drift. FFmpeg decodes AAC with its priming edit.
result = subprocess.run(["ffmpeg", "-xerror", "-nostats", "-i", path, "-vn", "-af",
                         "silencedetect=noise=-34dB:d=0.4", "-f", "null", "-"],
                        check=True, capture_output=True, text=True)
quiet = [float(v) for v in re.findall(r"silence_start:\s*([\d.]+)", result.stderr)]
sound = [float(v) for v in re.findall(r"silence_end:\s*([\d.]+)", result.stderr)]
assert len(quiet) == duration and len(sound) == duration, (len(quiet), len(sound))
errors = [abs(v - index - 0.2) for index, v in enumerate(quiet)]
errors.extend(abs(v - index - 1) for index, v in enumerate(sound))
assert max(errors) < 0.08, max(errors)
print(json.dumps({"duration": duration, "frames": 30 * duration, "bytes": path.stat().st_size,
                  "video_seconds": video["duration"], "audio_seconds": audio["duration"],
                  "verified_flashes": duration, "max_tone_offset_ms": round(max(errors) * 1000, 3),
                  "first_middle_last_ms": [round(errors[i] * 1000, 3) for i in [0, duration // 2, duration - 1]]},
                 indent=2))

"""Create the five original, sample-free music tracks for the GlattTube demo."""
from array import array
from math import exp, pi, sin
from pathlib import Path
from random import Random
import subprocess
import sys
import wave

FFMPEG = Path(sys.argv[1]).resolve(strict=True)
OUTPUT = Path(sys.argv[2]).resolve()
RATE = 44100
TRACKS = (
    ("Blue Hour on the Coast", 72, (50, 53, 57, 55), "m4a", "soft keys, ambient"),
    ("The Long Way Home", 96, (48, 55, 57, 53), "mp3", "plucked strings, road trip"),
    ("Rain on the Glass", 65, (45, 53, 48, 55), "flac", "soft keys, ambient"),
    ("Light Through Cedar", 82, (52, 48, 55, 50), "opus", "plucked strings, downtempo"),
    ("Last Train at Dusk", 104, (47, 50, 45, 52), "m4a", "electronic, downtempo"),
)

def mix(t, tone):
    pitch, brightness, decay = tone
    fundamental = 440 * 2 ** ((pitch - 69) / 12)
    phase = 2 * pi * fundamental * t
    return exp(-t * decay) * (
        sin(phase) + brightness * sin(phase * 2.003) + brightness * 0.42 * sin(phase * 3)
        + brightness * 0.22 * sin(phase * 4.007)
    ) * min(1, t * 75)

def track(index, cfg, temp_dir):
    title, bpm, roots, extension, _ = cfg
    rng = Random(31300 + index)
    beat = 60 / bpm
    length = int((beat * 33 + 2.2) * RATE)
    left = array("f", [0]) * length
    right = array("f", [0]) * length
    minor = ({50, 57} if not index % 2 else {45, 47, 57, 52})
    bright = (0.16, 0.55, 0.1, 0.46, 0.34)[index]
    decay = (1.2, 2.4, 0.9, 2.0, 2.2)[index]

    def note(pitch, time, duration, gain, pan, variation=1):
        start = int(time * RATE)
        samples = min(int(duration * RATE), length - start)
        tone = (pitch, bright, decay * variation)
        l_gain, r_gain = gain * (1 - pan) ** 0.5, gain * pan ** 0.5
        for n in range(samples):
            t = n / RATE
            tail = min(1, (samples - n) / (RATE * 0.23))
            signal = mix(t, tone) * tail
            left[start+n] += l_gain * signal
            right[start+n] += r_gain * signal
        delay = int((beat * 0.75) * RATE)
        for n in range(min(samples, length - start - delay)):
            t = n / RATE
            tail = min(1, (samples - n) / (RATE * 0.23))
            signal = 0.12 * mix(t, tone) * tail
            left[start+n+delay] += r_gain * signal
            right[start+n+delay] += l_gain * signal

    for bar in range(8):
        base = roots[bar % 4]
        chord = (0, 3 if base in minor else 4, 7, 12)
        note(base - 12, 4 * bar * beat, beat * 3.8, 0.18, 0.5, 0.6)
        for event, offset in enumerate((0, 0.75, 1.5, 2.5, 3.25)):
            key = (0, 2, 1, 3, 2)[(event + index) % 5]
            note(base + chord[key], (bar * 4 + offset) * beat + rng.uniform(0, 0.025),
                 beat * 1.85, (0.19 if event == 0 else 0.14), (0.28, 0.65, 0.43)[event % 3])
        for phrase, offset in enumerate((0.5, 1.875, 3.0) if index in (1, 3, 4) else (1.0, 2.75)):
            key = (2, 1, 3, 0)[(bar + phrase * 2 + index) % 4]
            note(base + 12 + chord[key], (bar * 4 + offset) * beat, beat * 1.75, 0.105, 0.57, 1.15)

    maximum = max(max(map(abs, left)), max(map(abs, right)))
    pcm = array("h")
    for i in range(length):
        fade = min(1, i / (RATE * 0.2), (length - i) / (RATE * 2.4))
        scale = 23000 * fade / maximum
        pcm.extend((int(left[i] * scale), int(right[i] * scale)))
    wav = temp_dir / f"track-{index}.wav"
    with wave.open(str(wav), "wb") as file:
        file.setparams((2, 2, RATE, 0, "NONE", "not compressed"))
        file.writeframes(pcm.tobytes())
    codec = {"m4a": ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"],
             "mp3": ["-c:a", "libmp3lame", "-b:a", "192k"],
             "flac": ["-c:a", "flac"], "opus": ["-c:a", "libopus", "-b:a", "128k"]}
    final = OUTPUT / f"{title}.{extension}"
    subprocess.run([str(FFMPEG), "-v", "error", "-nostdin", "-n", "-i", str(wav), "-map_metadata", "-1",
                    "-metadata", f"title={title}", "-metadata", "album=Field Notes", *codec[extension], str(final)],
                   check=True, creationflags=subprocess.CREATE_NO_WINDOW)
    print(final.name, flush=True)

if __name__ == "__main__":
    import tempfile
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as directory:
        for i, settings in enumerate(TRACKS):
            track(i, settings, Path(directory))

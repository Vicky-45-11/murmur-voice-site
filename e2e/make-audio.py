# Writes e2e/speech.wav: 6 s of pulsed tone used as the fake microphone input.
import math, os, struct, wave
path = os.path.join(os.path.dirname(__file__), 'speech.wav')
w = wave.open(path, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
frames = bytearray()
for i in range(16000 * 6):
    t = i / 16000
    v = (1 if (t % 1.0) < 0.6 else 0) * 0.5 * math.sin(2 * math.pi * 220 * t) * (0.6 + 0.4 * math.sin(2 * math.pi * 3 * t))
    frames += struct.pack('<h', int(v * 32767))
w.writeframes(bytes(frames)); w.close()

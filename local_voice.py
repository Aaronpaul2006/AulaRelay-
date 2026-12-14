import io
import re
import wave
from pathlib import Path
from threading import Lock
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, StringConstraints
from starlette.concurrency import run_in_threadpool


SAMPLE_RATE = 16_000
MAX_SECONDS = 15
MAX_WAV_BYTES = SAMPLE_RATE * MAX_SECONDS * 2 + 1024


SMALL_NUMBERS = (
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
)
TENS = ("", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")


def number_words(value):
    if value < 20:
        return SMALL_NUMBERS[value]
    if value < 100:
        tens, remainder = divmod(value, 10)
        prefix = TENS[tens]
    else:
        divisor, name = (1000, "thousand") if value >= 1000 else (100, "hundred")
        count, remainder = divmod(value, divisor)
        prefix = f"{number_words(count)} {name}"
    return f"{prefix} {number_words(remainder)}" if remainder else prefix


def spoken_text(text):
    text = re.sub(r"\b(?:AIML|AM|PM)\b", lambda match: " ".join(match[0]), text)
    return re.sub(r"\b[0-9]{1,4}\b", lambda match: number_words(int(match[0])), text)


class SpeechInput(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=800)]


class LocalVoice:
    def __init__(self, root: Path):
        asr = root / "asr" / "whisper-base.en"
        tts = root / "tts" / "kokoro-multi-lang-v1_0"
        self.asr_files = tuple(asr / name for name in (
            "base.en-encoder.int8.onnx", "base.en-decoder.int8.onnx", "base.en-tokens.txt",
        ))
        self.tts_files = tuple(tts / name for name in (
            "model.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt", "lexicon-zh.txt",
        ))
        self.recognizer = None
        self.synthesizer = None
        self.asr_lock = Lock()
        self.tts_lock = Lock()

    @property
    def ready(self):
        from importlib.util import find_spec

        return (
            all(path.is_file() for path in (*self.asr_files, *self.tts_files))
            and find_spec("sherpa_onnx") is not None
            and find_spec("numpy") is not None
        )

    def transcribe(self, pcm):
        import numpy
        import sherpa_onnx

        samples = numpy.frombuffer(pcm, dtype="<i2").astype(numpy.float32) / 32768
        with self.asr_lock:
            if self.recognizer is None:
                encoder, decoder, tokens = map(str, self.asr_files)
                self.recognizer = sherpa_onnx.OfflineRecognizer.from_whisper(
                    encoder=encoder, decoder=decoder, tokens=tokens, num_threads=2, provider="cpu",
                )
            stream = self.recognizer.create_stream()
            stream.accept_waveform(SAMPLE_RATE, samples)
            self.recognizer.decode_stream(stream)
            return stream.result.text.strip()

    def synthesize(self, text):
        import numpy
        import sherpa_onnx

        with self.tts_lock:
            if self.synthesizer is None:
                model, voices, tokens, *lexicons = map(str, self.tts_files)
                config = sherpa_onnx.OfflineTtsConfig(
                    model=sherpa_onnx.OfflineTtsModelConfig(
                        provider="cpu",
                        num_threads=2,
                        kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
                            model=model, voices=voices, tokens=tokens, lexicon=",".join(lexicons),
                        ),
                    ),
                    max_num_sentences=1,
                )
                if not config.validate():
                    raise ValueError("Invalid local Kokoro configuration")
                self.synthesizer = sherpa_onnx.OfflineTts(config)
            generation = sherpa_onnx.GenerationConfig()
            generation.sid = 3
            audio = self.synthesizer.generate(spoken_text(text), generation)
        if not len(audio.samples):
            raise ValueError("Local synthesis returned no samples")
        samples = numpy.clip(numpy.asarray(audio.samples) * 32768, -32768, 32767).astype("<i2")
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as wav:
            wav.setparams((1, 2, audio.sample_rate, 0, "NONE", "not compressed"))
            wav.writeframes(samples.tobytes())
        return buffer.getvalue()


def read_pcm(data):
    try:
        with wave.open(io.BytesIO(data), "rb") as wav:
            frames = wav.getnframes()
            if (
                (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, SAMPLE_RATE)
                or not 0 < frames <= SAMPLE_RATE * MAX_SECONDS
            ):
                raise ValueError
            pcm = wav.readframes(frames)
            if len(pcm) != frames * 2:
                raise ValueError
            return pcm
    except (EOFError, ValueError, wave.Error) as error:
        raise HTTPException(422, "Send a mono 16 kHz PCM WAV, up to 15 seconds.") from error


def voice_routes(voice):
    router = APIRouter(prefix="/api/voice")

    @router.post("/transcribe")
    async def transcribe(request: Request):
        if not voice.ready:
            raise HTTPException(503, "Local voice models are unavailable.")
        if request.headers.get("content-type") != "audio/wav":
            raise HTTPException(415, "Expected audio/wav.")
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > MAX_WAV_BYTES:
                raise HTTPException(413, "Recording is too long.")
            data.extend(chunk)
        pcm = read_pcm(data)
        return {"text": await run_in_threadpool(voice.transcribe, pcm)}

    @router.post("/speak")
    def speak(payload: SpeechInput):
        if not voice.ready:
            raise HTTPException(503, "Local voice models are unavailable.")
        return Response(voice.synthesize(payload.text), media_type="audio/wav",
                        headers={"Cache-Control": "no-store"})

    return router

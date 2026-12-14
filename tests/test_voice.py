import io
import wave
from uuid import uuid4

from fastapi.testclient import TestClient

from app import create_app
from local_voice import spoken_text


def make_wav(sample_rate=16000):
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setparams((1, 2, sample_rate, 0, "NONE", "not compressed"))
        wav.writeframes(b"\x01\x00" * 20)
    return output.getvalue()


class DemoVoice:
    ready = True

    def transcribe(self, pcm):
        assert pcm == b"\x01\x00" * 20
        return "What are the help desk hours?"

    def synthesize(self, text):
        assert "9 AM to 4 PM" in text
        return make_wav()


def test_local_voice_round_trip_and_wav_validation(tmp_path):
    with TestClient(create_app(tmp_path / "voice.sqlite3", voice=DemoVoice())) as client:
        session = client.post("/api/sessions").json()
        assert session["local_voice"]
        headers = {"Content-Type": "audio/wav"}
        transcript = client.post("/api/voice/transcribe", content=make_wav(), headers=headers)
        assert transcript.json() == {"text": "What are the help desk hours?"}
        reply = client.post("/api/turn", json={
            "session_id": session["session_id"],
            "turn_id": str(uuid4()),
            "text": transcript.json()["text"],
        }).json()
        assert reply["source"]["id"] == "FAQ-02"
        audio = client.post("/api/voice/speak", json={"text": reply["reply"]})
        assert audio.headers["content-type"] == "audio/wav"
        assert audio.content == make_wav()
        assert client.post("/api/voice/transcribe", content=make_wav(8000), headers=headers).status_code == 422
        assert client.post("/api/voice/transcribe", content=b"bad audio", headers=headers).status_code == 422
        assert client.post("/api/voice/transcribe", content=make_wav()).status_code == 415


def test_missing_voice_assets_leave_text_session_usable(tmp_path):
    voice = DemoVoice()
    voice.ready = False
    with TestClient(create_app(tmp_path / "text.sqlite3", voice=voice)) as client:
        session = client.post("/api/sessions")
        assert session.status_code == 201
        assert session.json()["local_voice"] is False
        assert client.post("/api/voice/speak", json={"text": "Hi"}).status_code == 503


def test_spoken_hours_preserve_numbers():
    assert spoken_text("AIML is open from 9 AM to 4 PM.") == "A I M L is open from nine A M to four P M."

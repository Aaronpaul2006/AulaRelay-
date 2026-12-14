# AulaRelay

Team 7’s first browser prototype is an English-first institutional receptionist demo. It answers fixture-backed questions, keeps the date and time across messages, and creates a confirmed demo appointment in SQLite. The interface has typed input, editable push-to-talk transcription, and optional spoken replies. See [Team-7-Requirements.md](Team-7-Requirements.md) for the project scope and acceptance checks.

## Run locally

From the extracted project directory, run the following with Python 3.10 or later.

```powershell
python -m pip install -r requirements.txt
python -m uvicorn app:create_app --factory --host 127.0.0.1 --port 8000
```

Open [the local demo](http://127.0.0.1:8000) in a browser that supports speech recognition. To use voice, select the microphone, grant access if prompted, and speak. Review the recognised text before selecting Send. Select Read replies aloud to hear the response. Typed input works if browser speech is unavailable. The browser may send audio to its recognition service and need an internet connection. Use sample phrases in the demo. [MDN Web Speech recognition documentation](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition).

## Try a conversation

1. Ask “What are the help desk hours?” and look for source `FAQ-02`.
2. Say “I’d like to book a demo visit,” then give a future weekday. Use “tomorrow” if it is a weekday, or type a date in `YYYY-MM-DD` format.
3. Give a time of 10 AM, 11 AM, 2 PM, or 3 PM. The assistant checks whether the slot is free.
4. Reply “Actually 2 PM” to try a correction, or select Confirm booking. The receipt should show a `T7-` reference after the database commits.
5. Open a new conversation and request the same date and time. The assistant should say the slot is already booked.

An expired conversation loses its pending proposal. A confirmed booking persists in `data/appointments.sqlite3`. Booking retries are idempotent while their conversation remains active. Demo entries are separate from university systems.

## Run the API regression tests

```powershell
python -m pip install pytest httpx
python -m pytest -q
```

The tests use temporary databases. They check source-tagged FAQ retrieval, unsupported questions, clarification, a real SQLite write after confirmation, a replayed confirmation, conflicting bookings, and session isolation. Test voice separately using a real microphone. Also try microphone denial and stopping playback once with read-aloud enabled.

With Node.js installed, run `node --test tests/browser-client.test.cjs` to exercise the client’s speech and retry handlers using simulated browser events. This check uses neither a microphone nor a browser speech service.

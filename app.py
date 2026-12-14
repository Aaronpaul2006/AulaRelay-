import json
import re
import secrets
import sqlite3
from contextlib import closing
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from threading import Lock
from time import monotonic
from typing import Annotated
from uuid import UUID

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, StringConstraints

from local_voice import LocalVoice, voice_routes


ROOT = Path(__file__).resolve().parent
IST = timezone(timedelta(hours=5, minutes=30), "IST")
SLOTS = (time(10), time(11), time(14), time(15))
SLOT_LABELS = "10 AM, 11 AM, 2 PM or 3 PM"
WELCOME = "Hi, I’m AulaRelay, Team 7's AI receptionist demo. Ask about the AIML division or help desk hours, or try booking a demo visit."
HANDOFF = "A staff member may be able to help. Please use the university’s published contact channels. Live transfer is unavailable in this demo."
FAQS = json.loads((ROOT / "faqs.json").read_text(encoding="utf-8"))
ISO_DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
RELATIVE_DATE = re.compile(r"\b(day after tomorrow|tomorrow|today)\b")
TIME = re.compile(r"(?<![\d:/-])(?:([01]?\d|2[0-3]):([0-5]\d)\s*(am|pm)?|(\d{1,2})\s*(am|pm))\b")
AMBIGUOUS_TIME = re.compile(r"\b(?:at|around|by|make it)\s+\d{1,2}(?![\d-])\b|\b\d{1,2}:\d{2}\b")
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
MONTHS = "january|february|march|april|may|june|july|august|september|october|november|december"
AMBIGUOUS_DATE = re.compile(rf"\b(?:{'|'.join(WEEKDAYS)})\b|\b\d{{1,2}}[/.-]\d{{1,2}}(?:[/.-]\d{{2,4}})?\b|\b(?:{MONTHS})\s+\d|\b\d{{1,2}}(?:st|nd|rd|th)?\s+(?:{MONTHS})\b|\bnext (?:week|month)\b")
CONFIRM = re.compile(r"(?:yes(?: please| confirm| book it)?|confirm(?: it| booking)?|please confirm|book it|go ahead)[.! ]*")
DECLINE = re.compile(r"(?:no(?: thanks)?|cancel(?: that| it| this request)?|stop(?: booking)?|never mind)[.! ]*")
BOOKING = re.compile(r"\b(?:book|booking|reserve|schedule|appointment|visit|available slots?)\b")
HUMAN = re.compile(r"\b(?:human|staff member|live agent|representative|transfer|complaint|complain)\b")
GREETING = re.compile(r"(?:hi|hello|hey|good morning|good afternoon|good evening)[.! ]*")
OUTSIDE_SAMPLE = re.compile(r"\b(?:fees?|placements?|admissions?|scholarships?|syllabus|salary|hostels?)\b")
SESSION_TIMEOUT = 30 * 60
MAX_SESSIONS = 200
MAX_TURNS = 100


class TurnInput(BaseModel):
    session_id: UUID
    turn_id: UUID
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


@dataclass
class Session:
    last_seen: float
    booking: bool = False
    day: date | None = None
    slot: time | None = None
    awaiting_confirmation: bool = False
    turns: dict = field(default_factory=dict)

    def clear_booking(self):
        self.booking = False
        self.day = None
        self.slot = None
        self.awaiting_confirmation = False


class BookingStore:
    def __init__(self, path):
        self.path = path

    def connect(self):
        return closing(sqlite3.connect(self.path, timeout=5))

    def initialize(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS appointments (
                reference TEXT PRIMARY KEY,
                day TEXT NOT NULL,
                slot TEXT NOT NULL,
                UNIQUE(day, slot)
            )""")

    def available(self, day, slot):
        with self.connect() as db:
            return db.execute(
                "SELECT 1 FROM appointments WHERE day = ? AND slot = ?",
                (day.isoformat(), slot.isoformat()),
            ).fetchone() is None

    def book(self, day, slot):
        reference = f"T7-{secrets.token_hex(6).upper()}"
        with self.connect() as db, db:
            created = db.execute(
                "INSERT INTO appointments VALUES (?, ?, ?) ON CONFLICT(day, slot) DO NOTHING",
                (reference, day.isoformat(), slot.isoformat()),
            ).rowcount
        return reference if created else None


def reply(message, intent, **details):
    return {"reply": message, "intent": intent, **details}


def date_details(message, today):
    values = []
    for value in ISO_DATE.findall(message):
        try:
            values.append(date.fromisoformat(value))
        except ValueError:
            return True, None
    for value in RELATIVE_DATE.findall(message):
        offset = {"today": 0, "tomorrow": 1, "day after tomorrow": 2}[value]
        values.append(today + timedelta(days=offset))
    if values:
        return True, values[0] if len(set(values)) == 1 else None
    return bool(AMBIGUOUS_DATE.search(message)), None


def time_details(message):
    values = []
    for clock_hour, minute, clock_period, hour, period in TIME.findall(message):
        hour_value = int(clock_hour or hour)
        meridiem = clock_period or period
        if meridiem:
            if not 1 <= hour_value <= 12:
                return True, None
            hour_value = hour_value % 12 + (12 if meridiem == "pm" else 0)
        values.append(time(hour_value, int(minute or 0)))
    if values:
        return True, values[0] if len(set(values)) == 1 else None
    return bool(AMBIGUOUS_TIME.search(message) or re.fullmatch(r"\d{1,2}[.!? ]*", message)), None


def slot_is_past(day, slot, now):
    return datetime.combine(day, slot, tzinfo=IST) <= now


def slot_description(day, slot):
    return f"{day:%A, %d %B %Y} at {slot.hour % 12 or 12} {'AM' if slot.hour < 12 else 'PM'} India time"


def respond(session, raw_text, store, now):
    message = raw_text.lower().replace("’", "'")
    message = re.sub(r"\b([ap])\s*\.\s*m\.?", r"\1m", message)
    if GREETING.fullmatch(message):
        return reply(WELCOME, "greeting")
    if HUMAN.search(message):
        session.clear_booking()
        return reply(HANDOFF, "handoff")
    if re.search(r"\b(?:reschedule|modify|change|cancel|check)\s+(?:(?:my|the|an|a|existing)\s+)?(?:confirmed\s+)?(?:appointment|booking)\b", message):
        session.clear_booking()
        return reply(f"This demo only creates new appointments. {HANDOFF}", "handoff")
    if DECLINE.fullmatch(message):
        if session.booking:
            session.clear_booking()
            return reply("I’ve cleared the booking request. No appointment was created for it.", "booking_cancelled")
        return reply("There’s no pending booking request. Ask a question or start a demo visit booking.", "fallback")
    if CONFIRM.fullmatch(message):
        if not session.awaiting_confirmation:
            return reply("There’s no slot awaiting confirmation. Ask to book a visit, or tell me the date and time for your current request.", "clarification")
        description = slot_description(session.day, session.slot)
        if slot_is_past(session.day, session.slot, now):
            session.clear_booking()
            return reply("That slot has passed. Ask to book a new visit for a future date or time.", "clarification")
        reference = store.book(session.day, session.slot)
        if reference:
            session.clear_booking()
            return reply(f"Your demo appointment is confirmed for {description}. Your reference is {reference}.", "booking_confirmed", booking_reference=reference)
        session.slot = None
        session.awaiting_confirmation = False
        return reply(f"That slot was just taken. What other time would you prefer? The standard options are {SLOT_LABELS}.", "clarification")

    asks_for_hours = any(re.search(pattern, message) for pattern in FAQS[1]["patterns"])
    if OUTSIDE_SAMPLE.search(message):
        return reply(f"I don’t have an answer in the demo information. {HANDOFF}", "fallback")
    starts_booking = BOOKING.search(message) and not asks_for_hours
    has_day, day = date_details(message, now.date())
    has_time, slot = time_details(message)
    if asks_for_hours or not (starts_booking or (session.booking and (has_day or has_time))):
        for faq in (FAQS[1], FAQS[2], FAQS[0]):
            if any(re.search(pattern, message) for pattern in faq["patterns"]):
                return reply(faq["answer"], "faq", source={"id": faq["id"], "title": faq["title"]})
        if session.booking:
            return reply("I didn’t understand that. You can give a date and a time with AM or PM, say confirm if I’ve offered a slot, or say cancel.", "clarification")
        return reply(f"I don’t have an answer in the demo information. {HANDOFF}", "fallback")

    session.booking = True
    session.awaiting_confirmation = False
    if has_day:
        session.day = day
    if has_time:
        session.slot = slot
    if session.day is None:
        return reply("What date would you like to visit? Say today, tomorrow, or enter a date as YYYY-MM-DD.", "clarification")
    if not now.date() <= session.day <= now.date() + timedelta(days=30) or session.day.weekday() >= 5:
        session.day = None
        return reply("Choose a weekday within the next 30 days. What date would you prefer?", "clarification")
    if session.slot not in SLOTS or slot_is_past(session.day, session.slot, now):
        session.slot = None
        return reply(f"What time would you prefer? Standard slots are {SLOT_LABELS} India time. Choose a future slot.", "clarification")
    if not store.available(session.day, session.slot):
        session.slot = None
        return reply(f"That slot is already booked. What other time would you prefer? The standard options are {SLOT_LABELS}.", "clarification")
    session.awaiting_confirmation = True
    return reply(f"A demo visit is available on {slot_description(session.day, session.slot)}. Say confirm to book it, or tell me a different date or time.", "confirmation_requested", awaiting_confirmation=True)


def create_app(db_path=None, clock=None, voice=None):
    if voice is None:
        voice = LocalVoice(ROOT / "models")
    store = BookingStore(db_path or ROOT / "data" / "appointments.sqlite3")
    now = clock or (lambda: datetime.now(IST))
    sessions = {}
    session_lock = Lock()
    application = FastAPI(title="AulaRelay AI Receptionist Demo")
    application.include_router(voice_routes(voice))
    application.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")

    @application.get("/", include_in_schema=False)
    def index():
        return FileResponse(ROOT / "static" / "index.html")

    @application.post("/api/sessions", status_code=201)
    def start_session():
        with session_lock:
            timestamp = monotonic()
            expired = [key for key, session in sessions.items() if timestamp - session.last_seen > SESSION_TIMEOUT]
            for key in expired:
                del sessions[key]
            if len(sessions) >= MAX_SESSIONS:
                raise HTTPException(503, "The demo is busy. Try again later.")
            session_id = UUID(bytes=secrets.token_bytes(16), version=4)
            sessions[session_id] = Session(last_seen=timestamp)
        return {"session_id": session_id, "reply": WELCOME, "local_voice": voice.ready}

    @application.post("/api/turn")
    def take_turn(turn: TurnInput):
        with session_lock:
            session = sessions.get(turn.session_id)
            timestamp = monotonic()
            if session is None or timestamp - session.last_seen > SESSION_TIMEOUT:
                raise HTTPException(404, "This conversation expired. Start a new conversation.")
            if turn.turn_id in session.turns:
                original, result = session.turns[turn.turn_id]
                if original != turn.text:
                    raise HTTPException(409, "This turn ID was used for another message.")
                session.last_seen = timestamp
                return result
            if len(session.turns) >= MAX_TURNS:
                raise HTTPException(409, "This conversation reached its limit. Start a new conversation.")
            try:
                result = respond(session, turn.text, store, now())
            except sqlite3.Error as error:
                raise HTTPException(503, "The booking database is temporarily unavailable. Retry this message.") from error
            session.turns[turn.turn_id] = (turn.text, result)
            session.last_seen = timestamp
            return result

    store.initialize()
    return application

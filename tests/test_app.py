import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import IST, create_app


@pytest.fixture
def demo(tmp_path):
    db_path = tmp_path / "demo.sqlite3"
    now = [datetime(2026, 12, 14, 9, tzinfo=IST)]
    with TestClient(create_app(db_path, lambda: now[0])) as client:
        yield client, db_path, now


def new_session(client):
    response = client.post("/api/sessions")
    assert response.status_code == 201
    assert "AI receptionist demo" in response.json()["reply"]
    return response.json()["session_id"]


def turn(client, session, text, turn_id=None):
    response = client.post("/api/turn", json={
        "session_id": session,
        "turn_id": str(turn_id or uuid4()),
        "text": text,
    })
    assert response.status_code == 200, response.text
    return response.json()


def booking_rows(path):
    with sqlite3.connect(path) as db:
        return db.execute("SELECT reference, day, slot FROM appointments").fetchall()


def test_static_entry_points_and_faq_grounding(demo):
    client, _, _ = demo
    assert "AI Receptionist" in client.get("/").text
    assert client.get("/static/app.js").status_code == 200
    session = new_session(client)
    hours = turn(client, session, "What are the AIML help desk hours?")
    assert hours["source"]["id"] == "FAQ-02"
    assert turn(client, session, "Tell me about the AIML division")["source"]["id"] == "FAQ-01"
    assert turn(client, session, "What are the AIML tuition fees?")["intent"] == "fallback"
    assert turn(client, session, "Can I speak to a human?")["intent"] == "handoff"


def test_booking_confirmation_persists_and_retries(demo):
    client, db_path, _ = demo
    session = new_session(client)
    assert turn(client, session, "Yes")["intent"] == "clarification"
    assert turn(client, session, "I'd like to visit the department tomorrow")["intent"] == "clarification"
    offer = turn(client, session, "Around 10 a.m.")
    assert offer["intent"] == "confirmation_requested"
    assert "Tuesday, 15 December 2026 at 10 AM" in offer["reply"]
    assert booking_rows(db_path) == []
    assert turn(client, session, "What are the help desk hours?")["intent"] == "faq"
    confirmation_id = uuid4()
    result = turn(client, session, "Confirm", confirmation_id)
    assert result["intent"] == "booking_confirmed"
    assert turn(client, session, "Confirm", confirmation_id) == result
    assert booking_rows(db_path) == [(result["booking_reference"], "2026-12-15", "10:00:00")]
    assert turn(client, session, "Confirm")["intent"] == "clarification"


def test_correct_slot_then_decline(demo):
    client, db_path, _ = demo
    session = new_session(client)
    assert turn(client, session, "Book a visit for tomorrow at 10 AM")["intent"] == "confirmation_requested"
    assert turn(client, session, "Make it 3")["intent"] == "clarification"
    assert turn(client, session, "Yes")["intent"] == "clarification"
    offer = turn(client, session, "Actually 3 PM")
    assert "at 3 PM" in offer["reply"]
    assert turn(client, session, "Cancel")["intent"] == "booking_cancelled"
    assert turn(client, session, "Yes")["intent"] == "clarification"
    assert booking_rows(db_path) == []


def test_unusable_dates_and_expired_hold(demo):
    client, db_path, now = demo
    session = new_session(client)
    assert turn(client, session, "Book a visit for 2026-13-10 at 10 AM")["intent"] == "clarification"
    assert turn(client, session, "2026-12-19")["intent"] == "clarification"
    assert turn(client, session, "Tomorrow at 5 PM")["intent"] == "clarification"
    assert turn(client, session, "10 AM or 2 PM")["intent"] == "clarification"
    assert turn(client, session, "10 AM")["intent"] == "confirmation_requested"
    now[0] = datetime(2026, 12, 15, 10, tzinfo=IST)
    assert turn(client, session, "Yes")["intent"] == "clarification"
    assert booking_rows(db_path) == []


def test_two_sessions_confirm_the_same_slot(demo):
    client, db_path, _ = demo
    # Separate app instances share only the SQLite file and its uniqueness constraint.
    with TestClient(create_app(db_path, lambda: datetime(2026, 12, 14, 9, tzinfo=IST))) as second_client:
        pairs = [(client, new_session(client)), (second_client, new_session(second_client))]
        for caller, session in pairs:
            assert turn(caller, session, "Book a visit tomorrow at 2 PM")["intent"] == "confirmation_requested"
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda pair: turn(*pair, "Confirm"), pairs))
    assert sorted(result["intent"] for result in results) == ["booking_confirmed", "clarification"]
    assert len(booking_rows(db_path)) == 1


def test_session_isolation_and_invalid_requests(demo):
    client, db_path, _ = demo
    first, second = new_session(client), new_session(client)
    assert turn(client, first, "Book a visit tomorrow at 11 AM")["intent"] == "confirmation_requested"
    assert turn(client, second, "Confirm")["intent"] == "clarification"
    unknown = {"session_id": str(uuid4()), "turn_id": str(uuid4()), "text": "Confirm"}
    assert client.post("/api/turn", json=unknown).status_code == 404
    assert client.post("/api/turn", json={**unknown, "text": " "}).status_code == 422
    same_id = uuid4()
    turn(client, second, "Help desk hours", same_id)
    assert client.post("/api/turn", json={"session_id": second, "turn_id": str(same_id), "text": "Confirm"}).status_code == 409
    assert booking_rows(db_path) == []

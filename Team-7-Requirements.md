# Automated Call Attending System Using Conversational AI

**Team 7 · Conversational AI micro project**  
Division of Artificial Intelligence and Machine Learning, Karunya Institute of Technology and Sciences

## Problem and first milestone

Phone enquiries handled by fixed IVR menus or limited staff availability can require callers to repeat information, wait for routine answers, or navigate multiple options. Team 7’s proposed institutional receptionist will accept spoken enquiries, carry context across turns, answer from approved information, complete authorised actions, and escalate unresolved requests.

The first milestone uses a browser as the caller interface. It validates a complete FAQ and appointment conversation with sample information and a local database. The classroom prototype uses English (India), one AIML help desk, and fictional appointment availability. Students, parents, and visitors are the intended callers for the institutional version. Lab members and reviewers are the users of this demo.

## Functional requirements

| ID | Requirement | First milestone acceptance check |
| --- | --- | --- |
| FR-01 | Start a conversation and identify the receptionist as AI. Keep each caller’s context isolated. | A new conversation displays an AI disclosure. A second session cannot confirm a slot offered to the first. |
| FR-02 | Accept browser speech input, show editable recognised text, and accept typed input. | A recognised utterance appears in the input field. The caller can correct it before sending. Text remains usable after a microphone error or denial. |
| FR-03 | Distinguish supported FAQs, demo visits, confirmations, cancellations of pending requests, and staff requests. Retrieve FAQ responses from the curated sample file and show their source IDs. | Help desk hours return FAQ-02. An unsupported fee query yields fallback guidance. A human request yields staff contact guidance. |
| FR-04 | Capture the appointment date and time across multiple turns. Resolve relative dates in India time and ask for missing or ambiguous details. | “Book a visit tomorrow” followed by “10 AM” produces an offer for the same date. “Make it 3” prompts for an unambiguous time. |
| FR-05 | Check appointment rules and availability before offering a slot. Demo visits use weekdays, a 30-day booking horizon, and fixed slots at 10 AM, 11 AM, 2 PM, and 3 PM India time. | Past, weekend, occupied, out-of-range and unsupported slots are refused. A correction replaces the pending proposal and can require renewed confirmation. |
| FR-06 | Require explicit confirmation of an offered slot, commit the booking, and then return a reference. Allow the caller to abandon the pending request. | No row exists before confirmation or after declining an offer. A success message matches a persisted booking reference and slot. |
| FR-07 | Display the answer and offer optional spoken output. Let the caller stop playback manually. | The answer is always readable. With voice output enabled, the browser reads the response and displays Stop speaking while audio is active. |
| FR-08 | Give a useful response when the caller asks for staff or the knowledge base cannot support an answer. | The assistant provides a clear referral to official contact channels. The next phase will use approved contact details and a real handoff path. |

## Non-functional requirements

| ID | Requirement | Acceptance or evaluation method |
| --- | --- | --- |
| NFR-01 | Preserve integrity under concurrent confirmations and client retries. | Two sessions offered the same slot yield one booking row. Retrying the same turn in an active session returns the original response and reference. |
| NFR-02 | Keep demo data minimal. Use sample inputs, avoid collecting names and phone numbers, and keep session text transient. | The database contains only the reference, date, and time. Session context expires after 30 minutes idle. The app does not save audio recordings. The browser’s speech service can have separate audio handling. |
| NFR-03 | Keep the demo usable by keyboard and on small screens, with feedback that can be read as text. | Tab through the controls. At a 375 px viewport, check that the interface fits and that permission and network messages remain visible. |
| NFR-04 | Measure responsiveness separately from answer quality. | Report median and P95 submitted-turn latency. For voice, measure from the end of speech to visible response and to playback onset separately. Record the browser, network, trial count, and failed recognitions. |
| NFR-05 | Preserve source traceability and minimise unverified information. | Every supported FAQ reply displays a source ID. Replay supported and unsupported prompts against the fixture and review whether the answer actually addresses the question. |
| NFR-06 | Recover predictably from service failures. | Check typed input after a speech failure. Simulate a lost response and retry the same turn. A database failure produces an error instead of a confirmation. A server restart requires a new conversation. |
| NFR-07 | Run locally with replaceable interfaces for voice, dialogue, source retrieval, and booking. | Start one FastAPI process on loopback. Edit the sample FAQ file and restart to use the new entry. Browser speech requires a supported browser and may require an internet connection. |

## Architecture and increment boundaries

The browser captures speech and presents the transcript for review. A FastAPI turn endpoint passes the submitted text to rule-based intent and slot handling. In-memory dialogue state retains the date, time, and pending confirmation. The reply comes from the sample FAQ file, from the validation and booking flow, or from fallback guidance. SQLite enforces a unique date and time and returns a reference after the booking commits. The browser renders the reply and can read it aloud.

The next increment includes approved university sources, enquiry registration, confirmed appointment changes, and an auditable escalation queue. A subsequent voice increment covers streaming, automatic interruption recovery, and evaluation of Malayalam and code-switched speech. Telephony integration follows browser validation and includes provider selection, call routing, and staff transfer. Before real caller data is used, define institutional access, retention and recording policies and a caller notice and consent workflow. Persistent call records and summaries belong to that phase. The handoff’s system architecture and literature review remain the basis for those increments.

## Evaluation protocol

Run the same scenarios against the browser prototype and the scripted or menu-based baseline. Include routine FAQs, an unavailable slot, a date correction, confirmation and cancellation, an unsupported request, and a staff request. Save expected replies, expected backend state, observed replies, timing, and the result of each run. Count task success only when the expected backend state or grounded FAQ answer is present. Record invalid booking rate and evidence-supported answer rate from those observations.

For voice trials, compare the editable ASR transcript with a reference to compute WER. Score intent with macro-F1 and extracted date and time with slot F1 on labelled utterances. Collect brief satisfaction ratings with the same task scripts. Measure interruption recovery and live escalation only when those features are integrated. The functional tests establish regression coverage. Report benchmark results only after the corresponding trials have run.

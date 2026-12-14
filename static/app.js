"use strict";

const byId = (id) => document.getElementById(id);
const chat = byId("chat");
const suggestions = byId("suggestions");
const form = byId("message-form");
const input = byId("message");
const send = byId("send");
const reset = byId("reset");
const messageStatus = byId("message-status");
const mic = byId("mic");
const voiceStatus = byId("voice-status");
const audio = byId("audio");
const stopSpeechButton = byId("stop-speech");
let sessionId = null;
let pendingTurn = null;
let busy = false;

const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder && window.AudioContext);
const MAX_RECORDING_MS = 14000;
let recording = null;
let activeSpeech = null;
let localVoice = false;

function releaseRecording(capture) {
  clearTimeout(capture.timer);
  for (const track of capture.stream.getTracks()) track.stop();
}

function stopListening() {
  const capture = recording;
  recording = null;
  mic.setAttribute("aria-pressed", "false");
  if (!capture) return;
  if (capture.recorder.state !== "inactive") capture.recorder.stop();
  releaseRecording(capture);
  capture.request.abort();
  voiceStatus.textContent = "Tap to speak";
}

function stopSpeaking() {
  const speech = activeSpeech;
  activeSpeech = null;
  stopSpeechButton.hidden = true;
  if (!speech) return;
  speech.request.abort();
  speech.player?.pause();
  if (speech.url) URL.revokeObjectURL(speech.url);
}

async function speak(message) {
  if (!audio.checked || !localVoice) return;
  stopSpeaking();
  const speech = { request: new AbortController() };
  activeSpeech = speech;
  stopSpeechButton.hidden = false;
  try {
    const response = await fetch("/api/voice/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: message }),
      signal: speech.request.signal,
    });
    if (!response.ok) throw new Error("Speech synthesis failed");
    const wav = await response.blob();
    if (activeSpeech !== speech) return;
    speech.url = URL.createObjectURL(wav);
    speech.player = new Audio(speech.url);
    speech.player.onended = () => {
      if (activeSpeech === speech) stopSpeaking();
    };
    speech.player.onerror = () => {
      if (activeSpeech !== speech) return;
      stopSpeaking();
      voiceStatus.textContent = "Could not play the reply. You can read it in the conversation.";
    };
    await speech.player.play();
  } catch {
    if (activeSpeech !== speech) return;
    stopSpeaking();
    voiceStatus.textContent = "Could not play the reply. You can read it in the conversation.";
  }
}

async function encodeWav(chunks) {
  const context = new AudioContext();
  let decoded;
  try {
    const bytes = await new Blob(chunks, { type: chunks[0]?.type }).arrayBuffer();
    decoded = await context.decodeAudioData(bytes);
  } finally {
    await context.close();
  }
  const sampleRate = 16000;
  const frames = Math.min(Math.ceil(decoded.duration * sampleRate), sampleRate * 15);
  const render = new OfflineAudioContext(1, frames, sampleRate);
  const source = render.createBufferSource();
  source.buffer = decoded;
  source.connect(render.destination);
  source.start();
  const samples = (await render.startRendering()).getChannelData(0);
  const wav = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const label = (offset, text) => {
    for (let i = 0; i < text.length; i++) wav.setUint8(offset + i, text.charCodeAt(i));
  };
  label(0, "RIFF");
  wav.setUint32(4, 36 + samples.length * 2, true);
  label(8, "WAVEfmt ");
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, sampleRate, true);
  wav.setUint32(28, sampleRate * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  label(36, "data");
  wav.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => {
    wav.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, sample * 32768)), true);
  });
  return wav.buffer;
}

async function transcribe(capture, chunks) {
  releaseRecording(capture);
  if (recording !== capture) return;
  mic.setAttribute("aria-pressed", "false");
  voiceStatus.textContent = "Transcribing locally?";
  updateControls();
  try {
    const wav = await encodeWav(chunks);
    if (recording !== capture) return;
    const response = await fetch("/api/voice/transcribe", {
      method: "POST",
      headers: { "Content-Type": "audio/wav" },
      body: wav,
      signal: capture.request.signal,
    });
    if (!response.ok) throw new Error("Transcription failed");
    const { text } = await response.json();
    if (recording !== capture) return;
    if (text) {
      input.value = text.trim().slice(0, input.maxLength);
      input.focus();
    }
    voiceStatus.textContent = text ? "Review your message, then send" : "No speech detected. Try again or type.";
  } catch {
    if (recording === capture) voiceStatus.textContent = "Could not transcribe the recording. Try again or type.";
  } finally {
    if (recording === capture) {
      recording = null;
      updateControls();
    }
  }
}

function updateControls() {
  const unavailable = busy || !sessionId;
  input.disabled = unavailable || Boolean(pendingTurn);
  send.disabled = unavailable;
  send.firstChild.nodeValue = pendingTurn ? "Retry " : "Send ";
  reset.disabled = busy;
  mic.disabled = unavailable || Boolean(pendingTurn) || !localVoice || !canRecord
    || Boolean(recording && recording.recorder.state === "inactive");
  audio.disabled = !localVoice;
  for (const button of suggestions.querySelectorAll("button")) {
    button.disabled = unavailable || Boolean(pendingTurn);
  }
}

function showStatus(message = "") {
  messageStatus.textContent = message;
  messageStatus.hidden = !message;
}

function addMessage(speaker, message, source) {
  const item = document.createElement("div");
  item.className = speaker === "You" ? "message user" : "message";
  const label = document.createElement("span");
  label.className = "speaker";
  label.textContent = speaker;
  const content = document.createElement("p");
  content.textContent = message;
  item.append(label, content);
  if (source) {
    const caption = document.createElement("small");
    caption.className = "source";
    caption.textContent = `Sample source · ${source.id} · ${source.title}`;
    item.append(caption);
  }
  chat.append(item);
  chat.scrollTop = chat.scrollHeight;
}

const starterSuggestions = Array.from(suggestions.querySelectorAll("button"), (button) => ({
  label: button.textContent,
  message: button.dataset.message,
}));

function setSuggestions(options) {
  suggestions.replaceChildren(...options.map(({ label, message }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.message = message;
    return button;
  }));
  suggestions.hidden = options.length === 0;
}

async function post(url, data) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(typeof result.detail === "string" ? result.detail : "The request could not be processed.");
    error.status = response.status;
    throw error;
  }
  return result;
}

async function startConversation() {
  if (busy) return;
  stopListening();
  stopSpeaking();
  busy = true;
  sessionId = null;
  pendingTurn = null;
  chat.replaceChildren();
  input.value = "";
  setSuggestions(starterSuggestions);
  showStatus();
  updateControls();
  try {
    const result = await post("/api/sessions");
    sessionId = result.session_id;
    localVoice = result.local_voice;
    voiceStatus.textContent = localVoice && canRecord ? "Tap to speak" : "Voice input unavailable. You can type.";
    addMessage("AI receptionist", result.reply);
  } catch (error) {
    showStatus(error.status ? error.message : "The demo server is unavailable. Select New conversation to try again.");
  } finally {
    busy = false;
    updateControls();
  }
}

async function sendMessage(text) {
  if (busy || !sessionId || (!pendingTurn && !text)) return;
  stopListening();
  stopSpeaking();
  if (!pendingTurn) {
    pendingTurn = { session_id: sessionId, turn_id: crypto.randomUUID(), text };
    addMessage("You", text);
    input.value = "";
  }
  busy = true;
  showStatus("Sending…");
  updateControls();
  try {
    const result = await post("/api/turn", pendingTurn);
    pendingTurn = null;
    addMessage("AI receptionist", result.reply, result.source);
    if (result.intent === "confirmation_requested") {
      setSuggestions([{ label: "Confirm booking", message: "Confirm" }, { label: "Cancel request", message: "Cancel" }]);
    } else if (result.intent !== "faq") {
      setSuggestions([]);
    }
    showStatus();
    speak(result.reply);
  } catch (error) {
    if (error.status && error.status < 500) {
      pendingTurn = null;
      if ([404, 409].includes(error.status)) sessionId = null;
    }
    showStatus(error.status ? error.message : "The connection was interrupted. Select Retry to resend the same message.");
  } finally {
    busy = false;
    updateControls();
    if (!input.disabled) input.focus();
  }
}

mic.addEventListener("click", async () => {
  if (recording) {
    if (recording.recorder.state === "recording") recording.recorder.stop();
    return;
  }
  stopSpeaking();
  const originalSession = sessionId;
  mic.disabled = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (sessionId !== originalSession || busy || pendingTurn) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    const recorder = new MediaRecorder(stream);
    const capture = { recorder, stream, request: new AbortController() };
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onstop = () => transcribe(capture, chunks);
    recorder.onerror = () => {
      if (recording !== capture) return;
      stopListening();
      voiceStatus.textContent = "Microphone recording failed. You can type.";
      updateControls();
    };
    recorder.start();
    recording = capture;
    capture.timer = setTimeout(() => {
      if (recorder.state === "recording") recorder.stop();
    }, MAX_RECORDING_MS);
    mic.setAttribute("aria-pressed", "true");
    voiceStatus.textContent = "Listening? Tap again to transcribe";
  } catch {
    for (const track of stream?.getTracks() || []) track.stop();
    if (sessionId === originalSession) voiceStatus.textContent = "Microphone access unavailable. You can type.";
  } finally {
    updateControls();
  }
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  sendMessage(input.value.trim());
});
suggestions.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-message]");
  if (button && !button.disabled) sendMessage(button.dataset.message);
});
reset.addEventListener("click", startConversation);
stopSpeechButton.addEventListener("click", stopSpeaking);
audio.addEventListener("change", () => {
  if (!audio.checked) stopSpeaking();
});

startConversation();

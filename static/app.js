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
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const synthesis = window.speechSynthesis;

let sessionId = null;
let activeRecognition = null;
let activeSpeech = null;
let pendingTurn = null;
let busy = false;

function updateControls() {
  const unavailable = busy || !sessionId;
  input.disabled = unavailable || Boolean(pendingTurn);
  send.disabled = unavailable;
  send.firstChild.nodeValue = pendingTurn ? "Retry " : "Send ";
  reset.disabled = busy;
  mic.disabled = unavailable || Boolean(pendingTurn) || !Recognition;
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

function stopListening() {
  const recognition = activeRecognition;
  activeRecognition = null;
  mic.setAttribute("aria-pressed", "false");
  if (recognition) {
    recognition.abort();
    voiceStatus.textContent = "Tap to speak";
  }
}

function stopSpeaking() {
  activeSpeech = null;
  synthesis?.cancel();
  stopSpeechButton.hidden = true;
}

function speak(message) {
  if (!audio.checked || !synthesis) return;
  stopSpeaking();
  const utterance = new SpeechSynthesisUtterance(message);
  utterance.lang = "en-IN";
  const voice = synthesis.getVoices().find((candidate) => candidate.lang.toLowerCase() === "en-in");
  if (voice) utterance.voice = voice;
  utterance.onend = utterance.onerror = () => {
    if (activeSpeech === utterance) {
      activeSpeech = null;
      stopSpeechButton.hidden = true;
    }
  };
  activeSpeech = utterance;
  stopSpeechButton.hidden = false;
  synthesis.speak(utterance);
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

mic.addEventListener("click", () => {
  if (activeRecognition) {
    activeRecognition.stop();
    return;
  }
  stopSpeaking();
  const recognition = new Recognition();
  activeRecognition = recognition;
  recognition.lang = "en-IN";
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  mic.setAttribute("aria-pressed", "true");
  voiceStatus.textContent = "Listening…";
  recognition.onresult = (event) => {
    if (activeRecognition !== recognition) return;
    input.value = event.results[0][0].transcript.trim().slice(0, input.maxLength);
    input.focus();
    voiceStatus.textContent = "Review your message, then send";
  };
  recognition.onerror = (event) => {
    if (activeRecognition !== recognition) return;
    voiceStatus.textContent = event.error === "not-allowed" || event.error === "service-not-allowed"
      ? "Microphone access unavailable. You can type."
      : "Speech recognition unavailable. Try again or type.";
  };
  recognition.onend = () => {
    if (activeRecognition !== recognition) return;
    activeRecognition = null;
    mic.setAttribute("aria-pressed", "false");
    if (voiceStatus.textContent === "Listening…") voiceStatus.textContent = "Tap to speak";
  };
  try {
    recognition.start();
  } catch {
    activeRecognition = null;
    mic.setAttribute("aria-pressed", "false");
    voiceStatus.textContent = "Microphone unavailable. You can type.";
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

if (!Recognition) voiceStatus.textContent = "Voice input unavailable. You can type.";
if (!synthesis) audio.disabled = true;
startConversation();

"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { setImmediate: settle } = require("node:timers/promises");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const script = readFileSync(join(__dirname, "../static/app.js"), "utf8");

class Element {
  constructor() {
    this.value = "";
    this.textContent = "";
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.listeners = {};
    this.firstChild = { nodeValue: "" };
  }

  addEventListener(type, handler) { this.listeners[type] = handler; }
  trigger(type) { this.listeners[type]({ preventDefault() {} }); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  querySelectorAll() { return this.children; }
  setAttribute(key, value) { this.attributes[key] = value; }
  focus() {}
}

async function setup(respond) {
  const ids = ["chat", "suggestions", "message-form", "message", "send", "reset", "message-status", "mic", "voice-status", "audio", "stop-speech"];
  const elements = Object.fromEntries(ids.map((id) => [id, new Element()]));
  elements.message.maxLength = 500;
  const requests = [];
  const speakCalls = [];
  const session = { session_id: randomUUID(), reply: "Welcome to the demo" };
  let recognition;
  class SpeechRecognition {
    start() { recognition = this; }
    stop() { this.onend(); }
    abort() { this.onend(); }
  }
  class SpeechSynthesisUtterance {
    constructor(text) { this.text = text; }
  }
  runInNewContext(script, {
    document: {
      getElementById: (id) => elements[id],
      createElement: () => new Element(),
    },
    window: {
      SpeechRecognition,
      speechSynthesis: { cancel() {}, getVoices: () => [], speak: (utterance) => speakCalls.push(utterance.text) },
    },
    SpeechSynthesisUtterance,
    AbortSignal,
    crypto: { randomUUID },
    fetch: async (url, options) => {
      const request = options.body ? JSON.parse(options.body) : null;
      if (url === "/api/sessions") return { ok: true, json: async () => session };
      requests.push(request);
      const result = respond(requests.length);
      return { ok: true, json: async () => result };
    },
  });
  await settle();
  return { elements, requests, speakCalls, recognition: () => recognition };
}

test("speech fills the composer for review and a submitted turn can be spoken", async () => {
  const { elements, requests, speakCalls, recognition } = await setup(() => ({ reply: "Demo hours", intent: "faq" }));
  assert.equal(elements.mic.disabled, false);
  elements.mic.trigger("click");
  assert.equal(recognition().lang, "en-IN");
  recognition().onresult({ results: [[{ transcript: "hours please" }]] });
  recognition().onend();
  assert.equal(elements.message.value, "hours please");
  assert.equal(requests.length, 0);
  elements.audio.checked = true;
  elements.message.value = "What are the demo hours?";
  elements["message-form"].trigger("submit");
  await settle();
  assert.equal(requests[0].text, "What are the demo hours?");
  assert.deepEqual(speakCalls, ["Demo hours"]);
  assert.equal(elements["stop-speech"].hidden, false);
  elements["stop-speech"].trigger("click");
  assert.equal(elements["stop-speech"].hidden, true);
});

test("microphone denial leaves typing enabled and retry preserves the turn ID", async () => {
  const { elements, requests, recognition } = await setup((attempt) => {
    if (attempt === 1) throw new Error("Simulated lost response");
    return { reply: "Offer awaiting confirmation", intent: "confirmation_requested" };
  });
  elements.mic.trigger("click");
  recognition().onerror({ error: "not-allowed" });
  recognition().onend();
  assert.match(elements["voice-status"].textContent, /You can type/);
  assert.equal(elements.message.disabled, false);
  elements.message.value = "Book a visit tomorrow at 10 AM";
  elements["message-form"].trigger("submit");
  await settle();
  assert.match(elements["message-status"].textContent, /Retry/);
  elements["message-form"].trigger("submit");
  await settle();
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(elements.suggestions.children.map((button) => button.textContent), ["Confirm booking", "Cancel request"]);
});

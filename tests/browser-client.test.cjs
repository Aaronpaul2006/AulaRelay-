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

async function setup(respond, { denyMic = false } = {}) {
  const ids = ["chat", "suggestions", "message-form", "message", "send", "reset", "message-status", "mic", "voice-status", "audio", "stop-speech"];
  const elements = Object.fromEntries(ids.map((id) => [id, new Element()]));
  elements.message.maxLength = 500;
  const requests = [];
  const speakCalls = [];
  const session = { session_id: randomUUID(), reply: "Welcome to the demo", local_voice: true };
  const track = { stopped: false, stop() { this.stopped = true; } };
  class MediaRecorder {
    state = "inactive";
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable({ data: new Blob(["samples"], { type: "audio/webm" }) });
      this.onstop();
    }
  }
  class AudioContext {
    async decodeAudioData() { return { duration: 0.1 }; }
    async close() {}
  }
  class OfflineAudioContext {
    createBufferSource() { return { connect() {}, start() {} }; }
    async startRendering() { return { getChannelData: () => new Float32Array(1600) }; }
  }
  class Audio {
    async play() { speakCalls.push(this); }
    pause() { this.paused = true; }
  }
  runInNewContext(script, {
    document: {
      getElementById: (id) => elements[id],
      createElement: () => new Element(),
    },
    window: { MediaRecorder, AudioContext },
    navigator: {
      mediaDevices: {
        async getUserMedia() {
          if (denyMic) throw new Error("NotAllowedError");
          return { getTracks: () => [track] };
        },
      },
    },
    MediaRecorder, AudioContext, OfflineAudioContext, Audio,
    AbortController, Blob, URL, setTimeout, clearTimeout,
    AbortSignal,
    crypto: { randomUUID },
    fetch: async (url, options) => {
      if (url === "/api/sessions") return { ok: true, json: async () => session };
      if (url === "/api/voice/transcribe") {
        assert.equal(options.headers["Content-Type"], "audio/wav");
        assert.equal(new DataView(options.body).getUint32(24, true), 16000);
        return { ok: true, json: async () => ({ text: "hours please" }) };
      }
      const request = JSON.parse(options.body);
      if (url === "/api/voice/speak") {
        assert.equal(request.text, "Demo hours");
        return { ok: true, blob: async () => new Blob(["wav"]) };
      }
      requests.push(request);
      const result = respond(requests.length);
      return { ok: true, json: async () => result };
    },
  });
  await settle();
  return { elements, requests, speakCalls, track };
}

test("speech fills the composer for review and a submitted turn can be spoken", async () => {
  const { elements, requests, speakCalls, track } = await setup(() => ({ reply: "Demo hours", intent: "faq" }));
  assert.equal(elements.mic.disabled, false);
  elements.mic.trigger("click");
  await settle();
  assert.equal(elements.mic.attributes["aria-pressed"], "true");
  elements.mic.trigger("click");
  await settle();
  assert.equal(track.stopped, true);
  assert.equal(elements.message.value, "hours please");
  assert.equal(requests.length, 0);
  elements.audio.checked = true;
  elements.message.value = "What are the demo hours?";
  elements["message-form"].trigger("submit");
  await settle();
  assert.equal(requests[0].text, "What are the demo hours?");
  assert.equal(speakCalls.length, 1);
  assert.equal(elements["stop-speech"].hidden, false);
  elements["stop-speech"].trigger("click");
  assert.equal(elements["stop-speech"].hidden, true);
  assert.equal(speakCalls[0].paused, true);
});

test("microphone denial leaves typing enabled and retry preserves the turn ID", async () => {
  const { elements, requests } = await setup((attempt) => {
    if (attempt === 1) throw new Error("Simulated lost response");
    return { reply: "Offer awaiting confirmation", intent: "confirmation_requested" };
  }, { denyMic: true });
  elements.mic.trigger("click");
  await settle();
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

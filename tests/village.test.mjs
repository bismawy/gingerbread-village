import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.resolve(__dirname, "..", "index.html");
const html = fs.readFileSync(htmlPath, "utf8");

const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(styleMatch, "index.html must contain <style>");
assert.ok(scriptMatch, "index.html must contain <script>");
const cssText = styleMatch[1];
const jsText = scriptMatch[1];

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) { names.forEach((n) => set.add(n)); },
    remove(...names) { names.forEach((n) => set.delete(n)); },
    contains(name) { return set.has(name); },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) { set.delete(name); return false; }
        set.add(name); return true;
      }
      if (force) { set.add(name); return true; }
      set.delete(name); return false;
    },
    toArray() { return [...set]; },
  };
}

function createElement(tag, { id = "", classes = [], attrs = {}, dataset = {} } = {}) {
  const listeners = new Map();
  const attrMap = new Map(Object.entries(attrs));
  if (id) attrMap.set("id", id);
  const styleProps = {};
  const el = {
    tagName: tag.toUpperCase(),
    id,
    dataset: { ...dataset },
    classList: createClassList(classes),
    textContent: "",
    children: [],
    width: 0,
    height: 0,
    style: Object.assign(styleProps, {
      setProperty(k, v) { styleProps[k] = v; },
    }),
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    appendChild(child) { this.children.push(child); return child; },
    getBoundingClientRect() { return { left: 100, top: 200, width: 120, height: 140 }; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, event = {}) {
      const ev = {
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      for (const fn of listeners.get(type) || []) fn(ev);
    },
  };
  return el;
}

function createCanvasCtx(log) {
  return {
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    shadowColor: "",
    shadowBlur: 0,
    lineWidth: 1,
    lineCap: "butt",
    setTransform() {},
    clearRect() { log.clearRects += 1; },
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc(x, y) { log.arcs.push({ x, y }); },
    fill() { log.fills += 1; },
    fillRect() { log.fills += 1; },
    stroke() { log.strokes += 1; },
    createLinearGradient() { return { addColorStop() {} }; },
  };
}

function bootApp({ innerWidth = 1440, innerHeight = 900, reducedMotion = false } = {}) {
  const byId = new Map();
  const houses = [];
  const register = (el) => {
    if (el.id) byId.set(el.id, el);
    return el;
  };

  const svgTagMatch = html.match(/<svg\s+id="village-svg"[^>]*>/);
  const initialPar = svgTagMatch?.[0].match(/preserveAspectRatio="([^"]+)"/)?.[1] || "";

  const villageSvg = register(createElement("svg", {
    id: "village-svg",
    attrs: { preserveAspectRatio: initialPar },
  }));
  register(createElement("g", { id: "stars-layer" }));
  register(createElement("main", { id: "scene" }));
  register(createElement("span", { id: "lit-count-text" }));
  register(createElement("span", { id: "light-all-label" }));
  register(createElement("button", { id: "btn-light-all" }));
  register(createElement("button", { id: "btn-snow" }));
  register(createElement("span", { id: "snow-label" }));
  register(createElement("button", { id: "btn-music" }));
  register(createElement("button", { id: "btn-sound", classes: ["active"] }));
  register(createElement("span", { id: "sound-label" }));
  register(createElement("path", { id: "sound-waves" }));
  const soundMuteX = register(createElement("path", { id: "sound-mute-x" }));
  soundMuteX.style.display = "none";
  register(createElement("div", { id: "toast" }));
  register(createElement("div", { id: "toast-title" }));
  register(createElement("div", { id: "toast-body" }));
  register(createElement("div", { id: "hint-bar" }));
  register(createElement("g", { id: "sleigh-group" }));
  register(createElement("g", { id: "snowman" }));
  register(createElement("g", { id: "plaza-tree", classes: ["lit"] }));
  register(createElement("g", { id: "moon-group" }));

  for (const id of ["bakery", "clocktower", "teashop", "candycane", "workshop"]) {
    const h = register(createElement("g", {
      id: `house-${id}`,
      classes: ["house", "interactive"],
      dataset: { house: id },
    }));
    houses.push(h);
  }

  const canvasLogs = {
    "snow-back": { clearRects: 0, arcs: [], fills: 0, strokes: 0 },
    "snow-front": { clearRects: 0, arcs: [], fills: 0, strokes: 0 },
    "fx-canvas": { clearRects: 0, arcs: [], fills: 0, strokes: 0 },
  };
  for (const id of Object.keys(canvasLogs)) {
    const c = register(createElement("canvas", { id }));
    const ctx = createCanvasCtx(canvasLogs[id]);
    c.getContext = () => ctx;
  }

  let now = 0;
  let nextTimerId = 1;
  const timers = new Map();
  let nextRafId = 1;
  const rafQueue = new Map();

  const scheduledNotes = [];
  class FakeAudioContext {
    constructor() {
      this.state = "running";
      this.currentTime = 0;
      this.destination = {};
    }
    resume() { return Promise.resolve(); }
    createOscillator() {
      let recordedFreq = null;
      let oscType = "sine";
      return {
        get type() { return oscType; },
        set type(v) { oscType = v; },
        frequency: {
          setValueAtTime(freq, time) { recordedFreq = { freq, time }; },
        },
        connect() {},
        start() {
          if (recordedFreq && oscType !== "triangle") {
            scheduledNotes.push(recordedFreq);
          }
        },
        stop() {},
      };
    }
    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
      };
    }
  }

  const mqlListeners = [];
  const mql = {
    matches: reducedMotion,
    addEventListener(type, fn) { if (type === "change") mqlListeners.push(fn); },
    setMatches(val) {
      this.matches = val;
      for (const fn of mqlListeners) fn({ matches: val });
    },
  };

  const windowListeners = new Map();
  const windowObj = {
    innerWidth,
    innerHeight,
    devicePixelRatio: 1,
    AudioContext: FakeAudioContext,
    matchMedia() { return mql; },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    dispatchEvent(type, ev = {}) {
      for (const fn of windowListeners.get(type) || []) fn(ev);
    },
  };

  const documentObj = {
    hidden: false,
    getElementById(id) { return byId.get(id) || null; },
    querySelectorAll(sel) { return sel === ".house" ? houses : []; },
    createElementNS(_ns, tag) { return createElement(tag); },
    addEventListener() {},
  };

  const sandbox = {
    window: windowObj,
    document: documentObj,
    Math,
    Set,
    Array,
    Object,
    String,
    Number,
    setTimeout(fn, delay = 0) {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: now + delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) {
      const id = nextRafId++;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { rafQueue.delete(id); },
  };

  vm.runInNewContext(jsText, sandbox);

  return {
    byId,
    houses,
    villageSvg,
    windowObj,
    mql,
    canvasLogs,
    scheduledNotes,
    rafQueue,
    advanceTimers(ms) {
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const [id, entry] of timers.entries()) {
          if (entry.runAt <= target && (!earliest || entry.runAt < earliest.entry.runAt)) {
            earliest = { id, entry };
          }
        }
        if (!earliest) break;
        now = earliest.entry.runAt;
        timers.delete(earliest.id);
        earliest.entry.fn();
      }
      now = target;
    },
    stepRaf(timestamp) {
      const callbacks = [...rafQueue.values()];
      rafQueue.clear();
      for (const fn of callbacks) fn(timestamp);
    },
  };
}

test("#1 responsive preserveAspectRatio keeps all 8 targets visible on 320x640, 768x1024, 1440x900 and uses slice on >16:9", () => {
  const mobile = bootApp({ innerWidth: 320, innerHeight: 640 });
  assert.equal(mobile.villageSvg.getAttribute("preserveAspectRatio"), "xMidYMax meet");

  mobile.windowObj.innerWidth = 768;
  mobile.windowObj.innerHeight = 1024;
  mobile.windowObj.dispatchEvent("resize");
  assert.equal(mobile.villageSvg.getAttribute("preserveAspectRatio"), "xMidYMax meet");

  mobile.windowObj.innerWidth = 1440;
  mobile.windowObj.innerHeight = 900;
  mobile.windowObj.dispatchEvent("resize");
  assert.equal(mobile.villageSvg.getAttribute("preserveAspectRatio"), "xMidYMax meet");

  mobile.windowObj.innerWidth = 1920;
  mobile.windowObj.innerHeight = 900;
  mobile.windowObj.dispatchEvent("resize");
  assert.equal(mobile.villageSvg.getAttribute("preserveAspectRatio"), "xMidYMax slice");

  assert.match(cssText, /min-height:\s*44px/, "mobile touch buttons must enforce 44px min-height");
});

test("#2 interactive SVG does not use role=\"img\" and includes accessible <title>", () => {
  const svgTag = html.match(/<svg\s+id="village-svg"[^>]*>/)?.[0] || "";
  assert.doesNotMatch(svgTag, /\brole="img"/, "interactive SVG must not use role=\"img\"");
  assert.match(svgTag, /\brole="(region|group)"/, "interactive SVG should use role=\"region\" or role=\"group\"");
  assert.match(html, /<svg\s+id="village-svg"[^>]*>\s*<title\b[^>]*>[\s\S]*?<\/title>/);
});

test("#3 rapid Light All then Dim All cancels pending celebration timer", () => {
  const app = bootApp();
  const btnLightAll = app.byId.get("btn-light-all");
  btnLightAll.dispatchEvent("click");
  app.advanceTimers(350); // All 5 houses lit; celebration timer queued at +340ms
  assert.equal(app.byId.get("lit-count-text").textContent, "5 / 5 lit");

  btnLightAll.dispatchEvent("click"); // Dim All before celebration fires
  app.advanceTimers(1000);

  assert.equal(app.byId.get("lit-count-text").textContent, "0 / 5 lit");
  assert.equal(app.byId.get("toast-title").textContent, "Silent Night");
  assert.equal(app.byId.get("sleigh-group").classList.contains("flying"), false);
});

test("#4 Dim All plays descending arpeggio notes", () => {
  const app = bootApp();
  const btnLightAll = app.byId.get("btn-light-all");
  btnLightAll.dispatchEvent("click");
  app.advanceTimers(400);
  app.scheduledNotes.length = 0;

  btnLightAll.dispatchEvent("click");
  const freqs = app.scheduledNotes.slice(0, 3).map((n) => n.freq);
  assert.equal(freqs.length, 3);
  assert.ok(freqs[0] > freqs[1] && freqs[1] > freqs[2], `Expected descending notes, got ${JSON.stringify(freqs)}`);
});

test("#5 prefers-reduced-motion stops continuous rAF, disables interaction CSS animations, and tracks dynamic changes", () => {
  const rmBlock = cssText.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\s*\}/)?.[1] || "";
  assert.match(rmBlock, /\.house\.bounce/);
  assert.match(rmBlock, /\.clock-hand-min/);
  assert.match(rmBlock, /#snowman\.wobble/);
  assert.match(rmBlock, /#sleigh-group\.flying/);

  const app = bootApp({ reducedMotion: true });
  assert.equal(app.rafQueue.size, 0, "continuous rAF must not run under prefers-reduced-motion: reduce");

  app.byId.get("moon-group").dispatchEvent("click");
  assert.equal(app.byId.get("sleigh-group").classList.contains("flying"), false);

  app.mql.setMatches(false);
  assert.ok(app.rafQueue.size > 0, "disabling reduced motion dynamically must resume rAF");
});

test("#6 canvas snowfall physics is frame-rate independent using delta-time", () => {
  const runDistance = (frameCount, stepMs) => {
    const origRandom = Math.random;
    let seed = 0.42;
    Math.random = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };
    try {
      const app = bootApp();
      app.canvasLogs["snow-back"].arcs.length = 0;
      let t = 1000;
      app.stepRaf(t);
      const startY = app.canvasLogs["snow-back"].arcs[0].y;
      for (let i = 1; i <= frameCount; i++) {
        t += stepMs;
        app.canvasLogs["snow-back"].arcs.length = 0;
        app.stepRaf(t);
      }
      const endY = app.canvasLogs["snow-back"].arcs[0].y;
      return endY - startY;
    } finally {
      Math.random = origRandom;
    }
  };

  const dist60hz = runDistance(4, 16.6667);
  const dist30hz = runDistance(2, 33.3333);
  assert.ok(Math.abs(dist60hz - dist30hz) < 0.25, `60Hz delta (${dist60hz}) should match 30Hz delta (${dist30hz})`);
});

test("#7 keyboard e.repeat is ignored and particles are capped", () => {
  const app = bootApp();
  const bakery = app.houses[0];
  bakery.dispatchEvent("keydown", { key: "Enter", repeat: true });
  assert.equal(app.byId.get("lit-count-text").textContent, "0 / 5 lit");
  assert.equal(app.scheduledNotes.length, 0);

  for (let i = 0; i < 20; i++) {
    bakery.dispatchEvent("click");
  }
  app.canvasLogs["fx-canvas"].fills = 0;
  app.stepRaf(1000);
  assert.ok(app.canvasLogs["fx-canvas"].fills <= 240, `Expected <= 240 particles drawn, got ${app.canvasLogs["fx-canvas"].fills}`);
});

test("#8 clock minute hand uses CSS rotation without conflicting SVG transform attribute", () => {
  const minLine = html.match(/<line[^>]*class="clock-hand-min"[^>]*>/)?.[0] || "";
  assert.ok(minLine, "clock-hand-min line must exist");
  assert.doesNotMatch(minLine, /\btransform=/, "clock-hand-min must not have conflicting SVG transform attribute");
  assert.match(cssText, /@keyframes\s+clockSpin\s*\{[\s\S]*?rotate\(20deg\)[\s\S]*?rotate\(380deg\)/);
});

test("#9 resizing viewport wider rescales existing snowflakes across the new width", () => {
  const app = bootApp({ innerWidth: 320, innerHeight: 640 });
  app.windowObj.innerWidth = 1280;
  app.windowObj.dispatchEvent("resize");
  app.canvasLogs["snow-back"].arcs.length = 0;
  app.stepRaf(1000);
  const rightSideFlakes = app.canvasLogs["snow-back"].arcs.filter((p) => p.x > 640);
  assert.ok(rightSideFlakes.length > 20, `Expected flakes distributed into right half (>640px), got ${rightSideFlakes.length}`);
});

test("#10 muting sound updates mute SVG icon visibility", () => {
  const app = bootApp();
  const btnSound = app.byId.get("btn-sound");
  const waves = app.byId.get("sound-waves");
  const muteX = app.byId.get("sound-mute-x");

  btnSound.dispatchEvent("click");
  assert.equal(waves.style.display, "none");
  assert.notEqual(muteX.style.display, "none");

  btnSound.dispatchEvent("click");
  assert.notEqual(waves.style.display, "none");
  assert.equal(muteX.style.display, "none");
});

test("#14 idle fx-canvas skips redundant clearRect calls when no particles or shooting stars exist", () => {
  const app = bootApp();
  app.canvasLogs["fx-canvas"].clearRects = 0;
  app.stepRaf(1000);
  app.stepRaf(1016.67);
  app.stepRaf(1033.33);
  assert.equal(app.canvasLogs["fx-canvas"].clearRects, 0);
});

test("#15 keyboard focus-visible indicator wins CSS cascade over lit and hover states on interactive SVG targets", () => {
  const topLevelCss = cssText
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@(media|keyframes)[^{]*\{(?:[^{}]*|\{[^{}]*\})*\}/g, "");

  const rules = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  let order = 0;
  while ((match = ruleRe.exec(topLevelCss)) !== null) {
    const selectors = match[1].split(",").map((s) => s.trim()).filter(Boolean);
    const body = match[2];
    const filterMatch = body.match(/\bfilter\s*:\s*([^;]+)/);
    const outlineMatch = body.match(/\boutline\s*:\s*([^;]+)/);
    for (const selector of selectors) {
      rules.push({
        selector,
        order: order++,
        filter: filterMatch ? filterMatch[1].trim() : null,
        outline: outlineMatch ? outlineMatch[1].trim() : null,
      });
    }
  }

  const specificity = (sel) => {
    const ids = (sel.match(/#[a-zA-Z0-9_-]+/g) || []).length;
    const classesAndPseudos = (sel.match(/(\.[a-zA-Z0-9_-]+|:[a-zA-Z0-9_-]+)/g) || []).length;
    return ids * 1000 + classesAndPseudos * 10;
  };

  const matchesState = (selector, state) => {
    const parts = selector.split(/\s+/);
    if (parts.length !== 1) return false;
    const tokens = selector.match(/(#[a-zA-Z0-9_-]+|\.[a-zA-Z0-9_-]+|:[a-zA-Z0-9_-]+)/g) || [];
    return tokens.length > 0 && tokens.every((t) => state.has(t));
  };

  const winnerFor = (prop, state) => {
    let best = null;
    for (const rule of rules) {
      if (!rule[prop] || !matchesState(rule.selector, state)) continue;
      const spec = specificity(rule.selector);
      if (!best || spec > best.spec || (spec === best.spec && rule.order > best.order)) {
        best = { ...rule, spec };
      }
    }
    return best;
  };

  const focusedStates = [
    ["lit house", new Set([".interactive", ".house", ".lit", ":focus-visible"])],
    ["lit hovered house", new Set([".interactive", ".house", ".lit", ":hover", ":focus-visible"])],
    ["lit plaza tree", new Set([".interactive", "#plaza-tree", ".lit", ":focus-visible"])],
    ["hovered snowman", new Set([".interactive", "#snowman", ":hover", ":focus-visible"])],
    ["hovered moon", new Set([".interactive", "#moon-group", ":hover", ":focus-visible"])],
  ];

  for (const [label, state] of focusedStates) {
    const filterWinner = winnerFor("filter", state);
    assert.ok(
      filterWinner && filterWinner.selector.includes(":focus-visible"),
      `Expected :focus-visible filter to win for ${label}, but won by ${filterWinner?.selector}`
    );
    const outlineWinner = winnerFor("outline", state);
    assert.ok(
      outlineWinner && outlineWinner.outline !== "none",
      `Expected visible outline fallback for ${label}, got ${outlineWinner?.outline}`
    );
  }
});

const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "../main.js"), "utf8");

function runtime({ ignore = 0, replace = false, classOnly = false, permanent = false } = {}) {
  class Element {
    constructor(value = "") { this.textContent = value; this.isConnected = true; this.parentElement = null; this.disabled = false; this.classList = { contains: () => false }; }
    getClientRects() { return [{}]; } getAttribute() { return null; }
    querySelectorAll() { return []; } querySelector() { return null; }
  }
  let now = 0; let nextTimer = 0; let clicks = 0; let submits = 0; let returns = 0; let mode = "detail";
  const timers = new Map(); const location = { href: "https://example.test/detail?taskid=teacher" };
  const status = new Element(); const toggle = Object.assign(new Element(), { dataset: {}, addEventListener() {} });
  const shadow = { querySelector: selector => selector === "button" ? toggle : status };
  let questions;
  function question(checked = false) {
    const input = Object.assign(new Element(), { value: "非常满意", checked });
    const label = new Element(); label.classList = { contains: name => name === "is-checked" && (input.checked || classOnly) };
    input.closest = () => label;
    input.click = () => {
      clicks++; if (permanent || clicks <= ignore) return;
      if (replace) { input.isConnected = false; row.isConnected = false; questions = [question(true)]; }
      else input.checked = true;
    };
    label.click = () => input.click();
    const row = new Element(); row.input = input;
    row.querySelector = () => input; row.querySelectorAll = () => [input];
    return row;
  }
  questions = [question()];
  const submit = new Element("确认"); submit.click = () => { submits++; };
  const back = new Element("返回"); back.click = () => { returns++; mode = "list"; location.href = "https://example.test/list"; };
  const footer = new Element(); footer.querySelectorAll = () => [back, submit];
  const root = new Element(); root.querySelector = selector => selector === ".evaluation-btns" ? footer : null;
  root.querySelectorAll = selector => selector.includes(".pj-targetTable .el-table__body-wrapper") ? questions : [];
  const open = new Element("评价"); open.click = () => { mode = "detail"; location.href = "https://example.test/detail?taskid=teacher"; };
  const last = new Element("已完成");
  const listRow = new Element(); listRow.children = ["1", "课程", "教师", "2026-12-31", "全部教师", "任务"].map(value => Object.assign(new Element(value), { tagName: "TD" }));
  listRow.querySelectorAll = selector => selector === ".el-step" ? [last] : selector.includes("button") ? [open] : [];
  const table = new Element(); table.querySelectorAll = selector => selector.includes("fixed-right") ? [] : [listRow];
  const wrapper = new Element(); wrapper.querySelector = selector => selector === ".tabletitle" ? new Element("学生阶段评价") : table;
  const document = { getElementById: () => null, createElement: () => ({ attachShadow: () => shadow }), body: { appendChild() {} },
    querySelectorAll: selector => selector === ".lecture-evaluation-detail" ? (mode === "detail" ? [root] : []) : selector === ".zl-table" ? (mode === "list" ? [wrapper] : []) : [] };
  const context = vm.createContext({ document, Element, location, AbortController, DOMException,
    Date: class extends Date { static now() { return now; } }, getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { at: now + ms, fn }); return id; }, clearTimeout: id => timers.delete(id) });
  const end = source.lastIndexOf("})();");
  vm.runInContext(source.slice(0, end) + "globalThis.api = { fill, run, state };" + source.slice(end), context);
  async function tick(ms) {
    const target = now + ms;
    for (let i = 0; i < 20; i++) await Promise.resolve();
    for (;;) {
      const entry = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break; now = entry[1].at; timers.delete(entry[0]); entry[1].fn();
      for (let i = 0; i < 20; i++) await Promise.resolve();
    } now = target;
  }
  return { ...context.api, root, tick, get checked() { return questions[0].input.checked; }, get clicks() { return clicks; }, get submits() { return submits; }, get returns() { return returns; },
    showList() { mode = "list"; location.href = "https://example.test/list"; } };
}

 test("fill retries an option that ignores its first click", async () => {
  const r = runtime({ ignore: 1 }); const result = r.fill(r.root, new AbortController().signal).then(value => value, error => error);
  await r.tick(31000); assert.equal(await result, 1); assert.equal(r.checked, true); assert.equal(r.clicks, 2);
});
 test("fill observes replacement radio nodes instead of waiting on stale inputs", async () => {
  const r = runtime({ replace: true }); const result = r.fill(r.root, new AbortController().signal).then(value => value, error => error);
  await r.tick(31000); assert.equal(await result, 1); assert.equal(r.checked, true);
});
 test("a checked CSS class alone cannot skip selecting the native radio", async () => {
  const r = runtime({ classOnly: true }); const result = r.fill(r.root, new AbortController().signal).then(value => value, error => error);
  await r.tick(31000); assert.equal(await result, 1); assert.equal(r.checked, true);
});
 test("unresponsive options stop after at most three clicks without submitting", async () => {
  const r = runtime({ permanent: true }); let settled = false;
  const result = r.fill(r.root, new AbortController().signal).then(value => { settled = true; return value; }, error => { settled = true; return error; });
  await r.tick(7000); assert.equal(settled, true); assert.match((await result).message, /第 1 题/);
  assert.ok(r.clicks <= 3); assert.equal(r.submits, 0);
});
 test("pausing a selection retry prevents any later clicks", async () => {
  const r = runtime({ permanent: true }); const controller = new AbortController();
  const result = r.fill(r.root, controller.signal).then(value => value, error => error);
  await r.tick(400); controller.abort(); const before = r.clicks; await r.tick(7000);
  assert.equal((await result).name, "AbortError"); assert.equal(r.clicks, before); assert.equal(r.submits, 0);
});
 test("pause during countdown can resume the same teacher without returning to list", async () => {
  const r = runtime(); r.showList(); const first = new AbortController();
  const stopped = r.run(first.signal).then(value => value, error => error);
  await r.tick(1500); first.abort(); await r.tick(1000); assert.equal((await stopped).name, "AbortError");
  assert.equal(r.submits, 0); const second = new AbortController(); let earlyError;
  const resumed = r.run(second.signal).then(value => value, error => { earlyError = error; return error; });
  await r.tick(1500); assert.equal(earlyError, undefined); assert.equal(r.submits, 0);
  second.abort(); await r.tick(1000); assert.equal((await resumed).name, "AbortError");
});

 test("starting on an untracked detail page returns to the list before filling", async () => {
  const r = runtime(); const controller = new AbortController();
  const result = r.run(controller.signal).then(value => value, error => error);
  await r.tick(1500);
  assert.equal(r.returns, 1); assert.equal(r.checked, true); assert.equal(r.submits, 0);
  controller.abort(); await r.tick(1000); assert.equal((await result).name, "AbortError");
});

 test("submission waits over 45 seconds and an uncertain result cannot submit twice on resume", async () => {
  const r = runtime(); r.showList(); const first = new AbortController();
  const stopped = r.run(first.signal).then(value => value, error => error);
  await r.tick(45000); assert.equal(r.submits, 0);
  await r.tick(4000); assert.equal(r.submits, 1);
  first.abort(); await r.tick(1000); assert.equal((await stopped).name, "AbortError");
  assert.ok(r.state.pending);
  const resumed = r.run(new AbortController().signal).then(value => value, error => error);
  await r.tick(31000);
  assert.match((await resumed).message, /提交结果未确认/); assert.equal(r.submits, 1);
});

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require("node:path").join(__dirname, "../main.js"), "utf8");

// Narrow DOM doubles for the supplied Element UI list states; no network calls.
function runtime() {
  class Element {
    constructor(value = "", hidden = false) {
      this.textContent = value; this.hidden = hidden; this.isConnected = true;
      this.parentElement = null; this.tagName = "TD"; this.disabled = false;
      this.classList = { contains: name => hidden && name === "is-hidden" };
    }
    getClientRects() { return [{}]; }
    getAttribute() { return null; }
  }
  let items = []; let now = 0; let nextTimer = 0; const timers = new Map();
  const status = new Element();
  const toggle = Object.assign(new Element(), { dataset: {}, addEventListener() {} });
  const shadow = { querySelector: selector => selector === "button" ? toggle : status };
  const table = { querySelectorAll: selector => selector.includes("fixed-right") ? items.map(item => item.fixedRow) : items };
  const wrapper = new Element();
  wrapper.querySelector = selector => selector === ".tabletitle" ? new Element("学生阶段评价") : table;
  wrapper.querySelectorAll = () => [];
  const document = {
    getElementById: () => null,
    createElement: () => ({ attachShadow: () => shadow }),
    body: { appendChild() {} },
    querySelectorAll: selector => selector === ".zl-table" ? [wrapper] : [],
  };
  const context = vm.createContext({
    document, Element, AbortController, DOMException,
    Date: class extends Date { static now() { return now; } },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: id => timers.delete(id),
  });
  const end = source.lastIndexOf("})();");
  vm.runInContext(source.slice(0, end) + "globalThis.api = { listRows, finished, evaluateButton, settleSubmission, state };" + source.slice(end), context);
  function row({ index = 1, course = "毛概", teacher = "蒋旭东", date = "2027-01-01", action = "评价", phase = "wait", score = "", time = "" } = {}) {
    const values = [String(index), course, teacher, date, "全部教师", "2026-2027-1", "", score, time, action];
    const cells = values.map(value => new Element(value));
    const button = new Element(action, true); const fixedButton = new Element(action);
    const last = new Element("已完成");
    last.querySelector = selector => selector.includes("." + "is-" + phase) ? {} : null;
    const item = new Element(); item.children = cells;
    item.querySelectorAll = selector => selector === ".el-step" ? [new Element("待评"), new Element("未提交"), last] : selector.includes("button") ? [button] : [];
    item.fixedRow = { querySelectorAll: () => [fixedButton] };
    return item;
  }
  async function tick(ms) {
    const target = now + ms;
    for (;;) {
      const entry = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break;
      now = entry[1].at; timers.delete(entry[0]); entry[1].fn();
      for (let i = 0; i < 8; i++) await Promise.resolve();
    }
    now = target;
  }
  return { ...context.api, row, tick, setRows: rows => { items = rows; } };
}

 test("course identity survives moving from row 3 to row 10", () => {
  const r = runtime(); r.setRows([r.row({ index: 3 })]); const before = r.listRows()[0].key;
  r.setRows([r.row({ index: 10, phase: "success", action: "查看", score: "100.00", time: "2026-12-16 12:37:16" })]);
  assert.equal(r.listRows()[0].key, before);
});
 test("time and zero score do not make a modify draft complete", () => {
  const r = runtime(); r.setRows([r.row({ action: "修改", score: "0", time: "2026-12-16 12:36:05" })]);
  assert.equal(r.finished(r.listRows()[0]), false);
  assert.ok(r.evaluateButton(r.listRows()[0]), "unfinished modify row must be actionable");
});
 test("modify action is available independently of completion detection", () => {
  const r = runtime(); r.setRows([r.row({ action: "修改" })]);
  assert.ok(r.evaluateButton(r.listRows()[0]));
});
 test("completed 100-point row is skipped", () => {
  const r = runtime(); r.setRows([r.row({ phase: "success", action: "查看", score: "100.00", time: "2026-12-16 12:37:16" })]);
  const item = r.listRows()[0]; assert.equal(r.finished(item), true); assert.equal(r.evaluateButton(item), null);
});
 test("same teacher on different end dates remains distinct", () => {
  const r = runtime(); r.setRows([r.row({ date: "2026-12-16" }), r.row({ date: "2026-12-31" })]);
  assert.notEqual(r.listRows()[0].key, r.listRows()[1].key);
});
 test("active final step alone does not confirm completion", () => {
  const r = runtime(); r.setRows([r.row({ phase: "process", action: "修改" })]);
  assert.equal(r.finished(r.listRows()[0]), false);
});
 test("submission settles after reordering without a success toast or another click", async () => {
  const r = runtime(); r.setRows([r.row({ index: 3 })]); const key = r.listRows()[0].key;
  r.state.pending = { key, title: "毛概", previousSuccess: new Set(), handledBoxes: new WeakSet() };
  r.setRows([r.row({ index: 10, phase: "success", action: "查看", score: "100.00", time: "2026-12-16 12:37:16" })]);
  const settled = r.settleSubmission(new AbortController().signal).then(() => null, error => error);
  await r.tick(31000); assert.equal(await settled, null);
  assert.equal(r.state.pending, null); assert.equal(r.state.count, 1); assert.ok(r.state.completed.has(key));
});
 test("a returned draft must not be counted as a successful submission", async () => {
  const r = runtime(); r.setRows([r.row({ action: "修改", score: "0", time: "2026-12-16 12:36:05" })]);
  const key = r.listRows()[0].key;
  r.state.pending = { key, title: "draft", previousSuccess: new Set(), handledBoxes: new WeakSet() };
  const settled = r.settleSubmission(new AbortController().signal).then(() => null, error => error);
  await r.tick(31000); assert.ok(await settled); assert.equal(r.state.count, 0);
});

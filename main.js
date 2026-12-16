// ==UserScript==
// @name         HNU 教务自动评价
// @namespace    hnu-auto-evaluate
// @version      1.0.0
// @icon         http://hdjw-hnu-edu-cn.web.hnu.edu.cn/pjxt/favicon.ico
// @description  悬浮开始/暂停，逐位选择最高评价，等待后提交并继续下一位
// @match        *://hdjw-hnu-edu-cn.web.hnu.edu.cn/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  "use strict";

  const CONFIG = {
    // 网站要求每位教师评价不少于 45 秒；填完后再等 48 秒，留出余量。
    beforeSubmit: 48000,

    // 一位教师提交成功后，等待多少毫秒再处理下一位。
    betweenTeachers: 2000,

    // 页面加载、提交结果的最长等待时间。
    timeout: 30000,

    // 留空表示不填写建议；如系统要求，可改为你自己的建议。
    comment: "",
  };

  const PANEL_ID = "hnu-auto-evaluate-panel";
  if (document.getElementById(PANEL_ID)) return;

  const state = {
    busy: false,
    controller: null,
    pending: null,
    active: null,
    completed: new Set(),
    count: 0,
  };

  const text = (element) =>
    (element?.textContent || "").replace(/\s+/g, " ").trim();

  function visible(element) {
    if (!element?.isConnected || !element.getClientRects().length) {
      return false;
    }

    for (
      let node = element;
      node instanceof Element;
      node = node.parentElement
    ) {
      const style = getComputedStyle(node);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        node.classList.contains("is-hidden")
      ) {
        return false;
      }
    }

    return true;
  }

  function enabled(element) {
    return (
      element &&
      !element.disabled &&
      !element.classList.contains("is-disabled") &&
      element.getAttribute("aria-disabled") !== "true"
    );
  }

  function buttons(root, names) {
    return [...root.querySelectorAll("button")].filter(
      (button) =>
        visible(button) && enabled(button) && names.includes(text(button)),
    );
  }

  function detail() {
    return (
      [...document.querySelectorAll(".lecture-evaluation-detail")].find(
        visible,
      ) || null
    );
  }

  function loading(root) {
    return [...root.querySelectorAll(".el-loading-mask")].some(visible);
  }

  function evaluationTable() {
    return (
      [...document.querySelectorAll(".zl-table")].find((wrapper) => {
        const title = text(wrapper.querySelector(".tabletitle"));
        return visible(wrapper) && /学生.*评价/.test(title);
      }) || null
    );
  }

  function listRows() {
    const wrapper = evaluationTable();
    if (!wrapper || loading(wrapper)) return [];

    // 只从主表读课程，避免将 fixed-right 的副本当成另一位教师。
    const table = wrapper.querySelector(".zl-table-content > .el-table");
    if (!table) return [];

    return [
      ...table.querySelectorAll(
        ":scope > .el-table__body-wrapper > table > tbody > tr.el-table__row",
      ),
    ].map((row, index) => {
      const cells = [...row.children].filter((cell) => cell.tagName === "TD");

      return {
        row,
        table,
        index,
        cells,
        // 提交后网站会重排列表，序号不能作为记录标识。
        // 保留结课日期，区分同一课程/教师的不同授课记录。
        key: JSON.stringify(cells.slice(1, 6).map(text)),
        title: `${text(cells[1])} / ${text(cells[2])}`,
      };
    });
  }

  function finished(item) {
    const steps = [...item.row.querySelectorAll(".el-step")];
    const last = steps.at(-1);

    // 草稿也可能有评价时间甚至 0 分，不能凭时间判定完成。
    // 只认最后一步明确完成，不将正在处理的 is-process 视为成功。
    const completedStep =
      last &&
      /已完成/.test(text(last)) &&
      last.querySelector(
        ".el-step__head.is-finish, .el-step__head.is-success",
      );

    return Boolean(completedStep);
  }

  function evaluateButton(item) {
    const fixedRows = item.table.querySelectorAll(
      ":scope > .el-table__fixed-right " +
        ".el-table__fixed-body-wrapper > table > tbody > tr.el-table__row",
    );

    // 优先点击真正显示出来的右侧操作列。
    for (const row of [fixedRows[item.index], item.row]) {
      if (!row) continue;

      const button = buttons(row, ["评价", "修改"])[0];
      if (button) return button;
    }

    return null;
  }

  function ratingRows(root) {
    return [
      ...root.querySelectorAll(
        ".pj-targetTable .el-table__body-wrapper " +
          "table > tbody > tr.el-table__row",
      ),
    ].filter((row) => visible(row) && row.querySelector('input[type="radio"]'));
  }

  function bestOption(row) {
    return (
      [...row.querySelectorAll('input[type="radio"]')].find((input) =>
        ["非常满意", "非常愿意"].includes(input.value.trim()),
      ) || null
    );
  }

  function selected(input) {
    return Boolean(input?.isConnected && input.checked);
  }

  function assertActive(signal) {
    if (signal.aborted) {
      throw new DOMException("已暂停", "AbortError");
    }
  }

  function delay(ms, signal) {
    assertActive(signal);

    return new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(new DOMException("已暂停", "AbortError"));
      };

      const timer = setTimeout(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      }, ms);

      signal.addEventListener("abort", stop, { once: true });
    });
  }

  async function waitFor(predicate, signal, description) {
    const deadline = Date.now() + CONFIG.timeout;

    while (Date.now() < deadline) {
      assertActive(signal);
      const result = predicate();
      if (result) return result;
      await delay(200, signal);
    }

    throw new Error(`等待超时：${description}`);
  }

  function click(button, signal) {
    assertActive(signal);

    if (!visible(button) || !enabled(button)) {
      throw new Error("目标按钮不可用，已停止");
    }

    button.click();
  }

  const host = document.createElement("div");
  host.id = PANEL_ID;
  const shadow = host.attachShadow({ mode: "open" });

  shadow.innerHTML = `
        <style>
            :host {
                position: fixed;
                right: 22px;
                bottom: 28px;
                z-index: 2147483647;
                font: 14px/1.6 system-ui, sans-serif;
            }
            section {
                box-sizing: border-box;
                width: 260px;
                padding: 15px;
                border: 1px solid #dce3ed;
                border-radius: 12px;
                background: #fff;
                color: #253047;
                box-shadow: 0 5px 24px #0002;
            }
            strong { display: block; margin-bottom: 8px; }
            p {
                margin: 8px 0;
                overflow-wrap: anywhere;
                white-space: pre-wrap;
            }
            small { color: #687386; }
            button {
                width: 100%;
                padding: 9px;
                border: 0;
                border-radius: 7px;
                background: #235adc;
                color: white;
                font: inherit;
                cursor: pointer;
            }
            button[data-running="true"] { background: #d97706; }
            button:disabled { opacity: .6; cursor: wait; }
        </style>
        <section>
            <strong>HNU 自动评价</strong>
            <button type="button">开始</button>
            <p role="status">请在课程评价列表页点击开始。</p>
            <small>最高档评价 · 填写后等待 ${Math.ceil(CONFIG.beforeSubmit / 1000)} 秒提交</small>
        </section>
    `;

  document.body.appendChild(host);

  const toggle = shadow.querySelector("button");
  const status = shadow.querySelector('[role="status"]');

  function report(message) {
    status.textContent = message;
  }

  async function selectRating(root, index, signal) {
    const deadline = Date.now() + Math.min(CONFIG.timeout, 6000);
    let attempts = 0;
    let nextClickAt = 0;
    let stable = 0;

    while (Date.now() < deadline) {
      assertActive(signal);
      if (detail() !== root) {
        throw new Error("评价页面发生变化，已停止填写");
      }

      // Vue 会在数据回填或选择后重绘行，每次都重新查找当前控件。
      const row = ratingRows(root)[index];
      const input = row && bestOption(row);
      const label = input?.closest("label");
      if (!loading(root) && input && visible(label) &&
          enabled(input) && enabled(label)) {
        if (selected(input)) {
          // 跨两个观察周期确认，避免把马上会被数据回填覆盖的选中当作成功。
          if (++stable >= 2) return;
        } else {
          stable = 0;
          if (attempts < 3 && Date.now() >= nextClickAt) {
            assertActive(signal);
            // 点击真实 radio，走原生 click/change 事件，不直接写 checked。
            input.click();
            attempts++;
            nextClickAt = Date.now() + 1200;
          }
        }
      } else {
        stable = 0;
      }
      await delay(200, signal);
    }

    throw new Error(`第 ${index + 1} 题选中失败（最多尝试 3 次），可点击“开始／继续”重试当前教师`);
  }

  async function fill(root, signal) {
    const rows = await waitFor(
      () => {
        const current = ratingRows(root);
        return !loading(root) && current.length ? current : null;
      },
      signal,
      "评价题目加载",
    );

    // 先检查整张表，避免遇到未知题型时只填了一半。
    for (const [index, row] of rows.entries()) {
      const input = bestOption(row);
      if (!input || !enabled(input) || !enabled(input.closest("label"))) {
        throw new Error(`第 ${index + 1} 题没有可选的最高档，请人工检查`);
      }
    }

    for (let index = 0; index < rows.length; index++) {
      assertActive(signal);

      if (detail() !== root) {
        throw new Error("评价页面发生变化，请回到列表后重新开始");
      }

      await selectRating(root, index, signal);

      report(`正在填写：${index + 1}/${rows.length} 题`);
      await delay(100, signal);
    }

    if (CONFIG.comment) {
      const textarea = [
        ...root.querySelectorAll(".pj-targetTable textarea"),
      ].find(
        (element) => visible(element) && enabled(element) && !element.readOnly,
      );

      if (!textarea) {
        throw new Error("配置了建议文字，但未找到建议输入框");
      }

      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      ).set;

      setter.call(textarea, CONFIG.comment);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true }));
    }

    return rows.length;
  }

  function assertFilled(root, expected) {
    if (detail() !== root || loading(root)) {
      throw new Error("提交前页面发生变化，已停止");
    }

    const rows = ratingRows(root);
    if (
      rows.length !== expected ||
      rows.some((row) => {
        const input = bestOption(row);
        return !input || !selected(input);
      })
    ) {
      throw new Error("提交前检查发现题目未全部选中，已停止");
    }
  }

  function errorMessage() {
    const errors = [
      ...document.querySelectorAll(
        ".el-message--error, .el-message--warning, " +
          ".lecture-evaluation-detail .el-form-item__error",
      ),
    ].filter(visible);

    return errors.map(text).filter(Boolean).join("；");
  }

  async function settleSubmission(signal) {
    const pending = state.pending;
    const deadline = Date.now() + CONFIG.timeout;

    report(`等待提交结果：${pending.title}`);

    while (Date.now() < deadline) {
      assertActive(signal);

      const error = errorMessage();
      if (error) {
        // 网站明确拒绝了这次提交，不再等待一个不会出现的成功结果。
        // 其余不明错误仍保留 pending，避免对可能已生效的提交重复操作。
        if (/评价时间低于\s*\d+\s*秒.*不能提交评价/.test(error)) {
          state.pending = null;
          throw new Error(
            `网站提示：${error}。请返回课程列表后点击“开始／继续”，脚本会重新等待完整评价时间`,
          );
        }
        throw new Error(`网站提示：${error}`);
      }

      // 只处理明确与提交/评价有关的消息框。
      const boxes = [...document.querySelectorAll(".el-message-box")].filter(
        visible,
      );

      for (const box of boxes) {
        const content = text(box.querySelector(".el-message-box__message"));

        if (!/(提交|评价|保存)/.test(content)) {
          throw new Error(`请人工处理弹窗：${content || text(box)}`);
        }

        if (!pending.handledBoxes.has(box)) {
          const confirm = buttons(box, ["确定", "确认"])[0];
          if (!confirm) {
            throw new Error("提交提示框没有可识别的确认按钮");
          }

          pending.handledBoxes.add(box);
          click(confirm, signal);
          await delay(300, signal);
        }
      }

      const openDialogs = [...document.querySelectorAll(".el-dialog")].filter(
        visible,
      );

      if (openDialogs.length) {
        throw new Error("出现额外对话框，请人工处理后再继续");
      }

      const root = detail();

      if (!root) {
        const current = listRows().find((item) => item.key === pending.key);

        if (current && finished(current)) {
          state.completed.add(pending.key);
          state.count++;
          state.pending = null;
          state.active = null;
          report(`本次已完成 ${state.count} 位教师`);
          return;
        }
      }

      // 有的页面提交成功后停留在详情，需点击“返回”。
      const success = [
        ...document.querySelectorAll(".el-message--success"),
      ].find(
        (element) =>
          visible(element) &&
          !pending.previousSuccess.has(element) &&
          /(提交|评价|保存)成功/.test(text(element)),
      );

      if (success) pending.successObserved = true;

      if (root && pending.successObserved && !pending.returnClicked) {
        const back = buttons(root.querySelector(".evaluation-btns") || root, [
          "返回",
        ])[0];

        if (back) {
          pending.returnClicked = true;
          click(back, signal);
        }
      }

      await delay(200, signal);
    }

    throw new Error(
      "提交结果未确认。请人工检查是否已完成；脚本保留待确认状态，避免重复提交",
    );
  }

  async function evaluateTeacher(active, signal) {
    const { item, root, url } = active;
    if (detail() !== root || location.href !== url) {
      throw new Error("当前教师页面已变化，请返回列表后继续");
    }
    const count = await fill(root, signal);

    for (
      let seconds = Math.ceil(CONFIG.beforeSubmit / 1000);
      seconds > 0;
      seconds--
    ) {
      report(`${item.title}\n已填 ${count} 题，${seconds} 秒后提交`);

      await delay(
        Math.min(
          1000,
          CONFIG.beforeSubmit -
            (Math.ceil(CONFIG.beforeSubmit / 1000) - seconds) * 1000,
        ),
        signal,
      );
    }

    assertFilled(root, count);
    if (location.href !== url) {
      throw new Error("当前教师页面已变化，已取消提交");
    }

    const submit = buttons(root.querySelector(".evaluation-btns") || root, [
      "确认",
    ])[0];

    if (!submit) {
      throw new Error("没有找到评价页面底部的“确认”按钮");
    }

    state.pending = {
      key: item.key,
      title: item.title,
      handledBoxes: new WeakSet(),
      previousSuccess: new Set(
        document.querySelectorAll(".el-message--success"),
      ),
      successObserved: false,
      returnClicked: false,
    };

    try {
      click(submit, signal);
    } catch (error) {
      // 点击未发出时，不保留待提交状态。
      state.pending = null;
      throw error;
    }

    await settleSubmission(signal);
  }

  async function run(signal) {
    // 暂停发生在提交之后时，恢复只观察结果，不重复提交。
    if (state.pending) {
      await settleSubmission(signal);
      await delay(CONFIG.betweenTeachers, signal);
    }

    const current = detail();
    if (current) {
      if (state.active?.root === current &&
          state.active.url === location.href) {
        // 填写失败或倒计时暂停后，保留教师身份并重新检查、填写。
        await evaluateTeacher(state.active, signal);
        await delay(CONFIG.betweenTeachers, signal);
      } else {
        // 刷新或手动进入详情时没有可靠的列表标识，先返回列表定位记录。
        report("正在返回课程列表，重新定位教师记录");
        const back = buttons(current.querySelector(".evaluation-btns") || current, ["返回"])[0];
        if (!back) throw new Error("无法自动返回，请手动返回课程评价列表");
        click(back, signal);
        await waitFor(() => !detail() && evaluationTable(), signal, "返回课程评价列表");
        state.active = null;
      }
    } else {
      state.active = null;
    }

    await waitFor(
      () => evaluationTable() && !loading(evaluationTable()),
      signal,
      "课程评价列表",
    );

    while (true) {
      assertActive(signal);

      const rows = await waitFor(
        () => {
          const items = listRows();
          return items.length ? items : null;
        },
        signal,
        "课程记录加载",
      );

      const item = rows.find(
        (candidate) =>
          !state.completed.has(candidate.key) &&
          !finished(candidate) &&
          evaluateButton(candidate),
      );

      if (!item) {
        report(`本页没有可继续评价的教师。\n本次已完成 ${state.count} 位。`);
        return;
      }

      report(`正在打开：${item.title}`);
      click(evaluateButton(item), signal);
      const root = await waitFor(() => detail(), signal, "教师评价页面");
      state.active = { item, root, url: location.href };
      await evaluateTeacher(state.active, signal);
      await delay(CONFIG.betweenTeachers, signal);
    }
  }

  toggle.addEventListener("click", async () => {
    if (state.busy) {
      state.controller.abort();
      toggle.disabled = true;
      report(
        state.pending
          ? "已暂停。提交可能已发出，恢复时将先检查结果。"
          : "已暂停，尚未发出的提交已取消。",
      );
      return;
    }

    state.busy = true;
    state.controller = new AbortController();
    toggle.textContent = "暂停";
    toggle.dataset.running = "true";

    try {
      await run(state.controller.signal);
    } catch (error) {
      if (error.name !== "AbortError") {
        console.error("[HNU 自动评价]", error);
        report(`已暂停：${error.message}`);
      }
    } finally {
      state.busy = false;
      toggle.disabled = false;
      toggle.textContent = "开始／继续";
      toggle.dataset.running = "false";
    }
  });
})();

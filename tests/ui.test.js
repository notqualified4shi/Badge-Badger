const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("single-option picker selects correctly and retains its existing menu", () => {
  function node(tag) {
    const attributes = {};
    return {
      tag, children: [], textContent: "",
      get firstChild() { return this.children[0]; },
      getAttribute: (name) => attributes[name],
      setAttribute(name, value) { attributes[name] = value; },
      removeAttribute(name) { delete attributes[name]; },
      appendChild(child) { this.children.push(child); },
      removeChild(child) { this.children.splice(this.children.indexOf(child), 1); },
      querySelector(selector) { return this.querySelectorAll(selector)[0]; },
      querySelectorAll(selector) {
        return this.children.flatMap((child) =>
          [ ...(child.tag === selector ? [child] : []), ...child.querySelectorAll(selector) ]
        );
      }
    };
  }
  const picker = node("sp-picker");
  picker.appendChild(node("sp-menu"));
  const menu = picker.querySelector("sp-menu");
  let index = 0;
  let displayedLabel = "";
  Object.defineProperty(picker, "selectedIndex", {
    get: () => index,
    set(value) {
      index = value;
      const item = picker.querySelectorAll("sp-menu-item")[index];
      displayedLabel = item ? item.textContent : "";
    }
  });
  const context = {
    module: { exports: {} },
    require: () => ({}),
    document: { createElement: node }
  };
  vm.runInNewContext(
    readFileSync(path.join(__dirname, "..", "src", "ui.js"), "utf8"),
    context
  );
  const ui = context.module.exports;
  ui.setPickerOptions(picker, [{ value: "photo", label: "Employee photo" }], "photo");
  assert.equal(displayedLabel, "Employee photo");
  assert.equal(ui.getPickerValue(picker), "photo");
  assert.equal(picker.querySelector("sp-menu"), menu);
  ui.setPickerOptions(picker, [{ value: "portrait", label: "Portrait" }], "portrait");
  assert.equal(picker.querySelector("sp-menu"), menu);
  assert.equal(displayedLabel, "Portrait");
  ui.setPickerOptions(picker, [{ value: "portrait", label: "Portrait" }], "portrait");
  assert.equal(displayedLabel, "Portrait");
});

test("progress appears only when there is an active job and clears afterward", () => {
  const classes = new Set(["hidden"]);
  const controls = {
    progressRow: {
      classList: {
        toggle(name, enabled) {
          if (enabled) classes.add(name);
          else classes.delete(name);
        }
      }
    },
    progressBar: { style: {} },
    progressText: {}
  };
  const context = {
    module: { exports: {} },
    require: () => ({}),
    document: { getElementById: (id) => controls[id] }
  };
  vm.runInNewContext(
    readFileSync(path.join(__dirname, "..", "src", "ui.js"), "utf8"),
    context
  );
  const { setProgress } = context.module.exports;
  setProgress(0, 4);
  assert.equal(classes.has("hidden"), false);
  assert.equal(controls.progressText.textContent, "0 / 4");
  setProgress(2, 4);
  assert.equal(controls.progressBar.style.width, "50%");
  setProgress(0, 0);
  assert.equal(classes.has("hidden"), true);
  assert.equal(controls.progressText.textContent, "");
});

test("toasts dedupe repeats, surface logged errors, and dismiss on click or timeout", async () => {
  function node(tag) {
    const listeners = {};
    return {
      tag, children: [], textContent: "", className: "", parentNode: null,
      appendChild(child) { child.parentNode = this; this.children.push(child); },
      removeChild(child) {
        this.children.splice(this.children.indexOf(child), 1);
        child.parentNode = null;
      },
      addEventListener(name, callback) { listeners[name] = callback; },
      click() { listeners.click(); }
    };
  }
  const container = node("div");
  const context = {
    setTimeout, clearTimeout,
    module: { exports: {} },
    require: () => ({ write: () => Promise.resolve(null) }),
    console: { log() {}, warn() {}, error() {} },
    document: {
      createElement: node,
      getElementById: (id) => (id === "toastContainer" ? container : node("div"))
    }
  };
  vm.runInNewContext(
    readFileSync(path.join(__dirname, "..", "src", "ui.js"), "utf8"),
    context
  );
  const ui = context.module.exports;
  ui.toast("first", "err", 1000);
  ui.toast("first", "err", 1000); // same message refreshes, never stacks
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].className, "toast toast-err");
  ui.log("boom", "err"); // errors surface as toasts even with the debug log off
  assert.equal(container.children.length, 2);
  assert.equal(container.children[1].children[0].textContent, "boom");
  container.children[1].children[1].click(); // the ✕ dismisses
  assert.equal(container.children.length, 1);
  ui.toast("quick", "ok", 10);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(
    container.children.map((child) => child.children[0].textContent),
    ["first"]
  );
  container.children[0].click(); // clicking the toast body still dismisses
  assert.equal(container.children.length, 0);
});

test("Settings Back returns to the page that opened Settings", () => {
  function element(attributes = {}) {
    const classes = new Set();
    const listeners = {};
    return {
      getAttribute: (name) => attributes[name],
      classList: {
        contains: (name) => classes.has(name),
        toggle(name, active) {
          if (active) classes.add(name);
          else classes.delete(name);
        }
      },
      addEventListener(name, callback) { listeners[name] = callback; },
      click() { listeners.click(); }
    };
  }
  const pages = ["files", "mapping", "run", "settings"].map((name) =>
    element({ "data-page": name })
  );
  const navigation = ["files", "mapping", "run"].map((name) =>
    element({ "data-page-target": name })
  );
  const controls = {
    btnSettings: element(),
    btnSettingsBack: element(),
    app: { scrollTop: 0 }
  };
  const context = {
    module: { exports: {} },
    require: () => ({}),
    document: {
      getElementById: (id) => controls[id],
      querySelector: () => pages[3],
      querySelectorAll: (selector) =>
        selector === "[data-page]" ? pages : navigation
    }
  };
  vm.runInNewContext(
    readFileSync(path.join(__dirname, "..", "src", "ui.js"), "utf8"),
    context
  );
  context.module.exports.initNavigation();
  for (const [index, button] of navigation.entries()) {
    button.click();
    controls.btnSettings.click();
    assert.equal(pages[3].classList.contains("hidden"), false);
    assert.equal(controls.btnSettings.classList.contains("hidden"), true);
    assert.equal(controls.btnSettingsBack.classList.contains("hidden"), false);
    controls.btnSettingsBack.click();
    assert.equal(pages[index].classList.contains("hidden"), false);
    assert.equal(pages[3].classList.contains("hidden"), true);
    assert.equal(controls.btnSettings.classList.contains("hidden"), false);
    assert.equal(controls.btnSettingsBack.classList.contains("hidden"), true);
  }
});

// #9262: an open routing group editor stays stale when the group is changed
// from the CLI while open. Exercises the shipped loadGroups / openGroupEditor /
// editDraftOf / groupDirty / focus / visibilitychange code in routing/client.js
// without a browser.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const assets = path.resolve(__dirname, "../assets");
const src = fs.readFileSync(path.join(assets, "plugins/routing/client.js"), "utf8");

function sliceBetween(startMark, endMark) {
  const s = src.indexOf(startMark);
  assert.ok(s >= 0, `missing marker: ${startMark}`);
  const e = src.indexOf(endMark, s);
  assert.ok(e > s, `missing end marker: ${endMark}`);
  return src.slice(s, e);
}

function makeNode(tag, cls = "", text = "") {
  const node = {
    tag,
    className: cls,
    textContent: text,
    value: "",
    type: "",
    attrs: {},
    children: [],
    parentNode: null,
    onclick: null,
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; },
    append(...xs) {
      for (const x of xs) {
        if (x && typeof x === "object") {
          x.remove?.();
          x.parentNode = this;
          this.children.push(x);
        }
      }
    },
    insertBefore(x, ref) {
      if (!ref) return this.append(x);
      x.remove?.();
      const i = this.children.indexOf(ref);
      x.parentNode = this;
      if (i >= 0) this.children.splice(i, 0, x);
      else this.children.push(x);
    },
    replaceChildren(...xs) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this.append(...xs);
    },
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    },
    contains(other) {
      for (let cur = other; cur; cur = cur.parentNode) if (cur === this) return true;
      return false;
    },
    matches(sel) {
      if (sel.startsWith(":scope > ")) sel = sel.slice(9);
      const clsList = String(this.className || "").split(/\s+/).filter(Boolean);
      if (sel.startsWith(".")) return clsList.includes(sel.slice(1));
      return this.tag === sel;
    },
    querySelector(sel) {
      if (sel.startsWith(":scope > ")) {
        const sub = sel.slice(9);
        return this.children.find((c) => c.matches(sub)) || null;
      }
      if (sel === ".rt-patadd input") {
        const box = this.querySelector(".rt-patadd");
        return box?.children.find((c) => c.tag === "input") || null;
      }
      for (const c of this.children) {
        if (c.matches(sel)) return c;
        const hit = c.querySelector(sel);
        if (hit) return hit;
      }
      return null;
    },
  };
  return node;
}

function makeGroup(members, extra = {}) {
  return {
    id: "smart-split",
    name: "smart-split",
    note: "",
    members,
    routing: "order",
    memberInfo: members.map((id) => ({ id, ready: true })),
    ...extra,
  };
}

function harness(responses) {
  let apiCalls = 0;
  let nextResp = () => {
    const fn = responses.shift();
    if (!fn) throw new Error("unexpected api('groups') call");
    return typeof fn === "function" ? fn() : fn;
  };

  const sinkLine = sliceBetween("  const sinkModeOf =", "\n");
  const loadBlock = sliceBetween("  function groupsFrom(x) {", "\n  async function cancelGroup()");
  const openBlock = sliceBetween("  const openGroupEditor = async (g) => {", "\n  // offIn:");
  const listenBlock = sliceBetween(
    '  for (const v of [$("#view-routing"), gView()]) new MutationObserver(() => { if (!v.hidden) loadGroups(true); })',
    "\n  // the groups' rows say what is left",
  );

  const gsec = makeNode("div", "rt-gsec");
  const gList = makeNode("div", "list rt-groups");
  const gViewNode = makeNode("div", "view");
  gViewNode.hidden = false;
  gsec.append(gList);
  gViewNode.append(gsec);

  const listeners = { focus: [], visibilitychange: [] };
  const doc = {
    hidden: false,
    activeElement: null,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
  };
  const win = {
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
  };

  const sandbox = {
    state: {},
    document: doc,
    window: win,
    MutationObserver: class { observe() {} },
    el: makeNode,
    t: (s) => s,
    $: (sel) => (sel === "#view-routing" ? { hidden: true } : gViewNode),
    gView: () => gViewNode,
    shown: () => false,
    gShown: () => !gViewNode.hidden && !doc.hidden,
    gsec,
    gList,
    pBox: null,
    headOf: null,
    renderPanel() {},
    header() {},
    galShareShow() {},
    keepGroupCaches() {},
    confirmDiscard: async () => true,
    api: async (ep) => {
      assert.equal(ep, "groups");
      apiCalls++;
      return nextResp();
    },
    __renders: 0,
    __ed: null,
    __patInput: null,
    renderGroups() {
      sandbox.__renders++;
      gList.replaceChildren();
      sandbox.__ed = null;
      sandbox.__patInput = null;
      const gEdit = sandbox.__getEdit();
      const groups = sandbox.__getGroups();
      if (!gEdit) return;
      const g = gEdit.id ? groups?.groups?.find((x) => x.id === gEdit.id && !x.hidden) : null;
      if (gEdit.id && !g) return;
      const d = gEdit.draft;
      if (g && d.id === undefined) d.id = g.id;
      const ed = makeNode("div", "editor rt-gedit");
      const patBox = makeNode("div", "rt-patadd");
      const patIn = makeNode("input");
      patBox.append(patIn);
      const bar = makeNode("div", "bar");
      ed.append(patBox, bar);
      if (gEdit.was == null) gEdit.was = JSON.stringify(d);
      if (typeof sandbox.__syncStale === "function") sandbox.__syncStale(ed);
      gList.append(ed);
      sandbox.__ed = ed;
      sandbox.__patInput = patIn;
    },
  };

  const script = `
    let groups = null, gEdit = null;
    ${sinkLine}
    ${loadBlock}
    ${openBlock}
    ${listenBlock}
    __getGroups = () => groups;
    __getEdit = () => gEdit;
    __setEdit = (v) => { gEdit = v; };
    __loadGroups = loadGroups;
    __openGroupEditor = openGroupEditor;
    __groupDirty = groupDirty;
    __syncStale = typeof syncStaleNotice === "function" ? syncStaleNotice : null;
  `;

  vm.runInNewContext(script, sandbox);

  const flush = () => new Promise((r) => setTimeout(r, 10));
  return {
    sandbox,
    doc,
    get apiCalls() { return apiCalls; },
    get renders() { return sandbox.__renders; },
    resetRenders() { sandbox.__renders = 0; },
    get groups() { return sandbox.__getGroups(); },
    get edit() { return sandbox.__getEdit(); },
    setEdit(v) { sandbox.__setEdit(v); },
    groupDirty: () => sandbox.__groupDirty(),
    loadGroups: (q) => sandbox.__loadGroups(q),
    openGroupEditor: (g) => sandbox.__openGroupEditor(g),
    fireFocus: async () => { for (const fn of listeners.focus) fn(); await flush(); },
    fireVisible: async () => { doc.hidden = false; for (const fn of listeners.visibilitychange) fn(); await flush(); },
  };
}

const FOUR = [
  "ollama-cloud/kimi-k3.1-pro",
  "ollama-cloud/ergo",
  "ollama-cloud/glm-5.4",
  "ollama-cloud/deepseek-v4.1-flash:1017",
];
const FIVE = [...FOUR, "ollama-cloud/hy4"];

test("untouched open editor refreshes when CLI adds a member and window regains focus (even with focus inside editor)", async () => {
  const h = harness([
    { groups: [makeGroup(FOUR)] },
    { groups: [makeGroup(FIVE)] },
  ]);
  await h.loadGroups();
  await h.openGroupEditor(h.groups.groups[0]);
  assert.deepEqual([...h.edit.draft.members], FOUR);
  assert.equal(h.groupDirty(), false);

  // Clicking back into Magpie commonly leaves activeElement inside the open editor.
  h.doc.activeElement = h.sandbox.__ed;
  h.resetRenders();

  await h.fireFocus();
  assert.equal(h.apiCalls, 2);
  assert.equal(h.renders, 1, "open editor must redraw with the external change");
  assert.deepEqual([...h.edit.draft.members], FIVE, "open editor draft must include the CLI-added member");
  assert.equal(h.groupDirty(), false, "refreshed editor must remain clean");
});

test("untouched open editor also refreshes on visibilitychange when returning to the tab", async () => {
  const h = harness([
    { groups: [makeGroup(FOUR)] },
    { groups: [makeGroup(FIVE)] },
  ]);
  await h.loadGroups();
  await h.openGroupEditor(h.groups.groups[0]);
  h.resetRenders();

  await h.fireVisible();
  assert.equal(h.apiCalls, 2, "visibilitychange must reload /api/groups");
  assert.deepEqual([...h.edit.draft.members], FIVE);
  assert.equal(h.groupDirty(), false);
});

test("untouched open editor closes cleanly if the group is removed externally", async () => {
  const h = harness([
    { groups: [makeGroup(FOUR)] },
    { groups: [] },
  ]);
  await h.loadGroups();
  await h.openGroupEditor(h.groups.groups[0]);
  h.resetRenders();

  await h.fireFocus();
  assert.equal(h.edit, null, "removed group must close its untouched editor");
  assert.equal(h.renders, 1);
});

test("dirty open editor preserves unsaved edits, shows stale notice, and reloads on click", async () => {
  const h = harness([
    { groups: [makeGroup(FOUR)] },
    { groups: [makeGroup(FIVE, { note: "from cli" })] },
  ]);
  await h.loadGroups();
  await h.openGroupEditor(h.groups.groups[0]);
  h.edit.draft.name = "my-unsaved-name";
  assert.equal(h.groupDirty(), true);
  h.resetRenders();

  await h.fireFocus();
  assert.equal(h.renders, 0, "dirty editor must not be redrawn over unsaved input");
  assert.equal(h.edit.draft.name, "my-unsaved-name", "unsaved edits must be preserved");
  assert.deepEqual([...h.edit.draft.members], FOUR, "draft must not silently overwrite unsaved form");

  const notice = h.sandbox.__ed.querySelector(":scope > .rt-gstale");
  assert.ok(notice, "dirty editor must show an in-place stale notice");
  assert.equal(notice.getAttribute("role"), "status");
  assert.ok(notice.children[0].textContent.includes("This group changed outside this window."));
  const reloadBtn = notice.querySelector(".rt-greload");
  assert.ok(reloadBtn, "stale notice must offer a Reload button");

  // Notice must sit right before .bar inside the open editor.
  const bar = h.sandbox.__ed.querySelector(":scope > .bar");
  assert.equal(h.sandbox.__ed.children.indexOf(notice), h.sandbox.__ed.children.indexOf(bar) - 1);

  reloadBtn.onclick();
  assert.equal(h.renders, 1);
  assert.equal(h.edit.draft.name, "smart-split");
  assert.equal(h.edit.draft.note, "from cli");
  assert.deepEqual([...h.edit.draft.members], FIVE);
  assert.equal(h.groupDirty(), false);
  assert.equal(h.sandbox.__ed.querySelector(":scope > .rt-gstale"), null, "notice clears after reload");
});

test("dirty open editor with typed pattern preserves edits and shows removed notice when group is deleted externally", async () => {
  const h = harness([
    { groups: [makeGroup(FOUR)] },
    { groups: [] },
  ]);
  await h.loadGroups();
  await h.openGroupEditor(h.groups.groups[0]);
  h.sandbox.__patInput.value = "ollama-cloud/*";
  assert.equal(h.groupDirty(), true);
  h.resetRenders();

  await h.fireFocus();
  assert.equal(h.renders, 0);
  assert.equal(h.sandbox.__patInput.value, "ollama-cloud/*");
  const notice = h.sandbox.__ed.querySelector(":scope > .rt-gstale");
  assert.ok(notice, "dirty editor must show removed notice");
  assert.ok(notice.children[0].textContent.includes("This group was removed outside this window."));
  assert.equal(notice.querySelector(".rt-greload"), null, "removed notice must not offer Reload");
});

test("new group editor draft is untouched when another group changes externally", async () => {
  const h = harness([
    { groups: [makeGroup(FOUR)] },
    { groups: [makeGroup(FIVE)] },
  ]);
  await h.loadGroups();
  h.setEdit({ id: "", draft: { name: "brand-new", members: ["ollama-cloud/ergo"], fast: [], ultra: [], routing: "", affinity: "", rules: [] } });
  h.sandbox.renderGroups();
  h.resetRenders();

  await h.fireFocus();
  assert.equal(h.renders, 0);
  assert.equal(h.edit.id, "");
  assert.equal(h.edit.draft.name, "brand-new");
});

test("unchanged /api/groups on focus does not redraw, and slower out-of-order response cannot overwrite newer one", async () => {
  let resolveSlow;
  const slow = new Promise((r) => { resolveSlow = r; });
  const h = harness([
    { groups: [makeGroup(FOUR)] },
    { groups: [makeGroup(FOUR)] },
    () => slow,
    { groups: [makeGroup(FIVE)] },
  ]);
  await h.loadGroups();
  await h.openGroupEditor(h.groups.groups[0]);
  h.resetRenders();

  // Identical payload on focus: steady, zero redraws.
  await h.fireFocus();
  assert.equal(h.renders, 0, "unchanged groups must not redraw");

  // Two overlapping loads: newer resolves first with FIVE, older resolves later with FOUR.
  const pSlow = h.loadGroups(true);
  const pFast = h.loadGroups(true);
  await pFast;
  assert.deepEqual([...h.edit.draft.members], FIVE);
  resolveSlow({ groups: [makeGroup(FOUR)] });
  await pSlow;
  assert.deepEqual([...h.edit.draft.members], FIVE, "stale out-of-order response must not revert newer state");
});

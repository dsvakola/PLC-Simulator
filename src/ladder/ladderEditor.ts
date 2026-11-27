// The rung editor of the Allen-Bradley-style family. Rungs are drawn between
// two power rails, numbered 0000, 0001 ..., inputs on the left and outputs at
// the right rail. A rung is a series of elements; a branch holds parallel
// paths. While the program runs, energised wires turn green and timers,
// counters and compares show their live values.
import type { AbDataView, AbElement, AbError, AbProgram, AbRung, ArgKind, InstructionDef } from "../api";
import { readBit, readWord } from "./live";

export interface LadderHooks {
  changed(): void;
  status(text: string, isError?: boolean): void;
  history(canUndo: boolean, canRedo: boolean): void;
  zoom(percent: number): void;
  /** Double-click or Enter on an instruction: its operands. */
  edit(rung: number, addr: number[]): void;
  /** Double-click on a rung's comment or number. */
  editRung(rung: number): void;
  /** Right-click: a menu for what is under the mouse. */
  menu(x: number, y: number): void;
}

/** What is selected: a whole rung, an element in it, or an empty path of a branch. */
export type Selection =
  | { rung: number; kind: "rung" }
  | { rung: number; kind: "element"; addr: number[] }
  | { rung: number; kind: "leg"; branch: number[]; path: number };

type Clip = { kind: "element"; el: AbElement } | { kind: "rung"; rung: AbRung };

// ---- Sizes (px at 100 %) ----
const GUTTER = 64;
const RAIL_PAD = 14;
const WIRE_Y = 46;
const CELL_W = 112;
const CELL_H = 74;
const BOX_W = 200;
const BOX_TOP = 30;
const BOX_ROW = 19;
const EMPTY_W = 92;
const EMPTY_H = 60;
const BRANCH_PAD = 14;
const MIN_WIDTH = 760;

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const isBox = (op: string): boolean => !["XIC", "XIO", "OTE", "OTL", "OTU", "ONS"].includes(op);

/** Sub-elements shown as lights on the right of a timer or counter box. */
const FLAGS: Record<string, string[]> = {
  TON: ["EN", "TT", "DN"],
  TOF: ["EN", "TT", "DN"],
  RTO: ["EN", "TT", "DN"],
  CTU: ["CU", "DN", "OV"],
  CTD: ["CD", "DN", "UN"],
};

interface Size {
  w: number;
  h: number;
}

function boxHeight(def: InstructionDef | undefined): number {
  return BOX_TOP + 22 + BOX_ROW * (def?.args.length ?? 1) + 10;
}

const lastOf = (a: number[]): number => a[a.length - 1] ?? 0;
const rungEls = (p: AbProgram, r: number): AbElement[] => p.rungs[r]?.elements ?? [];

export function cloneProgram(p: AbProgram): AbProgram {
  return JSON.parse(JSON.stringify(p)) as AbProgram;
}

/** Number of elements in reading order (as the controller counts them). */
function countElements(els: AbElement[]): number {
  let n = 0;
  for (const e of els) n += e.k === "ins" ? 1 : 1 + e.paths.reduce((s, p) => s + countElements(p), 0);
  return n;
}

export class LadderEditor {
  program: AbProgram = { rungs: [], symbols: {}, tags: {} };
  private defs = new Map<string, InstructionDef>();
  private sel: Selection | null = null;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private zoomLevel = 1;
  private live: AbDataView | null = null;
  private errors: AbError[] = [];
  private clip: Clip | null = null;
  private readonly inner: HTMLElement;
  private sizeCache = new Map<AbElement, Size>();

  constructor(
    private readonly host: HTMLElement,
    private readonly hooks: LadderHooks,
  ) {
    this.inner = document.createElement("div");
    this.inner.className = "ld-inner";
    host.appendChild(this.inner);
    host.tabIndex = 0;
    host.addEventListener("pointerdown", (e) => this.onDown(e));
    host.addEventListener("dblclick", (e) => this.onDouble(e));
    host.addEventListener("contextmenu", (e) => {
      this.onDown(e as PointerEvent);
      e.preventDefault();
      this.hooks.menu(e.clientX, e.clientY);
    });
    host.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.editSelected();
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const r = this.sel?.rung ?? -1;
        const n = Math.max(0, Math.min(this.program.rungs.length - 1, r + (e.key === "ArrowUp" ? -1 : 1)));
        if (this.program.rungs.length > 0) this.select({ rung: n, kind: "rung" });
      } else return;
      e.preventDefault();
    });
    host.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        this.zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
      },
      { passive: false },
    );
    new ResizeObserver(() => this.render()).observe(host);
  }

  setInstructionSet(defs: InstructionDef[]): void {
    this.defs = new Map(defs.map((d) => [d.op, d]));
    this.render();
  }

  def(op: string): InstructionDef | undefined {
    return this.defs.get(op);
  }

  setProgram(p: AbProgram): void {
    this.program = p;
    this.sel = p.rungs.length > 0 ? { rung: 0, kind: "rung" } : null;
    this.undoStack = [];
    this.redoStack = [];
    this.errors = [];
    this.live = null;
    this.hooks.history(false, false);
    this.render();
  }

  // ----- Editing with undo -----

  private commit(change: (p: AbProgram) => void, sel?: Selection | null): void {
    const before = JSON.stringify(this.program);
    const next = cloneProgram(this.program);
    change(next);
    if (JSON.stringify(next) === before) return;
    this.undoStack.push(before);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    // Keep the same object, so the project that holds it sees the change.
    Object.assign(this.program, next);
    if (sel !== undefined) this.sel = sel;
    this.fixSelection();
    this.hooks.history(true, false);
    this.render();
    this.hooks.changed();
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (prev === undefined) return;
    this.redoStack.push(JSON.stringify(this.program));
    Object.assign(this.program, JSON.parse(prev) as AbProgram);
    this.fixSelection();
    this.hooks.history(this.undoStack.length > 0, true);
    this.render();
    this.hooks.changed();
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push(JSON.stringify(this.program));
    Object.assign(this.program, JSON.parse(next) as AbProgram);
    this.fixSelection();
    this.hooks.history(true, this.redoStack.length > 0);
    this.render();
    this.hooks.changed();
  }

  private fixSelection(): void {
    const s = this.sel;
    if (!s) return;
    const n = this.program.rungs.length;
    if (n === 0) {
      this.sel = null;
      return;
    }
    if (s.rung >= n) {
      this.sel = { rung: n - 1, kind: "rung" };
      return;
    }
    const r = { elements: rungEls(this.program, s.rung) };
    if (s.kind === "element" && !this.elementAt(r.elements, s.addr)) this.sel = { rung: s.rung, kind: "rung" };
    if (s.kind === "leg") {
      const b = this.elementAt(r.elements, s.branch);
      if (!b || b.k !== "branch" || s.path >= b.paths.length) this.sel = { rung: s.rung, kind: "rung" };
    }
  }

  // ----- Addresses inside a rung -----

  /** The series that holds the element at `addr` (addr minus its last index). */
  private seriesOf(els: AbElement[], seriesAddr: number[]): AbElement[] | null {
    let cur = els;
    for (let k = 0; k < seriesAddr.length; k += 2) {
      const b = cur[seriesAddr[k] ?? -1];
      if (!b || b.k !== "branch") return null;
      const p = b.paths[seriesAddr[k + 1] ?? -1];
      if (!p) return null;
      cur = p;
    }
    return cur;
  }

  private elementAt(els: AbElement[], addr: number[]): AbElement | null {
    if (addr.length === 0) return null;
    const s = this.seriesOf(els, addr.slice(0, -1));
    return s?.[lastOf(addr)] ?? null;
  }

  /** A branch left with one path becomes that path again; branches with no paths go. */
  private normalize(els: AbElement[]): AbElement[] {
    const out: AbElement[] = [];
    for (const e of els) {
      if (e.k === "ins") {
        out.push(e);
        continue;
      }
      const paths = e.paths.map((p) => this.normalize(p));
      if (paths.length === 0) continue;
      if (paths.length === 1) out.push(...(paths[0] ?? []));
      else out.push({ k: "branch", paths });
    }
    return out;
  }

  private isOutputEl(e: AbElement): boolean {
    if (e.k === "ins") return this.defs.get(e.op)?.output ?? false;
    return e.paths.some((p) => p.some((x) => this.isOutputEl(x)));
  }

  // ----- Selection -----

  get selection(): Selection | null {
    return this.sel;
  }

  select(s: Selection | null): void {
    this.sel = s;
    this.render();
  }

  get hasSelection(): boolean {
    return this.sel !== null;
  }

  get canCopy(): boolean {
    return this.sel !== null && this.sel.kind !== "leg";
  }

  get canPaste(): boolean {
    return this.clip !== null;
  }

  /** The selected instruction, if one is selected. */
  selectedInstruction(): { rung: number; addr: number[]; el: Extract<AbElement, { k: "ins" }> } | null {
    const s = this.sel;
    if (!s || s.kind !== "element") return null;
    const el = this.elementAt(this.program.rungs[s.rung]?.elements ?? [], s.addr);
    return el && el.k === "ins" ? { rung: s.rung, addr: s.addr, el } : null;
  }

  editSelected(): void {
    const s = this.sel;
    if (!s) return;
    if (s.kind === "rung") this.hooks.editRung(s.rung);
    else if (s.kind === "element") {
      const el = this.elementAt(rungEls(this.program, s.rung), s.addr);
      if (el?.k === "ins") this.hooks.edit(s.rung, s.addr);
    }
  }

  // ----- Commands -----

  /** A new instruction with sensible starting operands. */
  newInstruction(op: string): AbElement {
    const def = this.defs.get(op);
    const used = (file: string): number => {
      const all = JSON.stringify(this.program.rungs);
      for (let k = 0; k < 40; k++) if (!all.includes(`"${file}:${k}"`)) return k;
      return 0;
    };
    const args = (def?.args ?? []).map(([, kind]): string => {
      switch (kind) {
        case "timer":
          return `T4:${used("T4")}`;
        case "counter":
          return `C5:${used("C5")}`;
        case "timeBase":
          return "0.01";
        default:
          return "";
      }
    });
    // Preset and accumulated value of timers and counters.
    if (def && (def.group === "Timer" || op === "CTU" || op === "CTD")) {
      const pi = def.args.findIndex(([n]) => n === "Preset");
      const ai = def.args.findIndex(([n]) => n === "Accum");
      if (pi >= 0) args[pi] = def.group === "Timer" ? "100" : "10";
      if (ai >= 0) args[ai] = "0";
    }
    return { k: "ins", op, args };
  }

  /** Puts an element where the selection says: after the selected element,
   *  into a selected empty path, or into the selected rung (inputs before
   *  its outputs, outputs at the end). Returns where it went. */
  insert(el: AbElement): void {
    const output = this.isOutputEl(el);
    let s = this.sel;
    if (this.program.rungs.length === 0 || !s) {
      this.commit((p) => {
        p.rungs.push({ comment: "", elements: [el] });
      }, { rung: this.program.rungs.length, kind: "element", addr: [0] });
      return;
    }
    if (s.kind === "leg") {
      const { rung, branch, path } = s;
      this.commit((p) => {
        const b = this.elementAt(rungEls(p, rung), branch);
        if (b?.k === "branch") b.paths[path]?.push(el);
      }, { rung, kind: "element", addr: [...branch, path, 0] });
      return;
    }
    if (s.kind === "element") {
      const { rung, addr } = s;
      const series = this.seriesOf(rungEls(this.program, rung), addr.slice(0, -1));
      const cur = this.elementAt(rungEls(this.program, rung), addr);
      if (series && cur) {
        // An input after an output goes in front of the output instead.
        const at = !output && this.isOutputEl(cur) ? lastOf(addr) : lastOf(addr) + 1;
        this.commit((p) => {
          this.seriesOf(rungEls(p, rung), addr.slice(0, -1))?.splice(at, 0, el);
        }, { rung, kind: "element", addr: [...addr.slice(0, -1), at] });
        return;
      }
      s = { rung, kind: "rung" };
    }
    const rung = s.rung;
    const els = rungEls(this.program, rung);
    const firstOut = els.findIndex((e) => this.isOutputEl(e));
    const at = output || firstOut < 0 ? els.length : firstOut;
    this.commit((p) => {
      rungEls(p, rung).splice(at, 0, el);
    }, { rung, kind: "element", addr: [at] });
  }

  /** A new empty rung after the selected one (or at the end). */
  newRung(): void {
    const at = this.sel ? this.sel.rung + 1 : this.program.rungs.length;
    this.commit((p) => {
      p.rungs.splice(at, 0, { comment: "", elements: [] });
    }, { rung: at, kind: "rung" });
  }

  /** Puts a branch around the selected element, or a new empty branch in the rung. */
  addBranch(): void {
    const s = this.sel;
    if (!s) {
      this.hooks.status("Select an instruction first: the branch goes around it.", true);
      return;
    }
    if (s.kind === "element") {
      const { rung, addr } = s;
      const idx = lastOf(addr);
      this.commit((p) => {
        const series = this.seriesOf(rungEls(p, rung), addr.slice(0, -1));
        const el = series?.[idx];
        if (series && el) series[idx] = { k: "branch", paths: [[el], []] };
      }, { rung, kind: "leg", branch: addr, path: 1 });
      this.hooks.status("Branch added. Now add an instruction to its empty lower path.");
      return;
    }
    if (s.kind === "rung") {
      const rung = s.rung;
      const els = rungEls(this.program, rung);
      const firstOut = els.findIndex((e) => this.isOutputEl(e));
      const at = firstOut < 0 ? els.length : firstOut;
      this.commit((p) => {
        rungEls(p, rung).splice(at, 0, { k: "branch", paths: [[], []] });
      }, { rung, kind: "leg", branch: [at], path: 0 });
      return;
    }
    this.hooks.status("Select an instruction first: the branch goes around it.", true);
  }

  /** Adds another parallel path to the branch the selection is in. */
  addPath(): void {
    const s = this.sel;
    if (!s || s.kind === "rung") {
      this.hooks.status("Select an instruction inside a branch, or a branch, first.", true);
      return;
    }
    let branch: number[] | null = null;
    if (s.kind === "leg") branch = s.branch;
    else {
      const el = this.elementAt(rungEls(this.program, s.rung), s.addr);
      if (el?.k === "branch") branch = s.addr;
      else if (s.addr.length >= 3) branch = s.addr.slice(0, -2);
    }
    if (!branch) {
      this.hooks.status("This instruction is not in a branch. Use Branch to put one around it.", true);
      return;
    }
    const b = branch;
    const rung = s.rung;
    const n = (this.elementAt(rungEls(this.program, rung), b) as Extract<AbElement, { k: "branch" }>).paths.length;
    this.commit((p) => {
      const x = this.elementAt(rungEls(p, rung), b);
      if (x?.k === "branch") x.paths.push([]);
    }, { rung, kind: "leg", branch: b, path: n });
  }

  deleteSelection(): void {
    const s = this.sel;
    if (!s) return;
    if (s.kind === "rung") {
      const rung = s.rung;
      this.commit((p) => {
        p.rungs.splice(rung, 1);
      }, this.program.rungs.length > 1 ? { rung: Math.max(0, rung - 1), kind: "rung" } : null);
      this.hooks.status("Rung deleted. Ctrl+Z brings it back.");
      return;
    }
    const rung = s.rung;
    if (s.kind === "leg") {
      const { branch, path } = s;
      this.commit((p) => {
        const b = this.elementAt(rungEls(p, rung), branch);
        if (b?.k === "branch") b.paths.splice(path, 1);
        {
        const rr = p.rungs[rung];
        if (rr) rr.elements = this.normalize(rr.elements);
      }
      }, { rung, kind: "rung" });
      return;
    }
    const addr = s.addr;
    this.commit((p) => {
      this.seriesOf(rungEls(p, rung), addr.slice(0, -1))?.splice(lastOf(addr), 1);
      {
        const rr = p.rungs[rung];
        if (rr) rr.elements = this.normalize(rr.elements);
      }
    }, { rung, kind: "rung" });
  }

  moveRung(dir: -1 | 1): void {
    const s = this.sel;
    if (!s) return;
    const to = s.rung + dir;
    if (to < 0 || to >= this.program.rungs.length) return;
    const from = s.rung;
    this.commit((p) => {
      const [r] = p.rungs.splice(from, 1);
      if (r) p.rungs.splice(to, 0, r);
    }, { rung: to, kind: "rung" });
  }

  /** Changes one instruction's operands (and the name of its first address). */
  setInstruction(rung: number, addr: number[], args: string[], symbol?: { address: string; name: string }): void {
    this.commit((p) => {
      const el = this.elementAt(rungEls(p, rung), addr);
      if (el?.k === "ins") el.args = args;
      if (symbol && symbol.address) {
        const key = symbol.address.trim().toUpperCase();
        if (symbol.name.trim()) p.symbols[key] = symbol.name.trim();
        else delete p.symbols[key];
      }
    });
  }

  setRungComment(rung: number, comment: string): void {
    this.commit((p) => {
      if (p.rungs[rung]) p.rungs[rung].comment = comment;
    });
  }

  setRungElements(rung: number, elements: AbElement[]): void {
    this.commit((p) => {
      const r = p.rungs[rung];
      if (r) r.elements = elements;
    }, { rung, kind: "rung" });
  }

  copy(): void {
    const s = this.sel;
    if (!s || s.kind === "leg") return;
    if (s.kind === "rung") this.clip = { kind: "rung", rung: JSON.parse(JSON.stringify(this.program.rungs[s.rung])) as AbRung };
    else {
      const el = this.elementAt(rungEls(this.program, s.rung), s.addr);
      if (el) this.clip = { kind: "element", el: JSON.parse(JSON.stringify(el)) as AbElement };
    }
    this.hooks.status(this.clip?.kind === "rung" ? "Rung copied." : "Instruction copied.");
  }

  cut(): void {
    this.copy();
    this.deleteSelection();
  }

  paste(): void {
    const c = this.clip;
    if (!c) return;
    if (c.kind === "element") {
      this.insert(JSON.parse(JSON.stringify(c.el)) as AbElement);
      return;
    }
    const at = this.sel ? this.sel.rung + 1 : this.program.rungs.length;
    this.commit((p) => {
      p.rungs.splice(at, 0, JSON.parse(JSON.stringify(c.rung)) as AbRung);
    }, { rung: at, kind: "rung" });
  }

  cancelDrag(): void {
    // Nothing is dragged in the rung editor.
  }

  // ----- Errors and live values -----

  setErrors(errors: AbError[]): void {
    this.errors = errors;
    this.render();
  }

  setLive(v: AbDataView | null): void {
    this.live = v;
    this.render();
  }

  // ----- Zoom -----

  zoomBy(f: number): void {
    this.setZoom(this.zoomLevel * f);
  }

  setZoom(z: number): void {
    this.zoomLevel = Math.min(3, Math.max(0.4, z));
    this.inner.style.zoom = String(this.zoomLevel);
    this.hooks.zoom(Math.round(this.zoomLevel * 100));
    this.render();
  }

  fit(): void {
    const widest = Math.max(MIN_WIDTH, ...this.program.rungs.map((r) => this.contentWidth(r)));
    const avail = this.host.clientWidth - 24;
    if (avail > 0) this.setZoom(Math.min(1.5, avail / widest));
  }

  // ----- Mouse -----

  private onDown(e: PointerEvent): void {
    if (e.button !== 0 && e.button !== 2) return;
    this.host.focus({ preventScroll: true });
    const t = e.target as Element;
    const el = t.closest<SVGElement | HTMLElement>("[data-sel]");
    if (!el) return;
    const s = JSON.parse(el.dataset.sel ?? "null") as Selection | null;
    if (s) this.select(s);
  }

  private onDouble(e: MouseEvent): void {
    const t = e.target as Element;
    if (t.closest(".ld-comment, .ld-num")) {
      const r = Number(t.closest<HTMLElement>("[data-rung]")?.dataset.rung);
      if (Number.isFinite(r)) this.hooks.editRung(r);
      return;
    }
    this.editSelected();
  }

  // ----- Measuring -----

  private size(e: AbElement): Size {
    const c = this.sizeCache.get(e);
    if (c) return c;
    let s: Size;
    if (e.k === "ins") {
      s = isBox(e.op) ? { w: BOX_W + 40, h: BOX_TOP + boxHeight(this.defs.get(e.op)) + 12 } : { w: CELL_W, h: CELL_H };
    } else {
      const ps = e.paths.map((p) => this.seriesSize(p));
      s = {
        w: Math.max(EMPTY_W, ...ps.map((p) => p.w)) + 2 * BRANCH_PAD,
        h: ps.reduce((a, p) => a + p.h, 0),
      };
    }
    this.sizeCache.set(e, s);
    return s;
  }

  private seriesSize(els: AbElement[]): Size {
    if (els.length === 0) return { w: EMPTY_W, h: EMPTY_H };
    let w = 0;
    let h = 0;
    for (const e of els) {
      const s = this.size(e);
      w += s.w;
      h = Math.max(h, s.h);
    }
    return { w, h };
  }

  private contentWidth(r: AbRung): number {
    return GUTTER + 2 * RAIL_PAD + this.seriesSize(r.elements).w + 30;
  }

  // ----- Drawing -----

  private symbolOf(address: string): string {
    return this.program.symbols[address.trim().toUpperCase()] ?? "";
  }

  render(): void {
    this.sizeCache = new Map();
    const width = Math.max(MIN_WIDTH, (this.host.clientWidth - 8) / this.zoomLevel, ...this.program.rungs.map((r) => this.contentWidth(r)));
    const parts: string[] = [];
    this.program.rungs.forEach((r, i) => parts.push(this.rungHtml(r, i, width)));
    const endSel = JSON.stringify(null);
    parts.push(
      `<div class="ld-rung ld-end" data-sel='${endSel}'><svg width="${width}" height="40" class="ld-svg">` +
        `<text x="${GUTTER - 10}" y="25" class="ld-num" text-anchor="end">${String(this.program.rungs.length).padStart(4, "0")}</text>` +
        `<line x1="${GUTTER}" y1="0" x2="${GUTTER}" y2="40" class="ld-rail"/><line x1="${width - 2}" y1="0" x2="${width - 2}" y2="40" class="ld-rail"/>` +
        `<rect x="${width / 2 - 40}" y="10" width="80" height="22" rx="4" class="ld-endbox"/><text x="${width / 2}" y="26" text-anchor="middle" class="ld-endtext">END</text></svg></div>`,
    );
    if (this.program.rungs.length === 0) {
      parts.unshift(
        `<div class="ld-empty">The program has no rungs yet. Click an instruction on the left (for example XIC) to start the first rung, or press "New rung".</div>`,
      );
    }
    this.inner.innerHTML = parts.join("");
  }

  private rungHtml(r: AbRung, ri: number, width: number): string {
    const errs = this.errors.filter((e) => e.rung === ri);
    const bad = new Set(errs.map((e) => e.element).filter((x): x is number => x !== null));
    const rungErr = errs.filter((e) => e.element === null);
    const flow = this.live?.flow[ri] ?? null;
    const size = this.seriesSize(r.elements);
    const h = Math.max(CELL_H, size.h) + 8;
    const selected = this.sel?.rung === ri;
    const rungSel = JSON.stringify({ rung: ri, kind: "rung" } satisfies Selection);
    const ctx: DrawCtx = { ri, at: 0, flow, bad, parts: [] };
    const x0 = GUTTER + RAIL_PAD;
    const right = width - 2;
    // Inputs from the left; outputs end at the right rail.
    const firstOut = r.elements.findIndex((e) => this.isOutputEl(e));
    const inputs = firstOut < 0 ? r.elements : r.elements.slice(0, firstOut);
    const outputs = firstOut < 0 ? [] : r.elements.slice(firstOut);
    const outW = this.seriesSize(outputs).w * (outputs.length > 0 ? 1 : 0);
    const running = this.live !== null;
    ctx.parts.push(this.wire(GUTTER, x0, WIRE_Y, running));
    let p = this.drawSeries(inputs, x0, 0, running, ctx, [], 0);
    const xIn = x0 + (inputs.length > 0 ? this.seriesSize(inputs).w : 0);
    const xOut = right - RAIL_PAD - outW;
    ctx.parts.push(this.wire(xIn, xOut, WIRE_Y, running && p));
    if (outputs.length > 0) p = this.drawSeries(outputs, xOut, 0, p, ctx, [], firstOut);
    ctx.parts.push(this.wire(right - RAIL_PAD, right, WIRE_Y, running && (outputs.length > 0 ? p : false)));
    const rails =
      `<line x1="${GUTTER}" y1="0" x2="${GUTTER}" y2="${h}" class="ld-rail"/>` + `<line x1="${right}" y1="0" x2="${right}" y2="${h}" class="ld-rail"/>`;
    const num = `<text x="${GUTTER - 10}" y="${WIRE_Y + 5}" class="ld-num${rungErr.length > 0 || bad.size > 0 ? " bad" : ""}" text-anchor="end" data-sel='${rungSel}'>${String(ri).padStart(4, "0")}</text>`;
    const hit = `<rect x="0" y="0" width="${width}" height="${h}" class="ld-hit" data-sel='${rungSel}'/>`;
    const comment = r.comment.trim()
      ? `<div class="ld-comment" data-sel='${rungSel}' title="Double-click to change the rung comment">${esc(r.comment)}</div>`
      : selected
        ? `<div class="ld-comment ld-comment-empty" data-sel='${rungSel}'>Double-click to write a comment for this rung</div>`
        : "";
    const errText = errs.length > 0 ? `<div class="ld-errors">${errs.map((e) => `<div>${esc(e.message)}</div>`).join("")}</div>` : "";
    const selRung = selected && this.sel?.kind === "rung";
    return (
      `<div class="ld-rung${selRung ? " selected" : ""}" data-rung="${ri}" style="width:${width}px">${comment}` +
      `<svg class="ld-svg" width="${width}" height="${h}" role="img" aria-label="Rung ${ri}">${hit}${rails}${num}${ctx.parts.join("")}</svg>${errText}</div>`
    );
  }

  private wire(x1: number, x2: number, y: number, on: boolean): string {
    if (x2 <= x1) return "";
    return `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" class="ld-wire${on ? " on" : ""}"/>`;
  }

  /** Draws a series from (x, y); `pin` is the power coming in. Returns the power going out. */
  private drawSeries(els: AbElement[], x: number, y: number, pin: boolean, ctx: DrawCtx, series: number[], first: number): boolean {
    let p = pin;
    els.forEach((e, k) => {
      const addr = [...series, first + k];
      p = this.drawElement(e, x, y, p, ctx, addr);
      x += this.size(e).w;
    });
    return p;
  }

  private selected(rung: number, addr: number[]): boolean {
    const s = this.sel;
    return s !== null && s.kind === "element" && s.rung === rung && s.addr.join(",") === addr.join(",");
  }

  private drawElement(e: AbElement, x: number, y: number, pin: boolean, ctx: DrawCtx, addr: number[]): boolean {
    const at = ctx.at++;
    const running = ctx.flow !== null;
    const out = running ? (ctx.flow?.[at] ?? false) : false;
    const size = this.size(e);
    const sel = JSON.stringify({ rung: ctx.ri, kind: "element", addr } satisfies Selection);
    const isSel = this.selected(ctx.ri, addr);
    const bad = ctx.bad.has(at);
    if (e.k === "branch") {
      const inner = size.w - 2 * BRANCH_PAD;
      let py = y;
      const wy: number[] = [];
      e.paths.forEach((path, pi) => {
        const ps = this.seriesSize(path);
        const wyp = py + WIRE_Y;
        wy.push(wyp);
        ctx.parts.push(this.wire(x, x + BRANCH_PAD, wyp, running && pin));
        if (path.length === 0) {
          const legSel = JSON.stringify({ rung: ctx.ri, kind: "leg", branch: addr, path: pi } satisfies Selection);
          const s = this.sel;
          const on = s !== null && s.kind === "leg" && s.rung === ctx.ri && s.path === pi && s.branch.join(",") === addr.join(",");
          ctx.parts.push(this.wire(x + BRANCH_PAD, x + size.w - BRANCH_PAD, wyp, running && pin));
          ctx.parts.push(
            `<g data-sel='${legSel}' class="ld-leg${on ? " selected" : ""}"><rect x="${x + BRANCH_PAD + 8}" y="${wyp - 16}" width="${inner - 16}" height="32" rx="5"/>` +
              `<text x="${x + BRANCH_PAD + inner / 2}" y="${wyp + 5}" text-anchor="middle">${on ? "add here" : "empty"}</text></g>`,
          );
        } else {
          const po = this.drawSeries(path, x + BRANCH_PAD, py, running && pin, ctx, [...addr, pi], 0);
          ctx.parts.push(this.wire(x + BRANCH_PAD + ps.w, x + size.w - BRANCH_PAD, wyp, running && po));
          ctx.parts.push(this.wire(x + size.w - BRANCH_PAD, x + size.w, wyp, running && po));
        }
        if (path.length === 0) ctx.parts.push(this.wire(x + size.w - BRANCH_PAD, x + size.w, wyp, running && pin));
        py += ps.h;
      });
      const top = wy[0] ?? y + WIRE_Y;
      const bottom = wy[wy.length - 1] ?? top;
      ctx.parts.push(
        `<line x1="${x}" y1="${top}" x2="${x}" y2="${bottom}" class="ld-wire${running && pin ? " on" : ""}"/>` +
          `<line x1="${x + size.w}" y1="${top}" x2="${x + size.w}" y2="${bottom}" class="ld-wire${out ? " on" : ""}"/>`,
      );
      if (isSel || bad) {
        ctx.parts.push(`<rect x="${x - 4}" y="${y + 4}" width="${size.w + 8}" height="${size.h - 6}" rx="6" class="ld-sel${bad ? " bad" : ""}${isSel ? "" : " quiet"}"/>`);
      }
      // A thin hit area on the branch's left rail selects the whole branch.
      ctx.parts.push(`<rect x="${x - 5}" y="${top - 6}" width="10" height="${bottom - top + 12}" class="ld-hit-el" data-sel='${sel}'/>`);
      return out;
    }

    const def = this.defs.get(e.op);
    const parts = ctx.parts;
    const hitH = isBox(e.op) ? size.h - 6 : CELL_H - 4;
    parts.push(`<g class="ld-el${isSel ? " selected" : ""}${bad ? " bad" : ""}" data-sel='${sel}'>`);
    parts.push(`<rect x="${x + 2}" y="${y + 2}" width="${size.w - 4}" height="${hitH}" rx="6" class="ld-el-bg"/>`);
    const wy = y + WIRE_Y;
    const arg0 = e.args[0] ?? "";
    const truth = this.live && arg0 ? readBit(arg0, this.live) : null;
    if (!isBox(e.op)) {
      const cx = x + CELL_W / 2;
      const lead = e.op === "XIC" || e.op === "XIO" || e.op === "ONS" ? 9 : 15;
      parts.push(this.wire(x, cx - lead, wy, running && pin));
      parts.push(this.wire(cx + lead, x + CELL_W, wy, out));
      const sym = this.symbolOf(arg0);
      if (sym) parts.push(`<text x="${cx}" y="${y + 14}" text-anchor="middle" class="ld-symbol">${esc(sym.length > 16 ? `${sym.slice(0, 15)}…` : sym)}</text>`);
      parts.push(`<text x="${cx}" y="${y + 29}" text-anchor="middle" class="ld-addr${arg0 ? "" : " missing"}">${esc(arg0 || "?")}</text>`);
      const hot = truth !== null && (e.op === "XIO" ? !truth : e.op === "OTE" || e.op === "OTL" || e.op === "OTU" ? truth : e.op === "ONS" ? out : truth);
      if (hot) parts.push(`<rect x="${cx - 15}" y="${wy - 13}" width="30" height="26" rx="3" class="ld-true"/>`);
      if (e.op === "XIC" || e.op === "XIO" || e.op === "ONS") {
        parts.push(`<path d="M${cx - 9} ${wy - 12}v24M${cx + 9} ${wy - 12}v24" class="ld-sym"/>`);
        if (e.op === "XIO") parts.push(`<path d="M${cx - 6} ${wy + 10}L${cx + 6} ${wy - 10}" class="ld-sym"/>`);
        if (e.op === "ONS") parts.push(`<text x="${cx}" y="${wy + 26}" text-anchor="middle" class="ld-tag">ONS</text>`);
      } else {
        parts.push(`<path d="M${cx - 7} ${wy - 12}q-16 12 0 24M${cx + 7} ${wy - 12}q16 12 0 24" class="ld-sym"/>`);
        const letter = e.op === "OTL" ? "L" : e.op === "OTU" ? "U" : "";
        if (letter) parts.push(`<text x="${cx}" y="${wy + 5}" text-anchor="middle" class="ld-letter">${letter}</text>`);
      }
      parts.push(`<text x="${cx}" y="${y + CELL_H - 2}" text-anchor="middle" class="ld-op">${e.op}</text>`);
      parts.push("</g>");
      return running ? out : false;
    }

    // A box instruction.
    const bx = x + 20;
    const by = y + BOX_TOP;
    const bh = boxHeight(def);
    parts.push(this.wire(x, bx, wy, running && pin));
    parts.push(this.wire(bx + BOX_W, x + size.w, wy, out));
    parts.push(`<rect x="${bx}" y="${by}" width="${BOX_W}" height="${bh}" rx="4" class="ld-box${running && pin ? " on" : ""}"/>`);
    parts.push(`<text x="${bx + 10}" y="${by + 17}" class="ld-box-op">${e.op}</text>`);
    parts.push(`<text x="${bx + 52}" y="${by + 17}" class="ld-box-name">${esc(def?.name ?? "")}</text>`);
    const flags = FLAGS[e.op] ?? [];
    const valueX = bx + BOX_W - (flags.length > 0 ? 50 : 10);
    (def?.args ?? []).forEach(([name, kind], k) => {
      const ry = by + 22 + BOX_ROW * (k + 1);
      const v = e.args[k] ?? "";
      parts.push(`<text x="${bx + 10}" y="${ry}" class="ld-box-label">${esc(name)}</text>`);
      let shown = v || "?";
      if (this.live && (name === "Accum" || name === "Preset")) {
        const live = this.liveOfElement(e, name);
        if (live !== null) shown = String(live);
      }
      parts.push(`<text x="${valueX}" y="${ry}" text-anchor="end" class="ld-box-value${v ? "" : " missing"}">${esc(shown)}</text>`);
      if (this.live && (kind === "source" || kind === "dest") && v && !/^-?\d+$/.test(v.trim())) {
        const w = readWord(v, this.live);
        if (w !== null) parts.push(`<text x="${valueX}" y="${ry + 11}" text-anchor="end" class="ld-box-live">${w}</text>`);
      }
    });
    flags.forEach((f, k) => {
      const on = this.live ? readBit(`${arg0}.${f}`, this.live) === true : false;
      const fy = by + 8 + k * 22;
      parts.push(`<rect x="${bx + BOX_W - 38}" y="${fy}" width="32" height="17" rx="3" class="ld-flag${on ? " on" : ""}"/>`);
      parts.push(`<text x="${bx + BOX_W - 22}" y="${fy + 13}" text-anchor="middle" class="ld-flag-text">${f}</text>`);
    });
    parts.push("</g>");
    return running ? out : false;
  }

  /** Live preset or accumulated value of a timer or counter box. */
  private liveOfElement(e: Extract<AbElement, { k: "ins" }>, name: string): number | null {
    if (!this.live) return null;
    const a = (e.args[0] ?? "").trim().toUpperCase();
    return readWord(`${a}.${name === "Accum" ? "ACC" : "PRE"}`, this.live);
  }

  /** The kinds of the operands of an instruction, for the dialog. */
  argKinds(op: string): Array<[string, ArgKind]> {
    return this.defs.get(op)?.args ?? [];
  }

  /** Number of elements in a rung, for the error list. */
  static elementCount(r: AbRung): number {
    return countElements(r.elements);
  }

  /** Finds the address of the element numbered `n` in reading order. */
  static addrOf(els: AbElement[], n: number): number[] | null {
    let k = 0;
    const walk = (series: AbElement[], prefix: number[]): number[] | null => {
      for (let i = 0; i < series.length; i++) {
        const e = series[i];
        if (!e) continue;
        const addr = [...prefix, i];
        if (k === n) return addr;
        k++;
        if (e.k === "branch") {
          for (let p = 0; p < e.paths.length; p++) {
            const r = walk(e.paths[p] ?? [], [...addr, p]);
            if (r) return r;
          }
        }
      }
      return null;
    };
    return walk(els, []);
  }
}

interface DrawCtx {
  ri: number;
  /** Next element number in reading order. */
  at: number;
  flow: boolean[] | null;
  bad: Set<number>;
  parts: string[];
}

// The Data monitor under the ladder: a live table of the timers, counters,
// bits, numbers and inputs/outputs of the Allen-Bradley-style controller.
// A B3 bit (the first 27) and an N7 number (the first 16) can be changed
// while the program runs; they are the SCADA points M1 to M27 and AM1 to AM16.
import { resolvedText } from "./tags";
import type { AbDataView, AbProgram } from "../api";

type TabId = "timers" | "counters" | "bits" | "numbers" | "io";

const TABS: [TabId, string][] = [
  ["timers", "Timers T4"],
  ["counters", "Counters C5"],
  ["bits", "Bits B3"],
  ["numbers", "Numbers N7"],
  ["io", "Inputs and outputs"],
];

/** The bits B3/0 to B3/26 can be written (SCADA points M1 to M27). */
const WRITABLE_BITS = 27;
/** N7:0 to N7:15 can be written (SCADA points AM1 to AM16). */
const WRITABLE_NUMBERS = 16;

export interface DataMonitorHooks {
  /** Switch the bit B3/n on or off. */
  setBit(n: number, on: boolean): void;
  /** Ask for a new value of N7:n and write it. */
  setNumber(n: number, current: number): void;
}

interface Used {
  timers: Set<number>;
  counters: Set<number>;
  words: Set<number>;
  numbers: Set<number>;
}

const lamp = (on: boolean, label: string): string =>
  `<span class="dm-lamp${on ? " on" : ""}" title="${label}">${label}</span>`;

const num = (v: number): string => String(v);

export class DataMonitor {
  private tab: TabId = "timers";
  private showAll = false;
  private open = true;
  private picked = false;
  private view: AbDataView | null = null;
  private used: Used = { timers: new Set(), counters: new Set(), words: new Set(), numbers: new Set() };
  private last = "";
  private readonly head: HTMLElement;
  private readonly body: HTMLElement;

  constructor(
    private readonly host: HTMLElement,
    private readonly hooks: DataMonitorHooks,
  ) {
    try {
      this.open = localStorage.getItem("dataMonitorOpen") !== "false";
    } catch {
      // Not stored: it stays open.
    }
    host.classList.add("data-monitor");
    host.innerHTML = `<div class="dm-head"></div><div class="dm-body" role="region" aria-live="off"></div>`;
    this.head = host.querySelector(".dm-head") as HTMLElement;
    this.body = host.querySelector(".dm-body") as HTMLElement;
    host.addEventListener("click", (e) => this.click(e));
    this.render(true);
  }

  /** Reads which addresses the program uses, so the tables list only those. */
  setProgram(p: AbProgram, fresh = false): void {
    if (fresh) this.picked = false;
    const text = JSON.stringify(p) + resolvedText(p);
    const collect = (re: RegExp, into: Set<number>, f: (m: RegExpExecArray) => number): void => {
      into.clear();
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) into.add(f(m));
    };
    collect(/T4:(\d+)/g, this.used.timers, (m) => Number(m[1]));
    collect(/C5:(\d+)/g, this.used.counters, (m) => Number(m[1]));
    collect(/N7:(\d+)/g, this.used.numbers, (m) => Number(m[1]));
    this.used.words.clear();
    for (const re of [/B3:(\d+)/g, /B3\/(\d+)/g]) {
      const bit = re.source.startsWith("B3/");
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) this.used.words.add(bit ? Math.floor(Number(m[1]) / 16) : Number(m[1]));
    }
    // Until a tab is chosen by hand, show the first one the program uses.
    if (!this.picked) {
      const has: [TabId, boolean][] = [
        ["timers", this.used.timers.size > 0],
        ["counters", this.used.counters.size > 0],
        ["bits", this.used.words.size > 0],
        ["numbers", this.used.numbers.size > 0],
      ];
      this.tab = has.find(([, yes]) => yes)?.[0] ?? "io";
    }
    this.render(true);
  }

  /** A frame of the running controller, or null when the simulation is stopped. */
  setView(v: AbDataView | null): void {
    this.view = v;
    this.render(false);
  }

  show(on: boolean): void {
    this.host.hidden = !on;
  }

  private click(e: Event): void {
    const t = e.target as HTMLElement;
    const tabBtn = t.closest<HTMLElement>("[data-tab]");
    if (tabBtn) {
      this.tab = tabBtn.dataset.tab as TabId;
      this.picked = true;
      this.render(true);
      return;
    }
    if (t.closest("[data-toggle]")) {
      this.open = !this.open;
      try {
        localStorage.setItem("dataMonitorOpen", String(this.open));
      } catch {
        // Not stored.
      }
      this.render(true);
      return;
    }
    if (t.matches("input[data-all]")) {
      this.showAll = !this.showAll;
      this.render(true);
      return;
    }
    const bit = t.closest<HTMLElement>("[data-bit]");
    if (bit && this.view) {
      const n = Number(bit.dataset.bit);
      const now = ((this.view.bits[Math.floor(n / 16)] ?? 0) >> (n % 16)) & 1;
      this.hooks.setBit(n + 1, now === 0);
      return;
    }
    const word = t.closest<HTMLElement>("[data-word]");
    if (word && this.view) {
      const n = Number(word.dataset.word);
      this.hooks.setNumber(n + 1, this.view.integers[n] ?? 0);
    }
  }

  private render(force: boolean): void {
    const running = this.view !== null;
    const tabs = TABS.map(
      ([id, name]) =>
        `<button type="button" class="dm-tab${id === this.tab ? " active" : ""}" data-tab="${id}">${name}</button>`,
    ).join("");
    const head =
      `<button type="button" class="dm-fold" data-toggle title="${this.open ? "Hide" : "Show"} the data monitor">${this.open ? "▾" : "▸"} Data monitor</button>` +
      (this.open
        ? `<span class="dm-tabs">${tabs}</span><label class="dm-all"><input type="checkbox" data-all ${this.showAll ? "checked" : ""}/> Show all</label>`
        : "") +
      `<span class="dm-state">${running ? "Live" : "Press Simulate to see the values"}</span>`;
    const body = this.open ? this.table() : "";
    const key = head + "|" + body;
    if (!force && key === this.last) return;
    this.last = key;
    this.head.innerHTML = head;
    this.body.innerHTML = body;
    this.body.hidden = !this.open;
  }

  private table(): string {
    const v = this.view;
    switch (this.tab) {
      case "timers": {
        const rows = this.indices(40, this.used.timers);
        if (rows.length === 0) return this.empty("The program uses no timers. Use Show all to list T4:0 to T4:39.");
        return `<table class="dm-table"><thead><tr><th>Timer</th><th>Bits</th><th>Preset</th><th>Accum</th><th>Time base</th></tr></thead><tbody>${rows
          .map((n) => {
            const t = v?.timers[n];
            return `<tr><th>T4:${n}</th><td>${t ? lamp(t.en, "EN") + lamp(t.tt, "TT") + lamp(t.dn, "DN") : "–"}</td><td>${t ? num(t.pre) : "–"}</td><td>${t ? num(t.acc) : "–"}</td><td>${t ? `${t.base / 1000} s` : "–"}</td></tr>`;
          })
          .join("")}</tbody></table>`;
      }
      case "counters": {
        const rows = this.indices(40, this.used.counters);
        if (rows.length === 0) return this.empty("The program uses no counters. Use Show all to list C5:0 to C5:39.");
        return `<table class="dm-table"><thead><tr><th>Counter</th><th>Bits</th><th>Preset</th><th>Accum</th></tr></thead><tbody>${rows
          .map((n) => {
            const c = v?.counters[n];
            return `<tr><th>C5:${n}</th><td>${c ? lamp(c.cu, "CU") + lamp(c.cd, "CD") + lamp(c.dn, "DN") + lamp(c.ov, "OV") + lamp(c.un, "UN") : "–"}</td><td>${c ? num(c.pre) : "–"}</td><td>${c ? num(c.acc) : "–"}</td></tr>`;
          })
          .join("")}</tbody></table>`;
      }
      case "bits": {
        const rows = this.indices(16, this.used.words);
        if (rows.length === 0) return this.empty("The program uses no B3 bits. Use Show all to list B3:0 to B3:15.");
        const head = Array.from({ length: 16 }, (_, b) => `<th>${15 - b}</th>`).join("");
        return `<table class="dm-table dm-bits"><thead><tr><th>Word</th>${head}</tr></thead><tbody>${rows
          .map((w) => {
            const word = v?.bits[w] ?? 0;
            const cells = Array.from({ length: 16 }, (_, k) => {
              const b = 15 - k;
              const n = w * 16 + b;
              const on = ((word >> b) & 1) === 1;
              const edit = v !== null && n < WRITABLE_BITS;
              return `<td><span class="dm-bit${on ? " on" : ""}${edit ? " edit" : ""}"${edit ? ` data-bit="${n}" title="B3/${n} (M${n + 1}): click to change"` : ` title="B3/${n}"`}>${v ? (on ? 1 : 0) : "·"}</span></td>`;
            }).join("");
            return `<tr><th>B3:${w}</th>${cells}</tr>`;
          })
          .join("")}</tbody></table><p class="dm-note">Click a bit from B3/0 to B3/26 to change it. They are the SCADA points M1 to M27.</p>`;
      }
      case "numbers": {
        const rows = this.indices(100, this.used.numbers);
        if (rows.length === 0) return this.empty("The program uses no N7 numbers. Use Show all to list N7:0 to N7:99.");
        return `<table class="dm-table"><thead><tr><th>Number</th><th>Value</th></tr></thead><tbody>${rows
          .map((n) => {
            const x = v?.integers[n];
            const edit = v !== null && n < WRITABLE_NUMBERS;
            return `<tr><th>N7:${n}</th><td>${x === undefined ? "–" : edit ? `<button type="button" class="dm-value" data-word="${n}" title="N7:${n} (AM${n + 1}): click to type a new value">${num(x)}</button>` : num(x)}</td></tr>`;
          })
          .join("")}</tbody></table><p class="dm-note">Click a value of N7:0 to N7:15 to type a new one. They are the SCADA points AM1 to AM16.</p>`;
      }
      default: {
        const bits = (word: number, count: number, name: string): string =>
          Array.from({ length: count }, (_, b) => `<span class="dm-io"><i class="dm-lamp${v && (word >> b) & 1 ? " on" : ""}">${b}</i><small>${name}/${b}</small></span>`).join("");
        const st = v?.status ?? [0, 0, 0];
        const flags = [
          ["C", 1],
          ["V", 2],
          ["Z", 4],
          ["S", 8],
        ] as const;
        return `<div class="dm-io-grid">
          <div><h4>Inputs I:0</h4><div class="dm-io-row">${bits(v?.input ?? 0, 8, "I:0")}</div></div>
          <div><h4>Outputs O:0</h4><div class="dm-io-row">${bits(v?.output ?? 0, 4, "O:0")}</div></div>
          <div><h4>Analog inputs</h4><div class="dm-vals"><span>I:1.0 <b>${v ? num(v.analog[0] ?? 0) : "–"}</b></span><span>I:1.1 <b>${v ? num(v.analog[1] ?? 0) : "–"}</b></span></div></div>
          <div><h4>Status S:0 (math flags)</h4><div class="dm-io-row">${flags.map(([n, m]) => lamp(v !== null && ((st[0] ?? 0) & m) !== 0, n)).join("")}</div></div>
          <div><h4>First scan S:1/15, clock S:4</h4><div class="dm-vals"><span>S:1/15 ${lamp(v !== null && (((st[1] ?? 0) >> 15) & 1) === 1, "1st")}</span><span>S:4 <b>${v ? num(st[2] ?? 0) : "–"}</b></span></div></div>
        </div>`;
      }
    }
  }

  private empty(text: string): string {
    return `<p class="dm-note">${text}</p>`;
  }

  /** The numbers 0 to count - 1 that are shown: all of them, or the ones the program uses. */
  private indices(count: number, used: Set<number>): number[] {
    const all = Array.from({ length: count }, (_, k) => k);
    return this.showAll ? all : all.filter((k) => used.has(k));
  }
}

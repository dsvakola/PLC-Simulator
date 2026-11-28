import "./styles.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import {
  abInstructionSet,
  abRungFromText,
  abRungToText,
  checkAb,
  simStartAb,
  type AbError,
  type Family,
  type InstructionDef,
  checkFbd,
  checkPanel,
  clearRecent,
  errorText,
  getAppInfo,
  getPanelLayout,
  getPrefs,
  newProject,
  openProject,
  openRecent,
  recentFiles,
  saveProject,
  setPrefs,
  checkScada,
  simAnalogMarker,
  remoteScreen,
  remoteStart,
  remoteStop,
  simClock,
  simMarker,
  simPause,
  simPress,
  simStart,
  simStop,
  simValue,
  startupProject,
  type Clock,
  type Diagram,
  type DiagramError,
  type OpenedProject,
  type Prefs,
  type Project,
  type RecentFile,
  type SimFrame,
} from "./api";
import { editBlock } from "./editor/blockDialogs";
import { FbdEditor } from "./editor/fbdEditor";
import { PALETTE, defaultLabel, findPaletteItem, type PaletteItem } from "./editor/model";
import { buildPalette } from "./editor/palette";
import { colorHex, WIRE_COLORS } from "./panel/draw";
import { editDevice, editFixed } from "./panel/panelDialogs";
import { PanelEditor } from "./panel/panelEditor";
import { buildDevicePalette } from "./panel/panelPalette";
import { setSounds } from "./panel/sound";
import { readMode, writeMode } from "./panel/inputMode";
import { ScadaEditor } from "./scada/scadaEditor";
import { editScadaItem } from "./scada/scadaDialogs";
import { KINDS, thumb as scadaThumb } from "./scada/scadaDraw";
import { showAbout } from "./ui/about";
import { ask, askForm, askNumber } from "./ui/confirm";
import { showHelp } from "./ui/help";
import { makeDialogsMovable } from "./ui/movable";
import { SimStrip } from "./ui/simStrip";
import { closeContextMenu, contextMenuOpen, showContextMenu } from "./ui/contextMenu";
import { icons } from "./ui/icons";
import { buildMenuBar, menuOpen, type MenuDef, type MenuItem } from "./ui/menu";
import appIconUrl from "./assets/app-icon.svg";
import { LadderEditor } from "./ladder/ladderEditor";
import { DataMonitor } from "./ladder/dataMonitor";
import { refreshTags, resolvedText } from "./ladder/tags";
import { editTags } from "./ladder/tagsDialog";
import { buildAbPalette, editInstruction } from "./ladder/ladderUi";

const appWindow = getCurrentWindow();

// ---------- State ----------

type Tab = "program" | "panel" | "scada";

const state = {
  project: null as Project | null,
  /** Where the project is saved; null for a new project. */
  path: null as string | null,
  name: "Untitled project",
  dirty: false,
  prefs: { theme: "light", showAddresses: true, showSymbols: true, curvyWires: false } as Prefs,
  recent: [] as RecentFile[],
  version: "",
  tab: "program" as Tab,
  /** Undo and redo buttons and zoom, kept for each tab. */
  history: { program: [false, false], panel: [false, false], scada: [false, false] } as Record<Tab, [boolean, boolean]>,
  zoom: { program: 100, panel: 100, scada: 100 } as Record<Tab, number>,
  /** The program is running on the Control Panel. */
  running: false,
  /** The supply has switched off after a short circuit. */
  tripped: false,
  /** Tools > Simulated clock: the PC clock, or a date and time set by the teacher, and its speed. */
  simClock: { usePc: true, date: "", time: "08:00", speed: 1 },
  /** Another PC may show and operate the SCADA screen. */
  remote: null as { address: string; code: string } | null,
};

let editor: FbdEditor;
let ladder: LadderEditor;
let monitor: DataMonitor;
let abDefs: InstructionDef[] = [];
/** The Allen-Bradley-style family is in use. */
const isAb = (): boolean => state.project?.family === "ab";
let panelEditor: PanelEditor | null = null;
let panelShown = false;
let scadaEditor: ScadaEditor;
let scadaShown = false;

/** What both editors can do, so the menus and keys work on the tab in front. */
interface ActiveEditor {
  undo(): void;
  redo(): void;
  deleteSelection(): void;
  zoomBy(factor: number): void;
  setZoom(z: number): void;
  fit(): void;
  cancelDrag(): void;
  cut(): void;
  copy(): void;
  paste(): void;
  readonly hasSelection: boolean;
  readonly canCopy: boolean;
  readonly canPaste: boolean;
}
const active = (): ActiveEditor =>
  state.tab === "panel" && panelEditor ? panelEditor : state.tab === "scada" && scadaEditor ? scadaEditor : isAb() ? ladder : editor;

// ---------- Small helpers ----------

function $(selector: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`Missing element ${selector}`);
  return el;
}

function setStatus(text: string, isError = false): void {
  const s = $("#status-text");
  s.textContent = text;
  s.classList.toggle("error", isError);
}
const showError = (msg: string): void => setStatus(msg, true);

// ---------- Window layout ----------

const tb = (id: string, icon: string, label: string, title: string, disabled = false): string =>
  `<button class="tool" id="${id}" title="${title}" aria-label="${label}"${disabled ? " disabled" : ""}>${icon}<span>${label}</span></button>`;

const dtb = (id: string, icon: string, title: string, disabled = false): string =>
  `<button class="tool icon-only" id="${id}" title="${title}" aria-label="${title}"${disabled ? " disabled" : ""}>${icon}</button>`;

/** A text button for the ladder tools. */
const ltb = (id: string, label: string, title: string): string =>
  `<button class="tool text-only" id="${id}" title="${title}" aria-label="${label}">${label}</button>`;

const zoomButtons = (p: string): string =>
  `${dtb(`${p}-zoom-in`, icons.zoomIn, "Zoom in (Ctrl + mouse wheel up)")}
   ${dtb(`${p}-zoom-out`, icons.zoomOut, "Zoom out (Ctrl + mouse wheel down)")}
   ${dtb(`${p}-zoom-100`, icons.actual, "Zoom 100% (Ctrl+0)")}
   ${dtb(`${p}-fit`, icons.fit, "Fit everything in the window")}`;

function shell(): void {
  $("#app").innerHTML = `
    <header class="appbar">
      <div class="brand" title="PLC & SCADA Simulator"><img src="${appIconUrl}" width="26" height="26" alt="" /><span class="brand-name"><b>PLC &amp; SCADA</b><small>Simulator</small></span></div>
      <nav class="menubar" id="menubar" aria-label="Main menu"></nav>
      <div class="appbar-project" id="appbar-project" title="Project name"></div>
    </header>
    <div class="toolbar" role="toolbar" aria-label="Tools">
      ${tb("tb-new", icons.newFile, "New", "New project (Ctrl+N)")}
      ${tb("tb-open", icons.open, "Open", "Open a project (Ctrl+O)")}
      ${tb("tb-save", icons.save, "Save", "Save the project (Ctrl+S)")}
      <span class="tool-sep"></span>
      ${tb("tb-undo", icons.undo, "Undo", "Undo (Ctrl+Z)", true)}
      ${tb("tb-redo", icons.redo, "Redo", "Redo (Ctrl+Y)", true)}
      <span class="tool-sep"></span>
      ${tb("tb-check", icons.check, "Check program", "Look for mistakes in the diagram")}
      ${tb("tb-check-panel", icons.check, "Check wiring", "Look for mistakes in the wiring of the panel")}
      ${tb("tb-check-scada", icons.check, "Check screen", "Look for mistakes on the SCADA screen")}
      <span class="tool-sep"></span>
      ${tb("tb-sim", icons.run, "Simulate", "Run the program on the Control Panel (F3)")}
    </div>
    <nav class="tabs" role="tablist" aria-label="Parts of the project">
      <button class="tab-btn active" id="tab-program" role="tab" aria-selected="true">${icons.program}<span>Program</span></button>
      <button class="tab-btn" id="tab-panel" role="tab" aria-selected="false">${icons.cpu}<span>Control Panel</span></button>
      <button class="tab-btn" id="tab-scada" role="tab" aria-selected="false">${icons.watch}<span>SCADA Screen</span></button>
    </nav>
    <div class="workbench" id="bench-program">
      <aside class="pane" aria-label="Tools">
        <div class="pane-head"><span>Tools</span></div>
        <div class="pane-body">
          <section class="pane-section">
            <h4>Diagrams</h4>
            <div class="diagram-item" title="The program of this project">${icons.program}<span id="diagram-name">Diagram 1</span><em id="diagram-lang">FBD</em></div>
            <p class="pane-note" id="family-note"></p>
          </section>
          <section class="pane-section">
            <h4>Instructions</h4>
            <div id="palette" class="palette"></div>
            <div id="ab-palette" class="palette" hidden></div>
          </section>
        </div>
      </aside>
      <main class="editor" aria-label="Diagram editor">
        <div class="editor-head" id="program-head">Diagram Editor</div>
        <div class="diagram-bar" id="ld-bar" role="toolbar" aria-label="Ladder tools" hidden>
          ${ltb("ld-new-rung", "New rung", "Add an empty rung below the selected one")}
          ${ltb("ld-branch", "Branch", "Put a branch (parallel path) around the selected instruction")}
          ${ltb("ld-path", "Add path", "Add one more parallel path to the selected branch")}
          <span class="tool-sep"></span>
          ${ltb("ld-up", "Rung up", "Move the selected rung up")}
          ${ltb("ld-down", "Rung down", "Move the selected rung down")}
          ${ltb("ld-rung", "Comment and text…", "The rung's comment, and the rung written as text (XIC I:0/0 OTE O:0/0)")}
          <span class="tool-sep"></span>
          ${zoomButtons("lb")}
          <span class="tool-sep"></span>
          ${dtb("lb-delete", icons.trash, "Delete the selected instruction, path or rung (Delete)")}
          <span class="spacer"></span>
          <span class="hint">Select a rung or an instruction, then click an instruction on the left. Double-click an instruction for its addresses.</span>
        </div>
        <div class="diagram-bar" id="fbd-bar" role="toolbar" aria-label="Diagram tools">
          ${dtb("db-select", icons.pointer, "Select and move blocks")}
          <span class="tool-sep"></span>
          ${zoomButtons("db")}
          <span class="tool-sep"></span>
          ${dtb("db-delete", icons.trash, "Delete the selected block or wire (Delete)")}
          <span class="spacer"></span>
          <span class="hint">Drag blocks from the left. Drag from the end of a pin to another pin to join them. Double-click a block for its settings. Drag a name to move it.</span>
        </div>
        <div class="canvas" id="canvas"></div>
        <div class="canvas ladder-canvas" id="ladder" hidden aria-label="Ladder rungs"></div>
        <div id="data-monitor" hidden aria-label="Data monitor"></div>
        <div class="sim-strip" id="sim-bar" hidden aria-label="Inputs and outputs while simulating"></div>
      </main>
    </div>
    <div class="workbench right" id="bench-panel" hidden>
      <main class="editor" aria-label="Control panel">
        <div class="editor-head">Control Panel</div>
        <div class="diagram-bar" role="toolbar" aria-label="Panel tools">
          ${zoomButtons("pb")}
          <span class="tool-sep"></span>
          ${dtb("pb-delete", icons.trash, "Delete the selected device or wire (Delete)")}
          <span class="tool-sep"></span>
          <span class="bar-label">Wire colour</span>
          ${WIRE_COLORS.map((c) => `<button class="swatch" data-color="${c}" title="${c}" aria-label="${c} wire" style="--c:${colorHex(c)}"></button>`).join("")}
          <span class="spacer"></span>
          <span class="hint" id="panel-hint"></span>
        </div>
        <div class="canvas panel-canvas" id="panel-canvas"></div>
      </main>
      <aside class="pane pane-right" aria-label="Devices">
        <div class="pane-head"><span>Devices</span></div>
        <div class="pane-body">
          <section class="pane-section">
            <h4>Field devices</h4>
            <div id="device-palette" class="palette"></div>
          </section>
          <section class="pane-section">
            <h4>Wiring</h4>
            <p class="pane-note">The lamps, switches I1 to I4 and both connectors are wired to the PLC inside the panel. Wire your devices to the Q and I connectors.</p>
            <div class="wiring-actions">
              <button class="btn small" id="btn-clear-wires">Remove all wires</button>
            </div>
          </section>
        </div>
      </aside>
    </div>
    <div class="workbench right" id="bench-scada" hidden>
      <main class="editor" aria-label="SCADA screen">
        <div class="editor-head">SCADA Screen</div>
        <div class="diagram-bar" role="toolbar" aria-label="Screen tools">
          ${zoomButtons("sb")}
          <span class="tool-sep"></span>
          ${dtb("sb-delete", icons.trash, "Delete the selected item (Delete)")}
          <span class="spacer"></span>
          <span class="hint">Drag items from the right. Double-click an item to link it to a PLC point. Press F3 to run the screen.</span>
        </div>
        <div class="canvas scada-canvas" id="scada-canvas"></div>
      </main>
      <aside class="pane pane-right" aria-label="Screen items">
        <div class="pane-head"><span>Screen items</span></div>
        <div class="pane-body">
          <section class="pane-section">
            <h4>Operator items</h4>
            <div id="scada-palette" class="palette"></div>
          </section>
          <section class="pane-section">
            <p class="pane-note">Buttons and switches work on I1 to I4 (the board switches) or on markers M. Sliders set analog markers AM. Lamps, displays and plant symbols show any point.</p>
            <p class="pane-note" id="scada-ab-note" hidden>Allen-Bradley-style: I1 to I8 are I:0/0 to I:0/7, Q1 to Q4 are O:0/0 to O:0/3, markers M1 to M27 are B3:0/0 to B3:1/10, and analog markers AM1 to AM16 are N7:0 to N7:15.</p>
          </section>
        </div>
      </aside>
    </div>
    <footer class="statusbar">
      <span id="status-text">Ready</span>
      <span id="status-hint"></span>
      <span class="spacer"></span>
      <span id="status-zoom" title="Zoom (Ctrl + mouse wheel)">100%</span>
      <span id="status-version"></span>
    </footer>`;
}

// ---------- Drawing the window ----------

function renderTitle(): void {
  const mark = state.dirty ? " *" : "";
  $("#appbar-project").textContent = `${state.name}${mark}`;
  document.title = `${state.name}${mark} - PLC & SCADA Simulator`;
  appWindow.setTitle(document.title).catch(() => undefined);
  $("#diagram-lang").textContent = isAb() ? "LAD" : "FBD";
}

/** Shows the editor, tools and notes of the project's PLC family. */
function applyFamily(): void {
  const ab = isAb();
  $("#canvas").hidden = ab;
  $("#fbd-bar").hidden = ab;
  $("#palette").hidden = ab;
  $("#ladder").hidden = !ab;
  $("#ld-bar").hidden = !ab;
  $("#ab-palette").hidden = !ab;
  $("#scada-ab-note").hidden = !ab;
  monitor?.show(ab);
  $("#program-head").textContent = ab ? "Ladder Editor" : "Diagram Editor";
  $("#diagram-name").textContent = ab ? "Main program" : "Diagram 1";
  $("#family-note").textContent = ab
    ? "Allen-Bradley-style PLC (VSA LX-8/4): ladder with file addresses I:0/0, O:0/0, B3, T4, C5, N7."
    : "LOGO-style PLC (VSA PLC 8/4): function block diagram.";
  $("#tb-check").title = ab ? "Look for mistakes in the rungs" : "Look for mistakes in the diagram";
  panelEditor?.setFamily(ab ? "ab" : "logo");
  renderTitle();
}

function markDirty(): void {
  state.dirty = true;
  renderTitle();
}

function showHistory(): void {
  const [u, r] = state.history[state.tab];
  ($("#tb-undo") as HTMLButtonElement).disabled = !u;
  ($("#tb-redo") as HTMLButtonElement).disabled = !r;
}

function setHistory(tab: Tab, canUndo: boolean, canRedo: boolean): void {
  state.history[tab] = [canUndo, canRedo];
  if (tab === state.tab) showHistory();
}

function setZoomText(tab: Tab, percent: number): void {
  state.zoom[tab] = percent;
  if (tab === state.tab) $("#status-zoom").textContent = `${percent}%`;
}

function setTab(tab: Tab): void {
  if (tab === "panel" && !panelEditor) {
    showError("The control panel could not be loaded.");
    return;
  }
  state.tab = tab;
  $("#bench-program").hidden = tab !== "program";
  $("#bench-panel").hidden = tab !== "panel";
  $("#bench-scada").hidden = tab !== "scada";
  $("#tab-scada").classList.toggle("active", tab === "scada");
  $("#tab-scada").setAttribute("aria-selected", String(tab === "scada"));
  $("#tb-check-scada").hidden = tab !== "scada";
  $("#tab-program").classList.toggle("active", tab === "program");
  $("#tab-panel").classList.toggle("active", tab === "panel");
  $("#tab-program").setAttribute("aria-selected", String(tab === "program"));
  $("#tab-panel").setAttribute("aria-selected", String(tab === "panel"));
  $("#tb-check").hidden = tab !== "program";
  $("#tb-check-panel").hidden = tab !== "panel";
  showHistory();
  $("#status-zoom").textContent = `${state.zoom[tab]}%`;
  updateHint();
  // The panel is measured when it is first shown, so it can fit the window.
  if (tab === "panel" && !panelShown) {
    panelShown = true;
    panelEditor?.fit();
  }
  if (tab === "scada" && !scadaShown) {
    scadaShown = true;
    scadaEditor.fit();
  }
}

// ---------- Projects ----------

// ---------- Simulation ----------

const EDIT_HINT = "Drag from a terminal to another to wire them. Drag a wire to bend it (Shift: 90°), right-click it for more. Double-click a switch I1 to I4 for its settings.";
const RUN_HINT = "Simulating: click the switches, push buttons and sensors; click a knob or PT100 for its slider.";

/** The hints on the status bar: what the mouse and keys do on the tab in view. */
function updateHint(): void {
  const zoom = "Ctrl + mouse wheel: zoom in/out";
  let hints: string[];
  if (state.running) {
    hints = [state.tab === "scada" ? "Click the buttons and switches on the screen" : "Click the switches, push buttons and sensors on the Control Panel", zoom, "F3: stop"];
  } else if (state.tab === "panel") {
    hints = ["Drag from a terminal to another to wire", "Drag a wire to bend it (Shift: 90°)", "Right-click a wire for more", zoom, "F3: simulate"];
  } else if (state.tab === "scada") {
    hints = ["Drag items from the right onto the screen", zoom, "F3: run the screen"];
  } else if (isAb()) {
    hints = ["Click an instruction on the left to add it", "Double-click an instruction to set its address", "Right-click for more", zoom, "F3: simulate"];
  } else {
    hints = ["Drag blocks onto the drawing area", "Drag from pin to pin to wire", "Right-click for more", zoom, "F3: simulate"];
  }
  const el = $("#status-hint");
  el.textContent = hints.join("  ·  ");
  el.title = hints.join("\n");
}

function showSimButton(): void {
  updateHint();
  const b = $("#tb-sim");
  b.classList.toggle("on", state.running);
  b.innerHTML = state.running ? `${icons.stop}<span>Stop</span>` : `${icons.run}<span>Simulate</span>`;
  b.title = state.running ? "Stop the simulation (F3)" : "Run the program on the Control Panel (F3)";
  $("#panel-hint").textContent = state.running ? RUN_HINT : EDIT_HINT;
  document.body.classList.toggle("simulating", state.running);
}

let strip: SimStrip;

// ---------- Examples ----------

/** The example projects, one for each instruction, built into the program. */
const EXAMPLES = import.meta.glob("/examples/instructions/*.vsaplc", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const exampleText = (id: string): string | undefined => EXAMPLES[`/examples/instructions/${id}.vsaplc`];

/** SCADA examples: a program, its wiring and an operator screen. */
const SCADA_EXAMPLES: Array<[string, string]> = [
  ["motor-start-stop", "Motor start/stop from the screen"],
  ["tank-level", "Tank level"],
  ["temperature-control", "Temperature control"],
];
const SCADA_FILES = import.meta.glob("/examples/scada/*.vsaplc", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** Allen-Bradley-style examples: rungs, wiring and comments. */
const AB_EXAMPLES: Array<[string, string]> = [
  ["motor-seal-in", "Motor start/stop with seal-in"],
  ["traffic-light", "Traffic light"],
  ["bottle-counter", "Bottle counter"],
  ["tags-motor", "Motor start/stop written with tags"],
];
const AB_FILES = import.meta.glob("/examples/ab/*.vsaplc", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** Allen Bradley Style SCADA examples: a ladder program, its wiring and an operator screen. */
const AB_SCADA_EXAMPLES: Array<[string, string]> = [
  ["motor-start-stop", "Motor start/stop from the screen"],
  ["tank-level", "Tank level"],
  ["temperature-control", "Temperature control"],
];
const AB_SCADA_FILES = import.meta.glob("/examples/ab-scada/*.vsaplc", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

async function openAbScadaExample(id: string, title: string): Promise<void> {
  const raw = AB_SCADA_FILES[`/examples/ab-scada/${id}.vsaplc`];
  if (!raw) return;
  if (!(await confirmDiscard())) return;
  await stopSim();
  try {
    const project = JSON.parse(raw) as Project;
    load({ path: null, name: `Example - ${title}`, project });
    setTab("scada");
    setStatus(`Example: ${title}. Press F3 to run the screen; the ladder program is on the Program tab.`);
    await ask(`Example: ${title}`, project.comment, [{ id: "ok", label: "OK", primary: true }]);
  } catch (e) {
    showError(errorText(e));
  }
}

async function openAbExample(id: string, title: string): Promise<void> {
  const raw = AB_FILES[`/examples/ab/${id}.vsaplc`];
  if (!raw) return;
  if (!(await confirmDiscard())) return;
  await stopSim();
  try {
    const project = JSON.parse(raw) as Project;
    load({ path: null, name: `Example - ${title}`, project });
    setTab("program");
    ladder.fit();
    setStatus(`Example: ${title}. Press F3 to simulate; the wiring is on the Control Panel tab.`);
    await ask(`Example: ${title}`, project.comment, [{ id: "ok", label: "OK", primary: true }]);
  } catch (e) {
    showError(errorText(e));
  }
}

async function openScadaExample(id: string, title: string): Promise<void> {
  const raw = SCADA_FILES[`/examples/scada/${id}.vsaplc`];
  if (!raw) return;
  if (!(await confirmDiscard())) return;
  await stopSim();
  try {
    const project = JSON.parse(raw) as Project;
    load({ path: null, name: `Example - ${title}`, project });
    setTab("scada");
    setStatus(`Example: ${title}. Press F3 to run the screen.`);
    await ask(`Example: ${title}`, project.comment, [{ id: "ok", label: "OK", primary: true }]);
  } catch (e) {
    showError(errorText(e));
  }
}

/** Opens the example of an instruction as a new, unsaved project. */
async function openExample(item: PaletteItem): Promise<void> {
  const raw = exampleText(item.id);
  if (!raw) return;
  if (!(await confirmDiscard())) return;
  await stopSim();
  try {
    const project = JSON.parse(raw) as Project;
    load({ path: null, name: `Example - ${item.name}`, project });
    setStatus(`Example: ${item.name}. Press F3 to simulate; the wiring is on the Control Panel tab.`);
    await ask(`Example: ${item.name}`, project.comment, [{ id: "ok", label: "OK", primary: true }]);
  } catch (e) {
    showError(errorText(e));
  }
}


/** The date and time the weekly and yearly timers start from. */
function startClock(): Clock {
  const sc = state.simClock;
  const now = new Date();
  let when = now;
  if (!sc.usePc) {
    const [y, mo, da] = sc.date.split("-").map(Number);
    const [h, mi] = sc.time.split(":").map(Number);
    const t = new Date(y || now.getFullYear(), (mo || now.getMonth() + 1) - 1, da || now.getDate(), h || 0, mi || 0);
    if (!Number.isNaN(t.getTime())) when = t;
  }
  return {
    year: when.getFullYear(),
    month: when.getMonth() + 1,
    day: when.getDate(),
    weekday: (when.getDay() + 6) % 7,
    minute: when.getHours() * 60 + when.getMinutes(),
  };
}

/** Tools > Simulated clock. */
async function showClockDialog(): Promise<void> {
  const sc = state.simClock;
  const today = new Date();
  const iso = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const r = await askForm("Simulated clock", [
    {
      id: "source",
      label: "Clock",
      type: "select",
      value: sc.usePc ? "pc" : "set",
      options: [
        ["pc", "The PC's date and time"],
        ["set", "This date and time"],
      ],
      hint: "The weekly and yearly timers of the program follow this clock while simulating.",
    },
    { id: "date", label: "Date", type: "date", value: sc.date || iso(today) },
    { id: "time", label: "Time", type: "time", value: sc.time || "08:00" },
    {
      id: "speed",
      label: "Speed",
      type: "select",
      value: String(sc.speed),
      options: [
        ["1", "Real time"],
        ["60", "Fast: 1 minute every second"],
        ["3600", "Very fast: 1 hour every second"],
      ],
      hint: "Run the clock faster to test timers without waiting.",
    },
  ]);
  if (!r) return;
  state.simClock = {
    usePc: r.source !== "set",
    date: String(r.date ?? ""),
    time: String(r.time ?? "08:00"),
    speed: Number(r.speed) || 1,
  };
  if (state.running) {
    simClock(startClock(), state.simClock.speed).catch((e: unknown) => showError(errorText(e)));
    setStatus("The simulated clock was set.");
  }
}

function onFrame(f: SimFrame): void {
  if (!state.running) return;
  panelEditor?.setSim(f);
  scadaEditor.setSim(f);
  publishScreen();
  if (f.ab) {
    ladder.setLive(f.ab);
    monitor.setView(f.ab);
    if (f.ab.warning && f.ab.warning !== lastWarning) showError(f.ab.warning);
    lastWarning = f.ab.warning;
  } else editor.setLive(f.blocks);
  strip.update(f);
  const kinds = new Map((panelEditor?.data.devices ?? []).map((d) => [d.id, d.kind]));
  const sounding = (kind: string): boolean => f.devices.some((d) => d.on && kinds.get(d.id) === kind);
  setSounds(sounding("buzzer"), sounding("hooter"));
  if (f.tripped && !state.tripped) {
    state.tripped = true;
    showError("Short circuit! The 24 V supply has switched off. Stop the simulation, check the wiring, then run it again.");
  }
}

/** The tag table: names the program may use in place of addresses. */
async function showTags(): Promise<void> {
  if (!isAb() || state.running) return;
  const tags = await editTags(ladder.program);
  if (!tags) return;
  ladder.program.tags = tags;
  markDirty();
  await refreshTags(ladder.program);
  ladder.render();
  monitor.setProgram(ladder.program);
  const errors = await checkAb(ladder.program).catch(() => []);
  const own = errors.filter((e) => e.message.startsWith("Tags:"));
  if (own.length > 0) showError(own[0]?.message ?? "The tags have a mistake.");
  else setStatus(`Tags saved (${Object.keys(tags).length}).`);
}

/** The inputs and outputs the rungs use, in the form the strip under the editor reads. */
function abStripDiagram(): Diagram {
  const text = resolvedText(ladder.program).toUpperCase();
  const blocks: Diagram["blocks"] = [];
  const base = { x: 0, y: 0, label: "", titleDx: 0, titleDy: 0, labelDx: 0, labelDy: 0 };
  let id = 1;
  for (let n = 0; n < 8; n++) if (text.includes(`"I:0/${n}"`) || text.includes(`"I1:0/${n}"`)) blocks.push({ ...base, id: id++, k: "input", n: n + 1 });
  for (let n = 0; n < 4; n++) if (text.includes(`"O:0/${n}"`) || text.includes(`"O0:0/${n}"`) || text.includes(`"O:0"`)) blocks.push({ ...base, id: id++, k: "output", n: n + 1 });
  for (let n = 0; n < 2; n++) if (text.includes(`"I:1.${n}`)) blocks.push({ ...base, id: id++, k: "analogInput", n: n + 1 });
  return { blocks, wires: [], scanMs: 10 };
}

let lastWarning: string | null = null;

async function startSim(): Promise<void> {
  if (state.running || !state.project || !panelEditor) return;
  const clock = startClock();
  state.running = true;
  state.tripped = false;
  active().cancelDrag();
  if (isAb()) {
    try {
      await simStartAb(ladder.program, panelEditor.data, onFrame);
    } catch (e) {
      state.running = false;
      showSimButton();
      if (Array.isArray(e)) {
        const errors = e as AbError[];
        ladder.setErrors(errors);
        setTab("program");
        await report("Simulate", "", errors.map((x) => `${rungName(x.rung)}: ${x.message}`));
        setStatus("Correct the program first, then press Simulate again.", true);
      } else {
        showError(errorText(e));
      }
      return;
    }
    ladder.setErrors([]);
    strip.start(abStripDiagram(), (n) => readMode(panelEditor?.fixedProps(`swI${n}`)), {
      input: (n) => `I:0/${n - 1}`,
      output: (n) => `O:0/${n - 1}`,
      analog: (n) => `I:1.${n - 1}`,
    });
    if (state.tab === "program" || state.tab === "scada") setTab(state.tab);
    else setTab("panel");
    showSimButton();
    setStatus("RUN: the rungs are running. Use the switches on the Control Panel or the buttons under the rungs.");
    return;
  }
  try {
    await simStart(editor.diagram, panelEditor.data, clock, state.simClock.speed, onFrame);
  } catch (e) {
    state.running = false;
    showSimButton();
    if (Array.isArray(e)) {
      const errors = e as DiagramError[];
      editor.setErrors(errors);
      setTab("program");
      const nameOf = (id: number | null): string => {
        const b = editor.diagram.blocks.find((x) => x.id === id);
        return b ? `${defaultLabel(b)}: ` : "";
      };
      await report("Simulate", "", errors.map((x) => `${nameOf(x.block)}${x.message}`));
      setStatus("Correct the program first, then press Simulate again.", true);
    } else {
      showError(errorText(e));
    }
    return;
  }
  strip.start(editor.diagram, (n) => readMode(panelEditor?.fixedProps(`swI${n}`)));
  if (state.tab === "program" || state.tab === "scada") setTab(state.tab);
  else setTab("panel");
  showSimButton();
  setStatus("RUN: the program is running. Use the switches on the Control Panel or the buttons under the diagram.");
}

async function stopSim(reason?: string): Promise<void> {
  if (!state.running) return;
  state.running = false;
  setSounds(false, false);
  try {
    await simStop();
  } catch (e) {
    showError(errorText(e));
  }
  panelEditor?.setSim(null);
  scadaEditor.setSim(null);
  publishScreen();
  editor.setLive(null);
  ladder.setLive(null);
  monitor.setView(null);
  lastWarning = null;
  strip.hide();
  showSimButton();
  if (reason) setStatus(reason, true);
  else setStatus("STOP: the simulation has stopped. You can change the program and the wiring again.");
}

const toggleSim = (): Promise<void> => (state.running ? stopSim() : startSim());

function load(opened: OpenedProject | { path: null; name: string; project: Project }): void {
  state.project = opened.project;
  state.path = opened.path || null;
  state.name = opened.name;
  state.dirty = false;
  opened.project.panel ??= { devices: [], wires: [], fixedProps: {} };
  opened.project.family ??= "logo";
  opened.project.ab ??= { rungs: [], symbols: {}, tags: {} };
  opened.project.ab.tags ??= {};
  editor.setDiagram(opened.project.fbd);
  ladder.setProgram(opened.project.ab);
  monitor.setProgram(opened.project.ab, true);
  void refreshTags(opened.project.ab).then((changed) => {
    if (changed) {
      ladder.render();
      monitor.setProgram(ladder.program);
    }
  });
  panelEditor?.setPanel(opened.project.panel);
  opened.project.scada ??= { items: [] };
  scadaEditor.setScada(opened.project.scada);
  if (scadaShown) scadaEditor.fit();
  if (panelEditor && panelShown) panelEditor.fit();
  applyFamily();
  setTab(state.tab);
}

async function refreshRecent(): Promise<void> {
  try {
    state.recent = await recentFiles();
  } catch {
    state.recent = [];
  }
}

/** Saves; returns false if the student cancelled or saving failed. */
async function save(as: boolean): Promise<boolean> {
  if (!state.project) return false;
  try {
    const r = await saveProject(state.project, as ? null : state.path);
    if (!r) return false;
    [state.path, state.name] = r;
    state.dirty = false;
    renderTitle();
    setStatus(`Saved ${state.path}`);
    await refreshRecent();
    return true;
  } catch (e) {
    showError(errorText(e));
    return false;
  }
}

/** Asks about unsaved changes. True when it is fine to go on. */
async function confirmDiscard(): Promise<boolean> {
  if (!state.dirty) return true;
  const answer = await ask("Save changes?", `Do you want to save the changes to "${state.name}" first?`, [
    { id: "save", label: "Save", primary: true },
    { id: "discard", label: "Don't save" },
    { id: "cancel", label: "Cancel" },
  ]);
  if (answer === "save") return save(false);
  return answer === "discard";
}

/** Asks which PLC family a new project uses. */
async function askFamily(): Promise<Family | null> {
  const f = await ask(
    "New project",
    "Which PLC will this project use?\n\nSiemens PLC Style: draw the program as a function block diagram (AND, OR, timers ...).\n\nAllen Bradley Style: write the program as ladder rungs with addresses such as I:0/0, O:0/0, T4:0 and C5:0.",
    [
      { id: "logo", label: "Siemens PLC Style", primary: true },
      { id: "ab", label: "Allen Bradley Style" },
      { id: "cancel", label: "Cancel" },
    ],
  );
  return f === "logo" || f === "ab" ? f : null;
}

async function doNew(): Promise<void> {
  if (!(await confirmDiscard())) return;
  const family = await askFamily();
  if (!family) return;
  await stopSim();
  try {
    const project = await newProject();
    project.family = family;
    project.language = family === "ab" ? "lad" : "fbd";
    load({ path: null, name: "Untitled project", project });
    setStatus(family === "ab" ? "New Allen-Bradley-style project: click XIC on the left to start the first rung." : "New project");
  } catch (e) {
    showError(errorText(e));
  }
}

async function doOpen(path?: string): Promise<void> {
  if (!(await confirmDiscard())) return;
  await stopSim();
  try {
    const opened = path ? await openRecent(path) : await openProject();
    if (!opened) return;
    load(opened);
    setStatus(`Opened ${opened.path}`);
  } catch (e) {
    showError(errorText(e));
  }
  await refreshRecent();
}

// ---------- The diagram and the panel ----------

function addItem(item: PaletteItem): void {
  editor.addAtFreeSpot(item.make(editor.diagram));
  setStatus(`${item.name} added. Drag it where you want it.`);
}

async function editBlockById(id: number): Promise<void> {
  const b = editor.diagram.blocks.find((x) => x.id === id);
  if (!b) return;
  const r = await editBlock(b, (n) => readMode(panelEditor?.fixedProps(`swI${n}`)));
  if (!r) return;
  if (state.running) await stopSim("The simulation stopped because the program was changed. Press Simulate to run the new program.");
  editor.applyEdit(id, r.kind, r.label, r.resetNames);
  // The simulation mode of I1 to I4 is shared with the board switches.
  if (r.mode && r.kind.k === "input" && panelEditor) {
    const key = `swI${r.kind.n}`;
    const old = panelEditor.fixedProps(key);
    const next = writeMode(old, r.mode);
    if (JSON.stringify(old) !== JSON.stringify(next)) panelEditor.applyFixedEdit(key, next);
  }
}

async function report(title: string, ok: string, lines: string[], warnings: string[] = []): Promise<void> {
  if (lines.length === 0 && warnings.length === 0) {
    setStatus("No mistakes found.");
    await ask(title, ok, [{ id: "ok", label: "OK", primary: true }]);
    return;
  }
  const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (lines.length > 0) showError(`${plural(lines.length, "mistake")} found.`);
  else setStatus(`No mistakes, ${plural(warnings.length, "warning")}.`);
  const parts: string[] = [];
  if (lines.length > 0) parts.push(lines.join("\n"));
  if (warnings.length > 0) parts.push(`Warnings:\n${warnings.map((w) => `• ${w}`).join("\n")}`);
  await ask(title, parts.join("\n\n"), [{ id: "ok", label: "OK", primary: true }]);
}

const rungName = (n: number): string => `Rung ${String(n).padStart(4, "0")}`;

async function checkProgram(): Promise<void> {
  if (isAb()) {
    try {
      const errors = await checkAb(ladder.program);
      ladder.setErrors(errors);
      await report("Check program", "No mistakes found. The rungs are ready for the Control Panel.", errors.map((e) => `${rungName(e.rung)}: ${e.message}`));
    } catch (e) {
      showError(errorText(e));
    }
    return;
  }
  try {
    const errors = await checkFbd(editor.diagram);
    editor.setErrors(errors);
    const nameOf = (id: number | null): string => {
      const b = editor.diagram.blocks.find((x) => x.id === id);
      return b ? `${defaultLabel(b)}: ` : "";
    };
    await report("Check program", "No mistakes found. The diagram is ready for the Control Panel.", errors.map((e) => `${nameOf(e.block)}${e.message}`));
  } catch (e) {
    showError(errorText(e));
  }
}

async function checkWiring(): Promise<void> {
  if (!panelEditor) return;
  try {
    const errors = await checkPanel(panelEditor.data);
    panelEditor.setErrors(errors);
    const text = (e: (typeof errors)[number]): string => (e.wire !== null ? `Wire ${e.wire + 1}: ${e.message}` : e.message);
    await report(
      "Check wiring",
      "No mistakes found in the wiring.",
      errors.filter((e) => !e.warning).map(text),
      errors.filter((e) => e.warning).map(text),
    );
  } catch (e) {
    showError(errorText(e));
  }
}

// ---------- SCADA screen ----------

// ---------- SCADA connection from another PC ----------

let remoteTimer = 0;

/** Sends the latest picture of the SCADA screen to the other PC (at most a few times a second). */
function publishScreen(): void {
  if (!state.remote || remoteTimer) return;
  remoteTimer = window.setTimeout(() => {
    remoteTimer = 0;
    if (state.remote) remoteScreen(scadaEditor.publicScreen()).catch(() => undefined);
  }, 150);
}

function showRemoteInfo(): void {
  const r = state.remote;
  if (!r) return;
  void ask(
    "SCADA connection from another PC",
    `On the other PC (on the same network), open its web browser and go to:\n\n${r.address}\n\nType this code there:  ${r.code}\n\nThe other PC then shows this SCADA screen live and can use its buttons, switches and sliders while the simulation runs. If Windows asks, allow PLC & SCADA Simulator on private networks.\n\nSwitch the connection off again in the Simulation menu.`,
    [{ id: "ok", label: "OK", primary: true }],
  );
}

async function toggleRemote(): Promise<void> {
  try {
    if (state.remote) {
      await remoteStop();
      state.remote = null;
      setStatus("SCADA connection from another PC is off.");
      return;
    }
    state.remote = await remoteStart();
    publishScreen();
    setStatus(`Another PC can open the SCADA screen at ${state.remote.address} (code ${state.remote.code}).`);
    showRemoteInfo();
  } catch (e) {
    state.remote = null;
    showError(errorText(e));
  }
}

async function checkScreen(): Promise<void> {
  try {
    const errors = await checkScada(scadaEditor.data);
    scadaEditor.setErrors(errors);
    await report("Check screen", "No mistakes found on the SCADA screen.", errors.map((e) => e.message));
  } catch (e) {
    showError(errorText(e));
  }
}

async function editScadaById(id: number): Promise<void> {
  const it = scadaEditor.itemById(id);
  if (!it || state.running) return;
  const r = await editScadaItem(it);
  if (r) scadaEditor.applyEdit(id, r.label, r.tag, r.props);
}

/** A SCADA button or switch writes a point: I1 to I4 through the board switch, M directly. */
function scadaWrite(tag: string, down: boolean): void {
  const m = /^(I|M)(\d+)$/.exec(tag);
  if (!m) return;
  const n = Number(m[2]);
  const fail = (e: unknown): void => showError(errorText(e));
  if (m[1] === "I") simPress(`swI${n}`, down).catch(fail);
  else simMarker(n, down).catch(fail);
}

function buildScadaPalette(host: HTMLElement): void {
  host.innerHTML = Object.entries(KINDS)
    .map(([kind, k]) => `<div class="dev-item" data-kind="${kind}" title="${k.hint}. Drag onto the screen, or double-click.">${scadaThumb(kind)}<span>${k.name}</span></div>`)
    .join("");
  host.addEventListener("dblclick", (e) => {
    const kind = (e.target as Element).closest<HTMLElement>(".dev-item")?.dataset.kind;
    if (kind && !state.running) scadaEditor.addAtFreeSpot(kind);
  });
  host.addEventListener("pointerdown", (e) => {
    const el = (e.target as Element).closest<HTMLElement>(".dev-item");
    const kind = el?.dataset.kind;
    if (!el || !kind || e.button !== 0 || state.running) return;
    const sx = e.clientX;
    const sy = e.clientY;
    let ghost: HTMLElement | null = null;
    const move = (ev: PointerEvent): void => {
      if (!ghost && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) {
        ghost = document.createElement("div");
        ghost.className = "drag-ghost";
        ghost.innerHTML = el.innerHTML;
        document.body.appendChild(ghost);
      }
      if (ghost) {
        ghost.style.left = `${ev.clientX + 12}px`;
        ghost.style.top = `${ev.clientY + 8}px`;
      }
    };
    const end = (ev: PointerEvent): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      if (ghost) {
        ghost.remove();
        if (!scadaEditor.dropAt(kind, ev.clientX, ev.clientY)) setStatus("Drop the item on the screen.", true);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  });
}

async function editPanelTarget(t: { fixed: false; id: number } | { fixed: true; id: string }): Promise<void> {
  if (!panelEditor || state.running) return;
  if (t.fixed) {
    const f = panelLayoutFixed(t.id);
    if (!f) return;
    const props = await editFixed(f, panelEditor.fixedProps(t.id));
    if (props) panelEditor.applyFixedEdit(t.id, props);
    return;
  }
  const d = panelEditor.data.devices.find((x) => x.id === t.id);
  const def = d ? panelCatalog().find((c) => c.kind === d.kind) : undefined;
  if (!d || !def) return;
  const r = await editDevice(d, def);
  if (r) panelEditor.applyDeviceEdit(d.id, r.label, r.props);
}

let layoutCache: Awaited<ReturnType<typeof getPanelLayout>> | null = null;
const panelLayoutFixed = (id: string) => layoutCache?.fixed.find((f) => f.id === id);
const panelCatalog = () => layoutCache?.catalog ?? [];

// ---------- Settings ----------

async function applyPrefs(p: Prefs, saveThem: boolean): Promise<void> {
  state.prefs = p;
  // The program has one look: the light theme.
  document.documentElement.dataset.theme = "light";
  if (panelEditor) panelEditor.curvyWires = p.curvyWires ?? false;
  if (saveThem) {
    try {
      state.prefs = await setPrefs(p);
    } catch (e) {
      showError(errorText(e));
    }
  }
}

async function showOptions(): Promise<void> {
  const r = await askForm("Options", [
    {
      id: "curvyWires",
      label: "New wires on the Control Panel are curvy",
      type: "check",
      value: state.prefs.curvyWires ?? false,
      hint: "Otherwise new wires are straight. Right-click a wire to change it later.",
    },
  ]);
  if (!r) return;
  await applyPrefs({ ...state.prefs, theme: "light", curvyWires: r.curvyWires === true }, true);
}

async function toggleFullscreen(): Promise<void> {
  try {
    await appWindow.setFullscreen(!(await appWindow.isFullscreen()));
  } catch (e) {
    showError(errorText(e));
  }
}

function showShortcuts(): void {
  const rows: Array<[string, string]> = [
    ["Ctrl+N / Ctrl+O / Ctrl+S", "New, open, save project"],
    ["Ctrl+Shift+S", "Save as"],
    ["Ctrl+Z / Ctrl+Y", "Undo, redo"],
    ["Delete", "Delete the selected blocks, device or wire"],
    ["Ctrl+A", "Select every block of the program, to move them together"],
    ["Ctrl+X / Ctrl+C / Ctrl+V", "Cut, copy, paste blocks (or a device on the Control Panel)"],
    ["Right-click", "A menu with what can be done there"],
    ["Esc", "Stop the simulation, or cancel a wire being drawn"],
    ["Shift + click", "Add a block to the selection"],
    ["Middle mouse button", "Move the view"],
    ["Ctrl + mouse wheel", "Zoom in and out"],
    ["Ctrl+0", "Zoom 100%"],
    ["F3", "Simulate: run or stop the program"],
    ["Ctrl++ / Ctrl+-", "Zoom in, zoom out"],
    ["Double-click a block or device", "Its settings and your own name for it"],
    ["F1", "User Guide"],
    ["F11", "Full screen"],
  ];
  const d = document.createElement("dialog");
  d.className = "ask shortcuts";
  d.innerHTML = `<button class="icon-btn about-close" aria-label="Close">${icons.close}</button><h2>Keyboard shortcuts</h2>
    <table>${rows.map(([k, t]) => `<tr><td><kbd>${k}</kbd></td><td>${t}</td></tr>`).join("")}</table>`;
  d.querySelector(".about-close")?.addEventListener("click", () => d.close());
  d.addEventListener("close", () => d.remove());
  d.addEventListener("click", (e) => {
    if (e.target === d) d.close();
  });
  document.body.appendChild(d);
  d.showModal();
}

// ---------- The rung editor ----------

function addAbInstruction(op: string): void {
  if (state.running) {
    setStatus("Stop the simulation to change the rungs.", true);
    return;
  }
  ladder.insert(ladder.newInstruction(op));
  const def = ladder.def(op);
  if (def && def.args.length > 0) void editAbInstruction();
}

async function editAbInstruction(): Promise<void> {
  const sel = ladder.selectedInstruction();
  if (!sel || state.running) return;
  const def = ladder.def(sel.el.op);
  if (!def) return;
  const r = await editInstruction(def, sel.el, (a) => ladder.program.symbols[a.trim().toUpperCase()] ?? "");
  if (!r) return;
  ladder.setInstruction(sel.rung, sel.addr, r.args, r.symbol);
  // Tell at once if an operand is wrong.
  try {
    const errors = await checkAb(ladder.program);
    const rung = ladder.program.rungs[sel.rung];
    let index = -1;
    if (rung) {
      for (let n = 0; n < LadderEditor.elementCount(rung); n++) {
        if (LadderEditor.addrOf(rung.elements, n)?.join(",") === sel.addr.join(",")) index = n;
      }
    }
    const mine = errors.filter((e) => e.rung === sel.rung && e.element === index);
    ladder.setErrors(mine);
    if (mine[0]) showError(`${sel.el.op}: ${mine[0].message}`);
    else setStatus(`${sel.el.op} ${r.args.join(", ")}`);
  } catch (e) {
    showError(errorText(e));
  }
}

async function editAbRung(rung: number): Promise<void> {
  const r = ladder.program.rungs[rung];
  if (!r || state.running) return;
  let text = "";
  try {
    text = await abRungToText(r.elements);
  } catch (e) {
    showError(errorText(e));
  }
  for (;;) {
    const f = await askForm(`${rungName(rung)}`, [
      { id: "comment", label: "Comment", type: "text", value: r.comment, maxLength: 300, hint: "What this rung does, in your own words." },
      {
        id: "text",
        label: "Rung as text",
        type: "text",
        value: text,
        maxLength: 4000,
        hint: "BST starts a branch, NXB its next path, BND ends it. Example: XIC I:0/0 BST XIC O:0/0 NXB XIC B3:0/0 BND XIO I:0/1 OTE O:0/0",
      },
    ]);
    if (!f) return;
    const comment = String(f.comment ?? "");
    const newText = String(f.text ?? "");
    if (newText.trim() !== text.trim()) {
      try {
        const elements = await abRungFromText(newText);
        ladder.setRungElements(rung, elements);
      } catch (e) {
        await ask("Rung as text", errorText(e), [{ id: "ok", label: "OK", primary: true }]);
        text = newText;
        continue;
      }
    }
    if (comment !== r.comment) ladder.setRungComment(rung, comment);
    return;
  }
}

function ladderMenu(x: number, y: number): void {
  const s = ladder.selection;
  const off = state.running;
  const rung = s?.rung ?? -1;
  showContextMenu(x, y, [
    { label: "Operands and name…", enabled: !off && s?.kind === "element" && ladder.selectedInstruction() !== null, action: () => void editAbInstruction() },
    { label: "Branch around it", enabled: !off && s !== null && s.kind !== "leg", action: () => ladder.addBranch() },
    { label: "Add a path to the branch", enabled: !off && s !== null && s.kind !== "rung", action: () => ladder.addPath() },
    "-",
    { label: "Cut", enabled: !off && ladder.canCopy, action: () => ladder.cut() },
    { label: "Copy", enabled: ladder.canCopy, action: () => ladder.copy() },
    { label: "Paste", enabled: !off && ladder.canPaste, action: () => ladder.paste() },
    { label: "Delete", enabled: !off && s !== null, action: () => ladder.deleteSelection() },
    "-",
    { label: "New rung below", enabled: !off, action: () => ladder.newRung() },
    { label: "Rung comment and text…", enabled: !off && rung >= 0, action: () => void editAbRung(rung) },
    { label: "Move rung up", enabled: !off && rung > 0, action: () => ladder.moveRung(-1) },
    { label: "Move rung down", enabled: !off && rung >= 0 && rung < ladder.program.rungs.length - 1, action: () => ladder.moveRung(1) },
  ]);
}

// ---------- Menus ----------


function menus(): MenuDef[] {
  return [
    {
      label: "File",
      items: () => [
        { label: "New project", shortcut: "Ctrl+N", action: () => void doNew() },
        { label: "Open…", shortcut: "Ctrl+O", action: () => void doOpen() },
        {
          label: "Open recent",
          enabled: () => state.recent.length > 0,
          submenu: () => [
            ...state.recent.map((r): MenuItem => ({ label: r.name, action: () => void doOpen(r.path) })),
            "-",
            {
              label: "Clear the list",
              action: () => {
                clearRecent()
                  .then(refreshRecent)
                  .catch((e: unknown) => showError(errorText(e)));
              },
            },
          ],
        },
        "-",
        {
          label: "Examples",
          submenu: () => [
            {
              label: "Siemens PLC Style",
              submenu: () =>
                PALETTE.map(
                  (g): MenuItem => ({
                    label: g.title,
                    submenu: () =>
                      g.items.filter((i) => exampleText(i.id)).map((i): MenuItem => ({ label: i.name, action: () => void openExample(i) })),
                  }),
                ).concat([
                  "-",
                  {
                    label: "SCADA screens",
                    submenu: () => SCADA_EXAMPLES.map(([id, title]): MenuItem => ({ label: title, action: () => void openScadaExample(id, title) })),
                  },
                ]),
            },
            {
              label: "Allen Bradley Style",
              submenu: () => [
                {
                  label: "Ladder programs",
                  submenu: () => AB_EXAMPLES.map(([id, title]): MenuItem => ({ label: title, action: () => void openAbExample(id, title) })),
                },
                {
                  label: "SCADA screens",
                  submenu: () => AB_SCADA_EXAMPLES.map(([id, title]): MenuItem => ({ label: title, action: () => void openAbScadaExample(id, title) })),
                },
              ],
            },
          ],
        },
        "-",
        { label: "Save", shortcut: "Ctrl+S", action: () => void save(false) },
        { label: "Save as…", shortcut: "Ctrl+Shift+S", action: () => void save(true) },
        "-",
        { label: "Exit", shortcut: "Alt+F4", action: () => void appWindow.close() },
      ],
    },
    {
      label: "Edit",
      items: () => [
        { label: "Undo", shortcut: "Ctrl+Z", action: () => active().undo() },
        { label: "Redo", shortcut: "Ctrl+Y", action: () => active().redo() },
        "-",
        { label: "Cut", shortcut: "Ctrl+X", enabled: () => !state.running && active().canCopy, action: () => active().cut() },
        { label: "Copy", shortcut: "Ctrl+C", enabled: () => active().canCopy, action: () => active().copy() },
        { label: "Paste", shortcut: "Ctrl+V", enabled: () => !state.running && active().canPaste, action: () => active().paste() },
        { label: "Delete", shortcut: "Del", enabled: () => active().hasSelection, action: () => active().deleteSelection() },
        "-",
        { label: "Select all", shortcut: "Ctrl+A", enabled: () => state.tab === "program" && !isAb(), action: () => editor.selectAll() },
      ],
    },
    {
      label: "View",
      items: () => [
        { label: "Zoom in", shortcut: "Ctrl++", action: () => active().zoomBy(1.25) },
        { label: "Zoom out", shortcut: "Ctrl+-", action: () => active().zoomBy(0.8) },
        { label: "Zoom 100%", shortcut: "Ctrl+0", action: () => active().setZoom(1) },
        { label: "Fit in window", action: () => active().fit() },
        "-",
        { label: "Full screen", shortcut: "F11", action: () => void toggleFullscreen() },
      ],
    },
    {
      label: "Insert",
      items: () =>
        state.tab === "scada"
          ? Object.entries(KINDS).map(
              ([kind, k]): MenuItem => ({ label: k.name, enabled: () => !state.running, action: () => scadaEditor.addAtFreeSpot(kind) }),
            )
          : state.tab === "panel" && panelEditor
          ? panelCatalog().map(
              (c): MenuItem => ({
                label: c.name,
                enabled: () => !state.running,
                action: () => {
                  panelEditor?.addAtFreeSpot(c.kind);
                  setStatus(`${c.name} added. Drag it where you want it.`);
                },
              }),
            )
          : isAb()
            ? [...new Set(abDefs.map((d) => d.group))].map(
                (g): MenuItem => ({
                  label: g,
                  submenu: () =>
                    abDefs.filter((d) => d.group === g).map((d): MenuItem => ({ label: `${d.op}  ${d.name}`, action: () => addAbInstruction(d.op) })),
                }),
              ).concat(["-", { label: "New rung", action: () => ladder.newRung() }, { label: "Branch", action: () => ladder.addBranch() }])
            : PALETTE.map(
                (g): MenuItem => ({
                  label: g.title,
                  submenu: () => g.items.map((i): MenuItem => ({ label: i.name, action: () => addItem(i) })),
                }),
              ),
    },
    {
      label: "PLC",
      items: () => [
        { label: "Check program", action: () => void checkProgram() },
        { label: "Check wiring", action: () => void checkWiring() },
        { label: "Tags…", enabled: () => isAb() && !state.running, action: () => void showTags() },
        "-",
        { label: "Remove all wires", enabled: () => !state.running && (panelEditor?.wireCount ?? 0) > 0, action: () => panelEditor?.removeAllWires() },
        "-",
        { label: "Switch to RUN", shortcut: "F3", enabled: () => !state.running, action: () => void startSim() },
        { label: "Switch to STOP", shortcut: "F3", enabled: () => state.running, action: () => void stopSim() },
      ],
    },
    {
      label: "Simulation",
      items: () => [
        { label: "Simulate on the Control Panel", shortcut: "F3", checked: () => state.running, action: () => void toggleSim() },
        "-",
        { label: "Allow SCADA connection from another PC", checked: () => state.remote !== null, action: () => void toggleRemote() },
        { label: "Show the address and code…", enabled: () => state.remote !== null, action: showRemoteInfo },
      ],
    },
    {
      label: "Tools",
      items: () => [{ label: "Simulated clock…", action: () => void showClockDialog() }, "-", { label: "Options…", action: () => void showOptions() }],
    },
    {
      label: "Help",
      items: () => [
        { label: "User Guide", shortcut: "F1", action: () => showHelp(showError) },
        { label: "Keyboard shortcuts", action: showShortcuts },
        "-",
        { label: "About PLC & SCADA Simulator", action: () => void showAbout(showError) },
      ],
    },
  ];
}

// ---------- Events ----------

const typing = (): boolean => {
  const a = document.activeElement;
  return a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement;
};

function wire(): void {
  $("#tb-new").addEventListener("click", () => void doNew());
  $("#tb-open").addEventListener("click", () => void doOpen());
  $("#tb-save").addEventListener("click", () => void save(false));
  $("#tb-undo").addEventListener("click", () => active().undo());
  $("#tb-redo").addEventListener("click", () => active().redo());
  $("#tb-check").addEventListener("click", () => void checkProgram());
  $("#tb-check-panel").addEventListener("click", () => void checkWiring());
  $("#tb-sim").addEventListener("click", () => void toggleSim());
  $("#tab-program").addEventListener("click", () => setTab("program"));
  $("#tab-panel").addEventListener("click", () => setTab("panel"));
  $("#tab-scada").addEventListener("click", () => setTab("scada"));
  $("#tb-check-scada").addEventListener("click", () => void checkScreen());
  $("#sb-zoom-in").addEventListener("click", () => scadaEditor.zoomBy(1.25));
  $("#sb-zoom-out").addEventListener("click", () => scadaEditor.zoomBy(0.8));
  $("#sb-zoom-100").addEventListener("click", () => scadaEditor.setZoom(1));
  $("#sb-fit").addEventListener("click", () => scadaEditor.fit());
  $("#sb-delete").addEventListener("click", () => scadaEditor.deleteSelection());
  $("#ld-new-rung").addEventListener("click", () => !state.running && ladder.newRung());
  $("#ld-branch").addEventListener("click", () => !state.running && ladder.addBranch());
  $("#ld-path").addEventListener("click", () => !state.running && ladder.addPath());
  $("#ld-up").addEventListener("click", () => !state.running && ladder.moveRung(-1));
  $("#ld-down").addEventListener("click", () => !state.running && ladder.moveRung(1));
  $("#ld-rung").addEventListener("click", () => {
    const r = ladder.selection?.rung;
    if (r !== undefined) void editAbRung(r);
    else setStatus("Select a rung first.", true);
  });
  for (const p of ["db", "pb", "lb"]) {
    $(`#${p}-zoom-in`).addEventListener("click", () => active().zoomBy(1.25));
    $(`#${p}-zoom-out`).addEventListener("click", () => active().zoomBy(0.8));
    $(`#${p}-zoom-100`).addEventListener("click", () => active().setZoom(1));
    $(`#${p}-fit`).addEventListener("click", () => active().fit());
    $(`#${p}-delete`).addEventListener("click", () => active().deleteSelection());
  }
  $("#btn-clear-wires").addEventListener("click", () => panelEditor?.removeAllWires());
  for (const sw of document.querySelectorAll<HTMLElement>(".swatch")) {
    sw.addEventListener("click", () => {
      const color = sw.dataset.color ?? "yellow";
      panelEditor?.setWireColor(color);
      for (const o of document.querySelectorAll(".swatch")) o.classList.toggle("on", o === sw);
    });
  }
  document.querySelector<HTMLElement>('.swatch[data-color="yellow"]')?.classList.add("on");

  document.addEventListener("keydown", (e) => {
    if (menuOpen() || document.querySelector("dialog[open]")) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    let handled = true;
    if (ctrl && key === "n") void doNew();
    else if (ctrl && key === "o") void doOpen();
    else if (ctrl && e.shiftKey && key === "s") void save(true);
    else if (ctrl && key === "s") void save(false);
    else if (ctrl && key === "z" && !typing()) active().undo();
    else if (ctrl && key === "y" && !typing()) active().redo();
    else if (ctrl && key === "x" && !typing()) {
      if (!state.running) active().cut();
    } else if (ctrl && key === "c" && !typing()) active().copy();
    else if (ctrl && key === "v" && !typing()) {
      if (!state.running) active().paste();
    } else if (ctrl && key === "a" && !typing()) {
      if (state.tab === "program" && !isAb()) editor.selectAll();
    } else if (ctrl && key === "0") active().setZoom(1);
    else if (ctrl && (key === "=" || key === "+")) active().zoomBy(1.25);
    else if (ctrl && key === "-") active().zoomBy(0.8);
    else if ((e.key === "Delete" || e.key === "Backspace") && !typing()) active().deleteSelection();
    else if (e.key === "Escape") {
      // Esc stops the simulation, as in the usual PLC software; otherwise it cancels a wire being drawn.
      if (contextMenuOpen()) closeContextMenu();
      else if (state.running) void stopSim();
      else active().cancelDrag();
    }
    else if (e.key === "F1") showHelp(showError);
    // F3 switches the simulation on and off, as in the usual PLC software; Esc stops it.
    else if (e.key === "F3") void toggleSim();
    else if (e.key === "F11") void toggleFullscreen();
    // Keys the web view would otherwise use to reload, print or search the page.
    else if ((ctrl && ["r", "p", "f", "g", "u"].includes(key)) || e.key === "F5" || e.key === "F7") handled = true;
    else handled = false;
    if (handled) e.preventDefault();
  });
  // Ctrl + wheel must zoom the drawing only, never the whole page.
  window.addEventListener("wheel", (e) => e.ctrlKey && e.preventDefault(), { passive: false });
  // The web view's own right-click menu (Reload, Inspect) is not wanted, except in text boxes.
  document.addEventListener("contextmenu", (e) => {
    if (!(e.target as Element).closest("input, textarea")) e.preventDefault();
  });

  void appWindow.onCloseRequested(async (e) => {
    // As in any professional program: while a dialog is open, the main
    // window cannot be closed. The dialog gives a small shake instead.
    const open = document.querySelector<HTMLDialogElement>("dialog[open]");
    if (open) {
      e.preventDefault();
      open.classList.remove("nudge");
      void open.offsetWidth;
      open.classList.add("nudge");
      open.focus();
      return;
    }
    if (!state.dirty) return;
    e.preventDefault();
    if (await confirmDiscard()) {
      state.dirty = false;
      await appWindow.destroy();
    }
  });
}

// ---------- Start ----------

async function main(): Promise<void> {
  shell();
  makeDialogsMovable();
  buildMenuBar($("#menubar"), menus());
  editor = new FbdEditor($("#canvas"), {
    changed: () => {
      markDirty();
      if (state.running) void stopSim("The simulation stopped because the program was changed. Press Simulate to run the new program.");
    },
    status: setStatus,
    history: (u, r) => setHistory("program", u, r),
    zoom: (percent) => setZoomText("program", percent),
    edit: (id) => void editBlockById(id),
  });
  ladder = new LadderEditor($("#ladder"), {
    changed: () => {
      markDirty();
      ladder.setErrors([]);
      monitor.setProgram(ladder.program);
      if (state.running) void stopSim("The simulation stopped because the program was changed. Press Simulate to run the new program.");
    },
    status: setStatus,
    history: (u, r) => setHistory("program", u, r),
    zoom: (percent) => setZoomText("program", percent),
    edit: () => void editAbInstruction(),
    editRung: (r) => void editAbRung(r),
    menu: ladderMenu,
  });
  monitor = new DataMonitor($("#data-monitor"), {
    setBit: (n, on) => simMarker(n, on).catch((e: unknown) => showError(errorText(e))),
    setNumber: (n, current) => {
      void askNumber(`Change N7:${n - 1}`, `New value of N7:${n - 1}`, current, "-32768 to 32767").then((v) => {
        if (v !== null) simAnalogMarker(n, v).catch((e: unknown) => showError(errorText(e)));
      });
    },
  });
  try {
    abDefs = await abInstructionSet();
    ladder.setInstructionSet(abDefs);
    buildAbPalette($("#ab-palette"), abDefs, { add: addAbInstruction });
  } catch (e) {
    showError(errorText(e));
  }
  buildPalette($("#palette"), {
    add: addItem,
    drop: (item, x, y) => {
      if (!editor.dropAt(item.make(editor.diagram), x, y)) setStatus("Drop the block on the drawing area.", true);
    },
  });
  try {
    const layout = await getPanelLayout();
    layoutCache = layout;
    const pe = new PanelEditor($("#panel-canvas"), layout, {
      changed: markDirty,
      status: setStatus,
      history: (u, r) => setHistory("panel", u, r),
      zoom: (percent) => setZoomText("panel", percent),
      edit: (t) => void editPanelTarget(t),
      press: (target, down) => void simPress(target, down).catch((e: unknown) => showError(errorText(e))),
      value: (target, v) => void simValue(target, v).catch((e: unknown) => showError(errorText(e))),
    });
    panelEditor = pe;
    buildDevicePalette($("#device-palette"), layout.catalog, {
      allowed: () => {
        if (state.running) setStatus("Stop the simulation to add devices.", true);
        return !state.running;
      },
      add: (kind) => {
        pe.addAtFreeSpot(kind);
        setStatus("Device added. Drag it where you want it.");
      },
      drop: (kind, x, y) => {
        if (!pe.dropAt(kind, x, y)) setStatus("Drop the device on the board.", true);
      },
    });
  } catch (e) {
    showError(errorText(e));
  }
  // Right-click on the lists of blocks and devices.
  $("#palette").addEventListener("contextmenu", (e) => {
    const el = (e.target as Element).closest<HTMLElement>(".pal-item");
    const item = el?.dataset.id ? findPaletteItem(el.dataset.id) : undefined;
    if (!item) return;
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      { label: `Add ${item.name} to the diagram`, enabled: !state.running, action: () => addItem(item) },
      { label: "Open the example", enabled: exampleText(item.id) !== undefined, action: () => void openExample(item) },
    ]);
  });
  $("#device-palette").addEventListener("contextmenu", (e) => {
    const kind = (e.target as Element).closest<HTMLElement>(".dev-item")?.dataset.kind;
    const def = kind ? panelCatalog().find((c) => c.kind === kind) : undefined;
    if (!kind || !def) return;
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      {
        label: `Add ${def.name} to the bench`,
        enabled: !state.running,
        action: () => {
          setTab("panel");
          panelEditor?.addAtFreeSpot(kind);
        },
      },
    ]);
  });
  scadaEditor = new ScadaEditor($("#scada-canvas"), {
    changed: () => {
      markDirty();
      publishScreen();
    },
    status: setStatus,
    history: (u, r) => setHistory("scada", u, r),
    zoom: (percent) => setZoomText("scada", percent),
    edit: (id) => void editScadaById(id),
    press: (tag, down) => scadaWrite(tag, down),
    toggle: (tag, on) => {
      if (tag.startsWith("I")) {
        // A board switch: a click changes it over (in Switch mode).
        scadaWrite(tag, true);
        scadaWrite(tag, false);
      } else scadaWrite(tag, on);
    },
    analog: (tag, value) => {
      const m = /^AM(\d+)$/.exec(tag);
      if (m) simAnalogMarker(Number(m[1]), value).catch((e: unknown) => showError(errorText(e)));
    },
  });
  buildScadaPalette($("#scada-palette"));
  // What another PC does on the SCADA screen.
  void listen<{ id: number; action: string; value: number }>("remote-act", (e) => {
    scadaEditor.remoteAction(e.payload.id, e.payload.action, e.payload.value);
  });
  strip = new SimStrip($("#sim-bar"), {
    press: (target, down) => void simPress(target, down).catch((e: unknown) => showError(errorText(e))),
    pause: (paused) => {
      simPause(paused).catch((e: unknown) => showError(errorText(e)));
      setStatus(paused ? "Paused: time stands still. Press the green button to go on." : "RUN: the program is running.");
    },
    stop: () => void stopSim(),
    clock: () => void showClockDialog(),
  });
  wire();
  showSimButton();
  setTab("program");
  try {
    await applyPrefs(await getPrefs(), false);
  } catch {
    // Defaults stay in place.
  }
  try {
    const info = await getAppInfo();
    state.version = info.version;
    $("#status-version").textContent = `Developed by: ${info.organisation} | Version ${info.version}`;
  } catch (e) {
    showError(errorText(e));
  }
  try {
    const opened = await startupProject();
    if (opened) load(opened);
    else load({ path: null, name: "Untitled project", project: await newProject() });
  } catch (e) {
    showError(errorText(e));
    if (!state.project) {
      load({
        path: null,
        name: "Untitled project",
        project: {
          format: 3,
          family: "logo",
          cpu: "c14",
          comment: "",
          language: "fbd",
          ladder: { networks: [], scanMs: 10, symbols: {} },
          fbd: { blocks: [], wires: [], scanMs: 10 },
          ab: { rungs: [], symbols: {}, tags: {} },
          panel: { devices: [], wires: [], fixedProps: {} },
          scada: { items: [] },
        },
      });
    }
  }
  await refreshRecent();
}

void main();

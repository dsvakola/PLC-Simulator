// The Instructions pane and the operand dialog of the Allen-Bradley-style family.
import type { AbElement, ArgKind, InstructionDef } from "../api";
import { askForm, type FormField } from "../ui/confirm";
import { icons } from "../ui/icons";
import { looksLikeTag } from "./tags";

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const mini = (body: string): string =>
  `<svg viewBox="0 0 40 20" width="40" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">${body}</svg>`;
const txt = (t: string, size = 8.5): string =>
  `<text x="20" y="13.6" font-size="${size}" font-family="Segoe UI, sans-serif" fill="currentColor" stroke="none" text-anchor="middle" font-weight="600">${t}</text>`;

/** The small symbol of an instruction in the Instructions pane. */
export function instructionIcon(op: string): string {
  switch (op) {
    case "XIC":
      return mini('<path d="M2 10h12M26 10h12M14 3v14M26 3v14"/>');
    case "XIO":
      return mini('<path d="M2 10h12M26 10h12M14 3v14M26 3v14M16 16 24 4"/>');
    case "ONS":
      return mini(`<path d="M2 10h12M26 10h12M14 3v14M26 3v14"/>${txt("1", 9)}`);
    case "OTE":
    case "OTL":
    case "OTU":
      return mini(
        `<path d="M2 10h10M28 10h10M15 3.5c-3.5 3.5-3.5 9.5 0 13M25 3.5c3.5 3.5 3.5 9.5 0 13"/>${op === "OTE" ? "" : txt(op === "OTL" ? "L" : "U", 9)}`,
      );
    default:
      return mini(`<rect x="5" y="2" width="30" height="16" rx="2"/><path d="M1 10h4M35 10h4"/>${txt(op, 8)}`);
  }
}

export interface AbPaletteHooks {
  add(op: string): void;
}

/** The Instructions pane: groups of instructions; a click puts one where the selection is. */
export function buildAbPalette(host: HTMLElement, defs: InstructionDef[], hooks: AbPaletteHooks): void {
  const groups = [...new Set(defs.map((d) => d.group))];
  host.innerHTML = groups
    .map(
      (g) => `<div class="tree-group" data-open="true">
      <button class="tree-folder" type="button"><span class="chev">${icons.chevron}</span>${icons.folder}<span>${esc(g)}</span></button>
      <div class="tree-items">${defs
        .filter((d) => d.group === g)
        .map(
          (d) =>
            `<div class="pal-item ab-item" data-op="${d.op}" title="${esc(`${d.op}: ${d.name}. Click to put it after the selected instruction.`)}">${instructionIcon(d.op)}<span class="pal-name"><b>${d.op}</b> ${esc(d.name)}</span></div>`,
        )
        .join("")}</div>
    </div>`,
    )
    .join("");
  host.addEventListener("click", (e) => {
    const folder = (e.target as Element).closest<HTMLElement>(".tree-folder");
    const group = folder?.parentElement;
    if (folder && group) {
      group.dataset.open = group.dataset.open === "true" ? "false" : "true";
      return;
    }
    const op = (e.target as Element).closest<HTMLElement>(".ab-item")?.dataset.op;
    if (op) hooks.add(op);
  });
}

const HINTS: Record<ArgKind, string> = {
  bit: "A bit: I:0/0 to I:0/7, O:0/0 to O:0/3, B3:0/0, N7:0/0, T4:0.DN, C5:0.DN, S:1/15, or a tag name (PLC > Tags)",
  outBit: "A bit the rung writes: O:0/0 to O:0/3, B3:0/0, N7:0/0 or a tag name",
  timer: "T4:0 to T4:39, or a tag of type TIMER",
  counter: "C5:0 to C5:39, or a tag of type COUNTER",
  timerOrCounter: "A timer (T4:0) or a counter (C5:0), or their tag",
  timeBase: "",
  constant: "A whole number, -32768 to 32767",
  source: "A number (25), an address (N7:0, I:1.0, T4:0.ACC, C5:0.ACC) or a tag name",
  dest: "Where the result goes: N7:0, B3:0, O:0, T4:0.PRE, C5:0.ACC or a tag name",
};

const ADDRESS_KINDS: ArgKind[] = ["bit", "outBit"];

/** The operand dialog. Resolves to the new operands and the name of the
 *  first address, or null if cancelled. */
export async function editInstruction(
  def: InstructionDef,
  el: Extract<AbElement, { k: "ins" }>,
  symbolOf: (address: string) => string,
): Promise<{ args: string[]; symbol?: { address: string; name: string } } | null> {
  const fields: FormField[] = def.args.map(([name, kind], k): FormField => {
    const value = el.args[k] ?? "";
    if (kind === "timeBase") {
      return {
        id: `a${k}`,
        label: name,
        type: "select",
        value: ["0.001", "0.01", "1.0"].includes(value) ? value : "0.01",
        options: [
          ["0.001", "0.001 s (1 ms)"],
          ["0.01", "0.01 s (10 ms)"],
          ["1.0", "1.0 s"],
        ],
        hint: "The preset and accumulated value count in these steps. Preset 500 at 0.01 s = 5 seconds.",
      };
    }
    return { id: `a${k}`, label: name, type: "text", value, maxLength: 40, hint: HINTS[kind] };
  });
  const withName = def.args.length > 0 && ADDRESS_KINDS.includes(def.args[0]?.[1] ?? "constant");
  if (withName) {
    fields.push({
      id: "name",
      label: "Name",
      type: "text",
      value: symbolOf(el.args[0] ?? ""),
      maxLength: 40,
      hint: "Your own name for this address, shown above it on every rung (for example Start button).",
    });
  }
  const r = await askForm(`${def.op}: ${def.name}`, fields);
  if (!r) return null;
  // Addresses are kept in capitals; a tag name keeps the letters the student typed.
  const args = def.args.map((_, k) => {
    const v = String(r[`a${k}`] ?? "").trim();
    return looksLikeTag(v) ? v : v.toUpperCase();
  });
  return withName && !looksLikeTag(args[0] ?? "") ? { args, symbol: { address: args[0] ?? "", name: String(r.name ?? "") } } : { args };
}

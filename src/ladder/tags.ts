// Tags: names the student uses in place of addresses (Start for I:0/0). The
// controller resolves them itself; this file does the same for what is drawn
// on screen (live values, the data monitor, the strip under the editor).
import { abTags, type AbElement, type AbProgram } from "../api";

let user = new Map<string, string>();

/** The address of a built-in input/output tag (DI_00, DO_01, AI_00, also _IO_EM_DI_00), or null. */
export function builtinTag(name: string): string | null {
  const m = /^(?:_IO_EM_)?(DI|DO|AI)_(\d\d)$/i.exec(name.trim());
  if (!m) return null;
  const k = Number(m[2]);
  const kind = (m[1] ?? "").toUpperCase();
  if (kind === "DI" && k < 8) return `I:0/${k}`;
  if (kind === "DO" && k < 4) return `O:0/${k}`;
  if (kind === "AI" && k < 2) return `I:1.${k}`;
  return null;
}

/** Name, Name.DN or Name/3 -> the address with the same tail. Anything else comes back unchanged. */
export function resolveTag(arg: string): string {
  const t = arg.trim();
  const end = t.search(/[./]/);
  const head = end < 0 ? t : t.slice(0, end);
  const tail = end < 0 ? "" : t.slice(end);
  if (head === "" || head.includes(":")) return arg;
  const base = user.get(head.toUpperCase()) ?? builtinTag(head);
  return base ? `${base}${tail}` : arg;
}

/** A name that is probably a tag rather than an address or a number. */
export const looksLikeTag = (arg: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*(?:[./][A-Za-z0-9]+)?$/.test(arg.trim()) && !/^B3\//i.test(arg.trim());

/** Asks the controller what the program's tags stand for. Returns true if anything changed. */
export async function refreshTags(p: AbProgram): Promise<boolean> {
  const next = new Map<string, string>();
  try {
    for (const r of await abTags(p)) if (r.address) next.set(r.name.trim().toUpperCase(), r.address);
  } catch {
    // Keep what was known.
    return false;
  }
  const same = next.size === user.size && [...next].every(([k, v]) => user.get(k) === v);
  user = next;
  return !same;
}

/** The program as text with every tag replaced by its address, for finding the addresses it uses. */
export function resolvedText(p: AbProgram): string {
  const walk = (els: AbElement[]): AbElement[] =>
    els.map((e): AbElement => (e.k === "ins" ? { ...e, args: e.args.map(resolveTag) } : { ...e, paths: e.paths.map(walk) }));
  return JSON.stringify(p.rungs.map((r) => ({ ...r, elements: walk(r.elements) })));
}

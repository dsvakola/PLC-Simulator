// Reads addresses such as I:0/3, T4:0.DN or N7:5 from the controller's data
// files while the program runs, for drawing the rungs live.
import type { AbDataView } from "../api";
import { resolveTag } from "./tags";

const bitOf = (word: number, b: number): boolean => ((word >> b) & 1) === 1;

/** A word value, or null if the address is not one. */
export function readWord(addr: string, v: AbDataView): number | null {
  const a = resolveTag(addr).trim().toUpperCase();
  if (/^-?\d+$/.test(a)) return Number(a);
  let m: RegExpExecArray | null;
  if ((m = /^N7:(\d+)$/.exec(a))) return v.integers[Number(m[1])] ?? null;
  if ((m = /^B3:(\d+)$/.exec(a))) {
    const w = v.bits[Number(m[1])];
    return w === undefined ? null : (w << 16) >> 16;
  }
  if ((m = /^I1?:1\.(\d)$/.exec(a))) return v.analog[Number(m[1])] ?? null;
  if (/^I1?:0$/.test(a)) return v.input;
  if (/^O0?:0$/.test(a)) return v.output;
  if ((m = /^S2?:(0|1|4)$/.exec(a))) return v.status[m[1] === "4" ? 2 : Number(m[1])] ?? null;
  if ((m = /^T4:(\d+)[./](PRE|ACC)$/.exec(a))) {
    const t = v.timers[Number(m[1])];
    return t ? (m[2] === "PRE" ? t.pre : t.acc) : null;
  }
  if ((m = /^C5:(\d+)[./](PRE|ACC)$/.exec(a))) {
    const c = v.counters[Number(m[1])];
    return c ? (m[2] === "PRE" ? c.pre : c.acc) : null;
  }
  return null;
}

/** A bit value, or null if the address is not one. */
export function readBit(addr: string, v: AbDataView): boolean | null {
  const a = resolveTag(addr).trim().toUpperCase();
  let m: RegExpExecArray | null;
  if ((m = /^B3\/(\d+)$/.exec(a))) {
    const n = Number(m[1]);
    const w = v.bits[Math.floor(n / 16)];
    return w === undefined ? null : bitOf(w, n % 16);
  }
  if ((m = /^T4:(\d+)[./](EN|TT|DN)$/.exec(a))) {
    const t = v.timers[Number(m[1])];
    return t ? t[(m[2] ?? "dn").toLowerCase() as "en" | "tt" | "dn"] : null;
  }
  if ((m = /^C5:(\d+)[./](CU|CD|DN|OV|UN)$/.exec(a))) {
    const c = v.counters[Number(m[1])];
    return c ? c[(m[2] ?? "dn").toLowerCase() as "cu" | "cd" | "dn" | "ov" | "un"] : null;
  }
  if ((m = /^(.+)\/(\d+)$/.exec(a))) {
    const w = readWord(m[1] ?? "", v);
    return w === null ? null : bitOf(w, Number(m[2]));
  }
  return null;
}

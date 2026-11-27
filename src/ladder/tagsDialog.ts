// The tag table dialog: one tag per line, "Name = I:0/0" or "Name = BOOL".
import { abTags, type AbProgram } from "../api";
import { icons } from "../ui/icons";

const NOTE = `One tag per line:  Name = address   or   Name = type
Types: BOOL (a bit), INT (a number), TIMER, COUNTER. The controller picks a free place for them.
Built in: DI_00 to DI_07 (I:0/0 to I:0/7), DO_00 to DO_03 (O:0/0 to O:0/3), AI_00 and AI_01 (I:1.0 and I:1.1); they also work as _IO_EM_DI_00 and so on.`;

function parse(text: string): { tags: Record<string, string>; bad: string[] } {
  const tags: Record<string, string> = {};
  const bad: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (t === "" || t.startsWith("#")) return;
    const k = t.indexOf("=");
    const name = k < 0 ? "" : t.slice(0, k).trim();
    const value = k < 0 ? "" : t.slice(k + 1).trim();
    if (!name || !value) bad.push(`Line ${i + 1}: write it as  Name = address  or  Name = type.`);
    else if (name in tags) bad.push(`Line ${i + 1}: "${name}" is defined twice.`);
    else tags[name] = value;
  });
  return { tags, bad };
}

/** Opens the tag table. Resolves to the new tags, or null if cancelled. */
export function editTags(program: AbProgram): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = "ask form tags-dialog";
    d.innerHTML = `<button class="icon-btn about-close" aria-label="Close" type="button">${icons.close}</button><h2>Tags</h2>
      <p class="tags-note"></p>
      <textarea class="tags-text" rows="10" spellcheck="false" aria-label="Tags"></textarea>
      <div class="tags-result" aria-live="polite"></div>
      <div class="ask-buttons"><button class="btn" type="button" data-act="cancel">Cancel</button><button class="btn primary" type="button" data-act="ok">OK</button></div>`;
    (d.querySelector(".tags-note") as HTMLElement).textContent = NOTE;
    const area = d.querySelector("textarea") as HTMLTextAreaElement;
    const out = d.querySelector(".tags-result") as HTMLElement;
    const ok = d.querySelector('[data-act="ok"]') as HTMLButtonElement;
    area.value = Object.entries(program.tags ?? {})
      .map(([n, v]) => `${n} = ${v}`)
      .join("\n");
    let result: Record<string, string> | null = null;
    let timer = 0;
    let stamp = 0;
    const show = async (): Promise<void> => {
      const mine = ++stamp;
      const { tags, bad } = parse(area.value);
      let lines = [...bad];
      let problems = bad.length;
      try {
        const rows = await abTags({ ...program, tags });
        for (const r of rows) {
          if (r.problem) {
            lines.push(r.problem);
            problems++;
          } else if (r.address) lines.push(`${r.name}  →  ${r.address}`);
        }
      } catch {
        lines = [...bad];
      }
      if (mine !== stamp) return;
      out.textContent = lines.join("\n") || "No tags yet.";
      out.classList.toggle("error", problems > 0);
      ok.disabled = problems > 0;
    };
    area.addEventListener("input", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void show(), 250);
    });
    d.querySelector('[data-act="ok"]')?.addEventListener("click", () => {
      result = parse(area.value).tags;
      d.close();
    });
    d.querySelector('[data-act="cancel"]')?.addEventListener("click", () => d.close());
    d.querySelector(".about-close")?.addEventListener("click", () => d.close());
    d.addEventListener("close", () => {
      window.clearTimeout(timer);
      d.remove();
      resolve(result);
    });
    document.body.appendChild(d);
    d.showModal();
    void show();
    area.focus();
  });
}

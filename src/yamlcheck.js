// Marks mistakes in a YAML file while it's edited. The work is in yaml.js, in a worker that starts with
// the first YAML file.
import { ViewPlugin } from '@codemirror/view';
import { setMistakes } from './mistake.js';

const PAUSE = 700; // ms without typing
const MAX = 3e6; // characters

let worker = null, last = 0;
const waiting = new Map();

/** Runs one of yaml.js's functions in the worker. */
export function yamlJob(job, ...args) {
  if (!worker) {
    worker = new Worker(new URL('./yamlworker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, result, error } }) => {
      const { resolve, reject } = waiting.get(id);
      waiting.delete(id);
      if (error === undefined) resolve(result); else reject(Error(error));
    };
    worker.onerror = (e) => {
      for (const { reject } of waiting.values()) reject(Error(e.message || 'The YAML checker didn’t start'));
      waiting.clear();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    waiting.set(++last, { resolve, reject });
    worker.postMessage({ id: last, job, args });
  });
}

export const yamlCheck = ViewPlugin.fromClass(class {
  constructor(view) { this.view = view; this.plan(50); }
  update(u) { if (u.docChanged) this.plan(PAUSE); }
  destroy() { clearTimeout(this.timer); this.gone = true; }
  plan(ms) { clearTimeout(this.timer); this.timer = setTimeout(() => this.check(), ms); }
  async check() {
    const { view } = this, { doc } = view.state;
    if (this.busy || doc.length > MAX) return; // a check that's under way sees that the text changed, and plans another
    this.busy = true;
    try {
      const { mistakes } = await yamlJob('check', doc.toString());
      if (this.gone) return;
      if (view.state.doc.eq(doc)) setMistakes(view, mistakes); else this.plan(PAUSE);
    } catch (e) { console.error('YAML check', e); } finally { this.busy = false; }
  }
});

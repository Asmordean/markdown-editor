// Reads YAML away from the window, so that typing in a large file doesn't wait for it (see yamlcheck.js).
import { check, fixSpacing, toJson, toYaml } from './yaml.js';

const jobs = { check, fixSpacing, toJson, toYaml };

self.onmessage = ({ data: { id, job, args } }) => {
  try { self.postMessage({ id, result: jobs[job](...args) }); }
  catch (e) { self.postMessage({ id, error: String(e?.message ?? e) }); }
};

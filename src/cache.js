import fs from 'node:fs';
import path from 'node:path';

const VERSION = 1;

/** JSON cache of every lookup. Written atomically so a crash never corrupts it. */
export class Cache {
  constructor(file, { flushEvery = 20 } = {}) {
    this.file = file;
    this.flushEvery = flushEvery;
    this.data = {};
    this.dirty = 0;
    this.hits = 0;
  }
  load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (j && j.version === VERSION && j.entries) this.data = j.entries;
    } catch { this.data = {}; }
    return this;
  }
  has(key) { return Object.prototype.hasOwnProperty.call(this.data, key); }
  get(key) {
    if (!this.has(key)) return undefined;
    this.hits += 1;
    return this.data[key].v;
  }
  peek(key) { return this.has(key) ? this.data[key].v : undefined; }
  set(key, value) {
    this.data[key] = { v: value, t: new Date().toISOString() };
    this.dirty += 1;
    if (this.dirty >= this.flushEvery) this.flush();
    return value;
  }
  /** Return cached value or compute + store it. Only successful results are stored. */
  async wrap(key, fn) {
    if (this.has(key)) return this.get(key);
    const v = await fn();
    this.set(key, v);
    return v;
  }
  flush() {
    if (!this.dirty && fs.existsSync(this.file)) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, entries: this.data }));
    fs.renameSync(tmp, this.file);
    this.dirty = 0;
  }
  size() { return Object.keys(this.data).length; }
}

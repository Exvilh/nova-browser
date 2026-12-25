// Minimal Chrome DevTools Protocol driver used by the NOVA tests (no dependencies).
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(fn, { timeout = 15000, step = 150, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(step);
  }
  throw new Error(`timeout waiting for ${what}${last ? ` (${last.message})` : ''}`);
}

class Session {
  constructor(conn, sessionId) {
    this.conn = conn;
    this.sessionId = sessionId;
  }
  send(method, params = {}) {
    return this.conn.send(method, params, this.sessionId);
  }
  on(method, fn) {
    this.conn.listeners.push({ sessionId: this.sessionId, method, fn });
  }
  async drag(from, to) {
    const mouse = (type, p) => this.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', from);
    for (let i = 1; i <= 8; i++) await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 });
    await mouse('mouseReleased', to);
  }
  /** Real mouse click on the element an expression gives. */
  async click(element) {
    const p = await this.eval(`(async e => { e.scrollIntoView({ block: 'center' }); await new Promise(r => setTimeout(r, 400)); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })(${element})`);
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
  }
  async key(key, modifiers = 0) {
    const code = { ArrowRight: 39, ArrowDown: 40, Delete: 46, Enter: 13, z: 90 }[key];
    for (const type of ['keyDown', 'keyUp']) await this.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, modifiers });
  }
  /** Answers the next file dialog that the page opens. */
  async chooseFile(file, action) {
    await this.send('Page.enable');
    await this.send('Page.setInterceptFileChooserDialog', { enabled: true });
    const asked = new Promise((r) => this.on('Page.fileChooserOpened', r));
    await action();
    const { backendNodeId } = await asked;
    await this.send('DOM.setFileInputFiles', { files: [file], backendNodeId });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  }
  async screenshot(path) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.from(data, 'base64'));
  }
}

export class Browser {
  static async launch({ exe, profile, args = [], keepProfile = false, profileSwitch = '--user-data-dir=' }) {
    if (!keepProfile) rmSync(profile, { recursive: true, force: true });
    mkdirSync(profile, { recursive: true });
    const portFile = join(profile, 'DevToolsActivePort');
    rmSync(portFile, { force: true });
    const started = Date.now();
    const proc = spawn(exe, [`${profileSwitch}${profile}`, '--remote-debugging-port=0', ...args], {
      stdio: 'ignore',
    });
    // A failed test must not leave its browser open.
    process.once('exit', () => {
      if (proc.exitCode === null) spawnSync('taskkill', ['/T', '/F', '/PID', String(proc.pid)], { stdio: 'ignore' });
    });
    await until(() => existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n'), {
      what: 'DevToolsActivePort',
      timeout: 25000,
    });
    const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
    const startupMs = Date.now() - started;
    return Object.assign(await Browser.connect(`ws://127.0.0.1:${port}${path}`), { proc, port, startupMs });
  }
  static async connect(url) {
    const b = new Browser();
    b.pending = new Map();
    b.listeners = [];
    b.id = 0;
    b.ws = new WebSocket(url);
    await new Promise((res, rej) => {
      b.ws.onopen = res;
      b.ws.onerror = () => rej(new Error('CDP socket failed'));
    });
    // A browser that has gone answers nothing any more.
    b.ws.onclose = () => {
      for (const p of b.pending.values()) p.rej(new Error(p.method + ': the browser closed'));
      b.pending.clear();
    };
    b.ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      for (const l of b.listeners) if (l.method === msg.method && l.sessionId === msg.sessionId) l.fn(msg.params);
      const p = b.pending.get(msg.id);
      if (!p) return;
      b.pending.delete(msg.id);
      if (msg.error) p.rej(new Error(`${p.method}: ${msg.error.message}`));
      else p.res(msg.result);
    };
    return b;
  }
  send(method, params = {}, sessionId) {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error(`${method}: the browser closed`));
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej, method });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  async targets() {
    return (await this.send('Target.getTargets', { filter: [{}] })).targetInfos;
  }
  async attach(targetId) {
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    return new Session(this, sessionId);
  }
  async open(url, timeout) {
    const { targetId } = await this.send('Target.createTarget', { url });
    const s = await this.attach(targetId);
    s.targetId = targetId;
    await until(() => s.eval('document.readyState === "complete" && location.href !== "about:blank"'), {
      what: `load of ${url}`,
      timeout,
    });
    return s;
  }
  async close() {
    const exited = new Promise((r) => this.proc.once('exit', r));
    this.send('Browser.close').catch(() => {});
    await Promise.race([exited, sleep(6000)]);
    if (this.proc.exitCode === null) spawnSync('taskkill', ['/T', '/F', '/PID', String(this.proc.pid)], { stdio: 'ignore' });
    this.ws.close();
  }
}

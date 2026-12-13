/**
 * Minimal Chrome DevTools Protocol driver over the Chrome Headless Shell that
 * Remotion already installs. Used by the studio smoke test and the visual tests,
 * so no extra browser download (Playwright, Puppeteer) is needed.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function headlessShellPath(root = process.cwd()): string {
  const base = join(root, 'node_modules', '.remotion', 'chrome-headless-shell');
  if (!existsSync(base)) throw new Error(`Chrome Headless Shell not found under ${base}. Run setup.bat first.`);
  for (const ver of readdirSync(base)) {
    for (const plat of ['win64', 'linux64', 'mac-arm64', 'mac-x64']) {
      const dir = join(base, ver, plat);
      if (!existsSync(dir)) continue;
      for (const sub of readdirSync(dir)) {
        const exe = join(dir, sub, process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell');
        if (existsSync(exe)) return exe;
      }
    }
  }
  throw new Error(`No chrome-headless-shell executable under ${base}`);
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export class CdpPage {
  private id = 0;
  private pending = new Map<number, Pending>();
  readonly console: string[] = [];
  /** Every URL the page asked for (filled once Network.enable has been sent). */
  readonly requests: string[] = [];
  private listeners = new Map<string, ((p: unknown) => void)[]>();

  constructor(private ws: WebSocket, private sessionId: string) {}

  /** @internal */ dispatch(msg: { id?: number; method?: string; params?: unknown; error?: { message: string }; result?: unknown; sessionId?: string }): void {
    if (msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method) {
      if (msg.method === 'Runtime.consoleAPICalled') {
        const p = msg.params as { type: string; args: { value?: unknown; description?: string }[] };
        this.console.push(`${p.type}: ${p.args.map((a) => (a.value !== undefined ? String(a.value) : a.description ?? '')).join(' ')}`);
      }
      if (msg.method === 'Network.requestWillBeSent') {
        this.requests.push((msg.params as { request: { url: string } }).request.url);
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const p = msg.params as { exceptionDetails: { text: string; exception?: { description?: string } } };
        this.console.push(`exception: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`);
      }
      for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
    }
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = 1_000_000 + ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId: this.sessionId }));
    return new Promise<T>((resolve, reject) => this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject }));
  }

  once(method: string, timeoutMs = 60000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), timeoutMs);
      const list = this.listeners.get(method) ?? [];
      const fn = (p: unknown) => {
        clearTimeout(timer);
        this.listeners.set(method, (this.listeners.get(method) ?? []).filter((f) => f !== fn));
        resolve(p);
      };
      list.push(fn);
      this.listeners.set(method, list);
    });
  }

  async goto(url: string): Promise<void> {
    const loaded = this.once('Page.loadEventFired');
    await this.send('Page.navigate', { url });
    await loaded;
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const r = await this.send<{ result: { value?: T; description?: string }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value as T;
  }

  async waitFor<T>(expression: string, timeoutMs = 60000, pollMs = 200): Promise<T> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = await this.eval<T>(expression);
      if (v) return v;
      if (Date.now() > end) throw new Error(`timeout waiting for: ${expression}`);
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  async screenshot(): Promise<Buffer> {
    const r = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(r.data, 'base64');
  }
}

export class CdpBrowser {
  private constructor(private proc: ChildProcess, private ws: WebSocket, private profile: string) {}
  private nextId = 0;
  private pending = new Map<number, Pending>();
  private pages = new Map<string, CdpPage>();

  static async launch(opts: { width?: number; height?: number; gpu?: boolean; args?: string[] } = {}): Promise<CdpBrowser> {
    const profile = mkdtempSync(join(tmpdir(), 'map-animation-cdp-'));
    const args = [
      '--headless',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      `--window-size=${opts.width ?? 1500},${opts.height ?? 940}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--hide-scrollbars',
      '--mute-audio',
    ];
    if (opts.gpu !== false) args.push('--use-gl=angle', process.platform === 'win32' ? '--use-angle=d3d11' : '--use-angle=default', '--ignore-gpu-blocklist', '--enable-gpu-rasterization');
    args.push(...(opts.args ?? []), 'about:blank');
    const proc = spawn(headlessShellPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error(`headless shell did not start: ${buf.slice(-400)}`)), 30000);
      proc.stderr!.on('data', (d: Buffer) => {
        buf += d.toString();
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      proc.on('exit', (code) => reject(new Error(`headless shell exited (${code}): ${buf.slice(-400)}`)));
    });
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP websocket failed')), { once: true });
    });
    const b = new CdpBrowser(proc, ws, profile);
    ws.addEventListener('message', (ev) => b.onMessage(String(ev.data)));
    return b;
  }

  private onMessage(raw: string): void {
    const msg = JSON.parse(raw) as { id?: number; sessionId?: string; error?: { message: string }; result?: unknown };
    if (msg.sessionId) {
      this.pages.get(msg.sessionId)?.dispatch(msg as never);
      return;
    }
    if (msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    }
  }

  private send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.nextId;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise<T>((resolve, reject) => this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject }));
  }

  async newPage(width = 1500, height = 940): Promise<CdpPage> {
    const { targetId } = await this.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const page = new CdpPage(this.ws, sessionId);
    this.pages.set(sessionId, page);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Network.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    return page;
  }

  async close(): Promise<void> {
    try {
      // Chrome can exit before acknowledging Browser.close over the socket.
      const disconnected = new Promise<void>((resolve) => {
        if (this.ws.readyState === WebSocket.CLOSED) resolve();
        else this.ws.addEventListener('close', () => resolve(), { once: true });
      });
      if (this.ws.readyState === WebSocket.OPEN) await Promise.race([this.send('Browser.close'), disconnected]);
    } catch {
      /* already closing */
    }
    this.ws.close();
    await new Promise((r) => setTimeout(r, 300));
    if (this.proc.exitCode == null) this.proc.kill();
    try {
      rmSync(this.profile, { recursive: true, force: true });
    } catch {
      /* Chrome may still hold a lock; the OS temp cleaner removes it */
    }
  }
}

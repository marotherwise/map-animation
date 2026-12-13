/**
 * Offline mode and network guard.
 *
 * Offline mode is explicit: MAP_ANIMATION_OFFLINE=1, `--offline`, or the
 * `offline` flag in userdata/settings.json. While active:
 *  - downloaders refuse to run (no silent downloads),
 *  - `installNetworkGuard()` patches Node's net/tls connect so any attempt to
 *    reach a non-loopback host throws immediately (used by the CLI, studio
 *    server and the offline acceptance test).
 */
import net from 'node:net';
import tls from 'node:tls';

let offline = process.env.MAP_ANIMATION_OFFLINE === '1';
const blocked: string[] = [];

export function setOffline(value: boolean): void {
  offline = value;
  if (value) process.env.MAP_ANIMATION_OFFLINE = '1';
}

export function isOffline(): boolean {
  return offline;
}

export class OfflineViolationError extends Error {
  code = 'OFFLINE_VIOLATION';
}

export function assertOnlineAllowed(what: string): void {
  if (offline) {
    throw new OfflineViolationError(`Offline mode is active; refusing to ${what}. Install data packs with setup.bat while online.`);
  }
}

export function isLoopbackHost(host: string | undefined | null): boolean {
  if (!host) return true; // unix sockets / pipes
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || h.startsWith('127.') || h === '0.0.0.0' || h.endsWith('.localhost');
}

function hostOf(args: unknown[]): string | undefined {
  const a0 = args[0];
  if (a0 && typeof a0 === 'object' && !Array.isArray(a0)) {
    const o = a0 as { host?: string; path?: string };
    if (o.path) return undefined;
    return o.host ?? 'localhost';
  }
  if (typeof a0 === 'number') return typeof args[1] === 'string' ? (args[1] as string) : 'localhost';
  if (typeof a0 === 'string') return undefined; // pipe path
  return undefined;
}

let guardInstalled = false;

/** Block every non-loopback outbound TCP/TLS connection from this Node process. */
export function installNetworkGuard(): void {
  if (guardInstalled) return;
  guardInstalled = true;
  const wrap = <T extends (...a: any[]) => any>(orig: T, name: string): T =>
    function (this: unknown, ...args: unknown[]) {
      const host = hostOf(args);
      if (!isLoopbackHost(host)) {
        blocked.push(`${name}:${host}`);
        throw new OfflineViolationError(`Network guard blocked outbound connection to ${host} (offline mode).`);
      }
      return orig.apply(this, args);
    } as T;
  (net as any).connect = wrap(net.connect, 'net.connect');
  (net as any).createConnection = wrap(net.createConnection, 'net.createConnection');
  (tls as any).connect = wrap(tls.connect, 'tls.connect');
  const origSocketConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const host = hostOf(args);
    if (!isLoopbackHost(host)) {
      blocked.push(`socket:${host}`);
      throw new OfflineViolationError(`Network guard blocked outbound connection to ${host} (offline mode).`);
    }
    return (origSocketConnect as any).apply(this, args);
  } as typeof origSocketConnect;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (!isLoopbackHost(url.hostname)) {
      blocked.push(`fetch:${url.hostname}`);
      throw new OfflineViolationError(`Network guard blocked fetch to ${url.hostname} (offline mode).`);
    }
    return origFetch(input, init);
  }) as typeof fetch;
}

export function blockedAttempts(): readonly string[] {
  return blocked;
}

#!/usr/bin/env node
import { register } from 'tsx/esm/api';
register();
// Standard output is reserved for JSON-RPC, even when libraries log progress.
console.log = console.info = console.warn = (...args) => console.error(...args);
const { start } = await import('../apps/mcp/server.ts');
start();

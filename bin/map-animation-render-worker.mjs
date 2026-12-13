import { parentPort, workerData } from 'node:worker_threads';
import { register } from 'tsx/esm/api';

if (!parentPort) throw new Error('Start this renderer through the MCP server.');
register();
const abort = new AbortController();
parentPort.on('message', message => { if (message === 'cancel') abort.abort(); });
try {
  const { renderMcpJob } = await import('../apps/mcp/server.ts');
  const result = await renderMcpJob(workerData.req, workerData.directory, workerData.names, {
    signal: abort.signal,
    markRendering: () => parentPort.postMessage({ type: 'rendering' }),
    onProgress: value => parentPort.postMessage({ type: 'progress', value }),
  });
  parentPort.postMessage({ type: 'done', value: result });
} catch (error) {
  const { errorPayload } = await import('../apps/cli/exit-codes.ts');
  parentPort.postMessage({ type: 'error', value: errorPayload(error) });
} finally {
  parentPort.close();
}

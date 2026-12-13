import { useEffect, useState } from 'react';
import { Modal, Segmented } from './components.tsx';
import type { Dict } from './i18n.ts';

type Client = 'manual' | 'codex' | 'claude';

function CopyLine({ label, text, t }: { label: string; text: string; t: Dict }) {
  const [result, setResult] = useState<'copy' | 'copied' | 'failed'>('copy');
  useEffect(() => {
    if (result !== 'copied') return;
    const timer = setTimeout(() => setResult('copy'), 1800);
    return () => clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  }

  return <div className="copy-field">
    <span className="field-label">{label}</span>
    <div className="copy-line">
      <code dir="auto">{text}</code>
      <button className="ghost small" onClick={copy} aria-live="polite">
        {result === 'copied' ? t.copied : t.copy}
      </button>
    </div>
    {result === 'failed' && <span role="status">{t.copyHint}</span>}
  </div>;
}

export function McpGuide({ entry, t, onClose }: { entry: string; t: Dict; onClose: () => void }) {
  const [client, setClient] = useState<Client>('manual');
  // PowerShell single-quoted literals preserve spaces and dollar signs.
  const path = "'" + entry.replaceAll("'", "''") + "'";
  const command = client === 'codex'
    ? 'codex mcp add map-animation -- node ' + path
    : 'claude mcp add --transport stdio --scope local map-animation -- node ' + path;

  return <Modal title={t.localMcp} closeLabel={t.close} onClose={onClose}>
    <div className="mcp-guide">
      <p dir="auto">{t.mcpIntro}</p>
      <Segmented<Client> label={t.localMcp} value={client} onChange={setClient} options={[
        { value: 'manual', label: t.manual }, { value: 'codex', label: 'Codex CLI' }, { value: 'claude', label: 'Claude Code' },
      ]} />
      {client === 'manual' ? <>
        <p dir="auto">{t.mcpManual}</p>
        <CopyLine label={t.mcpCommand} text="node" t={t} />
        <CopyLine label={t.mcpArg} text={entry} t={t} />
      </> : <>
        <p dir="auto">{t.mcpCli}</p>
        <CopyLine key={client} label="PowerShell" text={command} t={t} />
      </>}
      <CopyLine label={t.mcpTest} text={t.mcpPrompt} t={t} />
      <p className="muted" dir="auto">{t.mcpOutput} <code dir="ltr">output/mcp/</code></p>
    </div>
  </Modal>;
}

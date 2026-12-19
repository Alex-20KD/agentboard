import { useEffect, useState } from 'react';

type ApiStatus = 'checking' | 'online' | 'offline';

export default function App() {
  const [status, setStatus] = useState<ApiStatus>('checking');

  useEffect(() => {
    const controller = new AbortController();

    fetch('/api/health', { signal: controller.signal })
      .then((res) => (res.ok ? setStatus('online') : setStatus('offline')))
      .catch(() => {
        if (!controller.signal.aborted) setStatus('offline');
      });

    return () => controller.abort();
  }, []);

  return (
    <main className="shell">
      <p className="eyebrow">Real-time coordination for humans and AI agents</p>
      <h1>AgentBoard</h1>
      <p className="lede">
        A Kanban board where people and AI agents claim tasks, see each other&apos;s
        presence in real time, and never step on each other&apos;s work.
      </p>

      <div className="status" data-status={status}>
        <span className="dot" aria-hidden="true" />
        API: {status}
      </div>

      <p className="hint">Scaffold ready. Boards, auth and real-time are next.</p>
    </main>
  );
}

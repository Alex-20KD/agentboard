#!/usr/bin/env node
// Production uptime and error monitor used by .github/workflows/ops-monitor.yml.
//
// Probes the public web app, /api/health (which checks Postgres) and the
// unresolved server errors captured by the API. While something fails it keeps
// a GitHub issue labeled "ops-alert" open/updated, and closes it after
// recovery. Run locally with `node scripts/ops-monitor.mjs --dry-run`.

const baseUrl = (process.env.AGENTBOARD_URL || 'https://agentboard-drab.vercel.app').replace(
  /\/+$/,
  '',
);
const cronSecret = process.env.OPS_CRON_SECRET || '';
const githubToken = process.env.GITHUB_TOKEN || '';
const repository = process.env.GITHUB_REPOSITORY || '';
const githubApiUrl = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
const serverUrl = (process.env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/+$/, '');
const runUrl =
  repository && process.env.GITHUB_RUN_ID
    ? `${serverUrl}/${repository}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : '';
const dryRun = process.argv.includes('--dry-run') || !githubToken || !repository;
const ALERT_LABEL = 'ops-alert';
const ALERT_TITLE = '[ops] Alerta de producción';

const problems = [];
const errorSummaries = [];

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function snippet(value, max = 240) {
  const clean = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function fetchWithTimeout(url, options = {}, timeoutMs = 20_000) {
  return fetch(url, {
    ...options,
    headers: {
      'user-agent': 'agentboard-ops-monitor',
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function runChecks() {
  // 1. Static web app (Vercel static hosting).
  try {
    const response = await fetchWithTimeout(`${baseUrl}/`);
    const html = await response.text();
    if (response.status !== 200) {
      problems.push(`Web app: HTTP ${response.status} en /`);
    } else if (!html.includes('<title>AgentBoard</title>')) {
      problems.push('Web app: el HTML de / no contiene el título esperado de AgentBoard');
    }
  } catch (error) {
    problems.push(`Web app: sin respuesta (${errorMessage(error)})`);
  }

  // 2. API health, including its database probe.
  try {
    const response = await fetchWithTimeout(`${baseUrl}/api/health`);
    const body = await readJson(response);
    if (
      response.status !== 200 ||
      body?.status !== 'ok' ||
      body?.checks?.database !== 'ok'
    ) {
      problems.push(
        `Health: HTTP ${response.status}, status=${body?.status ?? 'desconocido'}, ` +
          `database=${body?.checks?.database ?? 'desconocido'}`,
      );
    }
  } catch (error) {
    problems.push(`Health: sin respuesta (${errorMessage(error)})`);
  }

  // 3. Unresolved server errors captured by the API error handler.
  if (!cronSecret) {
    problems.push('Monitor de errores: falta el secreto OPS_CRON_SECRET en GitHub Actions');
    return;
  }
  try {
    const response = await fetchWithTimeout(`${baseUrl}/api/admin/errors?status=unresolved`, {
      headers: { authorization: `Bearer ${cronSecret}` },
    });
    const body = await readJson(response);
    if (response.status !== 200) {
      problems.push(`Monitor de errores: HTTP ${response.status} en /api/admin/errors`);
      return;
    }
    const errors = Array.isArray(body?.errors) ? body.errors : [];
    if (errors.length > 0) {
      problems.push(
        `Errores sin resolver en el servidor: ${errors.length} grupo(s) ` +
          `(${body?.counts?.unresolved ?? errors.length} sin resolver)`,
      );
      errorSummaries.push(...errors.slice(0, 10));
    }
  } catch (error) {
    problems.push(`Monitor de errores: sin respuesta (${errorMessage(error)})`);
  }
}

async function github(path, options = {}) {
  const response = await fetchWithTimeout(`${githubApiUrl}${path}`, {
    ...options,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${githubToken}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'agentboard-ops-monitor',
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (response.status === 404) return { status: 404, data: null };
  if (!response.ok) {
    throw new Error(
      `GitHub API ${options.method ?? 'GET'} ${path} -> HTTP ${response.status}: ${snippet(text, 200)}`,
    );
  }
  return { status: response.status, data };
}

async function ensureAlertLabel() {
  const existing = await github(`/repos/${repository}/labels/${ALERT_LABEL}`);
  if (existing.status === 404) {
    await github(`/repos/${repository}/labels`, {
      method: 'POST',
      body: JSON.stringify({
        name: ALERT_LABEL,
        color: 'd73a4a',
        description: 'Alertas automáticas del monitor de producción',
      }),
    });
  }
}

async function openAlertIssues() {
  const { data } = await github(
    `/repos/${repository}/issues?state=open&labels=${ALERT_LABEL}&per_page=10`,
  );
  return (Array.isArray(data) ? data : []).filter((issue) => !issue.pull_request);
}

function buildIssueBody(checkedAt) {
  const lines = [
    `El monitor automático de producción detectó problemas el **${checkedAt}**.`,
    ...(runUrl ? ['', `Ejecución: ${runUrl}`] : []),
    '',
    '### Problemas detectados',
    '',
    ...problems.map((problem) => `- ${problem}`),
  ];

  if (errorSummaries.length > 0) {
    lines.push('', '### Errores sin resolver', '');
    for (const item of errorSummaries) {
      lines.push(
        `- **${snippet(item.name || 'Error', 80)}**: ${snippet(item.message, 300)}`,
        `  - Ruta: \`${item.method || '?'} ${item.path || '?'}\` · count: ${item.count} · último: ${item.lastSeenAt || '?'} · id: \`${item.id}\``,
      );
    }
    lines.push(
      '',
      'Tras corregir el fallo, marca los errores como resueltos con ' +
        '`POST /api/admin/errors/resolve` (Bearer `CRON_SECRET`); el monitor cerrará ' +
        'este issue automáticamente cuando todas las comprobaciones pasen.',
    );
  }

  lines.push(
    '',
    '_Este issue se actualiza en cada ejecución del monitor (cada 10 minutos) y se cierra solo al recuperarse._',
  );
  return lines.join('\n');
}

async function syncAlertIssue(checkedAt) {
  if (dryRun) {
    console.log(
      `[dry-run] GitHub issue handling skipped (${problems.length > 0 ? 'would open/update alert' : 'no alert'}).`,
    );
    return;
  }

  await ensureAlertLabel();
  const openIssues = await openAlertIssues();

  if (problems.length > 0) {
    const body = buildIssueBody(checkedAt);
    if (openIssues.length === 0) {
      const created = await github(`/repos/${repository}/issues`, {
        method: 'POST',
        body: JSON.stringify({ title: ALERT_TITLE, body, labels: [ALERT_LABEL] }),
      });
      console.log(`Created alert issue #${created.data?.number}`);
    } else {
      for (const issue of openIssues) {
        await github(`/repos/${repository}/issues/${issue.number}`, {
          method: 'PATCH',
          body: JSON.stringify({ title: ALERT_TITLE, body }),
        });
      }
      console.log(`Updated alert issue #${openIssues[0].number}`);
    }
    return;
  }

  if (openIssues.length === 0) {
    console.log('No open alert issues.');
    return;
  }

  for (const issue of openIssues) {
    await github(`/repos/${repository}/issues/${issue.number}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        body: `✅ Producción recuperada: todas las comprobaciones pasan (${checkedAt}).`,
      }),
    });
    await github(`/repos/${repository}/issues/${issue.number}`, {
      method: 'PATCH',
      body: JSON.stringify({ state: 'closed' }),
    });
  }
  console.log(`Closed ${openIssues.length} recovered alert issue(s).`);
}

const checkedAt = new Date().toISOString();
await runChecks();

console.log(`Production checks at ${checkedAt} for ${baseUrl}:`);
if (problems.length === 0) {
  console.log('  OK: web app, API /api/health (database) and error tracker.');
} else {
  for (const problem of problems) console.log(`  FAIL: ${problem}`);
}

try {
  await syncAlertIssue(checkedAt);
} catch (error) {
  console.error(`GitHub alert handling failed: ${errorMessage(error)}`);
  problems.push(`No se pudo actualizar el issue de alerta: ${errorMessage(error)}`);
}

process.exitCode = problems.length > 0 ? 1 : 0;

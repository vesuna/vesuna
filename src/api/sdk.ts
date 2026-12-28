export const adapters = ['vesuna-langchain', 'vesuna-openai-agents', 'vesuna-vercel-ai'] as const;
export const tagFor = (name: string) => `${name}/0.1.1`;

export async function downloadWindow(name: (typeof adapters)[number], read = fetch) {
  try {
    const response = await read(`https://api.npmjs.org/downloads/point/last-month/${name}`, { redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (!response.ok) return null;
    const row = await response.json();
    if (
      row.package !== name ||
      !Number.isSafeInteger(row.downloads) ||
      row.downloads < 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row.start) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row.end) ||
      row.start > row.end
    )
      return null;
    return { downloads: row.downloads, start: row.start, end: row.end };
  } catch {
    return null;
  }
}

async function snapshot() {
  return Promise.all(adapters.map(async (name) => ({ name, window: await downloadWindow(name) })));
}
let cached: { until: number; data: ReturnType<typeof snapshot> } | undefined;
export function npmDownloads() {
  const now = Date.now();
  if (!cached || now >= cached.until) cached = { until: now + 3600000, data: snapshot() };
  return cached.data;
}

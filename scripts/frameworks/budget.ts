export interface Budget {
  token: string;
  jobId: string;
  requestId: string;
  provider: string;
  label: string;
  tool: string;
  maxMicros: string;
  origin?: string;
  reportSdk?: boolean;
}
export interface Receipt<T> {
  providerRequestId: string;
  chargedMicros: string;
  output: T;
}

const packageTag: string = '';

export async function request(origin: string, token: string, path: string, body?: object, key?: string, reportSdk = true) {
  if (!token.trim() || !(origin === 'https://vesuna.app' || /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)))
    throw Error('Invalid Vesuna origin or operator token');
  const response = await fetch(origin + '/v1/jobs' + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      authorization: 'Bearer ' + token,
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
      ...(key && reportSdk && packageTag ? { 'x-vesuna-sdk': packageTag } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw Error('Vesuna returned HTTP ' + response.status + ' for ' + path);
  return { status: response.status, data: await response.json() };
}

export async function withBudget<T>(budget: Budget, call: () => Promise<Receipt<T>>) {
  const { token, jobId, requestId, provider, tool, label, maxMicros, origin = 'https://vesuna.app' } = budget;
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(jobId) || !/^[a-zA-Z0-9_-]{8,128}$/.test(requestId) || !/^([1-9]\d{0,17})$/.test(maxMicros))
    throw Error('Invalid budget settings');
  const { status, data: op } = await request(origin, token, '/' + jobId + '/reservations', { provider, tool, label, maxMicros }, requestId, budget.reportSdk);
  if (op.decision === 'blocked' && op.state === 'denied')
    return { decision: 'blocked' as const, reason: String(op.reason), operationId: String(op.operationId) };
  if (op.replayed === true) return { decision: 'replayed' as const, operationId: String(op.operationId) };
  if (
    status !== 201 ||
    op.replayed !== false ||
    op.decision !== 'allowed' ||
    op.state !== 'dispatching' ||
    op.heldMicros !== maxMicros ||
    op.destination?.provider !== provider ||
    typeof op.operationId !== 'string' ||
    !/^[a-zA-Z0-9_-]{6,100}$/.test(op.operationId)
  )
    throw Error('No fresh grant. Provider skipped.');
  const operationId: string = op.operationId;
  const pending = 'Check job ' + jobId + ' operation ' + operationId + ' before retrying.';
  const receipt = await Promise.resolve()
    .then(call)
    .catch(() => {
      throw Error(pending);
    });
  if (
    !receipt ||
    typeof receipt.chargedMicros !== 'string' ||
    !/^(0|[1-9]\d{0,17})$/.test(receipt.chargedMicros) ||
    typeof receipt.providerRequestId !== 'string' ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(receipt.providerRequestId)
  )
    throw Error(pending);
  const { chargedMicros, providerRequestId, output } = receipt;
  const { data } = await request(origin, token, '/' + jobId + '/operations/' + operationId + '/settlement', { chargedMicros, providerRequestId }).catch(() => {
    throw Error(pending);
  });
  if (data.state !== 'settled' || data.confirmedMicros !== chargedMicros || data.operationId !== operationId || data.overcharged) throw Error(pending);
  return { decision: 'settled' as const, operationId, chargedMicros, output };
}

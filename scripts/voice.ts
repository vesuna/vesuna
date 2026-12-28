import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { budgetedSample, QuotaRefusal } from './budgeted-sample.ts';

const provider = 'elevenlabs';
const text = 'Your budget is set.';
const model = 'eleven_multilingual_v2';
const maximum = String(text.length * 80);

export async function runVoice(token: string, key: string, send = fetch, log = console.log) {
  if (!token?.trim() || !key?.trim()) throw Error('Set VESUNA_TOKEN and ELEVENLABS_API_KEY in your backend environment.');
  return budgetedSample(
    token,
    { provider, model, maximum, label: 'Voice clip at list price' },
    async () => {
      const response = await send('https://api.elevenlabs.io/v1/text-to-speech/CwhRBWXzGAHq8TQ4Fs17?output_format=mp3_44100_128', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: model }),
      });
      if (response.status === 401 && (await response.json()).detail?.status === 'quota_exceeded') throw new QuotaRefusal();
      const providerRequestId = response.headers.get('request-id');
      if (
        !response.ok ||
        !response.headers.get('content-type')?.startsWith('audio/mpeg') ||
        !providerRequestId ||
        !/^[A-Za-z0-9._:-]{1,128}$/.test(providerRequestId)
      )
        throw Error('Check provider history before resolving the hold. HTTP ' + response.status);
      const audio = new Uint8Array(await response.arrayBuffer());
      const units = response.headers.get('character-cost');
      if (!audio.length || (units !== null && Number(units) !== text.length)) throw Error('Unexpected audio or usage. Review the hold.');
      return { providerRequestId, chargedMicros: maximum, output: { audio, characters: text.length, providerUnits: units } };
    },
    send,
    log,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== '--live') {
    console.log(
      'Set VESUNA_TOKEN and ELEVENLABS_API_KEY, then run node scripts/voice.ts --live for one paid 19-character clip. Each invocation creates a new job.',
    );
  } else {
    const { audio, ...receipt } = await runVoice(process.env.VESUNA_TOKEN ?? '', process.env.ELEVENLABS_API_KEY ?? '');
    const file = 'voice-' + receipt.jobId + '.mp3';
    await writeFile(file, audio, { flag: 'wx', mode: 0o600 });
    console.log({ ...receipt, file });
  }
}

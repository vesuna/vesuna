import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

const origin = 'https://vesuna.app';
const registry = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
const agentId = 28834;
const name = 'app.vesuna/vesuna';
const url = 'https://registry.modelcontextprotocol.io/v0.1/servers/app.vesuna%2Fvesuna/versions/latest';

async function read(endpoint, body) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(endpoint, {
        signal: AbortSignal.timeout(12000),
        headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });
      assert.ok(response.ok, `${endpoint} returned HTTP ${response.status}`);
      const json = await response.json();
      assert.ok(!json.error, `${endpoint} returned an error`);
      return json;
    } catch (error) {
      if (attempt === 3) throw error;
      await wait(attempt * 1500);
    }
  }
}

const { registrations, ...metadata } = await read(origin + '/.well-known/agent-registration.json');
assert.ok(registrations.some((entry) => entry.agentId === agentId && entry.agentRegistry === 'eip155:4663:' + registry));
assert.equal(metadata.name, 'Vesuna');
assert.equal(metadata.active, true);
const mcp = metadata.services.find((service) => service.name === 'MCP');
assert.equal(mcp.endpoint, origin + '/mcp');

const listing = await read(url);
assert.equal(listing._meta['io.modelcontextprotocol.registry/official'].status, 'active');
assert.equal(listing.server.name, name);
assert.equal(listing.server.websiteUrl, origin);
assert.ok(listing.server.remotes.some((remote) => remote.url === mcp.endpoint && remote.type === 'streamable-http'));
const rpc = (endpoint, method, params) => read(endpoint, { jsonrpc: '2.0', id: 1, method, params }).then((data) => data.result);
const { tools } = await rpc(mcp.endpoint, 'tools/list', {});
assert.deepEqual(tools.map((tool) => tool.name).sort(), [...mcp.mcpTools].sort());
assert.ok(tools.length && tools.every((tool) => tool.annotations?.readOnlyHint === true));
console.log('MCP Registry active:', name, listing.server.version, tools.length, 'tools marked read-only');

async function checkChain(endpoint) {
  assert.equal(Number(await rpc(endpoint, 'eth_chainId', [])), 4663);
  // ERC-721 tokenURI(uint256) returns an ABI-encoded string. Read only the declared bytes, excluding padding.
  const data = '0xc87b56dd' + agentId.toString(16).padStart(64, '0');
  const hex = await rpc(endpoint, 'eth_call', [{ to: registry, data }, 'latest']);
  const bytes = Buffer.from(hex.slice(2), 'hex');
  assert.equal(BigInt(hex.slice(0, 66)), 32n);
  const length = Number(BigInt('0x' + bytes.subarray(32, 64).toString('hex')));
  assert.ok(length > 0 && length <= bytes.length - 64);
  const uri = bytes.subarray(64, 64 + length).toString();
  const prefix = 'data:application/json;base64,';
  assert.ok(uri.startsWith(prefix));
  assert.deepEqual(JSON.parse(Buffer.from(uri.slice(prefix.length), 'base64').toString()), metadata);
  console.log('ERC-8004 metadata matches the domain record:', agentId, endpoint);
}

for (const endpoint of ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood.rpc.pinax.network']) {
  await checkChain(endpoint);
}

const clawHubSkill = await read('https://clawhub.ai/api/v1/skills/vesuna');
assert.equal(clawHubSkill.skill.slug, 'vesuna');
assert.equal(clawHubSkill.owner.handle, 'vesuna');
assert.ok(clawHubSkill.latestVersion.version);
console.log('ClawHub publisher confirmed: @vesuna', clawHubSkill.latestVersion.version);

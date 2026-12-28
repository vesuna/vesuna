import { RunContext } from '@openai/agents';
import { createTool } from 'vesuna-openai-agents';
import { z } from 'zod';
import { run } from '../run.ts';

await run('route_ticket', async ({ budget, second, record }) => {
  const tool = createTool({
    budget,
    description: 'Route a support ticket to the right queue.',
    schema: z.object({ ticket: z.string().min(1) }).strict(),
    execute: async ({ ticket }) => record(/invoice|refund/i.test(ticket) ? 'Billing' : 'Technical support'),
  });
  const ticket = second ? 'Cannot sign in' : 'Missing invoice';
  return tool.invoke(new RunContext(), JSON.stringify({ ticket }));
});

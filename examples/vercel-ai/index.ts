import { createTool } from 'vesuna-vercel-ai';
import { z } from 'zod';
import { run } from '../run.ts';

await run('quote_delivery', async ({ budget, second, record }) => {
  const tool = createTool({
    budget,
    description: 'Quote standard or express delivery for a parcel.',
    schema: z.object({ kg: z.number().positive(), express: z.boolean() }).strict(),
    execute: async ({ kg, express }) => record('Delivery $' + (4 + Math.ceil(kg) * 2 + (express ? 8 : 0)).toFixed(2)),
  });
  if (!tool.execute) throw Error('Missing delivery tool');
  return tool.execute({ kg: 1.5, express: second }, { toolCallId: budget.requestId, messages: [], context: {} });
});

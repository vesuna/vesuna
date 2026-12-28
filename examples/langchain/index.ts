import { createTool } from 'vesuna-langchain';
import { z } from 'zod';
import { run } from '../run.ts';

const invoices = { 'INV-101': 'paid', 'INV-102': 'pending' };
await run('invoice_status', async ({ budget, second, record }) => {
  const tool = createTool({
    budget,
    description: 'Look up an invoice before sending a payment reminder.',
    schema: z.object({ invoice: z.enum(['INV-101', 'INV-102']) }).strict(),
    execute: async ({ invoice }) => record(invoice + ' is ' + invoices[invoice]),
  });
  return tool.invoke({ invoice: second ? 'INV-102' : 'INV-101' });
});

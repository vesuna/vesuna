import { tool as langchainTool } from '@langchain/core/tools';
import { tool as openaiTool } from '@openai/agents';
import { tool as vercelTool } from 'ai';
import { z } from 'zod';
import { type Budget, type Receipt, withBudget } from './budget.ts';

const name = 'classify_ticket';
const description = 'Classify a short support ticket. Stop if the budget blocks this step.';
const schema = z.object({ ticket: z.string().regex(/^[ -~]{1,160}$/) }).strict();
type Ticket = z.infer<typeof schema>;
type Classifier = (ticket: string) => Promise<Receipt<string>>;

function action(budget: Budget, classify: Classifier) {
  return async (input: Ticket) => {
    const { ticket } = schema.parse(input);
    return withBudget(budget, () => classify(ticket));
  };
}

export function langchain(budget: Budget, classify: Classifier) {
  return langchainTool(action(budget, classify), { name, description, schema });
}
export function openai(budget: Budget, classify: Classifier) {
  return openaiTool({ name, description, parameters: schema, execute: action(budget, classify), errorFunction: null });
}
export function vercel(budget: Budget, classify: Classifier) {
  return vercelTool({ description, inputSchema: schema, execute: action(budget, classify) });
}

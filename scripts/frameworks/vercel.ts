import { type Tool, tool } from 'ai';
import type { z } from 'zod';
import { type Classifier, type Definition, example, prepare } from './adapter.ts';
import type { Budget } from './budget.ts';

export type { Definition } from './adapter.ts';
export { type Budget, type Receipt, withBudget } from './budget.ts';

export function createTool<S extends z.ZodObject, T>(
  definition: Definition<S, T>,
): Tool<Record<string, unknown>, Awaited<ReturnType<typeof import('./budget.ts').withBudget<T>>>> {
  const { description, schema, run } = prepare(definition);
  return tool({ description, inputSchema: schema, execute: run });
}
export function vercel(budget: Budget, classify: Classifier) {
  return createTool(example(budget, classify));
}

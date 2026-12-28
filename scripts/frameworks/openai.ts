import { tool } from '@openai/agents';
import type { z } from 'zod';
import { type Classifier, type Definition, example, prepare } from './adapter.ts';
import type { Budget } from './budget.ts';

export type { Definition } from './adapter.ts';
export { type Budget, type Receipt, withBudget } from './budget.ts';

export function createTool<S extends z.ZodObject, T>(definition: Definition<S, T>) {
  const { name, description, schema, run } = prepare(definition);
  return tool<z.ZodObject, unknown, Awaited<ReturnType<typeof run>>>({ name, description, parameters: schema, execute: run, errorFunction: null });
}
export function openai(budget: Budget, classify: Classifier) {
  return createTool(example(budget, classify));
}

import { z } from 'zod';
import { type Budget, type Receipt, withBudget } from './budget.ts';

export interface Definition<S extends z.ZodObject, T> {
  budget: Budget;
  description: string;
  schema: S;
  execute: (input: z.output<S>) => Promise<Receipt<T>>;
}
export function prepare<S extends z.ZodObject, T>({ budget, description, schema, execute }: Definition<S, T>) {
  const step = { ...budget };
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(step.tool)) throw Error('Use a tool name with 1–64 letters, digits, underscores or hyphens.');
  return {
    name: step.tool,
    description,
    schema,
    run: async (input: unknown) => {
      const parsed = schema.parse(input);
      return withBudget(step, () => execute(parsed));
    },
  };
}
export type Classifier = (ticket: string) => Promise<Receipt<string>>;
export function example(budget: Budget, classify: Classifier) {
  return {
    budget,
    description: 'Classify a short support ticket. Stop if the budget blocks this step.',
    schema: z.object({ ticket: z.string().regex(/^[ -~]{1,160}$/) }).strict(),
    execute: ({ ticket }: { ticket: string }) => classify(ticket),
  };
}

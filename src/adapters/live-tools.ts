/**
 * The only requests a live provider can be asked to run. Each one is a fixed prompt with a fixed output ceiling,
 * so its cost can be bounded before it is sent. A caller picks a tool by name and can never supply prompt text.
 */
export interface LiveTool {
  system: string;
  prompt: string;
  /** Hard ceiling on billed output. Thinking counts toward it. */
  maxOutputTokens: number;
}

export const LIVE_TOOLS: Record<string, LiveTool> = {
  'budget-brief': {
    system: 'You write short, plain briefs for operations teams. Answer in one paragraph of at most 120 words.',
    prompt: 'Explain the difference between a cost estimate and a hard spending limit for an automated job, and when each is appropriate.',
    maxOutputTokens: 1024,
  },
};

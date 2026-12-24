import type { z } from 'zod';
import { SETTINGS } from '../config.js';
import { completeStructured, loadPrompt, usageFromError } from '../model.js';
import { addStageUsage, type BookState, type Workspace } from '../state.js';

/** Record billable responses (including invalid ones) before writing resumable artifacts. */
export async function generateMetadata<T extends z.ZodType>(
  ws: Workspace, state: BookState, stage: 'select' | 'frontmatter', user: string, schema: T,
): Promise<z.infer<T>> {
  try {
    const system = await loadPrompt(stage === 'select' ? 'selection' : stage);
    const { data, usage } = await completeStructured({ system, user, schema, effort: SETTINGS.effort[stage] });
    addStageUsage(state, stage, usage);
    return data;
  } catch (error) {
    const usage = usageFromError(error);
    if (usage) addStageUsage(state, stage, usage);
    throw error;
  } finally {
    await ws.save(state);
  }
}

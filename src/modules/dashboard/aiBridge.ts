import { useAppStore } from '@/store/useAppStore';

/** Quick-action ids understood by the AI assistant panel. */
export type QuickActionId =
  | 'polishAbstract'
  | 'termAudit'
  | 'experimentAnalysis'
  | 'venueMatch'
  | 'reviewPrep'
  | 'tableCaption'
  | 'nextSteps';

export const AI_PROMPT_EVENT = 'eastex:ai-prompt';

export interface AiPromptDetail {
  prompt: string;
  quickActionId: QuickActionId;
}

/**
 * Bridge to the lead-owned AI assistant panel.
 *
 * The assistant only mounts while the panel is open, so when the panel is closed
 * we open it first and dispatch the prompt once its event listener has attached.
 */
export function sendAiPrompt(prompt: string, quickActionId: QuickActionId): void {
  const detail: AiPromptDetail = { prompt, quickActionId };
  const app = useAppStore.getState();
  const wasOpen = app.layout.aiOpen;
  app.toggleAi(true);
  const dispatch = () => {
    window.dispatchEvent(new CustomEvent<AiPromptDetail>(AI_PROMPT_EVENT, { detail }));
  };
  if (wasOpen) {
    dispatch();
  } else {
    // Wait for the panel to mount and register its eastex:ai-prompt listener.
    window.setTimeout(dispatch, 100);
  }
}

/** Open the AI assistant panel without sending a prompt. */
export function openAiPanel(): { wasOpen: boolean } {
  const wasOpen = useAppStore.getState().layout.aiOpen;
  useAppStore.getState().toggleAi(true);
  return { wasOpen };
}

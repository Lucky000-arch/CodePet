import type { ChatRequest, ChatResponse } from '../shared/contracts';
import { HermesRunner } from './hermes';

/**
 * Deliberately deterministic, local-only provider used until a real provider is
 * configured. It never reads project files and never performs network requests.
 */
export interface AIProvider {
  readonly name: string;
  chat(request: ChatRequest): Promise<ChatResponse>;
}

const MAX_CHAT_CHARS = 4_000;

export function validateChatRequest(request: unknown): ChatRequest {
  if (!request || typeof request !== 'object') throw new Error('Invalid chat request');
  const candidate = request as Partial<ChatRequest>;
  if (typeof candidate.text !== 'string' || candidate.text.length > MAX_CHAT_CHARS) {
    throw new Error(`Chat text must be at most ${MAX_CHAT_CHARS} characters`);
  }
  if (typeof candidate.includesLocalContent !== 'boolean' || typeof candidate.consent !== 'boolean') {
    throw new Error('Chat request flags are invalid');
  }
  if (candidate.includesLocalContent && !candidate.consent) {
    throw new Error('Consent is required when local content is included');
  }
  return { text: candidate.text, includesLocalContent: candidate.includesLocalContent, consent: candidate.consent };
}

export class LocalMockProvider implements AIProvider {
  readonly name = 'local-mock';

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const valid = validateChatRequest(request);
    const text = valid.text.trim();
    return {
      text: text.length === 0
        ? 'Local mock: ask me about your focus session.'
        : `Local mock: I received “${text}”. Keep going!`,
      simulated: true,
      provider: this.name,
    };
  }
}

/**
 * Hermes is kept behind the same consent-checked provider boundary as the
 * local mock. It can return pending command proposals, but it cannot execute
 * them; the main process requires a separate confirmed IPC action for that.
 */
export class HermesProvider implements AIProvider {
  readonly name = 'hermes';

  constructor(private readonly runner: HermesRunner, private readonly cwd: string) {}

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const valid = validateChatRequest(request);
    const response = await this.runner.run({ prompt: valid.text, cwd: this.cwd });
    return {
      text: response.text,
      simulated: false,
      provider: this.name,
      toolCalls: response.toolCalls.map((toolCall) => ({ command: toolCall.command, args: [...toolCall.args] })),
    };
  }
}

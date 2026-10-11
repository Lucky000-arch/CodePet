import { describe, expect, it } from 'vitest';
import { LocalMockProvider, validateChatRequest } from './ai';

describe('local AI boundary', () => {
  it('requires explicit consent for local content', () => {
    expect(() => validateChatRequest({ text: 'error', includesLocalContent: true, consent: false })).toThrow(/Consent/);
  });

  it('returns an explicitly simulated response without network access', async () => {
    const response = await new LocalMockProvider().chat({ text: 'How do I focus?', includesLocalContent: false, consent: true });
    expect(response.simulated).toBe(true);
    expect(response.provider).toBe('local-mock');
    expect(response.text).toContain('How do I focus?');
  });
});

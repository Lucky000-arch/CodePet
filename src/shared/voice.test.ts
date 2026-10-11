import { describe, expect, it } from 'vitest';
import { getCommandPhrases, parseVoiceCommand, validateVoiceListenRequest } from './voice';

describe('reviewed voice command boundary', () => {
  it('recognizes every phrase in the local speech grammar', () => {
    for (const phrase of getCommandPhrases()) expect(parseVoiceCommand(phrase)).not.toBeNull();
  });
  it.each([
    ['Tilly, start focus.', 'focus-start'], ['CODEPET pause timer', 'focus-pause'],
    ['  wake   up! ', 'cat-wake'], ['tell me a joke', 'cat-joke'], ['unmute', 'mute-off'],
  ])('normalizes the whole approved phrase: %s', (phrase, action) => {
    expect(parseVoiceCommand(phrase)).toBe(action);
  });
  it.each([
    'start focus; echo hello', 'start focus and delete files', 'please open a terminal',
    'open settings\nstart focus', '$(start focus)', 'go to sleep && echo bye',
    'delete project', 'upload source code', 'start focus'.repeat(60), 'Tilly Tilly start focus',
    null, {}, 123,
  ])('refuses unsupported or combined operations: %s', (phrase) => {
    expect(parseVoiceCommand(phrase)).toBeNull();
  });
  it.each([null, {}, { consent: false, mode: 'commands' }, { consent: 'true', mode: 'commands' }, { consent: true, mode: 'always-on' }])('requires explicit microphone consent and mode', (request) => {
    expect(() => validateVoiceListenRequest(request)).toThrow(/consent/);
  });
  it('returns only the safe request fields', () => {
    expect(validateVoiceListenRequest({ consent: true, mode: 'commands', executable: 'anything' }))
      .toEqual({ consent: true, mode: 'commands' });
  });
});

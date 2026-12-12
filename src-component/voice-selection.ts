import type { DubbingInput } from '../src-electron/project-types.js';

export type PresetList = {
  voices?: { id: string; label: string }[];
  error?: string;
};

export function voiceSelection(input: DubbingInput, presets: PresetList) {
  if (input.voiceKind === 'reference') {
    return input.referenceMode === 'provided' && !input.referenceAssetPath ? 'missing' : 'ready';
  }
  if (input.voiceKind === 'asset') return input.voiceId ? 'ready' : 'missing';
  if (presets.error) return 'error';
  if (!presets.voices) return 'loading';
  if (!input.voiceId) return 'missing';
  return presets.voices.some(voice => voice.id === input.voiceId) ? 'ready' : 'unavailable';
}

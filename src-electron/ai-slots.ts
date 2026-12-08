export const VIDEOLINGO_AI_SLOTS = Object.freeze([
  Object.freeze({
    slotId: 'transcribe',
    capabilityContract: 'audio.transcribe',
    label: 'Speech Transcription',
    description: 'Speech-to-text model with word timestamps for source media.',
    required: true,
  }),
  Object.freeze({
    slotId: 'translate',
    capabilityContract: 'text.generate',
    label: 'Subtitle Translation',
    description: 'Language model for sentence splitting, translation, and subtitle polishing.',
    required: true,
  }),
  Object.freeze({
    slotId: 'annotate',
    capabilityContract: 'text.annotate',
    label: 'Language Analysis',
    description: 'Linguistic tokenization and sentence segmentation model.',
    required: true,
  }),
  Object.freeze({
    slotId: 'separate',
    capabilityContract: 'audio.separate',
    label: 'Vocal Separation',
    description: 'Optional vocal and background separation model for dubbing and enhancement.',
    required: false,
  }),
  Object.freeze({
    slotId: 'speech',
    capabilityContract: 'audio.synthesize',
    label: 'Dubbing Speech',
    description: 'Optional speech synthesis model and voice for video dubbing.',
    required: false,
  }),
  Object.freeze({
    slotId: 'voice',
    capabilityContract: 'voice.create',
    label: 'Reference Voice',
    description: 'Optional voice creation model for cloning from reference audio.',
    required: false,
  }),
] as const);

export type VideoLingoAiSlotId = (typeof VIDEOLINGO_AI_SLOTS)[number]['slotId'];

export const VIDEOLINGO_AI_SLOT_IDS: readonly VideoLingoAiSlotId[] = Object.freeze(
  VIDEOLINGO_AI_SLOTS.map((slot) => slot.slotId),
);

const CAPABILITY_TO_SLOT_ID: Readonly<Record<string, VideoLingoAiSlotId>> = Object.freeze({
  'audio.transcribe': 'transcribe',
  'text.generate': 'translate',
  'text.annotate': 'annotate',
  'audio.separate': 'separate',
  'audio.synthesize': 'speech',
  'voice.create': 'voice',
});

export function slotIdForCapability(capabilityContract: string): VideoLingoAiSlotId {
  return CAPABILITY_TO_SLOT_ID[capabilityContract] ?? 'transcribe';
}

export const projectModels = {
  'audio.transcribe': { slotId: 'transcribe', task: 'transcription' },
  'text.generate': { slotId: 'translate', task: 'subtitle translation' },
  'text.annotate': { slotId: 'annotate', task: 'sentence splitting' },
  'audio.separate': { slotId: 'separate', task: 'vocal separation' },
  'audio.synthesize': { slotId: 'speech', task: 'narration' },
  'voice.create': { slotId: 'voice', task: 'voice creation' },
} as const;

export function modelSetupMessage(task: string) {
  return `Choose an available model for ${task} using the Nimi button at the edge of the window.`;
}

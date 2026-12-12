import en from '../translations/en.json' with { type: 'json' };
import zh from '../translations/zh-CN.json' with { type: 'json' };
import hk from '../translations/zh-HK.json' with { type: 'json' };
import ja from '../translations/ja.json' with { type: 'json' };
import es from '../translations/es.json' with { type: 'json' };
import ru from '../translations/ru.json' with { type: 'json' };
import fr from '../translations/fr.json' with { type: 'json' };

const dictionaries: Record<string, Record<string, string>> = { en, 'zh-CN': zh, 'zh-HK': hk, ja, es, ru, fr };
const aliases: Record<string, string> = {
  'Recognition language': 'Recog Lang', 'Target language': 'Target Lang',
  'Separate vocals before recognition': 'Vocal separation enhance', 'Burn subtitles into video': 'Burn-in Subtitles',
  'Burn translated subtitles into video': 'Burn-in Subtitles', 'Start subtitle processing': 'Start Processing Subtitles',
  'Start audio processing': 'Start Audio Processing',
  'Clear media and reselect': 'Delete and Reselect', 'Download all subtitles (ZIP)': 'Download All Srt Files',
  'Rough cut (words/tokens)': 'max_split_length (rough cut, words/tokens per chunk)',
  'Subtitle line length': 'max_length (max characters per subtitle line)',
};

/** Reuse the original product's language content, including its existing fallbacks. */
export function translator(locale: string) {
  const dictionary = dictionaries[locale === 'zh' ? 'zh-CN' : locale] || dictionaries[locale.split('-')[0]!] || en;
  const keys = new Map(Object.keys(dictionary).map(key => [key.toLowerCase(), key]));
  return (english: string, chinese?: string): string => {
    const requested = aliases[english] || english;
    const key = keys.get(requested.toLowerCase());
    return key ? dictionary[key]! : locale.startsWith('zh') && chinese ? chinese : english;
  };
}

export function subtitleIssue(message: string, t: ReturnType<typeof translator>) {
  if (message === 'The model did not report a language; choose the source language explicitly') {
    return t('Choose the recording’s language under Recognition language, then start subtitle processing with the new settings.',
      '模型没有报告语种。请在“识别语言”中选择录音的语言，再点击“开始处理字幕”应用新设置。');
  }
  if (message === 'Choose an available model for sentence splitting using the Nimi button at the edge of the window.') {
    return t('Your transcript is saved. Select a language analysis model with the Nimi button, then resume subtitle processing.',
      '转写已保存。请从窗口边缘的 Nimi 按钮为“语言分析”选择可用模型，再继续制作字幕。');
  }
  if (message.startsWith('ai-media-option-unsupported')) {
    return t('This model rejected a transcription option. Try automatic language detection or choose a different speech model.',
      '模型不支持当前转写选项。请尝试自动识别语言，或选择其他语音转写模型。');
  }
  return message;
}

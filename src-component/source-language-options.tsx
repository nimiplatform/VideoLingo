import React from 'react';
import { SOURCE_LANGUAGES } from '../src-electron/business-settings.js';

export function SourceLanguageOptions({ locale }: { locale: string }) {
  const names = new Intl.DisplayNames(locale, { type: 'language' });
  return SOURCE_LANGUAGES.map(code => <option key={code} value={code}>{names.of(code)}</option>);
}

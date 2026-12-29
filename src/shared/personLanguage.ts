/** Letters that no other language writes, and the language that most people who use them write. */
const SCRIPTS: ReadonlyArray<readonly [script: string, letters: RegExp, language: string]> = [
  // Japanese and Korean stand before Chinese, whose signs both use too.
  ['Jpan', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu, 'ja'],
  ['Kore', /\p{Script=Hangul}/gu, 'ko'],
  ['Hani', /\p{Script=Han}/gu, 'zh'],
  ['Cyrl', /\p{Script=Cyrillic}/gu, 'ru'],
  ['Arab', /\p{Script=Arabic}/gu, 'ar'],
  ['Grek', /\p{Script=Greek}/gu, 'el'],
  ['Hebr', /\p{Script=Hebrew}/gu, 'he'],
  ['Deva', /\p{Script=Devanagari}/gu, 'hi'],
  ['Thai', /\p{Script=Thai}/gu, 'th'],
  ['Armn', /\p{Script=Armenian}/gu, 'hy'],
  ['Geor', /\p{Script=Georgian}/gu, 'ka'],
  ['Taml', /\p{Script=Tamil}/gu, 'ta'],
  ['Beng', /\p{Script=Bengali}/gu, 'bn']
];

/** The small words of a chat, without accents, as people type them in a hurry. */
const SMALL_WORDS: Readonly<Record<string, string>> = {
  en: 'the and is are to of in it that for you this what not with can do we my please',
  tr: 've bir bu icin var yok mi mu ne ama daha bi bak degil gibi cok nasil sonra olsun ben',
  de: 'der die das und ist nicht ich ein eine mit auf wie noch bitte auch wir den fur aber kann',
  fr: 'le les est et une pas je tu il dans pour que qui sur avec mais ce des c\'est du',
  es: 'el los las es y una no que por para con esta como pero hay lo del mas muy porque',
  pt: 'o os as e uma nao que por para com esta como mas tem isso do da voce muito ao',
  it: 'il lo gli e una non che per con come ma questo sono della di anche piu ci del perche',
  nl: 'de het een en is niet ik dat van voor met op maar ook wat er zijn kan je nog'
};
const WORDS = Object.entries(SMALL_WORDS).map(([language, words]) => [language, new Set(words.split(' '))] as const);

/** Fewer hits say nothing, and as many in another language neither. */
const LEAST_HITS = 3;
const AHEAD = 1.5;

const scriptOf = (language: string): string => {
  const { script } = new Intl.Locale(language).maximize();
  return script === 'Hans' || script === 'Hant' ? 'Hani' : script ?? 'Latn';
};

/** Words without what is no language: code, addresses, references, names of files. */
const spoken = (text: string): string => text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|\[\[[^\]]*\]\]|\b\w+:\/\/\S+|\S*[/\\]\S*/gu, ' ');

/**
 * The language in which the person writes, as a BCP 47 tag: what their last messages say together, and never one
 * alone. Where they do not say it, it stays the one of `before`, and at first the one of the system.
 */
export function personLanguage(messages: readonly string[], before: string | undefined, system: string): string {
  const text = spoken(messages.join('\n'));
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const known = before ?? system;
  for (const [script, pattern, language] of SCRIPTS) {
    // English names stand in every language.
    if ((text.match(pattern)?.length ?? 0) * 3 >= Math.max(letters, 1)) return scriptOf(known) === script ? known : language;
  }
  const words = text.toLowerCase().replace(/ı/gu, 'i').replace(/ß/gu, 'ss').normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}']+/gu) ?? [];
  const [first, second] = WORDS.map(([language, small]) => ({ language, hits: words.filter((word) => small.has(word)).length }))
    .sort((left, right) => right.hits - left.hits);
  if (first!.hits < LEAST_HITS || first!.hits < second!.hits * AHEAD) return known;
  // A language without a list, such as Swedish, shares small words with those that have one. Only English is sure then.
  const listed = new Intl.Locale(known).language in SMALL_WORDS;
  if (!listed && scriptOf(known) === 'Latn' && first!.language !== 'en') return known;
  // A tag with a region stays, such as British English.
  return new Intl.Locale(known).language === first!.language ? known : first!.language;
}

/** "Turkish" for `tr`: how a model gets it named. */
export function languageName(tag: string): string {
  return new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' }).of(new Intl.Locale(tag).language) ?? tag;
}

/** So many letters of an answer say in which script it is written. */
export const SCRIPT_LETTERS = 40;

/** Whether an answer begins in the letters of another language than the person's. */
export function inOtherScript(answer: string, language: string): boolean {
  const letters = (spoken(answer).match(/\p{L}/gu) ?? []).slice(0, SCRIPT_LETTERS);
  const script = scriptOf(language);
  const own = script === 'Jpan' ? /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u : script === 'Kore' ? /[\p{Script=Hangul}\p{Script=Han}]/u
    : script === 'Hani' ? /\p{Script=Han}/u : new RegExp(`\\p{Script=${script}}`, 'u');
  return letters.filter((letter) => !own.test(letter)).length * 2 > letters.length;
}

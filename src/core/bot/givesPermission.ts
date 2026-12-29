/** Compared without the marks and the capitals of a language, which a hurried person leaves out. */
const bare = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ı/gu, 'i');
const ACT = /\b(?:merg|push|deploy|releas|delet|approv|birlestir|yayinla|onayla|sil(?:in|er|sin|me|ebil\w*)?\b)/u;
const ALLOWS = /\b(?:allow(?:ed|s)?|may|can|without (?:asking|permission)|permi(?:t|ssion)\w*|izin\w*|izn\w*|onay\w*|serbest\w*|sormadan)\b|\w(?:abilir|ebilir)\w*/u;

/** Whether a sentence of it gives a right. Only a press does that, so no note says it, in English or in Turkish. */
export function givesPermission(text: string): boolean {
  return bare(text).split(/[.!?;\n]+/u).some((sentence) => ACT.test(sentence) && ALLOWS.test(sentence));
}

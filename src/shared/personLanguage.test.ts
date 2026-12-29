import { describe, expect, it } from 'vitest';
import { inOtherScript, languageName, personLanguage } from './personLanguage';

const MESSAGES: Record<string, string[]> = {
  tr: ['parserda yeni issue var mi bi bak', 'export icin bir buton lazim ama cok buyuk olmasin', 'bu test neden kirmizi, bi bak ve bana yaz', 'landing page cok yavas, ne var ne yok bak', 'şu footer için daha iyi bir metin yaz, çok uzun olmasın'],
  de: ['kannst du das bitte noch mal testen, es ist nicht schnell', 'der build ist rot und ich weiss nicht wie das passiert ist', 'mach bitte eine neue Seite für die Preise', 'wir brauchen noch einen export, aber nicht heute', 'was ist mit dem pull request, kann der auf main'],
  fr: ['est ce que le build est rouge', 'il faut une page pour les prix mais pas trop longue', 'je veux que les tests passent avec la base', 'regarde ce que les issues disent et dis moi ce qui est grave', 'le footer est cassé dans le mode sombre'],
  es: ['el build no pasa y no se que hay en los logs', 'quiero una pagina para los precios pero muy simple', 'mira lo que dicen las issues y dime como esta', 'hay que cambiar el footer porque no se lee', 'esta lista es muy lenta con los pedidos'],
  pt: ['o build nao passa e nao sei o que tem no log', 'quero uma pagina para os precos mas muito simples', 'tem como fazer isso com o parser', 'olha as issues e me diz o que e grave, nao tudo', 'isso esta muito lento, tem que melhorar para o cliente'],
  it: ['il build non passa e non so che cosa e', 'questo test e rosso, ma perche', 'fai una pagina per gli prezzi, non troppo lunga', 'guarda gli issue e dimmi che cosa non va', 'il footer non si legge, e anche troppo piccolo'],
  nl: ['het build is rood en ik weet niet wat er is', 'kan je een pagina maken voor de prijzen, maar niet te lang', 'dat is niet wat ik wil, het moet nog sneller', 'kijk ook maar wat er in de issues staat', 'de footer is niet te lezen met dark mode'],
  en: ['can you look at the build, it is red', 'we need a page for the prices, not too long', 'what is this in the log and do you know why', 'please move the export to the top of the list', 'the footer is not readable in dark mode']
};

describe('the language of a person', () => {
  it.each(Object.entries(MESSAGES).flatMap(([language, texts]) => texts.map((text) => [language, text])))('is %s for "%s"', (language, text) => {
    expect(personLanguage([text], undefined, language === 'en' ? 'tr-TR' : 'en-US').split('-')[0]).toBe(language);
  });

  it('is what the messages say together: a short one, a name or a word of English changes nothing', () => {
    const turkish = MESSAGES.tr!;
    expect(personLanguage([...turkish, 'ok merge the pull request please'], 'tr', 'en-US')).toBe('tr');
    expect(personLanguage(['ok'], 'tr', 'en-US')).toBe('tr');
    expect(personLanguage(['`the and is are` https://example.test/the/and/is src/the/and.ts'], undefined, 'de-AT')).toBe('de-AT');
  });

  it('comes from its letters where only it has them, also among names in Latin ones', () => {
    expect(personLanguage(['проверь тесты в storefront'], undefined, 'en-US')).toBe('ru');
    expect(personLanguage(['перевір тести'], undefined, 'uk-UA')).toBe('uk-UA');
    expect(personLanguage(['Export ボタンを追加して'], undefined, 'en-US')).toBe('ja');
    expect(personLanguage(['看一下测试'], undefined, 'en-US')).toBe('zh');
  });

  it('stays the known one where a language without a list shares small words with another', () => {
    expect(personLanguage(['kan du kolla de här testerna, en av dem är röd och de går inte', 'de är en del av listan'], undefined, 'sv-SE')).toBe('sv-SE');
  });

  it('has the name that a model gets', () => {
    expect(['tr', 'en-GB', 'pt-BR'].map(languageName)).toEqual(['Turkish', 'English', 'Portuguese']);
  });
});

describe('an answer in other letters than the person\'s', () => {
  it('is seen by its first letters, and names and code say nothing', () => {
    expect(inOtherScript('Այո, թեստերը կանաչ են, և էջը պատրաստ է։', 'tr')).toBe(true);
    expect(inOtherScript('Սկսեցի։', 'tr')).toBe(true);
    expect(inOtherScript('Testler yeşil, sayfayı henüz görmedim.', 'tr')).toBe(false);
    expect(inOtherScript('[[task:t4]] готова, `npm test` прошёл.', 'ru')).toBe(false);
    expect(inOtherScript('The tests are green, but nobody saw the page.', 'ru')).toBe(true);
    expect(inOtherScript('テストは通りました。', 'ja')).toBe(false);
    expect(inOtherScript('12:30', 'ja')).toBe(false);
  });
});

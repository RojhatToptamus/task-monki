/*
 * What never goes into a first commit. A name or a value that only a secret has is left out in any case. What only looks like
 * one is left out too, unless the person says otherwise.
 */

/** Names of files and folders that hold secrets, as lines of a `.gitignore`. Their case does not count. */
const SECRET_NAMES = [
  '.env*', '*.env', '*.pem', '*.key', '*.p12', '*.pfx', '*.p8', '*.jks', '*.keystore', '*.ppk', '*.kdbx', '*.ovpn', 'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*',
  '.npmrc', '.yarnrc.yml', '.pypirc', '.netrc', '_netrc', '.git-credentials', '.htpasswd', '.pgpass', '.my.cnf', 'credentials', 'credentials.json', 'credentials.yml', 'client_secret*.json',
  'service-account*.json', 'service_account*.json', 'secrets.*', '.secrets', '*.tfstate', '*.tfstate.*', '*.tfvars', '*.tfvars.json', 'local.settings.json', 'master.key',
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.gcloud'
] as const;

/** Packages and what a system or a tool leaves behind: they are made again. */
export const MADE_AGAIN = ['node_modules', '.venv', 'venv', '__pycache__', '.DS_Store', 'Thumbs.db'] as const;

const matchers = SECRET_NAMES.map((line) => ({ line, fits: new RegExp(`^${line.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')).join('.*')}$`, 'iu') }));

/** The line of a `.gitignore` that keeps this path out, if a part of it has the name of a secret. */
export function secretName(file: string): string | undefined {
  const parts = file.normalize('NFKC').split(/[\\/]/u);
  return matchers.find(({ fits }) => parts.some((part) => fits.test(part)))?.line;
}

/** Values that nothing but a secret looks like: private keys, and the tokens of services that mark theirs. */
const SECRETS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/u, /PuTTY-User-Key-File-\d/u,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/u, /\bgh[pousr]_[A-Za-z0-9]{36}/u, /\bgithub_pat_[A-Za-z0-9_]{40}/u, /\bglpat-[A-Za-z0-9_-]{20}/u, /\bxox[abposr]-[A-Za-z0-9-]{20}/u, /\bxapp-\d-[A-Z0-9]+-\d+-[a-f0-9]{20}/u,
  /\bsk-(?:ant|proj|svcacct|admin)-[A-Za-z0-9_-]{20}/u, /\bsk-[A-Za-z0-9]{40}/u, /\b(?:sk|rk)_live_[A-Za-z0-9]{20}/u, /\bwhsec_[A-Za-z0-9]{24}/u, /\bAIza[A-Za-z0-9_-]{35}/u, /\bya29\.[A-Za-z0-9_-]{20}/u,
  /\bnpm_[A-Za-z0-9]{36}\b/u, /\bpypi-[A-Za-z0-9_-]{50}/u, /\bSG\.[A-Za-z0-9_-]{20,24}\.[A-Za-z0-9_-]{40}/u, /\bhf_[A-Za-z0-9]{34}\b/u, /\bdop_v1_[a-f0-9]{64}\b/u, /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/u,
  /\bAGE-SECRET-KEY-1[A-Z0-9]{50}/u, /"private_key"\s*:\s*"-----BEGIN/u, /\bAccountKey=[A-Za-z0-9+/=]{40}/u, /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{20}/u
];

export function holdsSecret(text: string): boolean {
  return SECRETS.some((secret) => secret.test(text));
}

const NAMED_VALUE = /(?:passw(?:or)?d|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?key|credential)[a-z0-9_-]{0,40}["']?\s{0,4}(?:=>|:=|[:=])\s{0,4}(["'`]?)([^\s"'`,;<>(){}[\]]{12,200})\1/giu;
const URL_WITH_PASSWORD = /\b[a-z][a-z0-9+.-]{1,30}:\/\/([^\s:/@"'`]{1,100}):([^\s/@"'`]{3,200})@/giu;
/** Words that stand in for a secret in an example. */
const STANDS_IN = /example|change.?me|your|placeholder|dummy|sample|redacted|xxx|\*\*\*|\.\.\.|localhost|process\.env|\$\{?|%\(/iu;
const KNOWN_TO_ALL = new Set(['postgres', 'password', 'passwd', 'root', 'admin', 'user', 'pass', 'secret', 'test', 'guest', 'mysql', 'mongo', 'redis', 'rabbitmq', 'development']);

/** Whether a password or a key seems to stand in it: a value beside such a name that no word and no code looks like, or an address with a password. */
export function looksSecret(text: string): boolean {
  for (const [, , value] of text.matchAll(NAMED_VALUE)) {
    // A name or a call in code has no digits between its letters, and a path or a type has none either.
    if (/\d/u.test(value!) && /[a-z]/iu.test(value!) && !STANDS_IN.test(value!) && !/^[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)+$/iu.test(value!)) return true;
  }
  for (const [, user, password] of text.matchAll(URL_WITH_PASSWORD)) {
    if (password !== user && !KNOWN_TO_ALL.has(password!.toLowerCase()) && !STANDS_IN.test(password!)) return true;
  }
  return false;
}

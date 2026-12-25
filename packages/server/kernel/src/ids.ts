const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PREFIX = /^[a-z]{1,8}$/;
const TIME_CHARS = 10;
const RANDOM_CHARS = 16;
const MAX_TIME = 2 ** 48 - 1;

export type RandomSource = (bytes: Uint8Array) => Uint8Array;

const defaultRandom: RandomSource = (bytes) => crypto.getRandomValues(bytes);

export function newId(
  prefix: string,
  now: number = Date.now(),
  random: RandomSource = defaultRandom,
): string {
  if (!PREFIX.test(prefix)) {
    throw new Error(`invalid id prefix "${prefix}"`);
  }
  if (!Number.isInteger(now) || now < 0 || now > MAX_TIME) {
    throw new Error(`invalid id time ${now}`);
  }
  let time = "";
  let rest = now;
  for (let i = 0; i < TIME_CHARS; i++) {
    time = ALPHABET.charAt(rest % 32) + time;
    rest = Math.floor(rest / 32);
  }
  const bytes = random(new Uint8Array(RANDOM_CHARS));
  let tail = "";
  for (const byte of bytes) {
    tail += ALPHABET.charAt(byte & 31);
  }
  return `${prefix}_${time}${tail}`;
}

export const ID_PATTERN = /^[a-z]{1,8}_[0-9A-HJKMNP-TV-Z]{26}$/;

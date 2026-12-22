import {
  argon2,
  type Argon2Parameters,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

type Cost = Pick<Argon2Parameters, 'memory' | 'passes' | 'parallelism'>;

interface StoredHash {
  readonly cost: Cost;
  readonly salt: Buffer;
  readonly hash: Buffer;
}

const COST: Cost = { memory: 19_456, passes: 2, parallelism: 1 };
const SALT_BYTES = 16;
const HASH_BYTES = 32;

const STORED =
  /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/**
 * Hashes a password with Argon2id, for storing. The result carries its salt
 * and cost, so `verifyPassword()` needs nothing else.
 *
 * ```ts
 * await db.from(users).insert({ email, passwordHash: await hashPassword(password) });
 * ```
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(password, { cost: COST, salt, length: HASH_BYTES });
  const { memory, passes, parallelism } = COST;
  return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${unpadded(salt)}$${unpadded(hash)}`;
}

/**
 * Whether `password` is the one `stored` was made from. Pass `undefined` when
 * there is no such user: it then takes as long as a wrong password, so the
 * time does not tell who has an account.
 */
export async function verifyPassword(
  password: string,
  stored: string | undefined,
): Promise<boolean> {
  if (stored === undefined) {
    await hashPassword(password);
    return false;
  }
  const { cost, salt, hash } = parse(stored);
  const given = await derive(password, { cost, salt, length: hash.length });
  return timingSafeEqual(given, hash);
}

/**
 * Whether a stored hash cost less to make than `hashPassword()` now spends.
 * Check after a successful sign-in, when the password is at hand to hash again.
 */
export function needsRehash(stored: string): boolean {
  const { cost, hash } = parse(stored);
  return (
    cost.memory < COST.memory ||
    cost.passes < COST.passes ||
    hash.length < HASH_BYTES
  );
}

function parse(stored: string): StoredHash {
  const match = STORED.exec(stored);
  if (match === null) {
    throw new TypeError('The stored hash was not made by hashPassword().');
  }
  const [, memory, passes, parallelism, salt, hash] = match;
  return {
    cost: {
      memory: Number(memory),
      passes: Number(passes),
      parallelism: Number(parallelism),
    },
    salt: Buffer.from(salt, 'base64'),
    hash: Buffer.from(hash, 'base64'),
  };
}

async function derive(
  password: string,
  { cost, salt, length }: { cost: Cost; salt: Buffer; length: number },
): Promise<Buffer> {
  const parameters: Argon2Parameters = {
    ...cost,
    message: password.normalize('NFKC'),
    nonce: salt,
    tagLength: length,
  };
  return new Promise((resolve, reject) => {
    argon2('argon2id', parameters, (error, key) => {
      if (error === null) {
        resolve(key);
      } else {
        reject(error);
      }
    });
  });
}

function unpadded(bytes: Buffer): string {
  return bytes.toString('base64').replace(/=+$/, '');
}

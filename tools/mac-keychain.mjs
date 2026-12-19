/**
 * The temporary keychain that signs a Mac build. It never joins the search list, and passwords go
 * through stdin, because other processes can read an argument list.
 *   node tools/mac-keychain.mjs create|delete <keychain>
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  certificateHashes,
  readSigningRecord,
  run as runCommand,
} from '../build/mac-signature.mjs';

/** `security -i` reads one quoted command per line, so quotes and spaces can't be allowed. */
export function assertPassword(password) {
  if (!/^[!#-[\]-~]{16,128}$/.test(password)) {
    throw new Error(
      'The password needs 16 to 128 plain characters, without spaces, double quotes or backslashes',
    );
  }
}

const quoted = (path) => {
  if (/["\\\n]/.test(path)) throw new Error(`Unsupported character in path ${path}`);
  return `"${path}"`;
};

export function createKeychain({ keychain, p12, password, sha256, run = runCommand }) {
  assertPassword(password);
  if (existsSync(keychain)) throw new Error(`${keychain} already exists`);
  const own = randomBytes(32).toString('hex');
  const name = quoted(keychain);
  const script = [
    `create-keychain -p ${own} ${name}`,
    `set-keychain-settings ${name}`,
    `unlock-keychain -p ${own} ${name}`,
    `import ${quoted(p12)} -k ${name} -f pkcs12 -P "${password}" -T /usr/bin/codesign`,
    `set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${own} ${name}`,
  ];
  const redact = (text) => text.replaceAll(password, '***').replaceAll(own, '***');
  let complaints = '';
  try {
    complaints = run('security', ['-i'], { input: `${script.join('\n')}\n`, output: 'stderr' });
    // `security -i` can exit 0 after a failed line, so check the result too.
    const certificates = certificateHashes(
      run('security', ['find-certificate', '-a', '-p', keychain]),
    );
    const match = certificates.find((certificate) => certificate.sha256 === sha256);
    if (!match) throw new Error(`The imported certificate is not the expected ${sha256}`);
    const identities = run('security', ['find-identity', '-p', 'codesigning', keychain]);
    if (!identities.toLowerCase().includes(match.sha1)) {
      throw new Error('The keychain has no code-signing identity with a private key');
    }
  } catch (error) {
    deleteKeychain(keychain, run);
    // No `cause`: the original error may quote a password.
    throw new Error(redact([error.message, complaints].filter(Boolean).join('\nsecurity: ')));
  }
}

export function deleteKeychain(keychain, run = runCommand) {
  if (existsSync(keychain)) run('security', ['delete-keychain', keychain]);
}

export function createFromSecrets({ keychain, signingFile, env, run = runCommand }) {
  for (const name of ['MAC_CSC_LINK', 'MAC_CSC_KEY_PASSWORD']) {
    if (!env[name]) throw new Error(`${name} is not set`);
  }
  const { sha256 } = readSigningRecord(signingFile);
  const dir = mkdtempSync(join(tmpdir(), 'conduit-signing-'));
  try {
    const p12 = join(dir, 'certificate.p12');
    writeFileSync(p12, Buffer.from(env.MAC_CSC_LINK, 'base64'), { mode: 0o600 });
    createKeychain({ keychain, p12, password: env.MAC_CSC_KEY_PASSWORD, sha256, run });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return sha256;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, keychain] = process.argv.slice(2);
  if (!keychain || !['create', 'delete'].includes(action)) {
    throw new Error('Usage: node tools/mac-keychain.mjs create|delete <keychain>');
  }
  if (action === 'delete') deleteKeychain(keychain);
  else {
    const signingFile = join(import.meta.dirname, '../build/mac-signing.json');
    const sha256 = createFromSecrets({ keychain, signingFile, env: process.env });
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha256=${sha256}\n`);
  }
}

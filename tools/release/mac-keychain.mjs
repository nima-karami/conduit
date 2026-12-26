/**
 * The temporary keychain that signs a Mac build. Passwords go through stdin, because other
 * processes can read an argument list.
 * On a GitHub-hosted runner it joins the user's search list while it exists: codesign there finds no identity
 * outside that list, even with `--keychain` (measured on macOS 15 and 26). On anyone's own Mac the
 * list is never changed.
 *   node tools/release/mac-keychain.mjs create|delete <keychain>
 */
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  certificateHashes,
  readSigningRecord,
  run as runCommand,
} from '../../apps/desktop/packaging/mac-signature.mjs';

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

/** A self-hosted runner can be someone's own Mac, so GITHUB_ACTIONS alone isn't enough. */
const isGithubMachine = (env) =>
  env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted';

// `delete` runs in a later step than `create`, so the list to put back is kept in a file.
const savedListOf = (keychain) => `${keychain}.search-list.json`;

const setSearchList = (paths, run) =>
  run('security', ['list-keychains', '-d', 'user', '-s', ...paths]);

function saveSearchList(keychain, run) {
  const listed = run('security', ['list-keychains', '-d', 'user']);
  const paths = [...listed.matchAll(/^\s*"(.+)"\s*$/gm)].map(([, path]) => path);
  writeFileSync(savedListOf(keychain), JSON.stringify(paths));
  return paths;
}

function restoreSearchList(keychain, run) {
  const saved = savedListOf(keychain);
  if (!existsSync(saved)) return;
  setSearchList(JSON.parse(readFileSync(saved, 'utf8')), run);
  rmSync(saved);
}

export function createKeychain({
  keychain,
  p12,
  password,
  sha256,
  run = runCommand,
  env = process.env,
}) {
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
    // Before the keychain exists, so the list to put back can't name it.
    const searchList = isGithubMachine(env) ? saveSearchList(keychain, run) : null;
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
    if (searchList) setSearchList([...searchList, keychain], run);
  } catch (error) {
    deleteKeychain(keychain, run);
    // No `cause`: the original error may quote a password.
    throw new Error(redact([error.message, complaints].filter(Boolean).join('\nsecurity: ')));
  }
}

export function deleteKeychain(keychain, run = runCommand) {
  try {
    if (existsSync(keychain)) run('security', ['delete-keychain', keychain]);
  } finally {
    // After the delete, which edits the list itself.
    restoreSearchList(keychain, run);
  }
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
    createKeychain({ keychain, p12, password: env.MAC_CSC_KEY_PASSWORD, sha256, run, env });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return sha256;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, keychain] = process.argv.slice(2);
  if (!keychain || !['create', 'delete'].includes(action)) {
    throw new Error('Usage: node tools/release/mac-keychain.mjs create|delete <keychain>');
  }
  if (action === 'delete') deleteKeychain(keychain);
  else {
    const signingFile = join(import.meta.dirname, '../../apps/desktop/packaging/mac-signing.json');
    const sha256 = createFromSecrets({ keychain, signingFile, env: process.env });
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha256=${sha256}\n`);
  }
}

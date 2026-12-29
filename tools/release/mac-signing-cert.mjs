/**
 * Creates the certificate that signs Conduit for macOS. The owner runs it: docs/release/macos-signing.md.
 * Passwords and keys travel through stdin only, and the key is never on disk unencrypted.
 */
import { randomBytes, X509Certificate } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  certificateHashes,
  readSigningRecord,
  run,
} from '../../apps/desktop/packaging/mac-signature.mjs';
import {
  assertMainIsProtected,
  createEnvironment,
  describeProtection,
  environmentState,
  PREVIEWS,
  RELEASES,
} from './mac-environment.mjs';
import { assertPassword } from './mac-keychain.mjs';

const USAGE = `Usage:
  node tools/release/mac-signing-cert.mjs create --backup <file.p12> [--dry-run]
  node tools/release/mac-signing-cert.mjs store-secrets --backup <file.p12> [--previews] [--dry-run]
  node tools/release/mac-signing-cert.mjs throwaway --out <file.p12> [--dry-run]`;
const SECRETS = ['MAC_CSC_LINK', 'MAC_CSC_KEY_PASSWORD'];
// The system LibreSSL: Homebrew's OpenSSL 3 writes a .p12 that `security import` can refuse.
const SYSTEM_OPENSSL = '/usr/bin/openssl';
const DAYS = 7305;

const signingFileOf = (deps) => join(deps.repoRoot, 'apps/desktop/packaging/mac-signing.json');
const opensslOf = (deps) => deps.openssl ?? SYSTEM_OPENSSL;

function refuseExisting(...files) {
  for (const file of files) if (existsSync(file)) throw new Error(`${file} already exists`);
}

/** Resolves links in the folder, so a linked path can't hide that it is in the repository. */
function p12Path(path, deps) {
  const file = join(realpathSync(dirname(resolve(path))), basename(path));
  if (!file.endsWith('.p12')) throw new Error(`${file} must end in .p12`);
  const fromRepo = relative(realpathSync(deps.repoRoot), file);
  if (fromRepo !== '..' && !fromRepo.startsWith(`..${sep}`)) {
    throw new Error(`${file} is inside the repository, which is public`);
  }
  return file;
}

function certificatePem(p12, password, deps) {
  return deps.run(opensslOf(deps), ['pkcs12', '-in', p12, '-nokeys', '-passin', 'stdin'], {
    input: `${password}\n`,
  });
}

export function p12Sha256(p12, password, deps) {
  const [certificate] = certificateHashes(certificatePem(p12, password, deps));
  if (!certificate) throw new Error(`${p12} holds no certificate`);
  return certificate.sha256;
}

/** Generates in a private folder, then hands over the finished .p12 and its public record. */
function generate({ commonName, password, deps }, publish) {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-cert-'));
  try {
    const at = (name) => join(dir, name);
    writeFileSync(
      at('request.cnf'),
      [
        '[req]',
        'distinguished_name = subject',
        'x509_extensions = signing',
        'prompt = no',
        '[subject]',
        `CN = ${commonName}`,
        '[signing]',
        'basicConstraints = critical,CA:false',
        'keyUsage = critical,digitalSignature',
        'extendedKeyUsage = critical,codeSigning',
        '',
      ].join('\n'),
    );
    // LibreSSL creates files with the umask but keeps the mode of one that exists.
    for (const name of ['key.pem', 'out.p12']) writeFileSync(at(name), '', { mode: 0o600 });
    const openssl = (args, input) => deps.run(opensslOf(deps), args, { input });
    openssl(
      [
        ...['req', '-x509', '-newkey', 'rsa:3072', '-sha256', '-days', String(DAYS)],
        ...['-config', at('request.cnf'), '-keyout', at('key.pem'), '-out', at('cert.pem')],
        ...['-passout', 'stdin'],
      ],
      `${password}\n`,
    );
    // Apple's importer reads only this older encryption reliably; the long password carries it.
    openssl(
      [
        ...['pkcs12', '-export', '-inkey', at('key.pem'), '-in', at('cert.pem')],
        ...['-name', commonName, '-keypbe', 'PBE-SHA1-3DES', '-certpbe', 'PBE-SHA1-3DES'],
        ...['-macalg', 'sha1', '-passin', 'stdin', '-passout', 'stdin', '-out', at('out.p12')],
      ],
      `${password}\n${password}\n`,
    );
    const pem = readFileSync(at('cert.pem'), 'utf8');
    const [{ sha256 }] = certificateHashes(pem);
    if (p12Sha256(at('out.p12'), password, deps) !== sha256) {
      throw new Error('The new .p12 could not be read back');
    }
    const notAfter = new Date(new X509Certificate(pem).validTo).toISOString();
    publish(at('out.p12'), { commonName, sha256, notAfter });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Writes both files or neither, and never replaces one. */
function writePair({ from, p12, recordFile, record, mode }) {
  writeFileSync(p12, readFileSync(from), { flag: 'wx', mode: 0o600 });
  try {
    writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode });
  } catch (error) {
    rmSync(p12);
    throw error;
  }
}

function refuseTaken(names, where) {
  const taken = SECRETS.filter((name) => names.split(/\s+/).includes(name));
  if (taken.length) throw new Error(`${taken.join(' and ')} already exist in ${where}`);
}

async function offerSecrets(p12, password, deps, place = RELEASES) {
  const { repo, run, log } = deps;
  if (!place.approved) assertMainIsProtected(repo, run);
  for (const line of describeProtection(repo, place)) log(line);
  const answer = await deps.ask(`Type "store" to do this and save ${SECRETS.join(' and ')}: `);
  if (answer.trim() !== 'store') {
    log('Nothing changed on GitHub. Run store-secrets when you are ready.');
    return;
  }
  const listed = run('gh', ['secret', 'list', '--repo', repo]);
  refuseTaken(listed, `${repo} itself, where every workflow can read them. Delete them first`);
  if (environmentState(repo, run, place) === 'missing') createEnvironment(repo, run, place);
  if (environmentState(repo, run, place) !== 'protected') {
    throw new Error(`GitHub did not create the environment ${place.name}`);
  }
  const target = ['--env', place.name, '--repo', repo];
  refuseTaken(
    run('gh', ['secret', 'list', ...target]),
    `the environment ${place.name}. Delete them first`,
  );

  const gh = (action, name, input) => run('gh', ['secret', action, name, ...target], { input });
  gh('set', SECRETS[0], readFileSync(p12).toString('base64'));
  try {
    gh('set', SECRETS[1], password);
  } catch (error) {
    gh('delete', SECRETS[0]);
    throw error;
  }
  log(`Stored ${SECRETS.join(' and ')} in the environment ${place.name} of ${repo}.`);
}

export async function createCertificate({ backup, dryRun }, deps) {
  const p12 = p12Path(backup, deps);
  const signingFile = signingFileOf(deps);
  refuseExisting(p12, signingFile);
  if (dryRun) {
    deps.log(`Would create a 20-year certificate and write its encrypted backup to ${p12}`);
    deps.log(`Would record its fingerprint in ${signingFile}`);
    deps.log(`Would then ask before storing ${SECRETS.join(' and ')}:`);
    for (const line of describeProtection(deps.repo)) deps.log(line);
    return;
  }
  const password = await deps.askHidden('New password for the certificate: ');
  assertPassword(password);
  if ((await deps.askHidden('Same password again: ')) !== password) {
    throw new Error("The passwords don't match");
  }
  generate({ commonName: 'Conduit Self-Signed', password, deps }, (from, record) => {
    writePair({ from, p12, recordFile: signingFile, record });
    deps.log(`Certificate fingerprint (SHA-256): ${record.sha256}`);
  });
  deps.log(`Backup: ${p12}. Copy it to two safe places, check the copies, then delete it here.`);
  deps.log(`Commit ${signingFile}. It holds no secret.`);
  await offerSecrets(p12, password, deps);
}

export async function storeSecrets({ backup, dryRun, previews = false }, deps) {
  const place = previews ? PREVIEWS : RELEASES;
  const p12 = p12Path(backup, deps);
  const { sha256 } = readSigningRecord(signingFileOf(deps));
  if (dryRun) {
    deps.log(`Would check that ${p12} is ${sha256}, then ask before storing it:`);
    for (const line of describeProtection(deps.repo, place)) deps.log(line);
    return;
  }
  const password = await deps.askHidden('Password of the certificate: ');
  assertPassword(password);
  if (p12Sha256(p12, password, deps) !== sha256) {
    throw new Error(
      `${p12} is not the certificate recorded in apps/desktop/packaging/mac-signing.json`,
    );
  }
  await offerSecrets(p12, password, deps, place);
}

export function createThrowaway({ out, dryRun }, deps) {
  const p12 = p12Path(out, deps);
  const recordFile = `${p12}.json`;
  refuseExisting(p12, recordFile);
  if (dryRun) {
    deps.log(`Would create a throwaway certificate at ${p12}, with its password in ${recordFile}`);
    return;
  }
  const password = randomBytes(24).toString('hex');
  generate({ commonName: 'Conduit Test Throwaway', password, deps }, (from, record) => {
    const sidecar = { ...record, throwaway: true, password };
    writePair({ from, p12, recordFile, record: sidecar, mode: 0o600 });
  });
  deps.log(`Throwaway certificate: ${p12}. Its password is in ${recordFile}.`);
}

async function ask(question, { hidden = false } = {}) {
  if (!process.stdin.isTTY) throw new Error('Run this in a terminal, so you can type the answer');
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) process.stderr.write(chunk);
      done();
    },
  });
  const lines = createInterface({ input: process.stdin, output, terminal: true });
  // readline redraws the line it prompts on, so a hidden answer needs its question printed apart.
  if (hidden) process.stderr.write(question);
  const cancelled = new AbortController();
  lines.on('SIGINT', () => cancelled.abort(new Error('Cancelled')));
  try {
    return await lines.question(hidden ? '' : question, { signal: cancelled.signal });
  } finally {
    lines.close();
    if (hidden) process.stderr.write('\n');
  }
}

async function main([command, ...rest]) {
  const dryRun = rest.includes('--dry-run');
  const previews = rest.includes('--previews') && command === 'store-secrets';
  const [flag, path, ...extra] = rest.filter(
    (arg) => arg !== '--dry-run' && !(previews && arg === '--previews'),
  );
  const expected = { create: '--backup', 'store-secrets': '--backup', throwaway: '--out' }[command];
  if (!expected || flag !== expected || !path || extra.length) throw new Error(USAGE);

  const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
  const { owner, repo } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).build
    .publish;
  const deps = {
    run,
    log: console.log,
    ask: (question) => ask(question),
    askHidden: (question) => ask(question, { hidden: true }),
    repoRoot,
    repo: `${owner}/${repo}`,
  };
  if (command === 'create') await createCertificate({ backup: path, dryRun }, deps);
  else if (command === 'store-secrets')
    await storeSecrets({ backup: path, dryRun, previews }, deps);
  else createThrowaway({ out: path, dryRun }, deps);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // With a handler, Ctrl-C ends openssl first and the temp folder is still removed.
  process.on('SIGINT', () => process.exit(130));
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

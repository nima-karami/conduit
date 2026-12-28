import { describe, expect, it } from 'vitest';
import packageJson from '../../../package.json';
import {
  choosePreview,
  type ListedRelease,
  listReleases,
  previewFeed,
  REPOSITORY,
  updateFileName,
} from './preview-feed';

const FILE = 'latest-mac.yml';
const release = (version: string, files = [FILE], state = 'uploaded'): ListedRelease => ({
  tag_name: `v${version}`,
  draft: false,
  assets: files.map((name) => ({ name, state })),
});
const P3 = release('0.85.0-preview.3');
const P11 = release('0.85.0-preview.11');
const P12 = release('0.85.0-preview.12');
const P12_WITHOUT = release('0.85.0-preview.12', ['latest.yml']);
const S84 = release('0.84.0');
const S85 = release('0.85.0');

describe('which Preview is offered', () => {
  it.each([
    ['0.84.0', [S84, P3], { offer: '0.85.0-preview.3' }],
    ['0.85.0-preview.3', [S85, P12, P3], { offer: '0.85.0-preview.12' }],
    ['0.85.0-preview.12', [S85, P12], {}],
    [
      '0.85.0-preview.3',
      [S84, P12_WITHOUT, P11],
      { offer: '0.85.0-preview.11', notReady: '0.85.0-preview.12' },
    ],
    ['0.85.0-preview.11', [S84, P12_WITHOUT, P11], { notReady: '0.85.0-preview.12' }],
    ['0.85.0', [S85, P12], {}],
    ['0.85.0', [S85, P12, release('0.86.0-preview.1')], { offer: '0.86.0-preview.1' }],
  ])('with %s installed', (installed, releases, expected) => {
    expect(choosePreview(releases, installed, FILE)).toEqual(expected);
  });

  it('goes by the version and not by the order of the list', () => {
    expect(choosePreview([P3, P12, P11], '0.84.0', FILE).offer).toBe('0.85.0-preview.12');
  });

  it('leaves out a file that is still being uploaded, and a draft', () => {
    const uploading = release('0.85.0-preview.12', [FILE], 'starter');
    expect(choosePreview([uploading], '0.84.0', FILE)).toEqual({ notReady: '0.85.0-preview.12' });
    expect(choosePreview([{ ...P12, draft: true }], '0.84.0', FILE)).toEqual({ none: true });
  });

  it('says when there was never one', () => {
    expect(choosePreview([S84, S85], '0.84.0', FILE)).toEqual({ none: true });
  });

  it('is silent about an older Preview that lacks this system', () => {
    expect(choosePreview([S85, P12_WITHOUT], '0.85.0', FILE)).toEqual({});
  });
});

describe('where it comes from', () => {
  it('is where electron-builder publishes', () => {
    expect(packageJson.build.publish).toMatchObject(REPOSITORY);
    expect(previewFeed('0.85.0-preview.3').url).toBe(
      'https://github.com/nima-karami/conduit/releases/download/v0.85.0-preview.3',
    );
  });

  it('knows the update file of each system', () => {
    expect(updateFileName('win32', 'x64')).toBe('latest.yml');
    expect(updateFileName('darwin', 'arm64')).toBe('latest-mac.yml');
    expect(updateFileName('linux', 'x64')).toBe('latest-linux.yml');
    expect(updateFileName('linux', 'arm64')).toBe('latest-linux-arm64.yml');
  });

  it('fails with the status when GitHub refuses', async () => {
    const refused = async () => new Response('', { status: 403 });
    await expect(listReleases(refused)).rejects.toMatchObject({ statusCode: 403 });
  });
});

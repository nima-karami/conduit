import { describe, expect, it } from 'vitest';
import {
  isLoopbackHost,
  isPrivateHost,
  isServedHost,
  localhostRedirect,
  localhostRequestHeaders,
  safePath,
} from './localhost-page';

const host = (address: string) => new URL(`http://${address}/`).hostname;

describe('hosts', () => {
  it.each([
    ['localhost', true, false],
    ['localhost.', true, false],
    ['app.localhost', true, false],
    ['127.0.0.1', true, false],
    ['127.9.8.7', true, false],
    ['2130706433', true, false],
    ['[::1]', true, false],
    ['[::ffff:127.0.0.1]', true, false],
    ['0.0.0.0', false, true],
    ['[::]', false, true],
    ['10.1.2.3', false, true],
    ['172.16.0.1', false, true],
    ['172.31.255.255', false, true],
    ['172.32.0.1', false, false],
    ['192.168.1.1', false, true],
    ['192.169.1.1', false, false],
    ['169.254.169.254', false, true],
    ['100.63.255.255', false, false],
    ['100.64.0.0', false, true],
    ['100.127.255.255', false, true],
    ['100.128.0.0', false, false],
    ['[::ffff:100.64.0.1]', false, true],
    ['[::ffff:192.168.1.1]', false, true],
    ['[fd00::1]', false, true],
    ['[fc00::1]', false, true],
    ['[fe80::1]', false, true],
    ['[febf::1]', false, true],
    ['[fec0::1]', false, true],
    ['printer.local', false, true],
    ['printer.local.', false, true],
    ['local.example.org', false, false],
    ['localhost.example.org', false, false],
    ['10.example.org', false, false],
    ['fd.example.org', false, false],
    ['8.8.8.8', false, false],
    ['[2001:db8::1]', false, true],
    ['192.0.0.1', false, true],
    ['192.0.2.1', false, true],
    ['192.88.99.1', false, true],
    ['198.51.100.1', false, true],
    ['203.0.113.1', false, true],
    ['224.0.0.1', false, true],
    ['240.0.0.1', false, true],
    ['255.255.255.255', false, true],
    ['[ff02::1]', false, true],
    ['[100::1]', false, true],
    ['[2001::1]', false, true],
    ['[3fff::1]', false, true],
    ['[5f00::1]', false, true],
    ['[::127.0.0.1]', false, true],
    ['[::10.0.0.1]', false, true],
    ['[::ffff:10.0.0.1]', false, true],
    ['[64:ff9b::127.0.0.1]', false, true],
    ['[64:ff9b::10.0.0.1]', false, true],
    ['[64:ff9b:1::10.0.0.1]', false, true],
    ['[64:ff9b:2::8.8.8.8]', false, true],
    ['[2002:7f00:1::]', false, true],
    ['[2002:c0a8:101::1]', false, true],
    ['1.1.1.1', false, false],
    ['93.184.216.34', false, false],
    ['198.18.0.1', false, false],
    ['198.19.255.255', false, false],
    ['198.20.0.1', false, false],
    ['223.255.255.255', false, false],
    ['[2606:4700:4700::1111]', false, false],
    ['[2a00:1450:4009:80b::200e]', false, false],
    ['[2001:4860:4860::8888]', false, false],
    ['[::ffff:8.8.8.8]', false, false],
    ['[64:ff9b::8.8.8.8]', false, false],
    ['[64:ff9b:1::8.8.8.8]', false, false],
    ['[2002:808:808::1]', false, false],
  ])('%s', (address, loopback, private_) => {
    expect(isLoopbackHost(host(address))).toBe(loopback);
    expect(isPrivateHost(host(address))).toBe(private_);
  });

  it('serves only the three spellings a dev server is reached by', () => {
    expect(['localhost', '127.0.0.1', '[::1]'].every(isServedHost)).toBe(true);
    expect(['app.localhost', '127.0.0.2', 'localhost.'].some(isServedHost)).toBe(false);
  });
});

it.each([
  ['next', '/a/next'],
  ['/b?x=1#y', '/b?x=1#y'],
  ['http://127.0.0.1:5173/b', '/b'],
  ['http://[::1]:5173/b', '/b'],
  ['http://app.localhost:5173/b', undefined],
  ['http://127.0.0.2:5173/b', undefined],
  ['http://localhost:5174/b', undefined],
  ['https://localhost:5173/b', undefined],
  ['http://me@localhost:5173/b', undefined],
  ['/__conduit/x', undefined],
])('redirect %s', (location, expected) => {
  expect(localhostRedirect('/a/page', location, 5173)).toBe(expected);
});

it('treats a location without a port as port 80', () => {
  expect(localhostRedirect('/', 'http://localhost/a', 80)).toBe('/a');
});

it('drops credentials, routing headers and anything that could split a header', () => {
  expect({
    ...localhostRequestHeaders({
      accept: 'text/html',
      Cookie: 'a',
      authorization: 'a',
      host: 'a',
      'sec-fetch-mode': 'a',
      'x-forwarded-for': 'a',
      'x-bad': 'a\r\nb: c',
      'bad name': 'a',
    }),
  }).toEqual({ accept: 'text/html' });
});

it.each([
  ['/a/b?c=../d', true],
  ['a', false],
  ['//host', false],
  ['/a#b', false],
  ['/%2e%2e/a', false],
  ['/a%2fb', false],
  ['/%zz', false],
  ['/__conduit/a', false],
])('path %s', (path, safe) => {
  expect(safePath(path)).toBe(safe);
});

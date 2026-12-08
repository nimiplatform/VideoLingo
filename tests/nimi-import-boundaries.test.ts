import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSafeDownloadUrl, Projects } from '../src-electron/projects.ts';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
test('URL and task-sheet boundaries reject unsupported input before touching services', async () => {
  let calls = 0;
  const fail = () => { calls++; throw new Error('Service must not be called'); };
  const projects = new Projects({ storage: { readJson: fail, assets: { stat: fail } } as never, aiConfig: {} as never, ai: {} as never }, process.cwd());
  await assert.rejects(projects.downloadUrl(id, { url: 'file:///C:/private.mp4', resolution: '1080' }), /HTTP/);
  await assert.rejects(projects.downloadUrl(id, { url: 'https://example.com/clip.mp4', resolution: '1080', cookiesAssetPath: `projects/${other}/download-cookies/cookie.txt` }), /this project/);
  await assert.rejects(projects.readTaskSheet(`projects/${other}/settings.xlsx`), /Upload the task sheet/);
  assert.equal(calls, 0);
});

test('downloadUrl rejects SSRF non-public hosts and custom proxies over the remote tunnel before touching services', async () => {
  let calls = 0;
  const fail = () => { calls++; throw new Error('Service must not be called'); };
  const projects = new Projects({ storage: { readJson: fail, assets: { stat: fail } } as never, aiConfig: {} as never, ai: {} as never }, process.cwd());
  const blockedUrls = [
    'http://localhost/clip.mp4',
    'http://127.0.0.1/clip.mp4',
    'http://2130706433/clip.mp4',
    'http://10.0.0.1/clip.mp4',
    'http://172.16.0.1/clip.mp4',
    'http://192.168.1.1/clip.mp4',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/clip.mp4',
    'http://[::1]/clip.mp4',
    'http://[fc00::1]/clip.mp4',
    'http://[fe80::1]/clip.mp4',
    'http://[::ffff:127.0.0.1]/clip.mp4',
    'http://[::ffff:169.254.169.254]/clip.mp4',
  ];
  for (const url of blockedUrls) {
    await assert.rejects(projects.downloadUrl(id, { url, resolution: '1080' }), /public IP/, `expected rejection for ${url}`);
  }
  await assert.rejects(
    projects.downloadUrl(id, { url: 'https://example.com/clip.mp4', resolution: '1080', proxy: 'http://127.0.0.1:7890' }, { fromTunnel: true }),
    /remote tunnel/,
  );
  assert.equal(assertSafeDownloadUrl('https://example.com/clip.mp4').hostname, 'example.com');
  assert.equal(assertSafeDownloadUrl('https://93.184.216.34/clip.mp4').hostname, '93.184.216.34');
  assert.equal(assertSafeDownloadUrl('https://[2606:2800:220:1:248:1893:25c8:1946]/clip.mp4').hostname, '[2606:2800:220:1:248:1893:25c8:1946]');
  assert.equal(calls, 0);
});

import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const createProfilePlugin = require('puppeteer-extra-plugin-user-data-dir');

describe('Browser profile lifecycle', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'beranked-profile-test-'));
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  function plugin(options = {}, data: unknown[] = []) {
    const instance = createProfilePlugin({ folderPath: root, ...options });
    instance.getDataFromPlugins = () => data.map(value => ({ value }));
    return instance;
  }

  it('creates a temporary profile and removes it on browser disconnect', async () => {
    const instance = plugin();
    const options: { userDataDir?: string } = {};
    await instance.beforeLaunch(options);
    expect((await fs.stat(options.userDataDir!)).isDirectory()).toBe(true);
    await instance.onDisconnected();
    await expect(fs.stat(options.userDataDir!)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('preserves profile preferences supplied by the stealth plugins', async () => {
    const preferences = { intl: { accept_languages: 'en-US,en' } };
    const instance = plugin({}, [{ target: 'Profile', file: 'Preferences', contents: JSON.stringify(preferences) }]);
    const options: { userDataDir?: string } = {};
    await instance.beforeLaunch(options);
    const contents = await fs.readFile(join(options.userDataDir!, 'Default', 'Preferences'), 'utf8');
    expect(JSON.parse(contents)).toEqual(preferences);
    await instance.onDisconnected();
  });

  it('treats braces and brackets in a profile path literally', async () => {
    const folder = join(root, '{first,second}[profile]');
    const sibling = join(root, 'first');
    await fs.mkdir(folder);
    await fs.mkdir(sibling);
    await fs.writeFile(join(sibling, 'keep.txt'), 'preserve');
    const instance = plugin({ folderPath: folder });
    const options: { userDataDir?: string } = {};
    await instance.beforeLaunch(options);
    await instance.onDisconnected();
    await expect(fs.stat(options.userDataDir!)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(join(sibling, 'keep.txt'), 'utf8')).toBe('preserve');
    expect((await fs.stat(folder)).isDirectory()).toBe(true);
  });

  it('does not follow a profile symlink outside the directory being cleaned', async () => {
    const outside = join(root, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(join(outside, 'keep.txt'), 'preserve');
    const instance = plugin();
    const options: { userDataDir?: string } = {};
    await instance.beforeLaunch(options);
    await fs.symlink(outside, join(options.userDataDir!, 'linked-directory'));
    await instance.onDisconnected();
    expect(await fs.readFile(join(outside, 'keep.txt'), 'utf8')).toBe('preserve');
  });

  it('keeps an existing profile unless deletion was explicitly enabled', async () => {
    const existing = join(root, 'existing');
    await fs.mkdir(existing);
    await fs.writeFile(join(existing, 'keep.txt'), 'preserve');
    const instance = plugin();
    await instance.beforeLaunch({ userDataDir: existing });
    await instance.onDisconnected();
    expect(await fs.readFile(join(existing, 'keep.txt'), 'utf8')).toBe('preserve');
  });

  it('supports explicitly deleting an existing profile', async () => {
    const existing = join(root, 'existing');
    await fs.mkdir(existing);
    const instance = plugin({ deleteExisting: true });
    await instance.beforeLaunch({ userDataDir: existing });
    await instance.onDisconnected();
    await expect(fs.stat(existing)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('honors deleteTemporary=false and handles repeated disconnects', async () => {
    const retained = plugin({ deleteTemporary: false });
    const options: { userDataDir?: string } = {};
    await retained.beforeLaunch(options);
    await retained.onDisconnected();
    expect((await fs.stat(options.userDataDir!)).isDirectory()).toBe(true);
    const disposable = plugin();
    await disposable.beforeLaunch({});
    await disposable.onDisconnected();
    await expect(disposable.onDisconnected()).resolves.toBeUndefined();
  });
});

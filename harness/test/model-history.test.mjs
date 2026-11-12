import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore } from '../store.mjs';

const deepseek = { provider: 'pupu-custom', model: 'deepseek-v4.1-flash', baseUrl: 'https://opencode.ai/zen/go/v1', api: 'openai-completions' };
const official = { provider: 'deepseek', model: 'deepseek-flash' };

async function freshStore(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-models-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new AppStore(root); await store.init();
  return { root, store };
}

test('saving a config remembers it, and the file survives a restart', async t => {
  const { root, store } = await freshStore(t);
  await store.saveConfig(official);
  const written = JSON.parse(await readFile(join(root, 'models.json'), 'utf8'));
  assert.equal(written.length, 1);
  assert.equal(written[0].model, 'deepseek-flash');
  // Nothing secret may reach this file: it holds addresses, not credentials.
  assert.ok(!('key' in written[0]));
  assert.ok(!('apiKey' in written[0]));

  const reopened = new AppStore(root); await reopened.init();
  assert.equal(reopened.modelProfiles.profiles.length, 1);
  assert.equal(reopened.modelProfiles.profiles[0].current, true);
});

test('switching between two saved setups keeps both, and marks the right one', async t => {
  const { store } = await freshStore(t);
  await store.saveConfig(official);
  await store.saveConfig(deepseek);
  assert.equal(store.modelProfiles.profiles.length, 2);
  assert.equal(store.modelProfiles.profiles[0].model, 'deepseek-v4.1-flash');
  assert.equal(store.modelProfiles.profiles.filter(item => item.current).length, 1);

  await store.saveConfig(official);
  const state = store.modelProfiles;
  assert.equal(state.profiles.length, 2);
  assert.equal(state.profiles.find(item => item.current).model, 'deepseek-flash');
});

test('a capacity edit does not reshuffle the list', async t => {
  const { store } = await freshStore(t);
  await store.saveConfig(official);
  await store.saveConfig(deepseek);
  const before = store.modelProfiles.profiles.map(item => item.model);
  const firstAt = store.modelProfiles.profiles[0].at;
  // The capacity dialog re-saves the same connection with a declared window.
  await store.saveConfig({ ...deepseek, contextWindow: 200000, maxTokens: 8192 });
  assert.deepEqual(store.modelProfiles.profiles.map(item => item.model), before);
  assert.equal(store.modelProfiles.profiles[0].at, firstAt);
});

test('a setup can be forgotten, but not the one currently in use', async t => {
  const { root, store } = await freshStore(t);
  await store.saveConfig(official);
  await store.saveConfig(deepseek);
  const [first] = store.modelProfiles.profiles;
  const old = store.modelProfiles.profiles.find(item => !item.current);
  assert.equal(await store.forgetModelProfile(old.id), true);
  assert.deepEqual(store.modelProfiles.profiles.map(item => item.model), ['deepseek-v4.1-flash']);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'models.json'), 'utf8')).map(item => item.model), ['deepseek-v4.1-flash']);
  // The active one stays: it is still configured, so forgetting it would only look like it worked.
  assert.equal(await store.forgetModelProfile(first.id), false);
  assert.equal(store.modelProfiles.profiles.length, 1);
  assert.equal(await store.forgetModelProfile('svc-nope:model'), false);
});

test('a config that predates the list is adopted, so it can be switched away from', async t => {
  const { root, store } = await freshStore(t);
  // An install upgraded into this feature: model.json exists, models.json does not.
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(root, 'model.json'), JSON.stringify(deepseek), 'utf8');
  const reopened = new AppStore(root); await reopened.init();
  assert.equal(reopened.modelProfiles.profiles.length, 1);
  assert.equal(reopened.modelProfiles.profiles[0].current, true);
  assert.equal(reopened.modelProfiles.profiles[0].model, 'deepseek-v4.1-flash');
  // Written, not just merged on read: a row you can see but cannot act on is not a history.
  const written = JSON.parse(await readFile(join(root, 'models.json'), 'utf8'));
  assert.deepEqual(written.map(item => item.model), ['deepseek-v4.1-flash']);
});

test('adopting on startup does not pile up duplicates', async t => {
  const { root, store } = await freshStore(t);
  await store.saveConfig(official);
  const reopened = new AppStore(root); await reopened.init();
  const again = new AppStore(root); await again.init();
  assert.equal(again.modelProfiles.profiles.length, 1);
  assert.equal(JSON.parse(await readFile(join(root, 'models.json'), 'utf8')).length, 1);
});

test('the account of a saved setup matches the one the key was filed under', async t => {
  const { store } = await freshStore(t);
  await store.saveConfig(deepseek);
  const [profile] = store.modelProfiles.profiles;
  assert.match(profile.account, /^svc-[0-9a-f]{24}$/);
  assert.equal(store.findModelProfile(profile.id)?.model, 'deepseek-v4.1-flash');
  assert.equal(store.findModelProfile('svc-nope:model'), null);
});

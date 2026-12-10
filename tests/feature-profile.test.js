import test from 'node:test';
import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readCurrentProfile, readAvailableProfiles } from '#SRC/Features/FeatureProfile.js';

test('current profile follows extension storage rather than shared settings', async context =>
{
    const root = await filesystem.mkdtemp(path.join(os.tmpdir(), 'feature-profile-'));
    context.after(() => filesystem.rm(root, { recursive: true, force: true }));
    await filesystem.mkdir(path.join(root, 'globalStorage'));
    const metadataPath = path.join(root, 'globalStorage', 'storage.json');
    const profiles = [{ name: 'C++', location: 'cpp-id', useDefaultFlags: { settings: true } }];
    await filesystem.writeFile(metadataPath, JSON.stringify({ userDataProfiles: profiles }));
    const storage = path.join(root, 'profiles', 'cpp-id', 'globalStorage', 'extension');
    assert.equal(await readCurrentProfile(storage), 'C++');
    assert.deepEqual(await readAvailableProfiles(storage), { current: 'C++', names: [ 'Default', 'C++' ] });
    assert.equal(await readCurrentProfile(path.join(root, 'globalStorage', 'extension')), 'Default');
    assert.equal(await readCurrentProfile(path.join(root, 'profiles', 'unknown', 'globalStorage', 'extension')), '');
    profiles[0].useDefaultFlags.globalState = true;
    await filesystem.writeFile(metadataPath, JSON.stringify({ userDataProfiles: profiles }));
    assert.equal(await readCurrentProfile(path.join(root, 'globalStorage', 'extension')), '');
    await filesystem.writeFile(metadataPath, 'invalid JSON');
    assert.equal(await readCurrentProfile(storage), '');
});

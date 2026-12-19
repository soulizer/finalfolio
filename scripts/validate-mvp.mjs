import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createProjectStore, createSharePath } from '../server/app.js';
import { createObjectStorageStore } from '../server/objectStorage.js';
import { createUnalbumStore } from '../server/unalbum.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-mvp-validate-'));

const issuedIds = ['assetval01', 'projectval01', 'assetval02'];
const issuedTimestamps = ['2026-03-26T10:00:00.000Z', '2026-03-26T10:05:00.000Z'];
const results = [];
let validationServer;

function nextId() {
  return issuedIds.shift() ?? `fallback${Date.now()}`;
}

function nextTimestamp() {
  return issuedTimestamps.shift() ?? '2026-03-26T10:10:00.000Z';
}

async function readProjectFile(projectsDir, projectId) {
  const payload = await fs.readFile(path.join(projectsDir, `${projectId}.json`), 'utf8');
  return JSON.parse(payload);
}

async function runCheck(label, check) {
  await check();
  results.push(label);
}

try {
  const store = createProjectStore({
    dataRoot: tempDir,
    idFactory: nextId,
    now: nextTimestamp,
  });

  await store.ensureDataDirectories();

  let uploadedAsset;
  let createdRecord;
  let updatedRecord;

  await runCheck('server-backed project persistence works with uploaded assets and fit settings', async () => {
    const uploadFilename = '1760000000000-validation-image.png';
    const uploadFile = {
      filename: uploadFilename,
      mimetype: 'image/png',
      originalname: 'validation-image.png',
    };

    store.validateUploadFile(uploadFile);
    await fs.writeFile(path.join(store.uploadsDir, uploadFilename), 'png-fixture', 'utf8');
    uploadedAsset = store.createStoredUpload(uploadFile);

    const project = {
      title: 'Validation Issue',
      subtitle: 'Server-backed editorial validation',
      issue: 'Issue 07',
      frameRadius: 22,
      assets: [uploadedAsset],
      pages: [
        {
          id: 'page-cover',
          template: 'cover',
          theme: 'pale-blue',
          kicker: 'Cover',
          title: 'Validation Issue',
          deck: 'Issue 07',
          body: '',
          caption: 'Print-only opening artwork.',
          slots: {
            hero: uploadedAsset.id,
          },
          crops: {
            hero: { x: 50, y: 46, scale: 1.08, fit: 'cover' },
          },
        },
        {
          id: 'page-panorama',
          template: 'panorama',
          kicker: 'Editorial note',
          title: 'The hardened editor keeps the page stable.',
          deck: 'Wide frames stay fixed while crops and fit move independently.',
          body: '',
          caption: 'The issue should reopen with the same sequence and slot behavior.',
          slots: {
            top: uploadedAsset.id,
            bottom: null,
          },
          crops: {
            top: { x: 44, y: 40, scale: 1.12, fit: 'contain' },
            bottom: { x: 50, y: 50, scale: 1, fit: 'cover' },
          },
        },
      ],
    };

    createdRecord = await store.createProjectRecord({ project });
    assert.equal(createdRecord.id, 'projectval01');
    assert.equal(createdRecord.project.assets[0].src, '/uploads/1760000000000-validation-image.png');
    assert.equal(createdRecord.project.frameRadius, 22);
    assert.equal(createdRecord.project.pages[0].theme, 'pale-blue');
    assert.equal(createdRecord.project.pages[1].theme, 'warm-beige');
    assert.equal(createdRecord.project.pages[1].crops.top.fit, 'contain');
    assert.equal(createSharePath(createdRecord.id), '/editor/projectval01');

    const writtenRecord = await readProjectFile(store.projectsDir, createdRecord.id);
    assert.equal(writtenRecord.project.pages.length, 2);
    assert.equal(writtenRecord.project.pages[1].template, 'panorama');
  });

  await runCheck('page order updates and survives reloads', async () => {
    const nextProject = {
      ...createdRecord.project,
      pages: [
        createdRecord.project.pages[1],
        {
          id: 'page-mosaic',
          template: 'mosaic',
          theme: 'light-gray',
          kicker: 'Sequence',
          title: 'Interior pacing',
          deck: 'Template variety stays intact before export.',
          body: '',
          caption: 'Mosaic layouts preserve slot assignments and page order.',
          slots: {
            lead: uploadedAsset.id,
            top: uploadedAsset.id,
            bottom: null,
          },
          crops: {
            lead: { x: 52, y: 48, scale: 1.03, fit: 'cover' },
            top: { x: 48, y: 44, scale: 1.1, fit: 'contain' },
            bottom: { x: 50, y: 50, scale: 1, fit: 'cover' },
          },
        },
        createdRecord.project.pages[0],
      ],
    };

    updatedRecord = await store.updateProjectRecord(createdRecord.id, { project: nextProject });
    assert.equal(updatedRecord.updatedAt, '2026-03-26T10:05:00.000Z');
    assert.deepEqual(
      updatedRecord.project.pages.map((page) => page.id),
      ['page-panorama', 'page-mosaic', 'page-cover'],
    );

    const reloadedRecord = await store.readProjectRecord(createdRecord.id);
    assert.deepEqual(
      reloadedRecord.project.pages.map((page) => page.id),
      ['page-panorama', 'page-mosaic', 'page-cover'],
    );
  });

  await runCheck('invalid project payloads are rejected', async () => {
    assert.throws(
      () =>
        store.sanitizeProjectState({
          project: {
            ...updatedRecord.project,
            pages: [
              updatedRecord.project.pages[0],
              { ...updatedRecord.project.pages[1], id: updatedRecord.project.pages[0].id },
            ],
          },
        }),
      /Page identifiers must be unique\./,
    );

    assert.throws(
      () =>
        store.sanitizeProjectState({
          project: {
            ...updatedRecord.project,
            pages: [
              {
                ...updatedRecord.project.pages[0],
                slots: { top: 'missing-asset', bottom: null },
              },
              ...updatedRecord.project.pages.slice(1),
            ],
          },
        }),
      /Project payload is invalid\./,
    );

    assert.throws(
      () =>
        store.sanitizeProjectState({
          project: {
            ...updatedRecord.project,
            pages: updatedRecord.project.pages.map((page, index) =>
              index === 0
                ? {
                    ...page,
                    crops: {
                      ...page.crops,
                      top: { ...page.crops.top, fit: 'stretch' },
                    },
                  }
                : page,
            ),
          },
        }),
      /Project payload is invalid\./,
    );

    assert.throws(
      () =>
        store.sanitizeProjectState({
          project: {
            ...updatedRecord.project,
            pages: updatedRecord.project.pages.map((page, index) =>
              index === 0
                ? {
                    ...page,
                    theme: 'sunset-peach',
                  }
                : page,
            ),
          },
        }),
      /Project payload is invalid\./,
    );

    assert.throws(
      () =>
        store.sanitizeProjectState({
          project: {
            ...updatedRecord.project,
            frameRadius: 'soft',
          },
        }),
      /Project payload is invalid\./,
    );
  });

  await runCheck('invalid upload types are rejected', async () => {
    assert.throws(
      () =>
        store.validateUploadFile({
          filename: 'vector.svg',
          mimetype: 'image/svg+xml',
          originalname: 'vector.svg',
        }),
      /Upload JPG, PNG, WebP, GIF, or AVIF images only\./,
    );
  });

  await runCheck('legacy upload paths still reopen while new SVG uploads stay blocked', async () => {
    const legacyProject = store.sanitizeProjectState({
      project: {
        title: 'Legacy upload issue',
        subtitle: '',
        issue: 'Issue 03',
        assets: [
          {
            id: 'legacyupload01',
            name: 'Legacy SVG upload',
            src: '/uploads/legacy-issue-cover.svg',
            note: 'Stored before raster-only upload validation.',
          },
        ],
        pages: [
          {
            id: 'page-cover',
            template: 'cover',
            kicker: 'Cover',
            title: 'Legacy upload issue',
            deck: 'Issue 03',
            body: '',
            caption: 'Existing upload-backed issues must still reopen.',
            slots: {
              hero: 'legacyupload01',
            },
            crops: {
              hero: { x: 50, y: 50, scale: 1, fit: 'cover' },
            },
          },
        ],
      },
    });

    assert.equal(legacyProject.assets[0].src, '/uploads/legacy-issue-cover.svg');
    assert.equal(legacyProject.pages[0].crops.hero.fit, 'cover');
  });

  await runCheck('upload inventory lists referenced files and prunes old unreferenced uploads safely', async () => {
    const orphanFilename = '1700000000000-unused-shot.webp';
    const orphanFile = {
      filename: orphanFilename,
      mimetype: 'image/webp',
      originalname: 'unused-shot.webp',
    };

    store.validateUploadFile(orphanFile);
    await fs.writeFile(path.join(store.uploadsDir, orphanFilename), 'webp-fixture', 'utf8');
    store.createStoredUpload(orphanFile);

    const inventory = await store.collectUploadInventory({
      nowMs: Date.parse('2026-03-27T12:00:00.000Z'),
    });
    assert.equal(inventory.totals.uploadCount, 2);
    assert.equal(inventory.totals.referencedCount, 1);
    assert.equal(inventory.totals.unreferencedCount, 1);
    assert.deepEqual(
      inventory.items.find((item) => item.filename === orphanFilename)?.referencedByProjectIds,
      [],
    );
    assert.deepEqual(
      inventory.items.find((item) => item.filename === '1760000000000-validation-image.png')?.referencedByProjectIds,
      ['projectval01'],
    );

    const dryRun = await store.pruneUnreferencedUploads({
      olderThanMs: 24 * 60 * 60 * 1000,
      dryRun: true,
      nowMs: Date.parse('2026-03-27T12:00:00.000Z'),
    });
    assert.equal(dryRun.deletedCount, 0);
    assert.equal(dryRun.candidates.length, 1);
    assert.equal(dryRun.candidates[0].filename, orphanFilename);

    const pruned = await store.pruneUnreferencedUploads({
      olderThanMs: 24 * 60 * 60 * 1000,
      dryRun: false,
      nowMs: Date.parse('2026-03-27T12:00:00.000Z'),
    });
    assert.equal(pruned.deletedCount, 1);
    await assert.rejects(fs.access(path.join(store.uploadsDir, orphanFilename)));
  });

  await runCheck('owned project saves stay non-destructive and explicit upload deletion stays reference-safe', async () => {
    const apiApp = createApp({
      dataRoot: tempDir,
      distDir: path.join(rootDir, 'dist'),
      port: 0,
    });
    validationServer = await apiApp.start();
    const address = validationServer.address();
    assert.ok(address && typeof address === 'object' && typeof address.port === 'number');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const user = await apiApp.authStore.createUser({
      email: 'owner@example.com',
      password: 'Password123!',
    }, {
      acceptCurrentTerms: true,
      termsAcceptedLanguage: 'en',
    });
    const verificationToken = await apiApp.authStore.issueVerificationToken(user.id);
    await apiApp.authStore.verifyUserWithToken(verificationToken.id);
    const session = await apiApp.authStore.createSession(user.id);
    const cookie = `finalfolio_session=${session.id}`;

    const uploadFilename = '1760000001000-owner-delete.png';
    const uploadPath = path.join(apiApp.store.uploadsDir, uploadFilename);
    const uploadFile = {
      filename: uploadFilename,
      mimetype: 'image/png',
      originalname: 'owner-delete.png',
    };

    await fs.writeFile(uploadPath, 'png-fixture', 'utf8');
    const storedAsset = apiApp.store.createStoredUpload(uploadFile, { width: 1200, height: 800 });
    await apiApp.assetStore.createAssetRecord(storedAsset, { ownerUserId: user.id });
    const ownedProject = await apiApp.store.createProjectRecord(
      {
        project: {
          title: 'Owned issue',
          subtitle: '',
          issue: 'Issue 09',
          frameRadius: 18,
          assets: [storedAsset],
          pages: [
            {
              id: 'page-owned-cover',
              template: 'cover',
              theme: 'warm-beige',
              kicker: '',
              title: 'Owned issue',
              deck: '',
              body: '',
              caption: '',
              slots: {
                hero: storedAsset.id,
              },
              crops: {
                hero: { x: 50, y: 50, scale: 1, fit: 'cover' },
              },
            },
          ],
        },
      },
      { ownerUserId: user.id },
    );

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const adminResponses = await Promise.all(
        ['/api/admin/summary', '/api/admin/users', '/api/admin/projects', '/api/admin/uploads'].map((pathname) =>
          fetch(`${baseUrl}${pathname}`, {
            headers: {
              cookie,
            },
          }),
        ),
      );
      assert.deepEqual(
        adminResponses.map((response) => response.status),
        [200, 200, 200, 200],
      );
      await Promise.all(adminResponses.map((response) => response.arrayBuffer()));
    }

    const unauthorizedResponse = await fetch(`${baseUrl}/api/projects/${ownedProject.id}`);
    assert.equal(unauthorizedResponse.status, 401);

    const updateResponse = await fetch(`${baseUrl}/api/projects/${ownedProject.id}`, {
      method: 'PUT',
      headers: {
        cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        project: {
          ...ownedProject.project,
          assets: [],
          pages: ownedProject.project.pages.map((page) => ({
            ...page,
            slots: Object.fromEntries(Object.keys(page.slots).map((slot) => [slot, null])),
          })),
        },
      }),
    });
    assert.equal(updateResponse.status, 200);
    const updatePayload = await updateResponse.json();
    assert.equal(updatePayload.project.assets.length, 0);
    await fs.access(uploadPath);
    const retainedAssetRecord = await apiApp.assetStore.readAssetRecord(storedAsset.id);
    assert.ok(!retainedAssetRecord.deletedAt);

    const deleteAssetResponse = await fetch(`${baseUrl}/api/assets/${storedAsset.id}`, {
      method: 'DELETE',
      headers: {
        cookie,
      },
    });
    assert.equal(deleteAssetResponse.status, 204);
    await assert.rejects(fs.access(uploadPath));
    const deletedAssetRecord = await apiApp.assetStore.readAssetRecord(storedAsset.id);
    assert.ok(deletedAssetRecord.deletedAt);

    const retainedUploadFilename = '1760000001001-owner-retain.png';
    const retainedUploadPath = path.join(apiApp.store.uploadsDir, retainedUploadFilename);
    const retainedUploadFile = {
      filename: retainedUploadFilename,
      mimetype: 'image/png',
      originalname: 'owner-retain.png',
    };

    await fs.writeFile(retainedUploadPath, 'png-fixture-2', 'utf8');
    const retainedAsset = apiApp.store.createStoredUpload(retainedUploadFile, { width: 1200, height: 800 });
    await apiApp.assetStore.createAssetRecord(retainedAsset, { ownerUserId: user.id });
    const retainedProject = await apiApp.store.createProjectRecord(
      {
        project: {
          title: 'Retained project',
          subtitle: '',
          issue: 'Issue 10',
          frameRadius: 18,
          assets: [retainedAsset],
          pages: [
            {
              id: 'page-retained-cover',
              template: 'cover',
              theme: 'warm-beige',
              kicker: '',
              title: 'Retained project',
              deck: '',
              body: '',
              caption: '',
              slots: {
                hero: retainedAsset.id,
              },
              crops: {
                hero: { x: 50, y: 50, scale: 1, fit: 'cover' },
              },
            },
          ],
        },
      },
      { ownerUserId: user.id },
    );

    const deleteProjectResponse = await fetch(`${baseUrl}/api/projects/${retainedProject.id}`, {
      method: 'DELETE',
      headers: {
        cookie,
      },
    });
    assert.equal(deleteProjectResponse.status, 204);
    // Deleting a folio removes photos that no longer belong to any folio, so a deleted
    // project cannot leave publicly reachable orphan uploads behind.
    await assert.rejects(fs.access(retainedUploadPath));
    const retainedAfterProjectDelete = await apiApp.assetStore.readAssetRecord(retainedAsset.id);
    assert.ok(retainedAfterProjectDelete.deletedAt);
  });

  await runCheck('legacy ownerless projects remain readable while mutations require duplication or admin access', async () => {
    const legacyTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-legacy-project-validate-'));
    const apiApp = createApp({
      dataRoot: legacyTempDir,
      distDir: path.join(rootDir, 'dist'),
      port: 0,
    });
    const apiServer = await apiApp.start();

    try {
      const address = apiServer.address();
      assert.ok(address && typeof address === 'object' && typeof address.port === 'number');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const member = await apiApp.authStore.createUser(
        {
          email: 'legacy-member@example.com',
          password: 'Password123!',
        },
        {
          role: 'user',
          acceptCurrentTerms: true,
          termsAcceptedLanguage: 'en',
        },
      );
      const memberVerification = await apiApp.authStore.issueVerificationToken(member.id);
      await apiApp.authStore.verifyUserWithToken(memberVerification.id);
      const memberSession = await apiApp.authStore.createSession(member.id);
      const memberCookie = `finalfolio_session=${memberSession.id}`;

      const admin = await apiApp.authStore.createUser(
        {
          email: 'legacy-admin@example.com',
          password: 'Password123!',
        },
        {
          role: 'admin',
          acceptCurrentTerms: true,
          termsAcceptedLanguage: 'en',
        },
      );
      const adminVerification = await apiApp.authStore.issueVerificationToken(admin.id);
      await apiApp.authStore.verifyUserWithToken(adminVerification.id);
      const adminSession = await apiApp.authStore.createSession(admin.id);
      const adminCookie = `finalfolio_session=${adminSession.id}`;

      const legacyRecord = await apiApp.store.createProjectRecord({
        project: {
          title: 'Legacy bridge issue',
          subtitle: 'Ownerless compatibility record',
          issue: 'Issue 12',
          frameRadius: 18,
          assets: [],
          pages: [
            {
              id: 'page-legacy-cover',
              template: 'cover',
              theme: 'warm-beige',
              kicker: 'Legacy',
              title: 'Compatibility bridge',
              deck: 'Read-only until duplicated',
              body: '',
              caption: '',
              slots: {
                hero: null,
              },
              crops: {
                hero: { x: 50, y: 50, scale: 1, fit: 'cover' },
              },
            },
          ],
        },
      });

      const publicReadResponse = await fetch(`${baseUrl}/api/projects/${legacyRecord.id}`);
      assert.equal(publicReadResponse.status, 200);
      const publicReadPayload = await publicReadResponse.json();
      assert.equal(publicReadPayload.id, legacyRecord.id);

      const unauthorizedDuplicate = await fetch(`${baseUrl}/api/projects/${legacyRecord.id}/duplicate`, {
        method: 'POST',
      });
      assert.equal(unauthorizedDuplicate.status, 401);

      const forbiddenUpdate = await fetch(`${baseUrl}/api/projects/${legacyRecord.id}`, {
        method: 'PUT',
        headers: {
          cookie: memberCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          project: {
            ...legacyRecord.project,
            title: 'Should not save',
          },
        }),
      });
      assert.equal(forbiddenUpdate.status, 403);

      const forbiddenShare = await fetch(`${baseUrl}/api/projects/${legacyRecord.id}/share`, {
        method: 'POST',
        headers: {
          cookie: memberCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      assert.equal(forbiddenShare.status, 403);

      const duplicateResponse = await fetch(`${baseUrl}/api/projects/${legacyRecord.id}/duplicate`, {
        method: 'POST',
        headers: {
          cookie: memberCookie,
        },
      });
      assert.equal(duplicateResponse.status, 201);
      const duplicatePayload = await duplicateResponse.json();
      assert.equal(duplicatePayload.ownerUserId, member.id);
      assert.notEqual(duplicatePayload.id, legacyRecord.id);

      const adminShareResponse = await fetch(`${baseUrl}/api/projects/${legacyRecord.id}/share`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      assert.equal(adminShareResponse.status, 200);
    } finally {
      await new Promise((resolve, reject) => {
        apiServer.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
      await fs.rm(legacyTempDir, { recursive: true, force: true });
    }
  });

  await runCheck('uploads answer immediately and mirror to object storage in the background', async () => {
    const uploadTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-upload-boundary-validate-'));
    const apiApp = createApp({
      dataRoot: uploadTempDir,
      distDir: path.join(rootDir, 'dist'),
      port: 0,
    });
    const apiServer = await apiApp.start();

    try {
      const address = apiServer.address();
      assert.ok(address && typeof address === 'object' && typeof address.port === 'number');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const user = await apiApp.authStore.createUser(
        {
          email: 'upload-boundary@example.com',
          password: 'Password123!',
        },
        {
          acceptCurrentTerms: true,
          termsAcceptedLanguage: 'en',
        },
      );
      const verificationToken = await apiApp.authStore.issueVerificationToken(user.id);
      await apiApp.authStore.verifyUserWithToken(verificationToken.id);
      const session = await apiApp.authStore.createSession(user.id);
      const cookie = `finalfolio_session=${session.id}`;

      const uploadFixture = await fs.readFile(path.join(rootDir, 'public', 'icon-192.png'));
      const pendingSync = {};
      pendingSync.promise = new Promise((resolve) => {
        pendingSync.resolve = resolve;
      });
      let syncStarted = false;

      apiApp.objectStorageStore.readConfig = async () => ({
        enabled: true,
      });
      apiApp.objectStorageStore.syncLocalUpload = async () => {
        syncStarted = true;
        await pendingSync.promise;
        return { status: 'remote' };
      };

      const formData = new FormData();
      formData.append('files', new Blob([uploadFixture], { type: 'image/png' }), 'boundary-proof.png');
      formData.append('assetMeta', JSON.stringify([{ width: 192, height: 192 }]));

      // The response must not wait for the remote mirror.
      const uploadResponse = await fetch(`${baseUrl}/api/uploads`, {
        method: 'POST',
        headers: {
          cookie,
        },
        body: formData,
      });
      assert.equal(uploadResponse.status, 201);
      const uploadPayload = await uploadResponse.json();
      assert.equal(uploadPayload.assets.length, 1);

      for (let attempt = 0; attempt < 40 && !syncStarted; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(syncStarted, true);
      pendingSync.resolve();
      await new Promise((resolve) => setTimeout(resolve, 60));

      const uploadsAfterSuccess = (await fs.readdir(apiApp.store.uploadsDir)).sort();

      // A failed mirror no longer rolls the upload back: the local asset stays,
      // and the gallery offers a retry.
      apiApp.objectStorageStore.syncLocalUpload = async () => {
        throw new Error('Mirror unavailable.');
      };

      const failedFormData = new FormData();
      failedFormData.append('files', new Blob([uploadFixture], { type: 'image/png' }), 'boundary-fail.png');
      failedFormData.append('assetMeta', JSON.stringify([{ width: 192, height: 192 }]));
      const failedUploadResponse = await fetch(`${baseUrl}/api/uploads`, {
        method: 'POST',
        headers: {
          cookie,
        },
        body: failedFormData,
      });
      assert.equal(failedUploadResponse.status, 201);
      await new Promise((resolve) => setTimeout(resolve, 60));
      // The local asset is kept even though the background mirror failed.
      assert.equal(
        (await fs.readdir(apiApp.store.uploadsDir)).filter((name) => name.endsWith('.png')).length,
        uploadsAfterSuccess.filter((name) => name.endsWith('.png')).length + 1,
      );
    } finally {
      await new Promise((resolve, reject) => {
        apiServer.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
      await fs.rm(uploadTempDir, { recursive: true, force: true });
    }
  });

  await runCheck('mirrored uploads carry a ThumbHash preview for blurred placeholders', async () => {
    const thumbhashRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-thumbhash-validate-'));
    const objectStorageStore = createObjectStorageStore({ dataRoot: thumbhashRoot });

    const entry = {
      status: 'remote',
      provider: 'Bitiful S3',
      endpoint: 's3.bitiful.net',
      region: 'cn-east-1',
      bucket: 'gallery',
      publicBaseUrl: 'https://gallery.s3.bitiful.net/finalfolio',
      queuedAt: '2026-12-01T00:00:00.000Z',
      lastAttemptAt: '2026-12-01T00:00:00.000Z',
      syncedAt: '2026-12-01T00:00:00.000Z',
      attemptCount: 1,
      lastError: null,
      thumbhash: 'IRkWLYZ4doh+d4d/h4iIhYmAiAen',
      original: { key: 'finalfolio/uploads/a.jpg', publicUrl: 'https://cdn.test/a.jpg' },
      preview: { key: 'finalfolio/uploads/a/preview.webp', publicUrl: 'https://cdn.test/a/preview.webp' },
      thumb: { key: 'finalfolio/uploads/a/thumb.webp', publicUrl: 'https://cdn.test/a/thumb.webp' },
    };

    await fs.mkdir(path.join(thumbhashRoot, 'site'), { recursive: true });
    await fs.writeFile(
      path.join(thumbhashRoot, 'site', 'object-storage-sync.json'),
      JSON.stringify({ version: 2, uploads: { 'a.jpg': entry } }),
      'utf8',
    );

    const localResources = {
      original: { src: '/uploads/a.jpg', bytes: 1200 },
      preview: { src: '/uploads/variants/a.jpg/preview.webp' },
      thumb: { src: '/uploads/variants/a.jpg/thumb.webp' },
    };
    const remote = objectStorageStore.buildRemoteResources(entry, localResources);
    assert.equal(remote.placeholder, entry.thumbhash);
    assert.equal(remote.thumb.src, 'https://cdn.test/a/thumb.webp');
    assert.equal(objectStorageStore.buildRemoteResources({ ...entry, thumbhash: null }, localResources).placeholder, undefined);

    // Decoded in the browser, so the hash itself must round-trip through disk.
    const sanitizedEntry = await objectStorageStore.readSyncEntry('a.jpg');
    assert.equal(sanitizedEntry?.thumbhash, entry.thumbhash);

    // A missing hash asks Bitiful once and stores what it gets back.
    const originalFetch = globalThis.fetch;
    const requested = [];
    globalThis.fetch = async (url) => {
      requested.push(String(url));
      return new Response('DggCDoAIYlyPh3eEiHiImHeFeHBslvc=', { status: 200 });
    };
    try {
      const stored = await objectStorageStore.refreshThumbhash('a.jpg');
      assert.equal(stored, 'DggCDoAIYlyPh3eEiHiImHeFeHBslvc=');
      assert.match(requested[0], /^https:\/\/cdn\.test\/a\/thumb\.webp\?fmt=thumbhash$/);
      assert.equal((await objectStorageStore.readSyncEntry('a.jpg'))?.thumbhash, stored);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // The browser-side decoder turns the same string into a PNG data URL.
    const { thumbHashToDataURL } = await import('thumbhash');
    const dataUrl = thumbHashToDataURL(Buffer.from(entry.thumbhash, 'base64'));
    assert.match(dataUrl, /^data:image\/png;base64,/);

    await fs.rm(thumbhashRoot, { recursive: true, force: true });
  });

  await runCheck('email verification and password reset tokens gate sign-in correctly', async () => {
    const apiApp = createApp({
      dataRoot: tempDir,
      distDir: path.join(rootDir, 'dist'),
      port: 0,
    });

    const user = await apiApp.authStore.createUser({
      email: 'editor@example.com',
      password: 'Password123!',
    }, {
      acceptCurrentTerms: true,
      termsAcceptedLanguage: 'en',
    });

    await assert.rejects(
      apiApp.authStore.authenticateUser({
        email: user.email,
        password: 'Password123!',
      }),
      /Verify your email before signing in\./,
    );

    const verificationToken = await apiApp.authStore.issueVerificationToken(user.id);
    await apiApp.authStore.verifyUserWithToken(verificationToken.id);

    const resetIssue = await apiApp.authStore.issuePasswordResetToken(user.email);
    assert.ok(resetIssue?.token.id);
    await apiApp.authStore.resetPasswordWithToken(resetIssue.token.id, 'FreshPassword123!');

    await assert.rejects(
      apiApp.authStore.authenticateUser({
        email: user.email,
        password: 'Password123!',
      }),
      /incorrect/i,
    );

    const authenticatedUser = await apiApp.authStore.authenticateUser({
      email: user.email,
      password: 'FreshPassword123!',
    });
    assert.equal(authenticatedUser.id, user.id);

    const bootstrapTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-bootstrap-validate-'));
    const bootstrapApp = createApp({
      dataRoot: bootstrapTempDir,
      distDir: path.join(rootDir, 'dist'),
      port: 0,
    });
    const bootstrapServer = await bootstrapApp.start();
    try {
      const address = bootstrapServer.address();
      assert.ok(address && typeof address === 'object' && typeof address.port === 'number');
      const bootstrapResponse = await fetch(`http://127.0.0.1:${address.port}/api/auth/bootstrap-status`);
      assert.equal(bootstrapResponse.status, 200);
      const bootstrapPayload = await bootstrapResponse.json();
      assert.equal(bootstrapPayload.requiresBootstrap, true);
      assert.equal(bootstrapPayload.hasUsers, false);
    } finally {
      await new Promise((resolve, reject) => {
        bootstrapServer.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
      await fs.rm(bootstrapTempDir, { recursive: true, force: true });
    }
  });

  await runCheck('registration captcha and per-IP throttles protect auth mail entry points', async () => {
    const registrationTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-register-validate-'));
    const sentVerificationEmails = [];
    const sentPasswordResetEmails = [];
    const apiApp = createApp({
      dataRoot: registrationTempDir,
      distDir: path.join(rootDir, 'dist'),
      port: 0,
      mailServiceFactory: () => ({
        async sendVerificationEmail(payload) {
          sentVerificationEmails.push(payload);
        },
        async sendPasswordResetEmail(payload) {
          sentPasswordResetEmails.push(payload);
        },
      }),
    });
    const apiServer = await apiApp.start();

    try {
      const address = apiServer.address();
      assert.ok(address && typeof address === 'object' && typeof address.port === 'number');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const captchaResponse = await fetch(`${baseUrl}/api/auth/captcha?purpose=register`);
      assert.equal(captchaResponse.status, 200);
      assert.equal(captchaResponse.headers.get('cache-control'), 'no-store');
      const captchaPayload = await captchaResponse.json();
      assert.ok(typeof captchaPayload.id === 'string' && captchaPayload.id.startsWith('captcha-'));
      assert.match(captchaPayload.imageDataUrl, /^data:image\/svg\+xml/);

      const wrongCaptcha = await apiApp.securityStore.issueCaptcha({
        ip: '127.0.0.1',
        purpose: 'register',
      });
      const wrongCaptchaResponse = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: 'wrong-captcha@example.com',
          username: 'wrongcaptcha',
          password: 'Password123!',
          captchaId: wrongCaptcha.id,
          captchaAnswer: 'WRONG1',
          acceptTerms: true,
          termsLanguage: 'en',
        }),
      });
      assert.equal(wrongCaptchaResponse.status, 400);
      const wrongCaptchaPayload = await wrongCaptchaResponse.json();
      assert.match(wrongCaptchaPayload.error, /Captcha answer is incorrect\./);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const challenge = await apiApp.securityStore.issueCaptcha({
          ip: '127.0.0.1',
          purpose: 'register',
        });
        const registerResponse = await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: `reader${attempt}@example.com`,
            username: `reader${attempt}`,
            password: 'Password123!',
            captchaId: challenge.id,
            captchaAnswer: challenge.answer,
            acceptTerms: true,
            termsLanguage: 'en',
          }),
        });
        assert.equal(registerResponse.status, 201);
      }

      assert.equal(sentVerificationEmails.length, 3);

      const rateLimitedChallenge = await apiApp.securityStore.issueCaptcha({
        ip: '127.0.0.1',
        purpose: 'register',
      });
      const rateLimitedResponse = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: 'reader-rate-limit@example.com',
          username: 'readerratelimit',
          password: 'Password123!',
          captchaId: rateLimitedChallenge.id,
          captchaAnswer: rateLimitedChallenge.answer,
          acceptTerms: true,
          termsLanguage: 'en',
        }),
      });
      assert.equal(rateLimitedResponse.status, 429);
      assert.ok(rateLimitedResponse.headers.get('retry-after'));
      const rateLimitedPayload = await rateLimitedResponse.json();
      assert.match(rateLimitedPayload.error, /Too many registration attempts from this IP\./);

      const resendResponse = await fetch(`${baseUrl}/api/auth/verification/resend`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: 'reader0@example.com',
        }),
      });
      assert.equal(resendResponse.status, 204);
      assert.equal(sentVerificationEmails.length, 4);

      const passwordResetResponse = await fetch(`${baseUrl}/api/auth/password-reset/request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: 'reader1@example.com',
        }),
      });
      assert.equal(passwordResetResponse.status, 204);
      assert.equal(sentPasswordResetEmails.length, 1);
    } finally {
      await new Promise((resolve, reject) => {
        apiServer.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
      await fs.rm(registrationTempDir, { recursive: true, force: true });
    }
  });

  await runCheck('share routes rotate cleanly and export events stay observable', async () => {
    const shareTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-share-validate-'));
    const apiApp = createApp({
      dataRoot: shareTempDir,
      distDir: path.join(rootDir, 'dist'),
      port: 0,
    });
    const apiServer = await apiApp.start();

    try {
      const address = apiServer.address();
      assert.ok(address && typeof address === 'object' && typeof address.port === 'number');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const user = await apiApp.authStore.createUser(
        {
          email: 'share-owner@example.com',
          password: 'Password123!',
        },
        {
          acceptCurrentTerms: true,
          termsAcceptedLanguage: 'en',
        },
      );
      const verificationToken = await apiApp.authStore.issueVerificationToken(user.id);
      await apiApp.authStore.verifyUserWithToken(verificationToken.id);
      const session = await apiApp.authStore.createSession(user.id);
      const cookie = `finalfolio_session=${session.id}`;

      const projectRecord = await apiApp.store.createProjectRecord(
        {
          project: {
            title: 'Shared issue',
            subtitle: 'Public route validation',
            issue: 'Issue 11',
            frameRadius: 18,
            assets: [],
            pages: [
              {
                id: 'page-share-cover',
                template: 'cover',
                theme: 'warm-beige',
                kicker: 'Share',
                title: 'Shared issue',
                deck: 'Public link lifecycle',
                body: '',
                caption: '',
                slots: {
                  hero: null,
                },
                crops: {
                  hero: { x: 50, y: 50, scale: 1, fit: 'cover' },
                },
              },
            ],
          },
        },
        { ownerUserId: user.id },
      );

      const enableResponse = await fetch(`${baseUrl}/api/projects/${projectRecord.id}/share`, {
        method: 'POST',
        headers: {
          cookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      assert.equal(enableResponse.status, 200);
      const enabledPayload = await enableResponse.json();
      assert.equal(enabledPayload.share.enabled, true);
      assert.ok(typeof enabledPayload.share.id === 'string' && enabledPayload.share.id.length > 0);
      const firstShareId = enabledPayload.share.id;

      const firstPublicResponse = await fetch(`${baseUrl}/api/issues/${firstShareId}`);
      assert.equal(firstPublicResponse.status, 200);
      const publicPayload = await firstPublicResponse.json();
      assert.equal(publicPayload.projectId, projectRecord.id);
      assert.equal(publicPayload.title, 'Shared issue');
      assert.equal(publicPayload.pages.length, 1);
      assert.equal('ownerUserId' in publicPayload, false);

      const rotateResponse = await fetch(`${baseUrl}/api/projects/${projectRecord.id}/share`, {
        method: 'POST',
        headers: {
          cookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ rotate: true }),
      });
      assert.equal(rotateResponse.status, 200);
      const rotatedPayload = await rotateResponse.json();
      assert.ok(rotatedPayload.share.id);
      assert.notEqual(rotatedPayload.share.id, firstShareId);
      const rotatedShareId = rotatedPayload.share.id;

      const oldShareResponse = await fetch(`${baseUrl}/api/issues/${firstShareId}`);
      assert.equal(oldShareResponse.status, 404);
      const rotatedPublicResponse = await fetch(`${baseUrl}/api/issues/${rotatedShareId}`);
      assert.equal(rotatedPublicResponse.status, 200);

      const exportResponse = await fetch(`${baseUrl}/api/exports`, {
        method: 'POST',
        headers: {
          cookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          projectId: projectRecord.id,
          status: 'requested',
          format: 'pdf',
          pageSize: 'a4',
          quality: 'standard',
        }),
      });
      assert.equal(exportResponse.status, 201);

      const activityResponse = await fetch(`${baseUrl}/api/account/activity`, {
        headers: {
          cookie,
        },
      });
      assert.equal(activityResponse.status, 200);
      const activityPayload = await activityResponse.json();
      assert.ok(
        activityPayload.activity.some(
          (item) => item.type === 'export' && item.status === 'requested' && item.label === 'Requested PDF export',
        ),
      );

      const disableResponse = await fetch(`${baseUrl}/api/projects/${projectRecord.id}/share`, {
        method: 'DELETE',
        headers: {
          cookie,
        },
      });
      assert.equal(disableResponse.status, 200);
      const disabledShareResponse = await fetch(`${baseUrl}/api/issues/${rotatedShareId}`);
      assert.equal(disabledShareResponse.status, 404);

      const events = await apiApp.opsStore.listEvents();
      assert.ok(events.some((event) => event.type === 'share' && event.projectId === projectRecord.id && event.detail?.action === 'enable'));
      assert.ok(events.some((event) => event.type === 'share' && event.projectId === projectRecord.id && event.detail?.action === 'regenerate'));
      assert.ok(events.some((event) => event.type === 'share' && event.projectId === projectRecord.id && event.detail?.action === 'disable'));
      assert.ok(
        events.some(
          (event) =>
            event.type === 'export' &&
            event.projectId === projectRecord.id &&
            event.status === 'requested' &&
            event.detail?.format === 'pdf',
        ),
      );
    } finally {
      await new Promise((resolve, reject) => {
        apiServer.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
      await fs.rm(shareTempDir, { recursive: true, force: true });
    }
  });

  await runCheck('login, logout, and password reset HTTP flows issue and clear sessions', async () => {
    const authTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-auth-http-validate-'));
    const apiApp = createApp({
      dataRoot: authTempDir,
      distDir: path.join(rootDir, 'dist'),
      port: 0,
    });
    const apiServer = await apiApp.start();

    try {
      const address = apiServer.address();
      assert.ok(address && typeof address === 'object' && typeof address.port === 'number');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const user = await apiApp.authStore.createUser(
        {
          email: 'http-auth@example.com',
          password: 'Password123!',
        },
        {
          acceptCurrentTerms: true,
          termsAcceptedLanguage: 'en',
        },
      );
      const verificationToken = await apiApp.authStore.issueVerificationToken(user.id);
      await apiApp.authStore.verifyUserWithToken(verificationToken.id);

      const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identifier: user.email,
          password: 'Password123!',
        }),
      });
      assert.equal(loginResponse.status, 200);
      const loginCookie = loginResponse.headers.get('set-cookie');
      assert.ok(loginCookie?.includes('finalfolio_session='));
      const sessionCookie = loginCookie.split(';', 1)[0];

      const sessionResponse = await fetch(`${baseUrl}/api/auth/session`, {
        headers: {
          cookie: sessionCookie,
        },
      });
      assert.equal(sessionResponse.status, 200);
      const sessionPayload = await sessionResponse.json();
      assert.equal(sessionPayload.user.id, user.id);

      const resetIssue = await apiApp.authStore.issuePasswordResetToken(user.email);
      assert.ok(resetIssue?.token.id);
      const resetResponse = await fetch(`${baseUrl}/api/auth/password-reset/confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          token: resetIssue.token.id,
          password: 'FreshPassword123!',
        }),
      });
      assert.equal(resetResponse.status, 200);

      const oldPasswordLoginResponse = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identifier: user.email,
          password: 'Password123!',
        }),
      });
      assert.equal(oldPasswordLoginResponse.status, 401);

      const freshLoginResponse = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identifier: user.email,
          password: 'FreshPassword123!',
        }),
      });
      assert.equal(freshLoginResponse.status, 200);
      const freshLoginCookie = freshLoginResponse.headers.get('set-cookie');
      assert.ok(freshLoginCookie?.includes('finalfolio_session='));
      const freshSessionCookie = freshLoginCookie.split(';', 1)[0];

      const logoutResponse = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          cookie: freshSessionCookie,
        },
      });
      assert.equal(logoutResponse.status, 204);

      const loggedOutSessionResponse = await fetch(`${baseUrl}/api/auth/session`, {
        headers: {
          cookie: freshSessionCookie,
        },
      });
      assert.equal(loggedOutSessionResponse.status, 200);
      const loggedOutSessionPayload = await loggedOutSessionResponse.json();
      assert.equal(loggedOutSessionPayload.user, null);
    } finally {
      await new Promise((resolve, reject) => {
        apiServer.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
      await fs.rm(authTempDir, { recursive: true, force: true });
    }
  });

  await runCheck('print, template workflow, and admin cleanup hooks remain in source', async () => {
    const styles = await fs.readFile(path.join(rootDir, 'src/styles.css'), 'utf8');
    const appRoutes = await fs.readFile(path.join(rootDir, 'src/App.tsx'), 'utf8');
    const authPage = await fs.readFile(path.join(rootDir, 'src/routes/AuthPage.tsx'), 'utf8');
    const accountPage = await fs.readFile(path.join(rootDir, 'src/routes/AccountPage.tsx'), 'utf8');
    const adminPage = await fs.readFile(path.join(rootDir, 'src/routes/AdminPage.tsx'), 'utf8');
    const issueViewPage = await fs.readFile(path.join(rootDir, 'src/routes/IssueViewPage.tsx'), 'utf8');
    const issueViewPageTurnJs = await fs.readFile(path.join(rootDir, 'src/routes/IssueViewPageTurnJs.tsx'), 'utf8');
    const issueTurnJsBook = await fs.readFile(path.join(rootDir, 'src/routes/IssueTurnJsBook.tsx'), 'utf8');
    const useIssueTurnJsRuntime = await fs.readFile(path.join(rootDir, 'src/routes/useIssueTurnJsRuntime.ts'), 'utf8');
    const issueViewReaderState = await fs.readFile(path.join(rootDir, 'src/routes/issueViewReaderState.ts'), 'utf8');
    const useIssueViewLayout = await fs.readFile(path.join(rootDir, 'src/routes/useIssueViewLayout.ts'), 'utf8');
    const useIssueViewNavigation = await fs.readFile(path.join(rootDir, 'src/routes/useIssueViewNavigation.ts'), 'utf8');
    const useIssueViewShareState = await fs.readFile(path.join(rootDir, 'src/routes/useIssueViewShareState.ts'), 'utf8');
    const useIssueViewChromeState = await fs.readFile(path.join(rootDir, 'src/routes/useIssueViewChromeState.ts'), 'utf8');
    const issueViewChrome = await fs.readFile(path.join(rootDir, 'src/routes/IssueViewChrome.tsx'), 'utf8');
    const issueViewShellStates = await fs.readFile(path.join(rootDir, 'src/routes/IssueViewShellStates.tsx'), 'utf8');
    const issueViewTurnJsMarkup = await fs.readFile(path.join(rootDir, 'src/routes/issueViewTurnJsMarkup.tsx'), 'utf8');
    const editorPage = await fs.readFile(path.join(rootDir, 'src/routes/EditorPage.tsx'), 'utf8');
    const layoutEditorDialog = await fs.readFile(path.join(rootDir, 'src/routes/editor/LayoutEditorDialog.tsx'), 'utf8');
    const aiArrangeDialog = await fs.readFile(path.join(rootDir, 'src/routes/editor/AiArrangeDialog.tsx'), 'utf8');
    const aiPlans = await fs.readFile(path.join(rootDir, 'src/editor/aiPlans.ts'), 'utf8');
    const aiCache = await fs.readFile(path.join(rootDir, 'src/editor/aiCache.ts'), 'utf8');
    const adminAiPanel = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminAiPanel.tsx'), 'utf8');
    const serverAi = await fs.readFile(path.join(rootDir, 'server/ai.js'), 'utf8');
    const preview = await fs.readFile(path.join(rootDir, 'src/components/MagazinePreview.tsx'), 'utf8');
    const defaults = await fs.readFile(path.join(rootDir, 'src/editor/demoData.ts'), 'utf8');
    const geometry = await fs.readFile(path.join(rootDir, 'src/editor/imageGeometry.ts'), 'utf8');
    const api = await fs.readFile(path.join(rootDir, 'src/editor/api.ts'), 'utf8');
    const imageOptimization = await fs.readFile(path.join(rootDir, 'src/editor/imageOptimization.ts'), 'utf8');
    const serverApp = await fs.readFile(path.join(rootDir, 'server/app.js'), 'utf8');
    const security = await fs.readFile(path.join(rootDir, 'server/security.js'), 'utf8');
    const readme = await fs.readFile(path.join(rootDir, 'README.md'), 'utf8');
    const viteConfig = await fs.readFile(path.join(rootDir, 'vite.config.ts'), 'utf8');
    const packageManifest = await fs.readFile(path.join(rootDir, 'package.json'), 'utf8');
    const packageLock = await fs.readFile(path.join(rootDir, 'package-lock.json'), 'utf8');
    const manageUploads = await fs.readFile(path.join(rootDir, 'scripts/manage-uploads.mjs'), 'utf8');
    const distIndex = await fs.readFile(path.join(rootDir, 'dist/index.html'), 'utf8');
    const editorProjectLifecycle = await fs.readFile(path.join(rootDir, 'src/routes/editor/projectLifecycle.ts'), 'utf8');
    const editorProjectPersistence = await fs.readFile(path.join(rootDir, 'src/routes/editor/projectPersistence.ts'), 'utf8');
    const editorAssetOperations = await fs.readFile(path.join(rootDir, 'src/routes/editor/assetOperations.ts'), 'utf8');
    const editorAssetActions = await fs.readFile(path.join(rootDir, 'src/routes/editor/assetActions.ts'), 'utf8');
    const editorUploadOperations = await fs.readFile(path.join(rootDir, 'src/routes/editor/uploadOperations.ts'), 'utf8');
    const editorTemplateOperations = await fs.readFile(path.join(rootDir, 'src/routes/editor/templateOperations.ts'), 'utf8');
    const editorExportFlow = await fs.readFile(path.join(rootDir, 'src/routes/editor/exportFlow.ts'), 'utf8');
    const editorProjectActions = await fs.readFile(path.join(rootDir, 'src/routes/editor/projectActions.ts'), 'utf8');
    const editorPageOperations = await fs.readFile(path.join(rootDir, 'src/routes/editor/pageOperations.ts'), 'utf8');
    const editorPageActions = await fs.readFile(path.join(rootDir, 'src/routes/editor/pageActions.ts'), 'utf8');
    const editorDesignActions = await fs.readFile(path.join(rootDir, 'src/routes/editor/designActions.ts'), 'utf8');
    const editorUseEditorExportState = await fs.readFile(path.join(rootDir, 'src/routes/editor/useEditorExportState.ts'), 'utf8');
    const editorUseEditorProjectLifecycle = await fs.readFile(path.join(rootDir, 'src/routes/editor/useEditorProjectLifecycle.ts'), 'utf8');
    const editorUseEditorProjectState = await fs.readFile(path.join(rootDir, 'src/routes/editor/useEditorProjectState.ts'), 'utf8');
    const editorUseEditorTemplateState = await fs.readFile(path.join(rootDir, 'src/routes/editor/useEditorTemplateState.ts'), 'utf8');
    const editorUseEditorAssetLifecycle = await fs.readFile(path.join(rootDir, 'src/routes/editor/useEditorAssetLifecycle.ts'), 'utf8');
    const editorUseEditorPreviewScale = await fs.readFile(path.join(rootDir, 'src/routes/editor/useEditorPreviewScale.ts'), 'utf8');
    const editorUseEditorUiState = await fs.readFile(path.join(rootDir, 'src/routes/editor/useEditorUiState.ts'), 'utf8');
    const editorContentSidebar = await fs.readFile(path.join(rootDir, 'src/routes/editor/EditorContentSidebar.tsx'), 'utf8');
    const editorOperationsSidebar = await fs.readFile(path.join(rootDir, 'src/routes/editor/EditorOperationsSidebar.tsx'), 'utf8');
    const projectPrimaryPanel = await fs.readFile(path.join(rootDir, 'src/routes/editor/EditorProjectPrimaryPanel.tsx'), 'utf8');
    const editorWorksChooser = await fs.readFile(path.join(rootDir, 'src/routes/editor/EditorWorksChooser.tsx'), 'utf8');
    const menuButton = await fs.readFile(path.join(rootDir, 'src/ui/MenuButton.tsx'), 'utf8');
    const editorExportCenter = await fs.readFile(path.join(rootDir, 'src/routes/editor/EditorExportCenter.tsx'), 'utf8');
    const editorShellStates = await fs.readFile(path.join(rootDir, 'src/routes/editor/EditorShellStates.tsx'), 'utf8');
    const accountConsoleHeader = await fs.readFile(path.join(rootDir, 'src/routes/account/AccountConsoleHeader.tsx'), 'utf8');
    const accountOverviewPanel = await fs.readFile(path.join(rootDir, 'src/routes/account/AccountOverviewPanel.tsx'), 'utf8');
    const accountProjectsPanel = await fs.readFile(path.join(rootDir, 'src/routes/account/AccountProjectsPanel.tsx'), 'utf8');
    const accountUploadsPanel = await fs.readFile(path.join(rootDir, 'src/routes/account/AccountUploadsPanel.tsx'), 'utf8');
    const accountSettingsPanel = await fs.readFile(path.join(rootDir, 'src/routes/account/AccountSettingsPanel.tsx'), 'utf8');
    const accountTemplatesPanel = await fs.readFile(path.join(rootDir, 'src/routes/account/AccountTemplatesPanel.tsx'), 'utf8');
    const accountPreferencesPanel = await fs.readFile(path.join(rootDir, 'src/routes/account/AccountPreferencesPanel.tsx'), 'utf8');
    const accountFormFields = await fs.readFile(path.join(rootDir, 'src/routes/account/AccountFormFields.tsx'), 'utf8');
    const accountFormatting = await fs.readFile(path.join(rootDir, 'src/routes/account/accountFormatting.ts'), 'utf8');
    const accountSections = await fs.readFile(path.join(rootDir, 'src/routes/account/accountSections.ts'), 'utf8');
    const accountUseAccountWorkspace = await fs.readFile(path.join(rootDir, 'src/routes/account/useAccountWorkspace.ts'), 'utf8');
    const adminUseAdminWorkspace = await fs.readFile(path.join(rootDir, 'src/routes/admin/useAdminWorkspace.ts'), 'utf8');
    const adminUseAdminConfigState = await fs.readFile(path.join(rootDir, 'src/routes/admin/useAdminConfigState.ts'), 'utf8');
    const adminUseAdminUserManagement = await fs.readFile(path.join(rootDir, 'src/routes/admin/useAdminUserManagement.ts'), 'utf8');
    const adminUseAdminAssetGovernanceActions = await fs.readFile(path.join(rootDir, 'src/routes/admin/useAdminAssetGovernanceActions.ts'), 'utf8');
    const adminUseAdminShellState = await fs.readFile(path.join(rootDir, 'src/routes/admin/useAdminShellState.ts'), 'utf8');
    const adminConsoleHeader = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminConsoleHeader.tsx'), 'utf8');
    const adminFormFields = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminFormFields.tsx'), 'utf8');
    const adminGovernancePanel = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminGovernancePanel.tsx'), 'utf8');
    const adminOverviewPanel = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminOverviewPanel.tsx'), 'utf8');
    const adminProjectsPanel = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminProjectsPanel.tsx'), 'utf8');
    const adminUploadsPanel = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminUploadsPanel.tsx'), 'utf8');
    const adminEventsPanel = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminEventsPanel.tsx'), 'utf8');
    const adminUsersPanel = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminUsersPanel.tsx'), 'utf8');
    const adminStoragePanel = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminStoragePanel.tsx'), 'utf8');
    const adminShellStates = await fs.readFile(path.join(rootDir, 'src/routes/admin/AdminShellStates.tsx'), 'utf8');
    const editorExportRuntime = await fs.readFile(path.join(rootDir, 'src/routes/editor/exportRuntime.ts'), 'utf8');
    const editorUploadState = await fs.readFile(path.join(rootDir, 'src/routes/editor/uploadState.ts'), 'utf8');

    assert.match(styles, /@media print/);
    assert.match(styles, /\.magazine-sheet--editor/);
    assert.match(styles, /\.magazine-sheet--print/);
    assert.match(styles, /\.magazine-page--theme-pale-blue/);
    assert.match(styles, /\.magazine-page--theme-butter-cream/);
    assert.match(styles, /\.magazine-page--theme-sea-glass/);
    assert.match(styles, /\.magazine-page--theme-sage-mist/);
    assert.match(styles, /\.magazine-page--theme-dusty-rose/);
    assert.match(styles, /\.magazine-page--theme-pearl-blush/);
    assert.match(styles, /\.theme-card__swatch--light-gray/);
    assert.match(styles, /\.theme-card__swatch--sandstone/);
    assert.match(styles, /\.theme-card__swatch--sage-mist/);
    assert.match(styles, /\.theme-apply-actions/);
    assert.match(styles, /\.theme-card__meta/);
    assert.match(styles, /\.asset-frame__media/);
    assert.match(styles, /\.asset-frame\.is-draggable/);
    assert.match(styles, /\.placement-chip/);
    assert.match(styles, /\.segmented-control/);
    assert.match(styles, /\.segmented-control--three/);
    assert.match(styles, /\.editor-crop-workbench/);
    assert.match(styles, /\.editor-crop-tool/);
    assert.match(styles, /\.editor-crop-actions/);
    assert.match(styles, /\.editor-zoom-input/);
    assert.match(styles, /\.editor-sidebar--navigation \.page-strip/);
    assert.match(styles, /\.upload-progress/);
    assert.match(styles, /\.page-chip__actions/);
    assert.match(styles, /\.page-chip--theme-warm-beige/);
    assert.match(styles, /\.page-chip--theme-butter-cream/);
    assert.match(styles, /\.editor-collapsible-meta/);
    assert.match(styles, /\.editor-panel--project-actions/);
    assert.doesNotMatch(styles, /\.editor-project-bar/);
    // One control scale: xs 24 / sm 36 / default 40, and one field outline.
    assert.match(styles, /--control-height-xs: 24px;/);
    assert.match(styles, /--field-border: 1px solid var\(--field-border-color\);/);
    assert.doesNotMatch(styles, /[\n;{]border(-color)?:[^;]*rgba\(17, 17, 17, 0\.16\)/);
    assert.match(styles, /\.editor-button-grid/);
    assert.match(styles, /\.page-chip__action span/);
    assert.match(styles, /\.editor-panel__section/);
    assert.match(styles, /\.field-note/);
    assert.match(styles, /\.auth-captcha/);
    assert.match(styles, /\.admin-dashboard/);
    assert.match(styles, /\.editor-panel__heading--compact/);
    assert.match(styles, /\.template-pack-card__actions/);
    assert.match(styles, /\.asset-rail--gallery/);
    assert.match(styles, /--page-heading-gap:/);
    assert.match(styles, /white-space: pre-line;/);
    assert.match(styles, /\.magazine-mosaic__footer/);
    assert.match(styles, /\.magazine-triptych__footer--compact/);
    assert.match(styles, /\.magazine-triptych__aside/);
    assert.match(styles, /\.custom-layout-map/);
    assert.match(styles, /\.custom-layout-details/);
    assert.match(styles, /\.magazine-grid__copy,\s*\.magazine-triptych__copy \{\s+width: 100%;\s+max-width: none;/);
    assert.match(styles, /\.magazine-triptych__aside \{\s+width: 100%;\s+max-width: none;/);
    assert.match(styles, /height: calc\(100vh - 16px\)/);
    assert.match(styles, /isolation: isolate;/);
    assert.match(styles, /\.editor-sidebar \{[\s\S]*z-index: 2;/);
    assert.match(styles, /\.editor-stage \{[\s\S]*z-index: 1;/);
    assert.match(styles, /min-height: auto !important;/);
    assert.match(styles, /margin: 0 !important;/);
    assert.match(styles, /\.editor-print-stack \{\s+position: absolute;/);
    assert.match(styles, /\.editor-print-stack \{[\s\S]*height: 0;/);
    assert.match(styles, /\.editor-print-page \{\s+display: block;/);
    assert.match(viteConfig, /manualChunks/);
    assert.match(viteConfig, /src\/session\.tsx/);
    assert.doesNotMatch(packageManifest, /react-pageflip/);
    assert.doesNotMatch(packageManifest, /page-flip/);
    assert.doesNotMatch(packageLock, /node_modules\/react-pageflip/);
    assert.doesNotMatch(packageLock, /node_modules\/page-flip/);
    assert.match(appRoutes, /const HomePage = lazy\(\(\) => import\('\.\/routes\/HomePage'\)/);
    assert.match(appRoutes, /const IssueViewPage = lazy\(\(\) => import\('\.\/routes\/IssueViewPage'\)/);
    assert.match(appRoutes, /const AccountPage = lazy\(\(\) => import\('\.\/routes\/AccountPage'\)/);
    assert.match(appRoutes, /const EditorPage = lazy\(\(\) => import\('\.\/routes\/EditorPage'\)/);
    assert.match(appRoutes, /useDeferredValue/);
    assert.match(appRoutes, /<Suspense fallback=\{<RouteFallback \/>\}>/);
    assert.match(appRoutes, /<AppErrorBoundary>/);
    assert.match(appRoutes, /path="\*" element=\{<NotFoundPage \/>\}/);
    assert.match(appRoutes, /<Routes location=\{deferredLocation\}>/);
    assert.doesNotMatch(appRoutes, /import \{ HomePage \} from '\.\/routes\/HomePage'/);
    assert.match(appRoutes, /path="\/auth"/);
    assert.match(appRoutes, /path="\/terms"/);
    assert.match(appRoutes, /path="\/admin"/);
    assert.match(authPage, /Sign in to FinalFolio/);
    assert.match(authPage, /Register/);
    assert.match(authPage, /Human check/);
    assert.match(authPage, /getTermsDocument/);
    assert.match(authPage, /termsDocument\.agreementLabel/);
    assert.match(authPage, /Terms of Service/);
    assert.match(authPage, /Privacy Policy/);
    assert.match(authPage, /Registration sends email and is rate-limited per IP/);
    assert.match(authPage, /Create the first admin account/);
    assert.match(accountPage, /from '\.\/account\/AccountConsoleHeader'/);
    assert.match(accountPage, /from '\.\/account\/AccountOverviewPanel'/);
    assert.match(accountPage, /from '\.\/account\/AccountProjectsPanel'/);
    assert.match(accountPage, /from '\.\/account\/AccountUploadsPanel'/);
    assert.match(accountPage, /from '\.\/account\/AccountSettingsPanel'/);
    assert.match(accountPage, /from '\.\/account\/AccountTemplatesPanel'/);
    assert.match(accountPage, /from '\.\/account\/AccountPreferencesPanel'/);
    assert.match(accountPage, /from '\.\/account\/accountFormatting'/);
    assert.match(accountPage, /from '\.\/account\/accountSections'/);
    assert.match(accountPage, /from '\.\/account\/useAccountWorkspace'/);
    assert.match(accountPage, /useAccountWorkspace\(/);
    assert.match(accountPage, /await refreshAll\(\);/);
    assert.match(accountPage, /<AccountConsoleHeader/);
    assert.match(accountPage, /<AccountOverviewPanel/);
    assert.match(accountPage, /<AccountProjectsPanel/);
    assert.match(accountPage, /<AccountUploadsPanel/);
    assert.match(accountPage, /<AccountSettingsPanel/);
    assert.match(accountPage, /<AccountTemplatesPanel/);
    assert.match(accountPage, /<AccountPreferencesPanel/);
    assert.doesNotMatch(accountPage, /async function loadWorkspace/);
    assert.doesNotMatch(accountPage, /const filteredProjects = useMemo/);
    assert.doesNotMatch(accountPage, /function replaceTemplateRecord/);
    assert.doesNotMatch(accountPage, /function formatTimestamp/);
    assert.doesNotMatch(accountPage, /function formatBytes/);
    assert.doesNotMatch(accountPage, /function formatDimensions/);
    assert.doesNotMatch(accountPage, /function buildAbsoluteUrl/);
    assert.doesNotMatch(accountPage, /function AccountInlineField/);
    assert.doesNotMatch(accountPage, /const ACCOUNT_SECTIONS/);
    assert.doesNotMatch(accountPage, /function normalizeAccountSection/);
    assert.doesNotMatch(accountPage, /Your projects, photos and account\./);
    assert.doesNotMatch(accountPage, /Search projects/);
    assert.doesNotMatch(accountPage, /Search uploads/);
    assert.doesNotMatch(accountPage, /My templates/);
    assert.doesNotMatch(accountPage, /Identity settings/);
    assert.doesNotMatch(accountPage, /Editor defaults/);
    assert.doesNotMatch(accountPage, /MagazinePreview/);
    assert.doesNotMatch(accountPage, /TemplateIssuePreview/);
    assert.doesNotMatch(accountPage, /getAssetDeliveryLabel/);
    assert.doesNotMatch(accountPage, /getUserPrimaryIdentity/);
    assert.doesNotMatch(accountPage, /fetchAccountSummary/);
    assert.match(adminPage, /from '\.\/admin\/useAdminWorkspace'/);
    assert.match(adminPage, /from '\.\/admin\/useAdminConfigState'/);
    assert.match(adminPage, /from '\.\/admin\/useAdminUserManagement'/);
    assert.match(adminPage, /from '\.\/admin\/useAdminAssetGovernanceActions'/);
    assert.match(adminPage, /from '\.\/admin\/useAdminShellState'/);
    assert.match(adminPage, /from '\.\/admin\/AdminOverviewPanel'/);
    assert.match(adminPage, /from '\.\/admin\/AdminConsoleHeader'/);
    assert.match(adminPage, /from '\.\/admin\/AdminEventsPanel'/);
    assert.match(adminPage, /from '\.\/admin\/AdminGovernancePanel'/);
    assert.match(adminPage, /from '\.\/admin\/AdminProjectsPanel'/);
    assert.match(adminPage, /from '\.\/admin\/AdminUploadsPanel'/);
    assert.match(adminPage, /from '\.\/admin\/AdminUsersPanel'/);
    assert.match(adminPage, /from '\.\/admin\/AdminStoragePanel'/);
    assert.match(adminPage, /from '\.\/admin\/AdminShellStates'/);
    assert.doesNotMatch(adminPage, /from '\.\/admin\/adminFormatting'/);
    assert.match(adminPage, /useAdminWorkspace\(/);
    assert.match(adminPage, /useAdminConfigState\(/);
    assert.match(adminPage, /useAdminUserManagement\(/);
    assert.match(adminPage, /useAdminAssetGovernanceActions\(/);
    assert.match(adminPage, /useAdminShellState\(/);
    assert.match(adminPage, /<AdminConsoleHeader/);
    assert.match(adminPage, /<AdminOverviewPanel/);
    assert.match(adminPage, /<AdminEventsPanel/);
    assert.match(adminPage, /<AdminGovernancePanel/);
    assert.match(adminPage, /<AdminProjectsPanel/);
    assert.match(adminPage, /<AdminUploadsPanel/);
    assert.match(adminPage, /<AdminUsersPanel/);
    assert.match(adminPage, /<AdminStoragePanel/);
    assert.match(adminPage, /<AdminLoadingState/);
    assert.match(adminPage, /<AdminUnavailableState/);
    assert.doesNotMatch(adminPage, /Run the product\./);
    assert.doesNotMatch(adminPage, /async function loadAdminData/);
    assert.doesNotMatch(adminPage, /const filteredProjects = useMemo/);
    assert.doesNotMatch(adminPage, /fetchAdminSummary/);
    assert.doesNotMatch(adminPage, /async function handleSaveSiteContent/);
    assert.doesNotMatch(adminPage, /function updateSiteHero/);
    assert.doesNotMatch(adminPage, /function updateTemplateSetting/);
    assert.doesNotMatch(adminPage, /function updateObjectStorageDraftField/);
    assert.doesNotMatch(adminPage, /async function handleCreateUser/);
    assert.doesNotMatch(adminPage, /async function handleToggleUser/);
    assert.doesNotMatch(adminPage, /async function handleDeleteUser/);
    assert.doesNotMatch(adminPage, /const \[createUsername, setCreateUsername\] = useState/);
    assert.doesNotMatch(adminPage, /async function handleDeleteProject/);
    assert.doesNotMatch(adminPage, /async function handleDeleteUpload/);
    assert.doesNotMatch(adminPage, /async function handleRetryUpload/);
    assert.doesNotMatch(adminPage, /getConfirmationMessage/);
    assert.doesNotMatch(adminPage, /useNavigate/);
    assert.doesNotMatch(adminPage, /useSearchParams/);
    assert.doesNotMatch(adminPage, /useEffect\(/);
    assert.doesNotMatch(adminPage, /useDelayedVisibility/);
    assert.doesNotMatch(adminPage, /async function refreshAll/);
    assert.doesNotMatch(adminPage, /async function handleLogout/);
    assert.doesNotMatch(adminPage, /function selectSection/);
    assert.doesNotMatch(adminPage, /buildTermsPath/);
    assert.doesNotMatch(adminPage, /logoutUser/);
    assert.doesNotMatch(adminPage, /function normalizeAdminSection/);
    assert.doesNotMatch(adminPage, /LoadingStack/);
    assert.doesNotMatch(adminPage, /Operational snapshot/);
    assert.doesNotMatch(adminPage, /Featured folio on landing page/);
    assert.doesNotMatch(adminPage, /Recent activity/);
    assert.doesNotMatch(adminPage, /Activity by hour/);
    assert.doesNotMatch(adminPage, /Live counts, failures, and governance controls will load in place\./);
    assert.doesNotMatch(adminPage, /editor-empty-state/);
    assert.doesNotMatch(adminPage, /Recent errors and activity/);
    assert.doesNotMatch(adminPage, /function formatDetailSummary/);
    assert.doesNotMatch(adminPage, /function buildEventContext/);
    assert.doesNotMatch(adminPage, /const EVENT_TYPE_LABELS/);
    assert.doesNotMatch(adminPage, /admin-section-nav/);
    assert.doesNotMatch(adminPage, /admin-hero/);
    assert.doesNotMatch(adminPage, /function formatBytes/);
    assert.doesNotMatch(adminPage, /function formatTimestamp/);
    assert.doesNotMatch(adminPage, /formatDimensions=\{/);
    assert.doesNotMatch(adminPage, /from '\.\/admin\/AdminFormFields'/);
    assert.doesNotMatch(adminPage, /function AdminInlineField/);
    assert.doesNotMatch(adminPage, /function AdminToggleField/);
    assert.doesNotMatch(adminPage, /Govern page types and starter packs/);
    assert.doesNotMatch(adminPage, /Homepage content and featured folio/);
    assert.doesNotMatch(adminPage, /Save template governance/);
    assert.doesNotMatch(adminPage, /Save site settings/);
    assert.doesNotMatch(adminPage, /Folio governance/);
    assert.doesNotMatch(adminPage, /Search projects/);
    assert.doesNotMatch(adminPage, /Template distribution/);
    assert.doesNotMatch(adminPage, /Recent project events/);
    assert.doesNotMatch(adminPage, /Select a project/);
    assert.doesNotMatch(adminPage, /Asset governance/);
    assert.doesNotMatch(adminPage, /Search uploads/);
    assert.doesNotMatch(adminPage, /Select an upload/);
    assert.doesNotMatch(adminPage, /Referenced projects/);
    assert.doesNotMatch(adminPage, /Placed on pages/);
    assert.doesNotMatch(adminPage, /Open original/);
    assert.doesNotMatch(adminPage, /Provision an active account/);
    assert.doesNotMatch(adminPage, /Search users/);
    assert.doesNotMatch(adminPage, /Bitiful S3 delivery and upload mirroring/);
    assert.doesNotMatch(adminPage, /Enable remote delivery/);
    assert.doesNotMatch(adminPage, /Save object storage/);
    assert.match(issueViewPage, /export \{ IssueViewPage \} from '\.\/IssueViewPageTurnJs';/);
    assert.doesNotMatch(issueViewPage, /react-pageflip/);
    assert.match(issueViewPageTurnJs, /from '\.\/IssueTurnJsBook'/);
    assert.match(issueViewPageTurnJs, /from '\.\/issueViewReaderState'/);
    assert.match(issueViewPageTurnJs, /from '\.\/useIssueViewLayout'/);
    assert.match(issueViewPageTurnJs, /from '\.\/useIssueViewNavigation'/);
    assert.match(issueViewPageTurnJs, /from '\.\/useIssueViewShareState'/);
    assert.match(issueViewPageTurnJs, /from '\.\/useIssueViewChromeState'/);
    assert.match(issueViewPageTurnJs, /useIssueViewViewportLayout\(/);
    assert.match(issueViewPageTurnJs, /useIssueViewSidebarOffset\(/);
    assert.match(issueViewPageTurnJs, /useIssueViewNavigation\(/);
    assert.match(issueViewPageTurnJs, /useIssueViewShareState\(/);
    assert.match(issueViewPageTurnJs, /useIssueViewReaderMode\(/);
    assert.match(issueViewPageTurnJs, /useIssueViewMobilePanelState\(/);
    assert.match(issueViewPageTurnJs, /<IssueTurnJsBook/);
    assert.match(issueViewPageTurnJs, /<IssueViewReaderChrome/);
    assert.match(issueViewPageTurnJs, /<IssueViewSidebar/);
    assert.match(issueViewPageTurnJs, /<IssueViewLoadingState/);
    assert.match(issueViewPageTurnJs, /<IssueViewUnavailableState/);
    assert.doesNotMatch(issueViewPageTurnJs, /await Promise\.all\(\[/);
    assert.doesNotMatch(issueViewPageTurnJs, /import\('\.\.\/turnjs'\)/);
    assert.doesNotMatch(issueViewPageTurnJs, /import\('\.\/issueViewTurnJsMarkup'\)/);
    assert.doesNotMatch(issueViewPageTurnJs, /forwardRef\(function TurnJsBook/);
    assert.doesNotMatch(issueViewPageTurnJs, /function buildRenderedViewerPages/);
    assert.doesNotMatch(issueViewPageTurnJs, /function describeVisibleView/);
    assert.doesNotMatch(issueViewPageTurnJs, /function describeSinglePageView/);
    assert.doesNotMatch(issueViewPageTurnJs, /normalizeVisibleTurnView\(/);
    assert.doesNotMatch(issueViewPageTurnJs, /function readSheetMetrics/);
    assert.doesNotMatch(issueViewPageTurnJs, /function getFullscreenElement/);
    assert.doesNotMatch(issueViewPageTurnJs, /async function requestElementFullscreen/);
    assert.doesNotMatch(issueViewPageTurnJs, /async function exitDocumentFullscreen/);
    assert.doesNotMatch(issueViewPageTurnJs, /function clearQueuedLayoutRefresh/);
    assert.doesNotMatch(issueViewPageTurnJs, /function queueLayoutRefresh/);
    assert.doesNotMatch(issueViewPageTurnJs, /new ResizeObserver/);
    assert.doesNotMatch(issueViewPageTurnJs, /fullscreenchange/);
    assert.doesNotMatch(issueViewPageTurnJs, /function requestMobileTurn/);
    assert.doesNotMatch(issueViewPageTurnJs, /function handleAdvanceToNextPage/);
    assert.doesNotMatch(issueViewPageTurnJs, /function handleAdvanceToPreviousPage/);
    assert.doesNotMatch(issueViewPageTurnJs, /function handleJumpToFirstPage/);
    assert.doesNotMatch(issueViewPageTurnJs, /function handleJumpToLastPage/);
    assert.doesNotMatch(issueViewPageTurnJs, /function handleMobileTouchStart/);
    assert.doesNotMatch(issueViewPageTurnJs, /function handleMobileTouchEnd/);
    assert.doesNotMatch(issueViewPageTurnJs, /fetchPublicIssue/);
    assert.doesNotMatch(issueViewPageTurnJs, /useDelayedVisibility/);
    assert.doesNotMatch(issueViewPageTurnJs, /MOBILE_SINGLE_PAGE_MEDIA_QUERY/);
    assert.doesNotMatch(issueViewPageTurnJs, /window\.matchMedia/);
    assert.doesNotMatch(issueViewPageTurnJs, /event\.key === 'Escape'/);
    assert.doesNotMatch(issueViewPageTurnJs, /document\.title =/);
    assert.doesNotMatch(issueViewPageTurnJs, /className="issue-view-mobile-controls"/);
    assert.doesNotMatch(issueViewPageTurnJs, /className="issue-view-fullscreen-controls"/);
    assert.doesNotMatch(issueViewPageTurnJs, /className="issue-view-sidebar"/);
    assert.doesNotMatch(issueViewPageTurnJs, /<p className="eyebrow">Current view<\/p>/);
    assert.doesNotMatch(issueViewPageTurnJs, /<p className="eyebrow">Shared folio<\/p>/);
    assert.doesNotMatch(issueViewPageTurnJs, /issue-view-layout--loading/);
    assert.doesNotMatch(issueViewPageTurnJs, /issue-viewer__placeholder-page/);
    assert.doesNotMatch(issueViewPageTurnJs, /Shared folio not available\./);
    assert.match(issueTurnJsBook, /export const IssueTurnJsBook/);
    assert.match(issueTurnJsBook, /export type TurnJsBookHandle/);
    assert.match(issueTurnJsBook, /useIssueTurnJsRuntime/);
    assert.match(issueTurnJsBook, /issue-viewer__turnjs--book-/);
    assert.match(issueTurnJsBook, /pageSideMode/);
    assert.match(issueTurnJsBook, /turning/);
    assert.match(useIssueTurnJsRuntime, /await Promise\.all\(\[/);
    assert.match(useIssueTurnJsRuntime, /import\('\.\.\/turnjs'\)/);
    assert.match(useIssueTurnJsRuntime, /import\('\.\/issueViewTurnJsMarkup'\)/);
    assert.match(useIssueTurnJsRuntime, /renderTurnJsPageMarkup/);
    assert.match(useIssueTurnJsRuntime, /issue-viewer__turnjs--ready/);
    assert.match(issueViewReaderState, /export const MOBILE_SINGLE_PAGE_MEDIA_QUERY/);
    assert.match(issueViewReaderState, /export function buildRenderedViewerPages/);
    assert.match(issueViewReaderState, /export function describeVisibleView/);
    assert.match(issueViewReaderState, /export function describeSinglePageView/);
    assert.match(issueViewReaderState, /export function normalizeVisibleTurnView/);
    assert.match(issueViewReaderState, /export function readSheetMetrics/);
    assert.match(useIssueViewLayout, /export function useIssueViewViewportLayout/);
    assert.match(useIssueViewLayout, /export function useIssueViewSidebarOffset/);
    assert.match(useIssueViewLayout, /function getFullscreenElement/);
    assert.match(useIssueViewLayout, /async function requestElementFullscreen/);
    assert.match(useIssueViewLayout, /async function exitDocumentFullscreen/);
    assert.match(useIssueViewLayout, /function clearQueuedLayoutRefresh/);
    assert.match(useIssueViewLayout, /new ResizeObserver/);
    assert.match(useIssueViewLayout, /fullscreenchange/);
    assert.match(useIssueViewLayout, /issue-view-shell--mobile-portrait/);
    assert.match(useIssueViewLayout, /setSidebarTopOffset/);
    assert.match(useIssueViewNavigation, /export function useIssueViewNavigation/);
    assert.match(useIssueViewNavigation, /function requestMobileTurn/);
    assert.match(useIssueViewNavigation, /function handleAdvanceToNextPage/);
    assert.match(useIssueViewNavigation, /function handleAdvanceToPreviousPage/);
    assert.match(useIssueViewNavigation, /function handleJumpToFirstPage/);
    assert.match(useIssueViewNavigation, /function handleJumpToLastPage/);
    assert.match(useIssueViewNavigation, /function handleBookViewChange/);
    assert.match(useIssueViewNavigation, /function handleMobileTouchStart/);
    assert.match(useIssueViewNavigation, /function handleMobileTouchEnd/);
    assert.match(useIssueViewNavigation, /window\.addEventListener\('keydown', handleKeyDown\)/);
    assert.match(useIssueViewNavigation, /getLeadingVisiblePage/);
    assert.match(useIssueViewShareState, /export function useIssueViewShareState/);
    assert.match(useIssueViewShareState, /fetchPublicIssue\(shareId\)/);
    assert.match(useIssueViewShareState, /useDelayedVisibility/);
    assert.match(useIssueViewShareState, /document\.title =/);
    assert.match(useIssueViewChromeState, /export function useIssueViewReaderMode/);
    assert.match(useIssueViewChromeState, /export function useIssueViewMobilePanelState/);
    assert.match(useIssueViewChromeState, /MOBILE_SINGLE_PAGE_MEDIA_QUERY/);
    assert.match(useIssueViewChromeState, /window\.matchMedia/);
    assert.match(useIssueViewChromeState, /event\.key === 'Escape'/);
    assert.match(useIssueViewChromeState, /setMobilePanelOpen\(false\)/);
    assert.match(issueViewChrome, /export function IssueViewReaderChrome/);
    assert.match(issueViewChrome, /export function IssueViewSidebar/);
    assert.match(issueViewChrome, /issue-view-mobile-controls/);
    assert.match(issueViewChrome, /issue-view-fullscreen-controls/);
    assert.match(issueViewChrome, /issue-view-sidebar/);
    assert.match(issueViewChrome, /Current view/);
    assert.match(issueViewChrome, /Shared folio/);
    assert.match(issueViewShellStates, /export function IssueViewLoadingState/);
    assert.match(issueViewShellStates, /export function IssueViewUnavailableState/);
    assert.match(issueViewShellStates, /issue-view-layout--loading/);
    assert.match(issueViewShellStates, /issue-viewer__placeholder-spinner/);
    assert.match(issueViewShellStates, /Loading the folio/);
    assert.doesNotMatch(issueViewShellStates, /issue-viewer__placeholder-page/);
    assert.match(issueViewShellStates, /Shared folio not available\./);
    assert.match(issueViewTurnJsMarkup, /export function renderTurnJsPageMarkup/);
    assert.match(issueViewTurnJsMarkup, /createRoot/);
    assert.match(issueViewTurnJsMarkup, /flushSync/);
    assert.doesNotMatch(issueViewTurnJsMarkup, /react-dom\/server/);
    assert.match(issueViewTurnJsMarkup, /MagazinePreview/);
    assert.match(editorPage, /Apply/);
    assert.match(editorPage, /Insert below/);
    assert.match(editorPage, /layout-picker-dialog/);
    assert.match(editorWorksChooser, /works-screen/);
    assert.match(editorWorksChooser, /fetchOwnedProjects/);
    assert.match(editorWorksChooser, /Edit a copy/);
    assert.match(menuButton, /document.addEventListener\('mousedown'/);
    assert.match(editorPage, /MenuButton/);
    assert.match(appRoutes, /path="\/editor\/new"/);
    assert.match(editorPage, /layout-picker-dialog__footer/);
    assert.match(editorPage, /layoutDialogOpen/);
    assert.match(editorPage, /page-chip__action--layout/);
    assert.match(editorPage, /setLayoutSlotFilter\(capacity\)/);
    assert.match(editorPage, /editor-project-share/);
    assert.match(editorOperationsSidebar, /shareSlot/);
    assert.match(projectPrimaryPanel, /label=\{t\('History'\)\}/);
    assert.match(projectPrimaryPanel, /guided-field__control/);
    assert.match(editorOperationsSidebar, /Project tools/);
    assert.match(editorOperationsSidebar, /editor-project-secondary/);
    assert.match(editorOperationsSidebar, /button--primary button--small/);
    assert.match(editorPage, /Paper color/);
    assert.match(editorPage, /page-color-popover/);
    assert.match(editorPage, /Apply to all pages/);
    assert.match(editorPage, /editor-collapsible-meta/);
    assert.match(editorPage, /zoomInputValue/);
    assert.match(editorPage, /handleCropMetricsChange/);
    assert.match(editorPage, /useEditorAssetLifecycle/);
    assert.match(editorPage, /useEditorPreviewScale/);
    assert.match(editorPage, /ref=\{printStackRef\}/);
    assert.match(editorPage, /PanelCollapseToggle/);
    assert.match(editorPage, /uploadProgressLabel/);
    assert.match(editorPage, /createEditorExportActions/);
    assert.match(editorPage, /frameRadius/);
    assert.match(editorPage, /createEditorProjectShellActions/);
    assert.match(layoutEditorDialog, /LayoutPagePreview/);
    assert.match(layoutEditorDialog, /layout-editor-dialog/);
    assert.match(aiArrangeDialog, /Generate plans/);
    assert.match(aiPlans, /applyAiPlanToProject/);
    assert.match(adminAiPanel, /Interface pool/);
    assert.match(serverAi, /createAiStore/);
    assert.match(serverAi, /DEFAULT_AI_PROMPT/);
    assert.match(serverAi, /generatePlans/);
    // Root-cause guard: generations must stream (three stall budgets) instead
    // of being killed by one 90s wall-clock timeout, and unusable answers must
    // get one self-correction round against the same provider.
    assert.match(serverAi, /stream: true/);
    assert.match(serverAi, /AI_FIRST_CONTENT_TIMEOUT_MS/);
    assert.match(serverAi, /AI_IDLE_TIMEOUT_MS/);
    assert.match(serverAi, /validatePlanBundle/);
    assert.match(serverAi, /缩略图或本地分析档案是视觉事实来源/);
    assert.match(serverAi, /画框形状与选图/);
    assert.match(serverAi, /titledPages/);
    assert.match(serverAi, /可能不准确/);
    assert.match(aiArrangeDialog, /dataUrl: photo\.thumbnail/);
    assert.match(aiArrangeDialog, /readCachedThumbnail/);
    assert.match(aiArrangeDialog, /cachePlanAnalysis/);
    assert.doesNotMatch(aiArrangeDialog, /thumbnail: '',/);
    assert.match(serverAi, /Every AI image needs a thumbnail or a local profile/);
    assert.match(serverAi, /analyzeImages/);
    assert.match(aiArrangeDialog, /fastMode/);
    assert.match(aiArrangeDialog, /analyzeAiPhotos/);
    // Pre-analysis: uploads are analysed in the background so fast mode can
    // send profiles instead of pixels, and a stale profile can be re-read.
    const aiPreAnalysis = await fs.readFile(path.join(rootDir, 'src/editor/aiPreAnalysis.ts'), 'utf8');
    assert.match(aiPreAnalysis, /enqueueAiPreAnalysis/);
    assert.match(aiPreAnalysis, /suspendAiPreAnalysis/);
    assert.match(editorUploadOperations, /enqueueAiPreAnalysis/);
    assert.match(aiArrangeDialog, /handleReanalyseSelected/);
    // UnAlbum tiles are copied into the library first: they show an importing
    // state and take part in Shift/Ctrl/rubber-band selection like any photo.
    assert.match(aiArrangeDialog, /ai-library-item__importing/);
    assert.match(aiArrangeDialog, /selectRemotePhoto/);
    assert.match(aiArrangeDialog, /unalbum:\$\{photo\.id\}/);
    assert.match(styles, /\.ai-library-item__importing/);
    assert.match(aiCache, /deleteCachedProfile/);
    // The heavy AI dialog loads on first use instead of with the editor shell.
    assert.match(editorPage, /const AiArrangeDialog = lazy\(/);
    assert.match(serverApp, /AI_ANALYZE_RATE_LIMIT/);
    assert.match(serverAi, /标签与图片交替出现/);
    assert.match(serverAi, /AI_PAGE_CAPACITY/);
    assert.match(serverAi, /did not reference any selected photo/);
    assert.match(serverAi, /buildPageBudgetInstruction/);
    assert.match(serverAi, /x-opencode-session/);
    assert.match(aiPlans, /Never inject photos into a page the model already wrote copy for/);
    assert.match(aiPlans, /AI_FALLBACK_ROLE/);
    assert.doesNotMatch(serverAi, /Math\.min\(config\.requestTimeoutMs, 90_000\)/);
    assert.match(aiArrangeDialog, /streaming its answer and usually takes 1–3 minutes/);
    // Export geometry guards: sheets are laid out in physical mm with a
    // binding-safe inner margin, and the export pipeline normalises every
    // raster to the exact DPI it promises.
    const pageBox = /\.magazine-page \{[^}]*?width:\s*var\(--sheet-width\);[^}]*?padding:\s*([\d.]+)mm\s+([\d.]+)mm/s.exec(
      styles,
    );
    assert(pageBox, 'the page box must be sized in physical mm with mm padding');
    const innerMarginMm = Math.min(Number(pageBox[1]), Number(pageBox[2]));
    assert(innerMarginMm >= 10, `binding-safe inner margin must be at least 10mm, got ${innerMarginMm}mm`);
    const exportSource = await fs.readFile(path.join(rootDir, 'src/editor/export.ts'), 'utf8');
    assert.match(exportSource, /getExportTargetPixelSize/);
    assert.match(exportSource, /normalizeExportRaster/);
    assert.match(exportSource, /measureExportInnerMarginMm/);
    const preflightSource = await fs.readFile(path.join(rootDir, 'src/editor/preflight.ts'), 'utf8');
    assert.match(preflightSource, /odd-page-count/);
    assert.match(preflightSource, /tight-gutter/);

    assert.match(editorPage, /templateUsesDeck/);
    assert.match(editorPage, /templateUsesBody/);
    assert.match(editorPageOperations, /Replaced every page with the \$\{pack\.label\} template/);
    assert.match(editorPage, /Move page up/);
    assert.match(editorPage, /Delete page/);
    assert.match(editorPage, /editor-sidebar editor-sidebar--navigation/);
    assert.match(editorPage, /aria-label=\{t\('Live page editor'\)\}/);
    assert.match(editorPage, /Save folio/);
    assert.match(editorPage, /<EditorContentSidebar/);
    assert.match(editorPage, /<EditorOperationsSidebar/);
    assert.match(editorPage, /<EditorExportCenter/);
    assert.match(editorPage, /<EditorLoadingState/);
    assert.match(editorPage, /<EditorUnavailableState/);
    assert.match(editorPage, /<EditorLockedState/);
    assert.match(editorContentSidebar, /export function EditorContentSidebar/);
    assert.match(editorContentSidebar, /editor-panel--content-work/);
    assert.match(editorContentSidebar, /editor-panel--photos/);
    assert.match(editorContentSidebar, /import-url-form/);
    assert.match(editorContentSidebar, /onImportUrls/);
    // URL imports are multiline and batched.
    assert.match(editorContentSidebar, /parseUrlLines/);
    assert.match(editorContentSidebar, /editor-panel__toolbar/);
    assert.match(editorContentSidebar, /t\('Kicker'\)/);
    assert.match(editorContentSidebar, /t\('Title'\)/);
    assert.match(editorContentSidebar, /t\('Deck'\)/);
    assert.match(editorContentSidebar, /t\('Caption'\)/);
    // The verbose per-field helper copy was removed to save vertical space.
    assert.doesNotMatch(editorContentSidebar, /Small label above the main headline/);
    assert.doesNotMatch(editorContentSidebar, /Line breaks stay visible in the preview/);
    assert.match(editorContentSidebar, /Remove placements/);
    assert.match(editorContentSidebar, /Clear frame/);
    assert.match(editorContentSidebar, /Clear .* unused/);
    assert.match(editorContentSidebar, /editor-crop-workbench/);
    assert.match(editorContentSidebar, /asset-rail asset-rail--gallery/);
    assert.match(editorContentSidebar, /Arrow keys nudge/);
    assert.match(editorOperationsSidebar, /export function EditorOperationsSidebar/);
    assert.match(editorOperationsSidebar, /editor-panel--project-actions/);
    assert.doesNotMatch(editorOperationsSidebar, /editor-project-url/);
    assert.match(editorOperationsSidebar, /editor-button-grid/);
    assert.match(editorPage, /Share project/);
    assert.match(editorPage, /editor-project-share/);
    assert.match(editorOperationsSidebar, /Save template/);
    assert.match(editorOperationsSidebar, /Image corners/);
    assert.match(projectPrimaryPanel, /project-details/);
    assert.match(projectPrimaryPanel, /Subtitle/);
    assert.match(editorOperationsSidebar, /Sharp/);
    assert.match(editorOperationsSidebar, /Round/);
    assert.match(editorExportCenter, /export function EditorExportCenter/);
    assert.match(editorExportCenter, /Export Center/);
    assert.match(editorExportCenter, /Preflight and output/);
    assert.match(editorExportCenter, /JPG output mode/);
    assert.match(editorExportCenter, /No high-confidence issues detected/);
    assert.match(editorShellStates, /export function EditorLoadingState/);
    assert.match(editorShellStates, /Preparing fields/);
    assert.match(editorShellStates, /export function EditorUnavailableState/);
    assert.match(editorShellStates, /Project not available\./);
    assert.match(editorShellStates, /export function EditorLockedState/);
    assert.match(editorShellStates, /Sign in to reopen this folio\./);
    assert.match(editorUploadOperations, /prepared\.items/);
    assert.match(editorUseEditorProjectLifecycle, /buildDraftProjectHydration/);
    assert.match(editorUseEditorProjectLifecycle, /buildServerProjectHydration/);
    assert.match(editorUseEditorProjectLifecycle, /createDraftLoadMessage/);
    assert.match(editorUseEditorProjectLifecycle, /STABLE_EDITOR_URL_MESSAGE/);
    assert.match(editorPage, /from '\.\/editor\/projectPersistence'/);
    assert.match(editorPage, /from '\.\/editor\/assetActions'/);
    assert.match(editorPage, /from '\.\/editor\/uploadOperations'/);
    assert.match(editorPage, /from '\.\/editor\/templateOperations'/);
    assert.match(editorPage, /from '\.\/editor\/exportFlow'/);
    assert.match(editorPage, /from '\.\/editor\/projectActions'/);
    assert.match(editorPage, /from '\.\/editor\/pageActions'/);
    assert.match(editorPage, /from '\.\/editor\/designActions'/);
    assert.match(editorPage, /from '\.\/editor\/useEditorExportState'/);
    assert.match(editorPage, /from '\.\/editor\/useEditorProjectLifecycle'/);
    assert.match(editorPage, /from '\.\/editor\/useEditorProjectState'/);
    assert.match(editorPage, /from '\.\/editor\/useEditorTemplateState'/);
    assert.match(editorPage, /from '\.\/editor\/useEditorAssetLifecycle'/);
    assert.match(editorPage, /from '\.\/editor\/useEditorPreviewScale'/);
    assert.match(editorPage, /from '\.\/editor\/useEditorUiState'/);
    assert.match(editorPage, /from '\.\/editor\/EditorContentSidebar'/);
    assert.match(editorPage, /from '\.\/editor\/EditorOperationsSidebar'/);
    assert.match(editorPage, /from '\.\/editor\/EditorExportCenter'/);
    assert.match(editorPage, /from '\.\/editor\/EditorShellStates'/);
    assert.match(styles, /\.loading-tab \{\s+display: block;\s+flex: none;\s+height: 0\.42rem;/);
    assert.match(styles, /\.loading-field \{\s+display: flex;\s+align-items: center;\s+min-height: 0;/);
    assert.match(
      styles,
      /\.issue-viewer__placeholder-spinner \{\s+width: 22px;\s+height: 22px;/,
    );
    assert.doesNotMatch(styles, /issue-viewer__turnjs::before/);
    assert.doesNotMatch(styles, /data-lift-side/);
    assert.match(styles, /\.issue-viewer__turnjs \.page-wrapper \{\s+filter:\s+drop-shadow\(0 12px 20px rgba\(17, 17, 17, 0\.15\)\)/);
    assert.match(styles, /\.issue-viewer__turnjs \.clip \{\s+backface-visibility: visible;/);
    assert.match(styles, /\.issue-viewer__turnjs \.inner-page \{\s+backface-visibility: visible;\s+background: #f7f4ee !important;/);
    assert.match(styles, /\.issue-viewer__turnjs \.magazine-page \{\s+backface-visibility: hidden;/);
    assert.match(styles, /\.issue-viewer__turnjs \.magazine-page img \{\s+transform: translateZ\(0\);/);
    assert.match(styles, /\.issue-viewer__turnjs \.inner-gradient,\s+\.issue-viewer__turnjs \.outer-gradient \{\s+display: none !important;/);
    assert.match(useIssueTurnJsRuntime, /gradients: false/);
    assert.doesNotMatch(useIssueTurnJsRuntime, /data-lift-side|pointerDraggingRef|isTurnJsLifted|syncLiftedLeafShadows/);
    assert.doesNotMatch(issueViewPageTurnJs, /turnShadowView|onTurnTargetChange|shadowHalves/);
    assert.match(editorProjectLifecycle, /export function buildDraftProjectHydration/);
    assert.match(editorProjectLifecycle, /export function normalizeEditorProjectRecord/);
    assert.match(editorProjectPersistence, /export function applyServerProjectRecordState/);
    assert.match(editorProjectPersistence, /export function createEditorProjectPersistenceActions/);
    assert.match(editorProjectPersistence, /export async function saveProjectRecord/);
    assert.match(editorProjectPersistence, /normalizeEditorProjectRecord/);
    assert.match(editorAssetOperations, /export function assignAssetToProject/);
    assert.match(editorAssetOperations, /export async function removeUnusedAssetsFromProject/);
    assert.match(editorAssetActions, /export function createEditorAssetActions/);
    assert.match(editorAssetActions, /function handleDeleteAsset/);
    assert.match(editorAssetActions, /function removeUnusedAssetsFromIssue/);
    assert.match(editorUploadOperations, /export async function uploadFilesIntoProject/);
    assert.match(editorUploadOperations, /export async function promoteGuestDraftUploads/);
    assert.match(editorUploadOperations, /export function createEditorUploadActions/);
    assert.match(editorUploadOperations, /function handleUploadFiles/);
    assert.match(editorUploadOperations, /function reconcileDraftOwnedUploads/);
    assert.match(editorUploadOperations, /export function reconcileDraftOwnedUploadState/);
    assert.match(editorTemplateOperations, /export function createEditorTemplateActions/);
    assert.match(editorTemplateOperations, /export async function refreshUserTemplateLibrary/);
    assert.match(editorTemplateOperations, /export async function saveProjectAsTemplate/);
    assert.match(editorTemplateOperations, /export async function openUserTemplateProject/);
    assert.match(editorExportFlow, /export function createEditorExportActions/);
    assert.match(editorExportFlow, /export async function preparePrintAssetsForExport/);
    assert.match(editorExportFlow, /export async function waitForPrintSurfaceReady/);
    assert.match(editorExportFlow, /createExportDocumentTitle/);
    assert.match(editorExportFlow, /document\.title = nextTitle/);
    assert.match(editorExportFlow, /window\.print\(\)/);
    assert.match(editorExportFlow, /createProjectExportBlob/);
    assert.match(editorProjectActions, /export function createEditorProjectShellActions/);
    assert.match(editorProjectActions, /export async function duplicateProjectRecord/);
    assert.match(editorProjectActions, /export async function toggleProjectArchiveState/);
    assert.doesNotMatch(editorProjectActions, /function handleCopyLink/);
    assert.match(editorProjectActions, /duplicateProject\(/);
    assert.match(editorProjectActions, /patchProject\(/);
    assert.match(editorPageOperations, /export function addPageToProject/);
    assert.match(editorPageOperations, /export function duplicateProjectPage/);
    assert.match(editorPageOperations, /export function applyTemplatePackToProject/);
    assert.match(editorPageOperations, /export function applyTemplateChoiceToPage/);
    assert.match(editorPageOperations, /createPagesFromTemplatePack/);
    assert.match(editorPageOperations, /remapPageToTemplate/);
    assert.match(editorPageActions, /export function createEditorPageActions/);
    assert.match(editorPageActions, /function applyTemplatePack/);
    assert.match(editorPageActions, /function applyTemplateChoice/);
    assert.match(editorDesignActions, /export function createEditorDesignActions/);
    assert.match(editorDesignActions, /clampLayoutArea/);
    assert.match(editorDesignActions, /function addCustomFrame/);
    assert.match(editorDesignActions, /function updateFrameRadius/);
    assert.match(editorUseEditorExportState, /export function useEditorExportState/);
    assert.match(editorUseEditorExportState, /function updateExportSettings/);
    assert.match(editorUseEditorExportState, /function applyAccountExportSettings/);
    assert.match(editorUseEditorExportState, /runExportPreflight/);
    assert.match(editorUseEditorProjectLifecycle, /export function useEditorProjectLifecycle/);
    assert.match(editorUseEditorProjectLifecycle, /async function loadServerProject/);
    assert.match(editorUseEditorProjectLifecycle, /restoreDraftProjectUploads/);
    assert.match(editorUseEditorProjectLifecycle, /fetchProject\(projectId\)/);
    assert.match(editorUseEditorProjectLifecycle, /writeDraftProject\(project\)/);
    assert.match(editorUseEditorProjectLifecycle, /saveProject\(\{ manual: false \}\)/);
    assert.match(editorUseEditorProjectState, /export function useEditorProjectState/);
    assert.match(editorUseEditorProjectState, /const updateSelectedCrop = useCallback/);
    assert.match(editorUseEditorProjectState, /const selectPage = useCallback/);
    assert.match(editorUseEditorProjectState, /const undo = useCallback/);
    assert.match(editorUseEditorProjectState, /const redo = useCallback/);
    assert.match(editorUseEditorTemplateState, /export function useEditorTemplateState/);
    assert.match(editorUseEditorTemplateState, /function createExportSettingsFromPreferences/);
    assert.match(editorUseEditorTemplateState, /fetchTemplateGovernance/);
    assert.match(editorUseEditorAssetLifecycle, /export function useEditorAssetLifecycle/);
    assert.match(editorUseEditorAssetLifecycle, /subscribeToDraftAssetRemoval/);
    assert.match(editorUseEditorAssetLifecycle, /promoteGuestDraftUploads/);
    assert.match(editorUseEditorAssetLifecycle, /fetchAccountUploads\(\)/);
    assert.match(editorUseEditorAssetLifecycle, /readImageIntrinsicSize/);
    assert.match(editorUseEditorPreviewScale, /export function useEditorPreviewScale/);
    assert.match(editorUseEditorPreviewScale, /new ResizeObserver/);
    assert.match(editorUseEditorPreviewScale, /getBoundingClientRect/);
    assert.match(editorUseEditorTemplateState, /function toggleTemplateComposer/);
    assert.match(editorUseEditorTemplateState, /refreshUserTemplateLibrary/);
    assert.match(editorUseEditorTemplateState, /fetchAccountPreferences/);
    assert.match(editorUseEditorUiState, /export function useEditorUiState/);
    assert.match(editorUseEditorUiState, /openTemplateHoverPreview/);
    assert.match(editorUseEditorUiState, /commitZoomInputValue/);
    assert.match(editorUseEditorUiState, /handleCropMetricsChange/);
    assert.match(accountConsoleHeader, /export function AccountConsoleHeader/);
    assert.match(accountConsoleHeader, /Your projects, photos and account\./);
    assert.match(accountConsoleHeader, /admin-section-nav/);
    assert.match(accountConsoleHeader, /getUserPrimaryIdentity/);
    assert.match(accountOverviewPanel, /export function AccountOverviewPanel/);
    assert.match(accountOverviewPanel, /Your library at a glance/);
    assert.match(accountOverviewPanel, /Continue editing/);
    assert.match(accountOverviewPanel, /Latest account actions/);
    assert.match(accountProjectsPanel, /export function AccountProjectsPanel/);
    assert.match(accountProjectsPanel, /Search projects/);
    assert.match(accountProjectsPanel, /Select a project/);
    assert.match(accountProjectsPanel, /MagazinePreview/);
    assert.match(accountProjectsPanel, /getTemplateLabel/);
    assert.match(accountUploadsPanel, /export function AccountUploadsPanel/);
    assert.match(accountUploadsPanel, /Search uploads/);
    assert.match(accountUploadsPanel, /Select an upload/);
    assert.match(accountUploadsPanel, /Referenced projects/);
    assert.match(accountUploadsPanel, /getAssetDeliveryLabel/);
    assert.match(accountSettingsPanel, /export function AccountSettingsPanel/);
    assert.match(accountSettingsPanel, /Identity settings/);
    assert.match(accountSettingsPanel, /Change password/);
    assert.match(accountSettingsPanel, /AccountInlineField/);
    assert.match(accountTemplatesPanel, /export function AccountTemplatesPanel/);
    assert.match(accountTemplatesPanel, /My templates/);
    assert.match(accountTemplatesPanel, /Use template/);
    assert.match(accountTemplatesPanel, /TemplateIssuePreview/);
    assert.match(accountPreferencesPanel, /export function AccountPreferencesPanel/);
    assert.match(accountPreferencesPanel, /Editor defaults/);
    assert.match(accountPreferencesPanel, /Save preferences/);
    assert.match(accountPreferencesPanel, /AccountInlineField/);
    assert.match(accountFormFields, /export function AccountInlineField/);
    assert.match(accountFormatting, /export function formatTimestamp/);
    assert.match(accountFormatting, /export function formatBytes/);
    assert.match(accountFormatting, /export function formatDimensions/);
    assert.match(accountFormatting, /export function buildAbsoluteUrl/);
    assert.match(accountSections, /export const ACCOUNT_SECTIONS/);
    assert.match(accountSections, /export function normalizeAccountSection/);
    assert.match(accountUseAccountWorkspace, /export function useAccountWorkspace/);
    assert.match(accountUseAccountWorkspace, /fetchAccountSummary\(\)/);
    assert.match(accountUseAccountWorkspace, /fetchOwnedProjects\('', 'all'\)/);
    assert.match(accountUseAccountWorkspace, /const filteredProjects = useMemo/);
    assert.match(accountUseAccountWorkspace, /const replaceProjectRecord = useCallback/);
    assert.match(adminUseAdminWorkspace, /export function createAdminObjectStorageDraft/);
    assert.match(adminUseAdminWorkspace, /export function useAdminWorkspace/);
    assert.match(adminUseAdminWorkspace, /fetchAdminSummary\(\)/);
    assert.match(adminUseAdminWorkspace, /fetchAdminProject\(selectedProject\.id\)/);
    assert.match(adminUseAdminWorkspace, /const filteredProjects = useMemo/);
    assert.match(adminUseAdminWorkspace, /const rankedEventBreakdown = useMemo/);
    assert.match(adminUseAdminConfigState, /export function useAdminConfigState/);
    assert.match(adminUseAdminConfigState, /async function handleSaveSiteContent/);
    assert.match(adminUseAdminConfigState, /async function handleSaveObjectStorage/);
    assert.match(adminUseAdminConfigState, /function updateSiteHero/);
    assert.match(adminUseAdminConfigState, /function updateTemplateSetting/);
    assert.match(adminUseAdminConfigState, /getConfirmationMessage/);
    assert.match(adminUseAdminUserManagement, /export function useAdminUserManagement/);
    assert.match(adminUseAdminUserManagement, /async function handleCreateUser/);
    assert.match(adminUseAdminUserManagement, /async function handleToggleUser/);
    assert.match(adminUseAdminUserManagement, /async function handleDeleteUser/);
    assert.match(adminUseAdminUserManagement, /updateAdminUserStatus/);
    assert.match(adminUseAdminUserManagement, /deleteAdminUser/);
    assert.match(adminUseAdminUserManagement, /createAdminUser/);
    assert.match(adminUseAdminAssetGovernanceActions, /export function useAdminAssetGovernanceActions/);
    assert.match(adminUseAdminAssetGovernanceActions, /async function handleDeleteProject/);
    assert.match(adminUseAdminAssetGovernanceActions, /async function handleDeleteUpload/);
    assert.match(adminUseAdminAssetGovernanceActions, /async function handleRetryUpload/);
    assert.match(adminUseAdminAssetGovernanceActions, /deleteAdminProject/);
    assert.match(adminUseAdminAssetGovernanceActions, /deleteAdminUpload/);
    assert.match(adminUseAdminAssetGovernanceActions, /retryAdminUploadObjectStorageSync/);
    assert.match(adminUseAdminAssetGovernanceActions, /getConfirmationMessage/);
    assert.match(adminUseAdminShellState, /export function useAdminShellState/);
    assert.match(adminUseAdminShellState, /function normalizeAdminSection/);
    assert.match(adminUseAdminShellState, /useNavigate/);
    assert.match(adminUseAdminShellState, /useSearchParams/);
    assert.match(adminUseAdminShellState, /useEffect\(/);
    assert.match(adminUseAdminShellState, /useDelayedVisibility/);
    assert.match(adminUseAdminShellState, /async function refreshAll/);
    assert.match(adminUseAdminShellState, /async function handleLogout/);
    assert.match(adminUseAdminShellState, /function selectSection/);
    assert.match(adminUseAdminShellState, /buildTermsPath/);
    assert.match(adminUseAdminShellState, /logoutUser/);
    assert.match(adminUseAdminShellState, /getUserPrimaryIdentity/);
    assert.match(adminUseAdminShellState, /Create the first admin account/);
    assert.match(adminUseAdminShellState, /Sign in with an admin account/);
    assert.match(adminUseAdminShellState, /Loading admin backend/);
    assert.match(adminConsoleHeader, /export function AdminConsoleHeader/);
    assert.match(adminConsoleHeader, /Run the product\./);
    assert.match(adminConsoleHeader, /admin-section-nav/);
    assert.match(adminConsoleHeader, /admin-hero/);
    assert.match(adminConsoleHeader, /getUserPrimaryIdentity/);
    assert.match(adminConsoleHeader, /from '\.\/adminFormatting'/);
    assert.match(adminFormFields, /export function AdminInlineField/);
    assert.match(adminFormFields, /export function AdminToggleField/);
    assert.match(adminGovernancePanel, /export function AdminGovernancePanel/);
    assert.match(adminGovernancePanel, /Govern page types and starter packs/);
    assert.match(adminGovernancePanel, /Homepage content and featured folio/);
    assert.match(adminGovernancePanel, /Save template governance/);
    assert.match(adminGovernancePanel, /Save site settings/);
    assert.match(adminGovernancePanel, /templatePacks/);
    assert.match(adminGovernancePanel, /templateMeta/);
    assert.match(adminOverviewPanel, /export function AdminOverviewPanel/);
    assert.match(adminProjectsPanel, /export function AdminProjectsPanel/);
    assert.match(adminProjectsPanel, /Folio governance/);
    assert.match(adminProjectsPanel, /Search projects/);
    assert.match(adminProjectsPanel, /Template distribution/);
    assert.match(adminProjectsPanel, /Recent project events/);
    assert.match(adminProjectsPanel, /Select a project/);
    assert.match(adminProjectsPanel, /MagazinePreview/);
    assert.match(adminProjectsPanel, /getTemplateLabel/);
    assert.match(adminUploadsPanel, /export function AdminUploadsPanel/);
    assert.match(adminUploadsPanel, /Asset governance/);
    assert.match(adminUploadsPanel, /Search uploads/);
    assert.match(adminUploadsPanel, /Select an upload/);
    assert.match(adminUploadsPanel, /Referenced projects/);
    assert.match(adminUploadsPanel, /Placed on pages/);
    assert.match(adminUploadsPanel, /Open original/);
    assert.match(adminUploadsPanel, /getAssetDeliveryLabel/);
    assert.match(adminUploadsPanel, /getAssetDeliveryTone/);
    assert.match(adminOverviewPanel, /Operational snapshot/);
    assert.match(adminOverviewPanel, /Featured folio on landing page/);
    assert.match(adminOverviewPanel, /Recent activity/);
    assert.match(adminOverviewPanel, /Activity by hour/);
    assert.match(adminOverviewPanel, /admin-dashboard__primary/);
    assert.match(adminOverviewPanel, /admin-dashboard__secondary/);
    assert.match(adminOverviewPanel, /from '\.\/adminFormatting'/);
    assert.match(adminEventsPanel, /export function AdminEventsPanel/);
    assert.match(adminEventsPanel, /Recent errors and activity/);
    assert.match(adminEventsPanel, /Recent failures/);
    assert.match(adminEventsPanel, /Recent operations/);
    assert.match(adminEventsPanel, /Trend details/);
    assert.match(adminEventsPanel, /function formatDetailSummary/);
    assert.match(adminEventsPanel, /function buildEventContext/);
    assert.match(adminEventsPanel, /from '\.\/adminFormatting'/);
    assert.match(adminUsersPanel, /export function AdminUsersPanel/);
    assert.match(adminUsersPanel, /Provision an active account/);
    assert.match(adminUsersPanel, /Admin-created accounts are activated immediately/);
    assert.match(adminUsersPanel, /Search users/);
    assert.match(adminUsersPanel, /Create active user/);
    assert.match(adminUsersPanel, /Current admin/);
    assert.match(adminUsersPanel, /from '\.\/adminFormatting'/);
    assert.match(adminStoragePanel, /export function AdminStoragePanel/);
    assert.match(adminStoragePanel, /Bitiful S3 delivery and upload mirroring/);
    assert.match(adminStoragePanel, /Enable remote delivery/);
    assert.match(adminStoragePanel, /Save object storage/);
    assert.match(adminStoragePanel, /Sync existing uploads/);
    assert.match(adminStoragePanel, /Restore to local/);
    assert.match(adminStoragePanel, /AdminInlineField/);
    assert.match(adminStoragePanel, /AdminToggleField/);
    assert.match(adminStoragePanel, /from '\.\/adminFormatting'/);
    assert.match(adminProjectsPanel, /from '\.\/adminFormatting'/);
    assert.match(adminUploadsPanel, /from '\.\/adminFormatting'/);
    assert.match(adminShellStates, /export function AdminLoadingState/);
    assert.match(adminShellStates, /export function AdminUnavailableState/);
    assert.match(adminShellStates, /LoadingStack/);
    assert.match(adminShellStates, /Live counts, failures, and governance controls will load in place\./);
    assert.match(adminShellStates, /Unavailable/);
    assert.match(adminShellStates, /Back to editor/);
    assert.match(editorExportRuntime, /export async function waitForSettledPrintFrames/);
    assert.match(editorUploadState, /export function createIdleUploadState/);
    assert.doesNotMatch(editorPage, /function createPersistableProjectSnapshot/);
    assert.doesNotMatch(editorPage, /function hydrateOwnedUploadAsset/);
    assert.doesNotMatch(editorPage, /function applyServerProjectRecord/);
    assert.doesNotMatch(editorPage, /async function saveProject/);
    assert.doesNotMatch(editorPage, /async function handleEnableProjectShare/);
    assert.doesNotMatch(editorPage, /async function handleDisableProjectShare/);
    assert.doesNotMatch(editorPage, /async function handleCopyPublicShareLink/);
    assert.doesNotMatch(editorPage, /async function handleSaveCurrentProjectAsTemplate/);
    assert.doesNotMatch(editorPage, /subscribeToDraftAssetRemoval/);
    assert.doesNotMatch(editorPage, /promoteGuestDraftUploads/);
    assert.doesNotMatch(editorPage, /fetchTemplateGovernance/);
    assert.doesNotMatch(editorPage, /runExportPreflight/);
    assert.doesNotMatch(editorPage, /fetchAccountUploads/);
    assert.doesNotMatch(editorPage, /ResizeObserver/);
    assert.doesNotMatch(editorPage, /readImageIntrinsicSize/);
    assert.doesNotMatch(editorPage, /ephemeralAssetUrlsRef/);
    assert.doesNotMatch(editorPage, /guestUploadPromotionFingerprintRef/);
    assert.doesNotMatch(editorPage, /async function handleOpenUserTemplate/);
    assert.doesNotMatch(editorPage, /function startNewDraft/);
    assert.doesNotMatch(editorPage, /async function preparePrintAssetsIfNeeded/);
    assert.doesNotMatch(editorPage, /async function handlePrint/);
    assert.doesNotMatch(editorPage, /async function captureJpgPages/);
    assert.doesNotMatch(editorPage, /async function handleRunExport/);
    assert.doesNotMatch(editorPage, /async function handleDuplicateCurrentProject/);
    assert.doesNotMatch(editorPage, /async function handleArchiveToggle/);
    assert.doesNotMatch(editorPage, /function openAccountPage/);
    assert.doesNotMatch(editorPage, /function openAdminPage/);
    assert.doesNotMatch(editorPage, /async function handleCopyLink/);
    assert.doesNotMatch(editorPage, /function updateExportSettings/);
    assert.doesNotMatch(editorPage, /function setExportDialogMessage/);
    assert.doesNotMatch(editorPage, /function createExportSettingsFromPreferences/);
    assert.doesNotMatch(editorPage, /fetchAccountPreferences/);
    assert.doesNotMatch(editorPage, /refreshUserTemplateLibrary/);
    assert.doesNotMatch(editorPage, /buildDraftProjectHydration/);
    assert.doesNotMatch(editorPage, /buildServerProjectHydration/);
    assert.doesNotMatch(editorPage, /async function loadServerProject/);
    assert.doesNotMatch(editorPage, /writeDraftProject\(project\)/);
    assert.doesNotMatch(editorPage, /syncPersistedDraftUploads\(project\)/);
    assert.doesNotMatch(editorPage, /fetchProject\(projectId\)/);
    assert.doesNotMatch(editorPage, /function updateProject/);
    assert.doesNotMatch(editorPage, /function updateSelectedPage/);
    assert.doesNotMatch(editorPage, /function updateSelectedCrop/);
    assert.doesNotMatch(editorPage, /function updateSlotCrop/);
    assert.doesNotMatch(editorPage, /function selectPage/);
    assert.doesNotMatch(editorPage, /function assignAsset/);
    assert.doesNotMatch(editorPage, /function focusAssetPlacement/);
    assert.doesNotMatch(editorPage, /function clearAssetPlacements/);
    assert.doesNotMatch(editorPage, /function clearSelectedSlot/);
    assert.doesNotMatch(editorPage, /function handleDeleteAsset/);
    assert.doesNotMatch(editorPage, /function handleRetryAssetMirror/);
    assert.doesNotMatch(editorPage, /function removeUnusedAssetsFromIssue/);
    assert.doesNotMatch(editorPage, /function reconcileDraftOwnedUploads/);
    assert.doesNotMatch(editorPage, /async function handleUpload/);
    assert.doesNotMatch(editorPage, /function createAssetFromOwnedUpload/);
    assert.doesNotMatch(editorPage, /function readGuestDraftUploadFile/);
    assert.doesNotMatch(editorPage, /optimizeUploadFiles\(/);
    assert.doesNotMatch(editorPage, /fetchOwnedTemplates/);
    assert.doesNotMatch(editorPage, /createUserTemplate\(/);
    assert.doesNotMatch(editorPage, /createProjectFromUserTemplate\(/);
    assert.doesNotMatch(editorPage, /function templateUsesDeck/);
    assert.doesNotMatch(editorPage, /function templateUsesKicker/);
    assert.doesNotMatch(editorPage, /function templateUsesBody/);
    assert.doesNotMatch(editorPage, /window\.print\(\)/);
    assert.doesNotMatch(editorPage, /document\.title = nextTitle/);
    assert.doesNotMatch(editorPage, /createProjectExportBlob/);
    assert.doesNotMatch(editorPage, /duplicateProject\(/);
    assert.doesNotMatch(editorPage, /patchProject\(/);
    assert.doesNotMatch(editorPage, /function getErrorMessage/);
    assert.doesNotMatch(editorPage, /function clonePage/);
    assert.doesNotMatch(editorPage, /function moveItem</);
    assert.doesNotMatch(editorPage, /function createPageFromTemplate/);
    assert.doesNotMatch(editorPage, /function applyTemplatePack/);
    assert.doesNotMatch(editorPage, /function addPage\(/);
    assert.doesNotMatch(editorPage, /function duplicatePage/);
    assert.doesNotMatch(editorPage, /function moveSelectedPage/);
    assert.doesNotMatch(editorPage, /function removeSelectedPage/);
    assert.doesNotMatch(editorPage, /function applyTemplateChoice/);
    assert.doesNotMatch(editorPage, /createPageDraft\(/);
    assert.doesNotMatch(editorPage, /createPagesFromTemplatePack\(/);
    assert.doesNotMatch(editorPage, /remapPageToTemplate\(/);
    assert.doesNotMatch(editorPage, /function openTemplateHoverPreview/);
    assert.doesNotMatch(editorPage, /function handleCustomLayoutPreviewBlur/);
    assert.doesNotMatch(editorPage, /function nudgeSelectedCrop/);
    assert.doesNotMatch(editorPage, /function nudgeSelectedScale/);
    assert.doesNotMatch(editorPage, /function commitZoomInputValue/);
    assert.doesNotMatch(editorPage, /function clampLayoutArea/);
    assert.doesNotMatch(editorPage, /function updateCustomTemplateDraft/);
    assert.doesNotMatch(editorPage, /function updateCustomArea/);
    assert.doesNotMatch(editorPage, /function updateCustomFrameArea/);
    assert.doesNotMatch(editorPage, /function loadCustomLayoutPreset/);
    assert.doesNotMatch(editorPage, /function addCustomFrame/);
    assert.doesNotMatch(editorPage, /function removeCustomFrame/);
    assert.doesNotMatch(editorPage, /function applyTheme/);
    assert.doesNotMatch(editorPage, /function updateFrameRadius/);
    assert.doesNotMatch(editorPage, /setPinnedCustomLayoutPreview/);
    assert.doesNotMatch(editorPage, /Apply here/);
    assert.doesNotMatch(editorPage, /On this page/);
    assert.doesNotMatch(editorPage, />\s*Copy link\s*<\/button>/);
    assert.doesNotMatch(editorPage, /Replace issue/);
    assert.doesNotMatch(editorPage, /Move earlier/);
    assert.doesNotMatch(editorPage, /Move later/);
    assert.doesNotMatch(editorPage, /editor-panel--project-actions/);
    assert.doesNotMatch(editorPage, /editor-panel--photos/);
    assert.doesNotMatch(editorPage, /editor-panel--content-work/);
    assert.doesNotMatch(editorPage, /<h3>Fields<\/h3>/);
    assert.doesNotMatch(editorPage, /Small label above the main headline\./);
    assert.doesNotMatch(editorPage, /Clear all/);
    assert.doesNotMatch(editorPage, /Clear .* unused/);
    assert.doesNotMatch(editorPage, /editor-project-url/);
    assert.match(editorPage, /editor-button-grid/);
    assert.match(editorPage, /editor-page-parity/);
    assert.doesNotMatch(editorPage, /editor-crop-workbench/);
    assert.doesNotMatch(editorPage, /Arrow keys nudge/);
    assert.doesNotMatch(editorPage, /editor-sidebar editor-sidebar--content/);
    assert.doesNotMatch(editorPage, /editor-sidebar editor-sidebar--operations/);
    assert.doesNotMatch(editorPage, /Project not available\./);
    assert.doesNotMatch(editorPage, /Sign in to reopen this folio\./);
    assert.doesNotMatch(styles, /\.editor-stage__meta/);
    assert.doesNotMatch(editorPage, /editor-stage__meta/);
    assert.match(preview, /calculateImageRenderGeometry/);
    assert.match(preview, /resolveAssetIntrinsicSize/);
    assert.match(preview, /useLayoutEffect/);
    assert.match(preview, /const hasKicker = templateUsesKicker\(page\.template\) && Boolean\(page\.kicker\.trim\(\)\);/);
    assert.match(preview, /const hasDeck = templateUsesDeck\(page\.template\) && Boolean\(page\.deck\.trim\(\)\);/);
    assert.match(preview, /const hasBody = templateUsesBody\(page\.template(?:, page\.customTemplate)?\) && Boolean\(page\.body\.trim\(\)\);/);
    assert.match(preview, /const hasTriptychAside = hasDeck \|\| hasBody \|\| hasCaption;/);
    assert.doesNotMatch(preview, /<span>\{page\.kicker\}<\/span>/);
    assert.match(preview, /onPointerDown=\{startCropInteraction\}/);
    assert.match(preview, /onKeyDown=\{handleKeyDown\}/);
    assert.match(preview, /draggable=\{false\}/);
    assert.match(preview, /Drag to move the photo naturally\. Arrow keys nudge\. Use the wheel or \+\/- to zoom\./);
    assert.match(preview, /pixelOffsetToCropValue/);
    assert.match(preview, /nudgeCropByPixels/);
    assert.match(preview, /onCropMetricsChange/);
    assert.match(preview, /key=\{`\$\{page\.id\}:\$\{slot\}`\}/);
    assert.match(preview, /page\.template === 'panorama'/);
    assert.match(preview, /page\.template === 'mosaic'/);
    assert.match(preview, /page\.template === 'triptych'/);
    assert.match(preview, /magazine-mosaic__footer/);
    assert.match(preview, /magazine-triptych__footer--compact/);
    assert.match(preview, /magazine-triptych__deck/);
    assert.match(preview, /magazine-triptych__aside/);
    assert.match(defaults, /folio/);
    assert.match(defaults, /panorama/);
    assert.match(defaults, /triptych/);
    assert.match(defaults, /butter-cream/);
    assert.match(defaults, /sea-glass/);
    assert.match(defaults, /sandstone/);
    assert.match(defaults, /Sand stone/);
    assert.match(defaults, /pearl-blush/);
    assert.match(defaults, /sage-mist/);
    assert.match(defaults, /export function templateUsesKicker/);
    assert.match(defaults, /export function templateUsesDeck/);
    assert.match(defaults, /export function templateUsesBody/);
    assert.match(defaults, /frameRadius/);
    assert.match(geometry, /export function calculateImageRenderGeometry/);
    assert.match(geometry, /export function cropValueToPixelOffset/);
    assert.match(geometry, /export function pixelOffsetToCropValue/);
    assert.match(api, /assetMeta/);
    assert.match(api, /fetchAuthCaptcha/);
    assert.match(api, /captchaAnswer/);
    assert.match(api, /fetchAdminSummary/);
    assert.match(api, /recordExportEvent/);
    assert.match(authPage, /function openRoute\(path: string\)/);
    assert.match(adminUseAdminShellState, /function openRoute\(path: string\)/);
    assert.match(imageOptimization, /PreparedUploadItem/);
    assert.match(imageOptimization, /readImageIntrinsicSize/);
    assert.match(serverApp, /normalizeAssetDimensions/);
    assert.match(serverApp, /request\.body\?\.assetMeta/);
    assert.match(serverApp, /\/api\/auth\/captcha/);
    assert.match(serverApp, /Retry-After/);
    assert.match(serverApp, /verifyCaptcha/);
    assert.match(serverApp, /consumeRateLimit/);
    assert.match(serverApp, /\/api\/auth\/register/);
    assert.match(serverApp, /\/api\/auth\/bootstrap-status/);
    assert.match(serverApp, /\/api\/admin\/summary/);
    assert.match(serverApp, /\/api\/exports/);
    // UnAlbum sign-in must not depend on an address: the callback resolves the
    // account by UnAlbum id, may create one with no email at all, and nothing
    // in the app still rejects that case.
    const serverAuth = await fs.readFile(path.join(rootDir, 'server/auth.js'), 'utf8');
    assert.match(serverApp, /findUserByUnalbumId/);
    assert.match(serverApp, /allowMissingEmail: true/);
    assert.doesNotMatch(serverApp, /reason=no-email/);
    assert.match(serverAuth, /normalizeOptionalEmail/);
    assert.match(serverAuth, /findUserByUnalbumId/);
    // The UnAlbum id is server-owned: a sign-up body must not be able to claim it.
    assert.match(serverAuth, /options\.unalbumId/);
    assert.doesNotMatch(authPage, /could not create the account/);
    // Loading placeholders: mirrored uploads carry a ThumbHash that the UI
    // decodes into a blurred preview instead of an empty grey tile.
    const serverObjectStorage = await fs.readFile(path.join(rootDir, 'server/objectStorage.js'), 'utf8');
    const thumbhashSource = await fs.readFile(path.join(rootDir, 'src/editor/thumbhash.ts'), 'utf8');
    const photoThumbSource = await fs.readFile(path.join(rootDir, 'src/ui/PhotoThumb.tsx'), 'utf8');
    const magazinePreviewSource = await fs.readFile(path.join(rootDir, 'src/components/MagazinePreview.tsx'), 'utf8');
    assert.match(serverObjectStorage, /fmt', 'thumbhash'/);
    assert.match(serverObjectStorage, /thumbhash/);
    assert.match(serverApp, /resources\.placeholder/);
    assert.match(thumbhashSource, /thumbHashToDataURL/);
    assert.match(photoThumbSource, /photo-thumb__preview/);
    assert.match(magazinePreviewSource, /asset-frame__preview/);
    assert.match(styles, /\.photo-thumb__preview/);
    assert.match(styles, /\.asset-frame__preview/);
    // Guided studio: photo-first entry, count-based layout filter, per-page copy.
    const guidedStudio = await fs.readFile(path.join(rootDir, 'src/routes/editor/guided/GuidedStudio.tsx'), 'utf8');
    const guidedModel = await fs.readFile(path.join(rootDir, 'src/routes/editor/guided/guidedModel.ts'), 'utf8');
    const layoutThumb = await fs.readFile(path.join(rootDir, 'src/components/LayoutThumbnail.tsx'), 'utf8');
    assert.match(guidedModel, /recommendTemplates/);
    assert.match(guidedModel, /function suggestCombinations/);
    assert.match(guidedModel, /templatesForSlotCount/);
    assert.match(guidedModel, /rankTemplatesForPhotos/);
    assert.match(guidedModel, /photoOrientation/);
    assert.match(guidedModel, /buildGuidedPages/);
    // The old recursive enumerator froze the tab on large selections.
    assert.doesNotMatch(guidedModel, /function compositions/);
    // The studio is a full-screen workspace, not a dialog.
    assert.match(guidedStudio, /guided-screen/);
    assert.doesNotMatch(guidedStudio, /ai-dialog-overlay/);
    assert.match(guidedStudio, /guided-results/);
    // Chapter names are per arranged card, and remove controls are square icons.
    assert.match(guidedStudio, /guided-result-card__section/);
    assert.match(guidedStudio, /guided-icon-button/);
    assert.match(guidedStudio, /Swap photos/);
    assert.match(guidedStudio, /Swap template/);
    assert.match(guidedStudio, /guided-inline-picker/);
    assert.match(guidedStudio, /guided-orientation/);
    assert.match(guidedStudio, /guided-masonry/);
    assert.match(guidedStudio, /guided-field__control/);
    assert.match(guidedStudio, /guided-copy-status/);
    assert.doesNotMatch(guidedStudio, /guided-results__section/);
    assert.match(guidedStudio, /guided-pool/);
    assert.match(guidedStudio, /togglePoolItem/);
    assert.match(guidedStudio, /Write with AI/);
    assert.match(guidedStudio, /ai-library-item__importing/);
    // The cover is positional: the first arranged page is the cover, and no
    // photo can be marked "as cover" any more.
    assert.doesNotMatch(guidedStudio, /coverIds|Set as cover|is-cover/);
    assert.match(guidedStudio, /openingTemplateFor/);
    // Adding photos leads with a real button row, and copy sends no pixels.
    assert.match(guidedStudio, /guided-import/);
    assert.match(guidedStudio, /ensureAiProfiles/);
    assert.doesNotMatch(guidedStudio, /dataUrl/);
    // Dragging reorders during dragover, so the gap is the drop position.
    assert.match(guidedStudio, /handlePageDragOver/);
    assert.match(guidedStudio, /data-page-id/);
    // The copy request carries the real page geometry, and navigating back to
    // the photos step must not throw away copy the model already wrote.
    assert.match(guidedStudio, /pageFrameBoxes/);
    assert.match(guidedStudio, /mergeGuidedCopyPages/);
    assert.doesNotMatch(guidedStudio, /setCopyPages\(buildGuidedPages/);
    assert.match(layoutThumb, /export function pageFrameBoxes/);
    const aiArrangeSource = await fs.readFile(path.join(rootDir, 'src/routes/editor/AiArrangeDialog.tsx'), 'utf8');
    // Arrangement starts from the pages the project already holds, with an
    // explicit choice of what to adjust.
    assert.match(aiArrangeSource, /existingPages/);
    assert.match(aiArrangeSource, /adjustMode/);
    assert.match(aiArrangeSource, /ADJUST_SCOPE_OPTIONS/);
    assert.match(serverAi, /function describeCopyLayout/);
    assert.match(serverAi, /function copyFieldBudget/);
    assert.match(serverAi, /function buildExistingLayoutGuide/);
    assert.match(styles, /\.ai-adjust \{/);
    // Row actions use the control radius; a circle read as a different control
    // family (the account delete button was round while everything else was a
    // rounded rectangle).
    const iconButtonRule = styles.match(/\.button--icon \{[^}]*\}/)?.[0] ?? '';
    assert.match(iconButtonRule, /border-radius: var\(--control-radius\)/);
    // One shared style per role: dialogs, badges, uppercase labels and
    // headings come from tokens instead of per-surface numbers.
    assert.match(styles, /--heading-dialog: 1\.35rem/);
    assert.match(styles, /\.panel-tag,\s*\.admin-pill \{/);
    assert.match(styles, /\.ai-dialog \{[^}]*border-radius: var\(--dialog-radius\)/);
    assert.match(styles, /\.editor-stack-field__label \{[^}]*font-size: var\(--label-font\)/);
    const closeButtonSource = await fs.readFile(path.join(rootDir, 'src/ui/CloseIconButton.tsx'), 'utf8');
    assert.match(closeButtonSource, /button button--ghost button--icon close-icon-button/);
    // Filter chips share one selected treatment, and the guided/close glyph
    // hooks no longer carry their own button surface.
    assert.match(styles, /\.editor-filter-chip\.is-active,\s*\n\.ai-style-pill\.is-active \{/);
    assert.doesNotMatch(styles, /\.guided-icon-button \{[^}]*border-radius/);
    assert.doesNotMatch(styles, /\.layout-editor-close \{[^}]*border-radius/);
    // Copy is a cancellable, polled job: a synchronous answer outlived the
    // proxy and surfaced as a bare error with no message.
    assert.match(serverApp, /app\.get\('\/api\/ai\/copy\/:jobId'/);
    assert.match(guidedStudio, /cancelCopy/);
    assert.match(photoThumbSource, /fallbackSrc/);
    const assetResourcesSource = await fs.readFile(path.join(rootDir, 'src/editor/assetResources.ts'), 'utf8');
    assert.match(assetResourcesSource, /export function getAssetThumbFallback/);
    assert.match(editorPage, /GuidedStudio/);
    assert.match(editorPage, /EditorProjectPrimaryPanel/);
    assert.match(editorPage, /hasStoredDraftProject/);
    assert.match(editorPage, /layoutSlotFilter/);
    // Leaving with unsaved work must prompt before the tab closes.
    assert.match(editorPage, /beforeunload/);
    assert.match(styles, /\.guided-screen/);
    assert.match(styles, /\.guided-results/);
    assert.match(styles, /\.editor-panel--project-primary/);
    assert.match(styles, /\.layout-filter/);
    const marqueeGrid = await fs.readFile(path.join(rootDir, 'src/ui/MarqueeGrid.tsx'), 'utf8');
    // The rectangle must not re-render the photo grid on every pointer move.
    assert.match(marqueeGrid, /requestAnimationFrame/);
    assert.doesNotMatch(marqueeGrid, /setRect/);
    assert.match(serverAi, /generatePageCopy/);
    // Copy must stay grounded in the photos instead of describing the layout.
    assert.match(serverAi, /META_COPY_PATTERN/);
    assert.match(serverAi, /你上一条回复写成了关于排版/);
    assert.match(guidedStudio, /buildPhotoContext/);
    // Copy is text-only in the guided studio: the description is written when
    // the photo is selected and the request never carries image data. The
    // server keeps its image fallback for other clients.
    assert.doesNotMatch(guidedStudio, /imageBudget|readCachedThumbnail|createThumbnail/);
    assert.match(guidedStudio, /per photo has a description|ensureAiProfiles/);
    assert.match(serverAi, /MAX_COPY_IMAGES = 6/);
    assert.match(guidedStudio, /label: ''/);
    assert.match(guidedStudio, /Upload photographs, shape the sequence page by page/);
    // The photo-to-folio flow: selected-but-loading photos count, used photos
    // fold away, auto-arrange reads orientation/AI tags, copy edits survive a
    // write in flight, and per-page style controls mirror the main editor.
    const editorLimits = await fs.readFile(path.join(rootDir, 'src/editor/limits.ts'), 'utf8');
    assert.match(editorLimits, /PROJECT_ASSET_LIMIT = 50\b/);
    assert.match(serverApp, /DEFAULT_MAX_ASSET_COUNT = 50;/);
    assert.match(guidedModel, /planAutoArrangePages/);
    assert.match(guidedModel, /templatesForSwap/);
    assert.match(guidedStudio, /planAutoArrangePages/);
    assert.match(guidedStudio, /pendingSelectedAssets/);
    assert.match(guidedStudio, /guided-used__toggle/);
    assert.match(guidedStudio, /clearSampleCopy/);
    assert.match(guidedStudio, /applyPendingCopy/);
    assert.match(guidedStudio, /copySnapshotRef/);
    assert.match(guidedStudio, /is-ai-filled/);
    assert.match(guidedStudio, /button--ai/);
    assert.match(guidedStudio, /guided-color-popover/);
    assert.match(guidedStudio, /guided-radius-control/);
    assert.match(guidedStudio, /hasStoredGuidedDraft/);
    assert.match(guidedStudio, /historyRef/);
    assert.match(guidedStudio, /applyHistoryState/);
    assert.match(guidedStudio, /guided-preview-dialog/);
    assert.match(guidedStudio, /guided-upload-retry/);
    assert.match(guidedStudio, /MagazinePreview/);
    // Sharing must save + publish explicitly, surface failures and confirm
    // destructive link rotation; saving alone leaves a folio private.
    const persistenceSource = await fs.readFile(path.join(rootDir, 'src/routes/editor/projectPersistence.ts'), 'utf8');
    assert.match(persistenceSource, /export type SaveProjectResult/);
    assert.match(persistenceSource, /rotateShare/);
    assert.match(persistenceSource, /shareError/);
    assert.doesNotMatch(persistenceSource, /if \(!projectRecord && !shareCreated\)/);
    assert.match(editorPage, /editor-share-error/);
    assert.match(editorPage, /performShare/);
    assert.match(editorPage, /handleCopyWithLatestSave/);
    assert.match(editorPage, /Regenerate the public share link\?/);
    assert.match(editorPage, /setTemplatePacksOpen\(true\)/);
    assert.match(editorPage, /handleSaveRequest/);
    const worksChooserSource = await fs.readFile(path.join(rootDir, 'src/routes/editor/EditorWorksChooser.tsx'), 'utf8');
    assert.match(worksChooserSource, /New folio/);
    assert.match(worksChooserSource, /six-page starter sequence/);
    const contentSidebarSource = await fs.readFile(path.join(rootDir, 'src/routes/editor/EditorContentSidebar.tsx'), 'utf8');
    assert.match(contentSidebarSource, /Clear frame/);
    assert.match(contentSidebarSource, /Remove placements/);
    assert.match(contentSidebarSource, /Reset crop/);
    assert.doesNotMatch(contentSidebarSource, /t\('Clear all'\)/);
    assert.match(contentSidebarSource, /aria-label=\{t\('Move photo up'\)\}/);
    assert.match(styles, /\.editor-share-error \{/);
    // Round 15: social previews, reader controls, offline recovery, clipboard.
    assert.match(serverApp, /injectShareDocumentMeta/);
    assert.match(serverApp, /buildShareDocumentMeta/);
    assert.match(serverApp, /\/project\/:shareId\/cover\.jpg/);
    assert.match(serverApp, /noindex/);
    const readerChromeSource = await fs.readFile(path.join(rootDir, 'src/routes/IssueViewChrome.tsx'), 'utf8');
    assert.match(readerChromeSource, /CopyLinkButton/);
    assert.match(readerChromeSource, /Go to page/);
    assert.match(readerChromeSource, /Open editor/);
    assert.match(readerChromeSource, /Back to FinalFolio/);
    const readerShellSource = await fs.readFile(path.join(rootDir, 'src/routes/IssueViewShellStates.tsx'), 'utf8');
    assert.match(readerShellSource, /onRetry/);
    const lifecycleSource = await fs.readFile(path.join(rootDir, 'src/routes/editor/useEditorProjectLifecycle.ts'), 'utf8');
    assert.match(lifecycleSource, /addEventListener\('online'/);
    const onlineHookSource = await fs.readFile(path.join(rootDir, 'src/ui/useOnlineStatus.ts'), 'utf8');
    assert.match(onlineHookSource, /navigator\.onLine/);
    const clipboardSource = await fs.readFile(path.join(rootDir, 'src/ui/clipboard.ts'), 'utf8');
    assert.match(clipboardSource, /copyTextToClipboard/);
    assert.match(persistenceSource, /copyTextToClipboard/);
    const fontsSource = await fs.readFile(path.join(rootDir, 'src/editor/fonts.ts'), 'utf8');
    assert.match(fontsSource, /englishLabel: 'Default'/);
    const readmeRobots = await fs.readFile(path.join(rootDir, 'public/robots.txt'), 'utf8');
    assert.match(readmeRobots, /Disallow: \/editor/);
    assert.match(styles, /\.issue-view-jump \{/);
    // Round 16: local privacy, fullscreen fallback, API cache policy, dead prefs.
    const storageSource = await fs.readFile(path.join(rootDir, 'src/editor/storage.ts'), 'utf8');
    assert.match(storageSource, /clearLocalEditorData/);
    assert.match(storageSource, /finalfolio-guided-draft-v1:/);
    const apiSource = await fs.readFile(path.join(rootDir, 'src/editor/api.ts'), 'utf8');
    assert.match(apiSource, /await clearLocalEditorData\(\)/);
    assert.match(serverApp, /app\.use\('\/api', \(_request, response, next\) => \{[\s\S]*?Cache-Control[\s\S]*?no-store/);
    const readerLayoutSource = await fs.readFile(path.join(rootDir, 'src/routes/useIssueViewLayout.ts'), 'utf8');
    assert.match(readerLayoutSource, /cssFullscreenActive/);
    assert.match(readerLayoutSource, /enteredDocumentFullscreen/);
    assert.match(readerChromeSource, /issue-view-mobile-fullscreen/);
    assert.match(editorPage, /preferredPageTheme/);
    assert.match(editorPage, /appliedDefaultThemeRef/);
    const templateStateSource = await fs.readFile(path.join(rootDir, 'src/routes/editor/useEditorTemplateState.ts'), 'utf8');
    assert.match(templateStateSource, /accountPreferences/);
    const overviewSource = await fs.readFile(path.join(rootDir, 'src/routes/account/AccountOverviewPanel.tsx'), 'utf8');
    assert.match(overviewSource, /Page tone/);
    assert.match(serverApp, /cover\.jpg\?v=/);
    assert.match(styles, /\.guided-preview-dialog \{/);
    assert.match(styles, /\.magazine-sheet--guided-preview \{/);
    assert.match(styles, /\.guided-upload-retry \{/);
    assert.match(guidedStudio, /signedIn/);
    assert.match(styles, /\.button--ai \{/);
    assert.match(styles, /\.guided-field\.is-ai-filled/);
    assert.match(styles, /\.guided-text-card\[class\*=/);
    assert.match(styles, /\.guided-guest-banner/);
    assert.match(styles, /\.editor-guest-banner/);
    const homePageSource = await fs.readFile(path.join(rootDir, 'src/routes/HomePage.tsx'), 'utf8');
    assert.match(homePageSource, /!session \? \(/);
    const siteHeaderSource = await fs.readFile(path.join(rootDir, 'src/components/SitePageHeader.tsx'), 'utf8');
    assert.match(siteHeaderSource, /getUserPrimaryIdentity/);
    assert.match(siteHeaderSource, /site-page-header__identity/);
    assert.match(styles, /\.site-page-header__identity \{/);
    const guidedAiPreAnalysis = await fs.readFile(path.join(rootDir, 'src/editor/aiPreAnalysis.ts'), 'utf8');
    assert.match(guidedAiPreAnalysis, /setAiFeaturesEnabled/);
    assert.match(serverApp, /\/api\/ai\/copy/);
    // New templates must be usable end to end: project sanitizer, planner, CSS.
    assert.match(serverApp, /plate: \['hero'\]/);
    assert.match(serverAi, /plate: \{/);
    assert.match(styles, /\.magazine-plate/);
    assert.match(styles, /\.guided-inline-picker/);
    // Bleed / Contrast / Band / Strip are wired through every layer too.
    assert.match(serverApp, /bleed: \['hero'\]/);
    assert.match(serverApp, /contrast: \['wide', 'lead'\]/);
    assert.match(serverApp, /band: \['hero', 'left', 'right'\]/);
    assert.match(serverApp, /strip: \['lead', 'a', 'b', 'c'\]/);
    assert.match(serverApp, /quintet: \['a', 'b', 'c', 'd', 'e'\]/);
    assert.match(serverApp, /hexa: \['a', 'b', 'c', 'd', 'e', 'f'\]/);
    assert.match(serverApp, /overlay: \['hero'\]/);
    assert.match(serverApp, /poster: \['hero'\]/);
    assert.match(serverApp, /cameo: \['hero', 'inset'\]/);
    assert.match(serverAi, /bleed: \{/);
    assert.match(serverAi, /strip: \{/);
    assert.match(styles, /\.magazine-bleed/);
    assert.match(styles, /\.magazine-contrast/);
    assert.match(styles, /\.magazine-band/);
    assert.match(styles, /\.magazine-strip/);
    assert.match(guidedModel, /bleed:/);
    assert.match(guidedModel, /strip:/);
    assert.match(guidedModel, /quintet:/);
    assert.match(guidedModel, /hexa:/);
    assert.match(serverAi, /quintet: \{/);
    assert.match(serverAi, /hexa: \{/);
    assert.match(styles, /\.magazine-quintet/);
    assert.match(styles, /\.magazine-hexa/);
    assert.match(guidedStudio, /GuidedStudio/);
    // Both photo studios stop at the project asset ceiling before uploading.
    assert.match(editorPage, /handleUploadFilesForStudio/);
    assert.equal(
      (editorPage.match(/onUploadPhotos=\{handleUploadFilesForStudio\}/g) ?? []).length,
      2,
    );
    // Every frame gap on a page — and every gutter in a layout schematic —
    // resolves from the same token, so horizontal and vertical spacing match.
    assert.match(styles, /\.layout-thumb__svg/);
    assert.match(styles, /container-type: inline-size/);
    assert.match(styles, /grid-auto-rows: 1px/);
    assert.match(styles, /margin-bottom: var\(--guided-gutter\)/);
    assert.match(guidedStudio, /const row = 1;/);
    // The four-up schematic must still read as a grid after the stagger work.
    assert.match(layoutThumb, /case 'grid'/);
    assert.match(layoutThumb, /const CONTENT = \{ x: 16, y: 26, w: 178, h: 248 \}/);
    // Arranged pages: order is editable and the swap row holds the chapter box.
    assert.match(guidedStudio, /function moveArrangedPage/);
    assert.match(guidedStudio, /Move page earlier/);
    assert.match(guidedStudio, /Move page later/);
    assert.match(styles, /\.guided-result-card__section \{[\s\S]*?flex: 1 1 150px/);
    // Template redesigns: copy sits in header/footer bands only.
    assert.match(preview, /magazine-contact__frames/);
    assert.match(preview, /magazine-contact__cell--b/);
    assert.match(preview, /magazine-mosaic__header/);
    assert.match(preview, /magazine-mosaic__footer/);
    assert.match(preview, /magazine-band__aside/);
    assert.match(styles, /\.magazine-contact__col--left/);
    assert.match(styles, /\.magazine-contact__cell--a,\s*\.magazine-contact__cell--d \{\s+aspect-ratio: 1;/);
    assert.match(styles, /\.magazine-plate__copy \{[\s\S]*?border-bottom-right-radius: var\(--page-frame-radius\)/);
    assert.doesNotMatch(styles, /\.magazine-triptych__footer \{[\s\S]{0,200}?border-top: 1px solid/);
    assert.match(security, /issueCaptcha/);
    assert.match(security, /consumeRateLimit/);
    assert.match(security, /Captcha answer is incorrect\./);
    assert.match(readme, /uploads:manage/);
    assert.match(manageUploads, /Dry run only\./);
    assert.match(distIndex, /FinalFolio/);
  });

  await runCheck('UnAlbum OAuth uses PKCE and persists rotated refresh tokens', async () => {
    const previousEnv = {
      baseUrl: process.env.FINALFOLIO_UNALBUM_BASE_URL,
      clientId: process.env.FINALFOLIO_UNALBUM_CLIENT_ID,
      clientSecret: process.env.FINALFOLIO_UNALBUM_CLIENT_SECRET,
      scopes: process.env.FINALFOLIO_UNALBUM_SCOPES,
    };
    process.env.FINALFOLIO_UNALBUM_BASE_URL = 'https://unalbum.com';
    process.env.FINALFOLIO_UNALBUM_CLIENT_ID = 'finalfolio';
    delete process.env.FINALFOLIO_UNALBUM_CLIENT_SECRET;
    process.env.FINALFOLIO_UNALBUM_SCOPES = 'profile email photos.read';

    try {
      const requests = [];
      const jsonResponse = (status, payload, headers = {}) =>
        new Response(JSON.stringify(payload), {
          status,
          headers: { 'content-type': 'application/json', ...headers },
        });
      let failNextConnect = true;
      const fakeFetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : String(input);
        const headers = init.headers ?? {};
        requests.push({ url, method: init.method ?? 'GET', body: init.body ? String(init.body) : '', headers });
        if (url.endsWith('/oauth/token')) {
          if (failNextConnect) {
            // Simulate the slow cold connection seen against unalbum.com: no
            // request reaches the server, so one retry must succeed.
            failNextConnect = false;
            const error = new TypeError('fetch failed');
            error.cause = { code: 'UND_ERR_CONNECT_TIMEOUT' };
            throw error;
          }
          return jsonResponse(200, {
            access_token: 'access-2',
            refresh_token: 'refresh-2',
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'profile email photos.read',
          });
        }
        if (url.includes('/api/v1/me/photos')) {
          if (headers.authorization === 'Bearer access-old') {
            return jsonResponse(401, { error: { code: 'unauthorized', message: 'expired' } });
          }
          return jsonResponse(200, {
            photos: [
              {
                id: 'photo-1',
                filename: 'a.jpg',
                name: 'A',
                analysis: { status: 'ready', description: '山谷', tags: ['山'] },
                // Relative variant URLs must resolve against the API origin.
                variants: { thumb: { url: '/files/photo-1.webp' } },
              },
            ],
            nextCursor: null,
          });
        }
        throw new Error(`Unexpected UnAlbum request: ${url}`);
      };

      const store = createUnalbumStore({ dataRoot: path.join(tempDir, 'unalbum-check'), fetchImpl: fakeFetch });
      const { authorizeUrl, state } = await store.startAuthorization({
        intent: 'bind',
        userId: 'user-unalbum',
        publicOrigin: 'https://finalfolio.com',
      });
      const authorize = new URL(authorizeUrl);
      assert.equal(`${authorize.origin}${authorize.pathname}`, 'https://unalbum.com/oauth/authorize');
      assert.equal(authorize.searchParams.get('client_id'), 'finalfolio');
      assert.equal(authorize.searchParams.get('redirect_uri'), 'https://finalfolio.com/api/unalbum/callback');
      assert.equal(authorize.searchParams.get('response_type'), 'code');
      assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(authorize.searchParams.get('scope'), 'profile email photos.read');
      assert.equal(authorize.searchParams.get('state'), state);
      assert.ok((authorize.searchParams.get('code_challenge') ?? '').length >= 43);

      // State is single-use and expires from disk.
      assert.ok(await store.consumeState(state));
      assert.equal(await store.consumeState(state), null);

      await store.writeBinding('user-unalbum', {
        account: { id: '42', username: 'lumen', displayName: '', avatarUrl: '' },
        accessToken: 'access-old',
        refreshToken: 'refresh-1',
        expiresAt: new Date(Date.now() + 10_000).toISOString(),
      });
      const page = await store.listPhotosForUser('user-unalbum', {});
      assert.equal(page.photos[0].id, 'photo-1');
      assert.equal(page.photos[0].analysis.description, '山谷');
      assert.equal(page.photos[0].variants.thumb.url, 'https://unalbum.com/files/photo-1.webp');

      const binding = await store.readBinding('user-unalbum');
      assert.equal(binding.accessToken, 'access-2');
      assert.equal(binding.refreshToken, 'refresh-2');
      const tokenRequests = requests.filter((request) => request.url.endsWith('/oauth/token'));
      assert.equal(tokenRequests.length, 2);
      assert.match(tokenRequests[0].body, /grant_type=refresh_token/);
      assert.match(tokenRequests[0].body, /refresh_token=refresh-1/);
      assert.match(tokenRequests[0].body, /client_id=finalfolio/);
      assert.doesNotMatch(tokenRequests[0].body, /client_secret/);

      // A dead refresh token deletes the binding instead of looping forever.
      const deadStore = createUnalbumStore({
        dataRoot: path.join(tempDir, 'unalbum-dead'),
        fetchImpl: async (input) => {
          const url = typeof input === 'string' ? input : String(input);
          if (url.endsWith('/oauth/token')) {
            return jsonResponse(400, { error: { code: 'invalid_grant', message: 'revoked' } });
          }
          return jsonResponse(401, { error: { code: 'unauthorized', message: 'expired' } });
        },
      });
      await deadStore.writeBinding('user-dead', {
        account: { id: '7', username: 'gone', displayName: '', avatarUrl: '' },
        accessToken: 'access-old',
        refreshToken: 'refresh-revoked',
        expiresAt: new Date(Date.now() + 10_000).toISOString(),
      });
      await assert.rejects(
        () => deadStore.listPhotosForUser('user-dead', {}),
        (error) => error.code === 'unalbum_reconnect',
      );
      assert.equal(await deadStore.readBinding('user-dead'), null);
    } finally {
      for (const [key, value] of [
        ['FINALFOLIO_UNALBUM_BASE_URL', previousEnv.baseUrl],
        ['FINALFOLIO_UNALBUM_CLIENT_ID', previousEnv.clientId],
        ['FINALFOLIO_UNALBUM_CLIENT_SECRET', previousEnv.clientSecret],
        ['FINALFOLIO_UNALBUM_SCOPES', previousEnv.scopes],
      ]) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  await runCheck('UnAlbum import stores the photo, keeps analysis, dedupes and serves previews', async () => {
    const previousEnv = {
      baseUrl: process.env.FINALFOLIO_UNALBUM_BASE_URL,
      clientId: process.env.FINALFOLIO_UNALBUM_CLIENT_ID,
      clientSecret: process.env.FINALFOLIO_UNALBUM_CLIENT_SECRET,
      storage: process.env.FINALFOLIO_UNALBUM_STORAGE_ORIGINS,
    };
    const image = await fs.readFile(path.join(rootDir, 'public/icon-192.png'));
    const fakePhoto = (id, name) => ({
      id,
      filename: `${id}.jpg`,
      name,
      width: 1600,
      height: 1067,
      analysis: { status: 'ready', description: '晨雾中的山谷', tags: ['山谷', '晨雾'] },
      variants: {
        original: { url: `http://127.0.0.1:${fakePort}/file.png`, bytes: image.length, mimeType: 'image/png' },
        preview: { url: `http://127.0.0.1:${fakePort}/file-preview.png` },
        thumb: { url: `http://127.0.0.1:${fakePort}/file-thumb.png` },
      },
    });
    let singlePhotoFails = false;
    const fake = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const json = (status, payload) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(payload));
      };
      if (url.pathname === '/api/v1/me/photos') {
        return json(200, { photos: [fakePhoto('p1', '山谷照片'), fakePhoto('p2', '海面照片')], nextCursor: null });
      }
      if (url.pathname.startsWith('/api/v1/me/photos/')) {
        if (singlePhotoFails) {
          return json(500, { error: { code: 'unavailable' } });
        }
        const id = url.pathname.split('/').pop();
        return json(200, { photo: fakePhoto(id, id === 'p2' ? '海面照片' : '山谷照片') });
      }
      if (url.pathname.startsWith('/file')) {
        response.writeHead(200, { 'content-type': 'image/png', 'content-length': image.length });
        response.end(image);
        return;
      }
      json(404, { error: { code: 'not_found' } });
    });
    await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
    const fakePort = fake.address().port;

    process.env.FINALFOLIO_UNALBUM_BASE_URL = `http://127.0.0.1:${fakePort}`;
    process.env.FINALFOLIO_UNALBUM_CLIENT_ID = 'finalfolio';
    delete process.env.FINALFOLIO_UNALBUM_CLIENT_SECRET;
    delete process.env.FINALFOLIO_UNALBUM_STORAGE_ORIGINS;

    const importRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-unalbum-import-'));
    const apiApp = createApp({ dataRoot: importRoot, distDir: path.join(rootDir, 'dist'), port: 0 });
    const server = await apiApp.start();
    try {
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const user = await apiApp.authStore.createUser(
        { email: 'ua-import@example.com', password: 'Password123!' },
        { acceptCurrentTerms: true, termsAcceptedLanguage: 'en' },
      );
      const verification = await apiApp.authStore.issueVerificationToken(user.id);
      await apiApp.authStore.verifyUserWithToken(verification.id);
      const session = await apiApp.authStore.createSession(user.id);
      const cookie = `finalfolio_session=${session.id}`;
      await apiApp.unalbumStore.writeBinding(user.id, {
        account: { id: '42', username: 'lumen', displayName: '', avatarUrl: '' },
        accessToken: 'token-1',
        refreshToken: 'refresh-1',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      });

      const importOnce = async (ids = ['p1']) => {
        const response = await fetch(`${baseUrl}/api/unalbum/import`, {
          method: 'POST',
          headers: { cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ ids }),
        });
        assert.equal(response.status, 201);
        return response.json();
      };

      const first = await importOnce();
      const asset = first.assets[0];
      assert.ok(asset);
      assert.equal(asset.unalbumId, 'p1');
      assert.deepEqual(asset.analysis.tags, ['山谷', '晨雾']);
      assert.match(asset.src, /^\/uploads\//);

      // Clicking the same remote tile twice must return the same local asset.
      const second = await importOnce();
      assert.equal(second.assets[0].id, asset.id);

      // A gallery list primes the metadata cache; importing from it must work
      // even when UnAlbum's single-photo endpoint is unavailable.
      const listResponse = await fetch(`${baseUrl}/api/unalbum/photos`, { headers: { cookie } });
      assert.equal(listResponse.status, 200);
      singlePhotoFails = true;
      const cachedImport = await importOnce(['p2']);
      assert.equal(cachedImport.assets[0].unalbumId, 'p2');
      assert.deepEqual(cachedImport.assets[0].analysis.tags, ['山谷', '晨雾']);

      const thumb = await fetch(`${baseUrl}/api/unalbum/thumb/p1`, { headers: { cookie } });
      assert.equal(thumb.status, 200);
      assert.match(thumb.headers.get('content-type') ?? '', /^image\//);
      assert.equal((await thumb.arrayBuffer()).byteLength, image.length);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await new Promise((resolve) => fake.close(resolve));
      await fs.rm(importRoot, { recursive: true, force: true });
      for (const [key, value] of [
        ['FINALFOLIO_UNALBUM_BASE_URL', previousEnv.baseUrl],
        ['FINALFOLIO_UNALBUM_CLIENT_ID', previousEnv.clientId],
        ['FINALFOLIO_UNALBUM_CLIENT_SECRET', previousEnv.clientSecret],
        ['FINALFOLIO_UNALBUM_STORAGE_ORIGINS', previousEnv.storage],
      ]) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  await runCheck('UnAlbum sign-in creates an account even without an email address', async () => {
    const previousEnv = {
      baseUrl: process.env.FINALFOLIO_UNALBUM_BASE_URL,
      clientId: process.env.FINALFOLIO_UNALBUM_CLIENT_ID,
      clientSecret: process.env.FINALFOLIO_UNALBUM_CLIENT_SECRET,
      storage: process.env.FINALFOLIO_UNALBUM_STORAGE_ORIGINS,
    };

    // UnAlbum may share only a profile: the `email` scope can still yield no
    // address, and that must not block sign-in.
    const profile = { id: 'ua-quiet', username: 'quiet', displayName: 'Quiet Studio' };
    const fake = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const json = (payload) => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(payload));
      };
      if (url.pathname === '/oauth/token') {
        return json({
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          expires_in: 3600,
          scope: 'profile email photos.read',
          token_type: 'Bearer',
        });
      }
      if (url.pathname === '/api/v1/me') {
        return json({ user: profile });
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'not_found' } }));
    });
    await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
    const fakePort = fake.address().port;

    process.env.FINALFOLIO_UNALBUM_BASE_URL = `http://127.0.0.1:${fakePort}`;
    process.env.FINALFOLIO_UNALBUM_CLIENT_ID = 'finalfolio';
    delete process.env.FINALFOLIO_UNALBUM_CLIENT_SECRET;
    delete process.env.FINALFOLIO_UNALBUM_STORAGE_ORIGINS;

    const noEmailRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-unalbum-noemail-'));
    const apiApp = createApp({ dataRoot: noEmailRoot, distDir: path.join(rootDir, 'dist'), port: 0 });
    const server = await apiApp.start();
    try {
      const baseUrl = `http://127.0.0.1:${server.address().port}`;

      const signInWithUnalbum = async () => {
        const { state } = await apiApp.unalbumStore.startAuthorization({
          intent: 'login',
          publicOrigin: baseUrl,
          returnTo: '/editor',
        });
        const response = await fetch(
          `${baseUrl}/api/unalbum/callback?state=${encodeURIComponent(state)}&code=test-code`,
          { redirect: 'manual' },
        );
        assert.equal(response.status, 302);
        return response;
      };

      const first = await signInWithUnalbum();
      assert.match(first.headers.get('location') ?? '', /\/editor$/);
      assert.match(first.headers.get('set-cookie') ?? '', /finalfolio_session=/);

      const created = (await apiApp.authStore.listUsers())[0];
      assert.ok(created, 'the callback created an account');
      assert.equal(created.email, '');
      assert.equal(created.unalbumId, 'ua-quiet');
      assert.equal(created.username, 'quiet');
      assert.equal(created.status, 'active');
      assert.ok(created.emailVerifiedAt, 'OAuth accounts are created already verified');

      // The same UnAlbum identity must resolve to the same FinalFolio account.
      await signInWithUnalbum();
      const afterRepeat = await apiApp.authStore.listUsers();
      assert.equal(afterRepeat.length, 1);
      assert.equal(afterRepeat[0].id, created.id);

      // Address lookups treat a missing or malformed value as "no match"
      // rather than an error, so an email-less account never breaks them.
      assert.equal(await apiApp.authStore.findUserByEmail(''), null);
      assert.equal(await apiApp.authStore.findUserByEmail('not-an-address'), null);
      assert.equal((await apiApp.authStore.findUserByUnalbumId('ua-quiet'))?.id, created.id);

      // An address that already belongs to a password account keeps winning:
      // linking UnAlbum must not create a second copy of the same person.
      const owner = await apiApp.authStore.createUser(
        { email: 'shared@example.com', password: 'Password123!' },
        { acceptCurrentTerms: true, termsAcceptedLanguage: 'en' },
      );
      profile.id = 'ua-shared';
      profile.email = 'shared@example.com';
      await signInWithUnalbum();
      const afterLink = await apiApp.authStore.listUsers();
      assert.equal(afterLink.length, 2);
      const linkedOwner = afterLink.find((user) => user.id === owner.id);
      assert.ok(linkedOwner);
      assert.equal(linkedOwner.email, 'shared@example.com');
      assert.equal(linkedOwner.unalbumId, 'ua-shared');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await new Promise((resolve) => fake.close(resolve));
      await fs.rm(noEmailRoot, { recursive: true, force: true });
      for (const [key, value] of [
        ['FINALFOLIO_UNALBUM_BASE_URL', previousEnv.baseUrl],
        ['FINALFOLIO_UNALBUM_CLIENT_ID', previousEnv.clientId],
        ['FINALFOLIO_UNALBUM_CLIENT_SECRET', previousEnv.clientSecret],
        ['FINALFOLIO_UNALBUM_STORAGE_ORIGINS', previousEnv.storage],
      ]) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  await runCheck('AI page copy writes text for pages that are already laid out', async () => {
    const copyRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-ai-copy-validate-'));
    const apiApp = createApp({ dataRoot: copyRoot, distDir: path.join(rootDir, 'dist'), port: 0 });
    const server = await apiApp.start();
    try {
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const user = await apiApp.authStore.createUser(
        { email: 'ai-copy@example.com', password: 'Password123!' },
        { acceptCurrentTerms: true, termsAcceptedLanguage: 'en' },
      );
      const verification = await apiApp.authStore.issueVerificationToken(user.id);
      await apiApp.authStore.verifyUserWithToken(verification.id);
      const session = await apiApp.authStore.createSession(user.id);
      const cookie = `finalfolio_session=${session.id}`;

      let received = null;
      apiApp.aiStore.generatePageCopy = async ({ pages }) => {
        received = pages;
        return {
          pages: pages.map((_page, index) => ({ title: `Copy ${index + 1}`, deck: 'Deck copy' })),
          providerName: 'Mock AI',
        };
      };

      const body = {
        brief: '江南梅雨季',
        pages: [
          {
            label: 'Cover',
            template: 'cover',
            templateLabel: 'Cover',
            slotCount: 1,
            fields: ['title', 'deck'],
            frames: [{ slot: 'hero', w: 178, h: 210, share: 0.74 }],
            photos: [{ name: 'a.jpg', description: '', tags: [], slot: 'hero' }],
          },
          { label: 'Page 2', templateLabel: 'Diptych', slotCount: 2, fields: ['title', 'body'], photos: [] },
        ],
      };
      const unauthorized = await fetch(`${baseUrl}/api/ai/copy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(unauthorized.status, 401);

      const response = await fetch(`${baseUrl}/api/ai/copy`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      // Copy answers through a job: holding the request open outran the proxy
      // and came back as an empty 524.
      assert.equal(response.status, 202);
      const started = await response.json();
      assert.ok(started.jobId, 'the copy job must return its id');

      let payload = null;
      for (let attempt = 0; attempt < 100 && !payload; attempt += 1) {
        const poll = await fetch(`${baseUrl}/api/ai/copy/${encodeURIComponent(started.jobId)}`, {
          headers: { cookie },
        });
        assert.equal(poll.status, 200);
        const state = await poll.json();
        if (state.status === 'succeeded') {
          payload = state.result;
        } else if (state.status === 'failed') {
          assert.fail(`copy job failed: ${state.error}`);
        } else {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
      assert.ok(payload, 'the copy job should finish');
      assert.equal(payload.providerName, 'Mock AI');
      assert.equal(payload.pages.length, 2);
      assert.equal(payload.pages[0].title, 'Copy 1');
      assert.equal(received?.length, 2);
      assert.equal(received?.[1]?.templateLabel, 'Diptych');
      // The layout facts the writer needs reach the server: template id, image
      // boxes in millimetres, and which frame each photo sits in.
      assert.equal(received?.[0]?.template, 'cover');
      assert.equal(received?.[0]?.frames?.[0]?.slot, 'hero');
      assert.equal(received?.[0]?.frames?.[0]?.w, 178);
      assert.equal(received?.[0]?.photos?.[0]?.slot, 'hero');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await fs.rm(copyRoot, { recursive: true, force: true });
    }
  });

  await runCheck('AI page copy stays grounded in the photos instead of describing the layout', async () => {
    const aiRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'finalfolio-ai-copy-grounding-'));
    const requests = [];
    let alwaysMeta = false;
    const fake = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        let parsed = null;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = null;
        }
        requests.push(parsed);
        const meta = alwaysMeta || requests.length === 1;
        const answer = meta
          ? { pages: [{ title: '先排三张，再谈它们是什么' }] }
          : { pages: [{ title: '潮水退去后的礁石' }] };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
      });
    });
    await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));

    const { createAiStore } = await import('../server/ai.js');
    const aiStore = createAiStore({ dataRoot: aiRoot });
    try {
      await aiStore.updateConfig({
        enabled: true,
        providers: [
          {
            name: 'Mock vision',
            model: 'mock-vision',
            baseUrl: `http://127.0.0.1:${fake.address().port}`,
            apiKey: 'test-key',
            enabled: true,
          },
        ],
      });

      const result = await aiStore.generatePageCopy({
        userId: 'user-copy-grounding',
        brief: '',
        pages: [
          {
            templateLabel: 'Cover',
            slotCount: 1,
            fields: ['title'],
            photos: [{ name: 'reef.jpg', description: '', tags: [], dataUrl: 'data:image/png;base64,AAAA' }],
          },
        ],
      });

      // Meta copy is corrected once, then the grounded answer wins.
      assert.equal(result.pages[0].title, '潮水退去后的礁石');
      assert.equal(requests.length, 2, 'meta copy should trigger one correction round');

      const firstMessages = requests[0]?.messages ?? [];
      const system = firstMessages.find((message) => message.role === 'system')?.content ?? '';
      assert.match(system, /严禁描写排版/);
      const userParts = firstMessages.find((message) => message.role === 'user')?.content;
      assert.ok(Array.isArray(userParts), 'the photo context should be sent as multimodal parts');
      assert.ok(
        userParts.some((part) => part.type === 'image_url'),
        'a photo without analysis should be sent as an image',
      );

      // Still meta after the retry: drop the sentence instead of shipping it.
      alwaysMeta = true;
      requests.length = 0;
      const stripped = await aiStore.generatePageCopy({
        userId: 'user-copy-grounding',
        brief: '',
        pages: [
          {
            templateLabel: 'Cover',
            slotCount: 1,
            fields: ['title'],
            photos: [{ name: 'reef.jpg', description: '礁石和退潮的水痕', tags: [] }],
          },
        ],
      });
      assert.equal(requests.length, 2);
      assert.equal(stripped.pages[0].title, '');
    } finally {
      await new Promise((resolve) => fake.close(resolve));
      await fs.rm(aiRoot, { recursive: true, force: true });
    }
  });

  console.log('validate:mvp passed');
  results.forEach((label) => {
    console.log(`- ${label}`);
  });
} finally {
  if (validationServer) {
    await new Promise((resolve, reject) => {
      validationServer.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
  }
  await fs.rm(tempDir, { recursive: true, force: true });
}

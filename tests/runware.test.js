'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const runware = require('../src/runware');

function fakeResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}
function captureFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  return { calls, fetchImpl };
}

test('runwareStatus: env names, model routing labels, no secret values', () => {
  const empty = runware.runwareStatus({});
  assert.equal(empty.configured, false);
  assert.equal(empty.mode, 'fallback');
  assert.deepEqual(empty.missing, ['RUNWARE_API_KEY']);
  assert.deepEqual(empty.envNames, ['RUNWARE_API_KEY', 'RUNWARE_IMAGE_MODEL', 'RUNWARE_VIDEO_MODEL']);
  assert.equal(empty.image.model, 'auto');
  assert.equal(empty.image.modelConfigured, false);

  const full = runware.runwareStatus({
    RUNWARE_API_KEY: 'rw_secret_do_not_expose',
    RUNWARE_IMAGE_MODEL: 'bfl:flux@3-image-klein',
    RUNWARE_VIDEO_MODEL: 'some:video@model',
  });
  assert.equal(full.configured, true);
  assert.equal(full.mode, 'api');
  assert.equal(full.image.model, 'bfl:flux@3-image-klein');
  assert.equal(full.video.model, 'some:video@model');
  assert.equal(JSON.stringify(full).includes('rw_secret_do_not_expose'), false);
});

test('generateImage without a key: labelled SVG fallback, no network', async () => {
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({}));
  const out = await runware.generateImage({ prompt: 'fashion store hero' }, { env: {}, fetchImpl });
  assert.equal(out.status, 'fallback');
  assert.equal(out.fallback, true);
  assert.equal(out.fallbackReason, 'not_configured');
  assert.equal(out.provider, 'genesis-svg-fallback');
  assert.match(out.url, /^data:image\/svg\+xml/);
  assert.match(out.label, /RUNWARE_API_KEY/);
  assert.equal(calls.length, 0);
  await assert.rejects(
    runware.generateImage({ prompt: 'x' }, { env: {}, fetchImpl, fallback: false }),
    /RUNWARE_API_KEY/,
  );
  await assert.rejects(runware.generateImage({}, { env: {} }), TypeError);
});

test('generateVideo without a key: poster-only fallback, no invented video URL', async () => {
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({}));
  const out = await runware.generateVideo({ prompt: 'product launch clip' }, { env: {}, fetchImpl });
  assert.equal(out.status, 'fallback');
  assert.equal(out.url, null);
  assert.equal(out.videoUrl, null);
  assert.match(out.posterUrl, /^data:image\/svg\+xml/);
  assert.match(out.label, /no video was generated/i);
  assert.equal(calls.length, 0);
});

test('generateImage with a key: Runware imageInference task, env model, Bearer auth', async () => {
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({
    data: [{ taskType: 'imageInference', taskUUID: 'task-1', imageURL: 'https://im.runware.ai/image/abc.jpg', cost: 0.02 }],
  }));
  const env = { RUNWARE_API_KEY: 'rw_secret_do_not_expose', RUNWARE_IMAGE_MODEL: 'bfl:flux@3-image-klein' };
  const out = await runware.generateImage({ prompt: 'a ceramic mug', width: 1024, height: 768 }, { env, fetchImpl });
  assert.equal(out.status, 'created');
  assert.equal(out.provider, 'runware');
  assert.equal(out.url, 'https://im.runware.ai/image/abc.jpg');
  assert.equal(out.imageUrl, out.url);
  assert.equal(out.model, 'bfl:flux@3-image-klein');
  assert.equal(out.fallback, false);
  assert.equal(JSON.stringify(out).includes('rw_secret_do_not_expose'), false);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.runware.ai/v1');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer rw_secret_do_not_expose');
  const tasks = JSON.parse(calls[0].init.body);
  assert.equal(Array.isArray(tasks), true);
  assert.equal(tasks[0].taskType, 'imageInference');
  assert.equal(tasks[0].model, 'bfl:flux@3-image-klein');
  assert.equal(tasks[0].positivePrompt, 'a ceramic mug');
  assert.equal(tasks[0].width, 1024);
  assert.equal(tasks[0].height, 768);
  assert.ok(tasks[0].taskUUID);
});

test('generateVideo with a key: videoInference task with env video model + duration', async () => {
  const { calls, fetchImpl } = captureFetch(async () => fakeResponse({
    data: [{ taskType: 'videoInference', taskUUID: 'task-2', videoURL: 'https://im.runware.ai/video/abc.mp4' }],
  }));
  const env = { RUNWARE_API_KEY: 'rw_secret_do_not_expose', RUNWARE_VIDEO_MODEL: 'some:video@model' };
  const out = await runware.generateVideo(
    { prompt: 'sneaker rotating on a podium', duration: 5, frameImage: 'https://example.test/first.jpg' },
    { env, fetchImpl },
  );
  assert.equal(out.status, 'created');
  assert.equal(out.videoUrl, 'https://im.runware.ai/video/abc.mp4');
  assert.equal(out.model, 'some:video@model');
  const tasks = JSON.parse(calls[0].init.body);
  assert.equal(tasks[0].taskType, 'videoInference');
  assert.equal(tasks[0].duration, 5);
  assert.deepEqual(tasks[0].frameImages, [{ inputImage: 'https://example.test/first.jpg', frame: 'first' }]);
});

test('provider failure falls back honestly; fallback:false throws key-free', async () => {
  const failing = captureFetch(async () => fakeResponse({ errors: [{ message: 'bad rw_secret_do_not_expose' }] }, 500));
  const env = { RUNWARE_API_KEY: 'rw_secret_do_not_expose' };
  const image = await runware.generateImage({ prompt: 'mug' }, { env, fetchImpl: failing.fetchImpl });
  assert.equal(image.status, 'fallback');
  assert.equal(image.fallbackReason, 'provider_error');
  assert.match(image.url, /^data:image\/svg\+xml/);

  const video = await runware.generateVideo({ prompt: 'clip' }, { env, fetchImpl: failing.fetchImpl });
  assert.equal(video.status, 'fallback');
  assert.equal(video.videoUrl, null);

  await assert.rejects(
    runware.generateImage({ prompt: 'mug' }, { env, fetchImpl: failing.fetchImpl, fallback: false }),
    (error) => {
      assert.match(error.message, /Runware generation failed \(HTTP 500\)/);
      assert.equal(error.message.includes('rw_secret_do_not_expose'), false);
      return true;
    },
  );
});

// Watch time from YouTube Analytics steers the picker, and SRT captions can go up as a YouTube caption track.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {CACHE} from '../server/config.mjs';
import {YouTubeClient, youtubeScopes, captionsEnabled} from '../server/youtube.mjs';
import {channelLessons, lessonBonus, refreshLessons, refreshWatchTime} from '../server/learning.mjs';
import {UploadLog} from '../server/upload-log.mjs';
import {PostingQueue} from '../server/posting.mjs';

const SCOPE = name => `https://www.googleapis.com/auth/${name}`;
const old = '2026-11-01T00:00:00Z', now = Date.parse('2026-11-19T00:00:00Z');

function tempDir(t, name) {
  fs.mkdirSync(path.join(CACHE, 'tmp'), {recursive: true});
  const dir = fs.mkdtempSync(path.join(CACHE, 'tmp', `${name}-`));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
}
function withEnv(t, values) {
  const saved = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(values)) v === undefined ? delete process.env[k] : process.env[k] = v;
  t.after(() => { for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v; });
}
/** A connected client whose saved sign-in has the given scopes; `fetchImpl` sees every API call. */
function connectedClient(t, scopes, fetchImpl) {
  const folder = tempDir(t, 'yt');
  const client = new YouTubeClient({folder, fetchImpl});
  fs.writeFileSync(client.tokenFile, JSON.stringify({refresh_token: 'R', access_token: 'A', expiresAt: Date.now() + 3600e3, scope: scopes.map(SCOPE).join(' ')}));
  return client;
}

test('Connect asks for watch time always, and for caption uploads only when YOUTUBE_CAPTIONS=1', () => {
  const off = youtubeScopes({}), on = youtubeScopes({YOUTUBE_CAPTIONS: '1'});
  assert.ok(off.includes(SCOPE('yt-analytics.readonly')) && off.includes(SCOPE('youtube.upload')));
  assert.ok(!off.includes(SCOPE('youtube.force-ssl')), 'no edit permission unless captions are on');
  assert.ok(on.includes(SCOPE('youtube.force-ssl')));
  assert.equal(captionsEnabled({YOUTUBE_CAPTIONS: 'yes'}), false, 'only "1" turns it on');
});

test('watch time: one Analytics report for the listed videos, read by column name', async t => {
  let asked;
  const client = connectedClient(t, ['youtube.upload', 'youtube.readonly', 'yt-analytics.readonly'], async url => {
    asked = new URL(url);
    return Response.json({
      columnHeaders: [{name: 'video'}, {name: 'views'}, {name: 'averageViewDuration'}, {name: 'averageViewPercentage'}],
      rows: [['AAAAAAAAAA1', 900, 21.5, 87.2], ['AAAAAAAAAA2', 40, 6, 112.4]],
    });
  });
  const got = await client.videoRetention(['AAAAAAAAAA1', 'AAAAAAAAAA2', 'not an id'], {startDate: '2026-11-01', endDate: '2026-11-19'});
  assert.equal(asked.hostname, 'youtubeanalytics.googleapis.com');
  assert.equal(asked.searchParams.get('ids'), 'channel==MINE');
  assert.equal(asked.searchParams.get('filters'), 'video==AAAAAAAAAA1,AAAAAAAAAA2', 'invalid ids are dropped');
  assert.equal(asked.searchParams.get('dimensions'), 'video');
  assert.ok(asked.searchParams.get('sort') && Number(asked.searchParams.get('maxResults')) <= 200, 'top-videos reports need sort and maxResults');
  assert.deepEqual(got.AAAAAAAAAA1, {percent: 87.2, seconds: 21.5, views: 900});
  assert.equal(got.AAAAAAAAAA2.percent, 112.4, 'looping Shorts can pass 100%');
});

test('watch time: a sign-in without the analytics permission asks for a reconnect and never calls Google', async t => {
  let calls = 0;
  const client = connectedClient(t, ['youtube.upload', 'youtube.readonly'], async () => { calls++; return Response.json({}); });
  await assert.rejects(client.videoRetention(['AAAAAAAAAA1'], {startDate: '2026-11-01', endDate: '2026-11-19'}), e => e.code === 'NO_SCOPE');
  assert.equal(client.status().analytics, false);
  const log = new UploadLog(path.join(tempDir(t, 'log'), 'upload-log.json'));
  assert.deepEqual(await refreshWatchTime({youtube: client, log, ids: ['AAAAAAAAAA1'], now}), {status: 'reconnect'});
  assert.equal(calls, 0);
});

test('lessons: moments people watch longer earn a bonus even when views are flat', () => {
  // Same views everywhere, so only watch time can tell the traits apart.
  const e = (traits, percent) => ({videoId: 'x', uploadedAt: old, privacy: 'public', stats: {views: 1000}, traits, retention: {percent}});
  const list = [e(['laugh'], 120), e(['laugh'], 110), e(['laugh'], 95), e(['hype'], 45), e(['hype'], 50), e(['hype'], 40)];
  const l = channelLessons(list, {now});
  assert.equal(l.timedVideos, 6);
  assert.equal(l.traits.laugh.lift, 0, 'views are flat');
  assert.ok(l.traits.laugh.keep > 0 && l.traits.hype.keep < 0);
  const up = lessonBonus(l, ['laugh']), down = lessonBonus(l, ['hype']);
  assert.ok(up.bonus > 0 && up.bonus <= 6);
  assert.ok(down.bonus < 0 && down.bonus >= -6);
  assert.match(up.note, /^Your channel: laughing moments are watched \d+% longer$/);
  assert.match(down.note, /^Your channel: hype moments are watched \d+% shorter$/);
});

test('lessons: without watch time the picker behaves exactly as before', () => {
  const e = (views, traits) => ({videoId: 'x', uploadedAt: old, privacy: 'public', stats: {views}, traits});
  const list = [e(20000, ['laugh']), e(15000, ['laugh']), e(9000, ['laugh']), e(300, ['hype']), e(200, ['hype']), e(250, ['hype'])];
  const l = channelLessons(list, {now});
  assert.equal(l.timedVideos, 0);
  assert.equal(l.traits.laugh.keep, undefined);
  assert.equal(lessonBonus(l, ['laugh']).bonus, Math.min(6, 8 * l.traits.laugh.lift));
  assert.match(lessonBonus(l, ['laugh']).note, /get \d+% more views$/);
});

test('refresh: watch time is saved on each upload and a failure only notes it', async t => {
  const root = tempDir(t, 'learn');
  const log = new UploadLog(path.join(root, 'posting', 'upload-log.json'));
  const ids = ['AAAAAAAAAA1', 'AAAAAAAAAA2', 'AAAAAAAAAA3', 'AAAAAAAAAA4'];
  ids.forEach((videoId, k) => log.record({videoId, uploadedAt: old, privacy: 'public', traits: k % 2 ? ['laugh'] : ['hype']}));
  const asked = [];
  const youtube = {
    videoStats: async list => Object.fromEntries(list.map(id => [id, {views: 500, likes: 0, comments: 0}])),
    hasScope: () => true,
    videoRetention: async (list, range) => { asked.push(range); return Object.fromEntries(list.map((id, k) => [id, {percent: k % 2 ? 110 : 40, seconds: 20}])); },
  };
  const r = await refreshLessons({youtube, log, store: {get: () => ({clips: []})}, root, now});
  assert.equal(r.watchTime, 'ok');
  assert.deepEqual(asked, [{startDate: '2026-11-01', endDate: '2026-11-19'}], 'from the first upload to today');
  assert.equal(log.list()[1].retention.percent, 110);
  assert.ok(r.traits.laugh.keep > 0);

  const failing = {...youtube, videoRetention: async () => { throw new Error('quota'); }};
  const r2 = await refreshLessons({youtube: failing, log, store: {get: () => ({clips: []})}, root, now});
  assert.equal(r2.watchTime, 'error');
  assert.match(r2.watchTimeError, /quota/);
  assert.equal(r2.videos, 4, 'view counts still count');
});

test('captions: the SRT is sent as a multipart caption track in the clip language', async t => {
  let request;
  const client = connectedClient(t, ['youtube.upload', 'youtube.force-ssl'], async (url, init) => { request = {url, init}; return Response.json({id: 'cap1'}); });
  const srt = path.join(tempDir(t, 'srt'), 'clip.srt');
  fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nHello there\n');
  assert.equal(await client.uploadCaptions('AAAAAAAAAA1', srt, {language: 'en'}), 'cap1');
  assert.match(request.url, /upload\/youtube\/v3\/captions\?part=snippet&uploadType=multipart$/);
  const boundary = request.init.headers['Content-Type'].match(/boundary=(.+)$/)[1];
  const body = request.init.body.toString('utf8');
  assert.ok(body.startsWith(`--${boundary}\r\nContent-Type: application/json`));
  assert.ok(body.trimEnd().endsWith(`--${boundary}--`));
  assert.deepEqual(JSON.parse(body.split('\r\n\r\n')[1].split('\r\n')[0]).snippet, {videoId: 'AAAAAAAAAA1', language: 'en', name: 'Captions', isDraft: false});
  assert.ok(body.includes('Hello there'));
});

test('captions: a missing permission or unknown language says what to do', async t => {
  const srt = path.join(tempDir(t, 'srt'), 'clip.srt');
  fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nHi\n');
  const noScope = connectedClient(t, ['youtube.upload'], async () => assert.fail('no request expected'));
  await assert.rejects(noScope.uploadCaptions('AAAAAAAAAA1', srt, {language: 'en'}), /Reconnect YouTube/);
  const ok = connectedClient(t, ['youtube.force-ssl'], async () => assert.fail('no request expected'));
  await assert.rejects(ok.uploadCaptions('AAAAAAAAAA1', srt, {language: ''}), /YOUTUBE_CAPTION_LANGUAGE/);
});

test('posting: a clip keeps its SRT, and it goes up after the video only when captions are on', async t => {
  const root = tempDir(t, 'posting');
  const sent = [];
  const youtube = {
    status: () => ({connected: true}),
    upload: async () => ({videoId: 'AAAAAAAAAA1', url: 'https://youtu.be/AAAAAAAAAA1'}),
    uploadCaptions: async (videoId, file, opts) => { sent.push({videoId, text: fs.readFileSync(file, 'utf8'), ...opts}); return 'cap'; },
  };
  const queue = new PostingQueue({root, youtube, captionLanguage: p => p.source?.jobId === 'job' ? 'es' : null});
  const exports = path.join(root, 'exports');
  fs.mkdirSync(exports);
  const video = path.join(exports, 'clip1.mp4');
  fs.writeFileSync(video, 'media');
  fs.writeFileSync(path.join(exports, 'clip1.srt'), 'hola');
  const input = {metadata: {title: 'A clip', description: '', tags: []}, settings: {privacy: 'private', madeForKids: false}, format: 'shorts', source: {jobId: 'job', clipId: 'clip1'}};
  const media = {width: 1080, height: 1920, duration: 30};

  withEnv(t, {YOUTUBE_CAPTIONS: undefined, YOUTUBE_CAPTION_LANGUAGE: undefined});
  const off = queue.create(video, media, input);
  assert.ok(fs.existsSync(queue.captionsFile(off.id)), 'SRT snapshot kept with the post');
  await queue.run([off.id]);
  assert.equal(sent.length, 0, 'captions are opt-in');
  assert.equal(queue.get(off.id).captions, undefined);

  withEnv(t, {YOUTUBE_CAPTIONS: '1'});
  fs.writeFileSync(path.join(exports, 'clip1.srt'), 'hola otra vez');
  fs.writeFileSync(video, 'media v2');
  const on = queue.create(video, media, {...input, metadata: {...input.metadata, title: 'Another clip'}, source: {jobId: 'job', clipId: 'clip2'}});
  await queue.run([on.id]);
  assert.deepEqual(sent, [{videoId: 'AAAAAAAAAA1', text: 'hola otra vez', language: 'es'}]);
  assert.equal(queue.get(on.id).captions.language, 'es');
  assert.equal(queue.get(on.id).state, 'uploaded-private');

  youtube.uploadCaptions = async () => { throw new Error('quotaExceeded'); };
  fs.writeFileSync(video, 'media v3');
  const fails = queue.create(video, media, {...input, metadata: {...input.metadata, title: 'Third clip'}, source: {jobId: 'job', clipId: 'clip3'}});
  await queue.run([fails.id]);
  assert.equal(queue.get(fails.id).state, 'uploaded-private', 'the video upload still counts');
  assert.match(queue.get(fails.id).captionsError, /quotaExceeded/);
});

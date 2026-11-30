// The AI judge can look at frames of its best picks, so what happens on screen moves the ranking, not only what is said.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {NO_FFMPEG} from './tools.mjs';
import {CACHE} from '../server/config.mjs';
import {validateOptions} from '../server/options.mjs';
import {applyTemplate} from '../server/templates.mjs';
import {judgeMoments, lookAtMoments, visionReady, visionPrompt, VISION_WEIGHT} from '../server/meme-judge.mjs';
import {askVision, visionProviders} from '../server/metadata-ai.mjs';
import {momentSheets, frameTimes, FRAME_HEIGHT} from '../server/moment-frames.mjs';

const env = {GEMINI_API_KEY: 'x'};

/** Same 15-minute fixture as the meme judge test: a setup and a reaction every 150 s. */
function stream() {
  const words = [];
  let t = 0;
  const say = (text, gap = .05) => { t += gap; for (const w of text.split(' ')) { words.push({text: w, start: +t.toFixed(2), end: +(t + .28).toFixed(2)}); t += .32; } };
  while (t < 900) {
    const k = Math.round(t / 150);
    if (Math.abs(t - k * 150) < 2 && k > 0) { say(`so number ${k} walks up to the counter and asks for the big one.`); say('No way! Oh my god! Haha haha that is insane.', 1.2); }
    else say('we are just talking about the plan for the next round right now.');
  }
  return {words, duration: t};
}
// The text AI likes candidate 4 best (95), then 2 (90); the rest score 30.
const ask = async ({user}) => {
  const pool = [...user.matchAll(/^#(\d+) window [\d.]+-[\d.]+ · local pick ([\d.]+)-([\d.]+), peak ([\d.]+)/gm)].map(m => ({id: +m[1], start: +m[2], end: +m[3], peak: +m[4]}));
  return {provider: 'gemini', model: 'test', data: {picks: pool.map(c => ({id: c.id, start: c.start, payoff: c.peak, end: c.end, score: c.id === 4 ? 95 : c.id === 2 ? 90 : 30, why: `moment ${c.id}`}))}};
};

test('vision: frames of the best picks re-rank them, and the reason says what the AI saw', async () => {
  const transcript = stream(), options = validateOptions(applyTemplate('skull-ending', {count: 3}));
  let shownCount = 0, request;
  const frames = async candidates => { shownCount = candidates.length; return candidates.map((_, k) => `IMG${k}`); };
  // On screen, candidate 4 (image 1) is a black loading screen and candidate 2 (image 2) is a crash.
  const look = async args => { request = args; return {provider: 'gemini', model: 'test', data: {looks: [{id: 1, visual: 0, why: 'black loading screen'}, {id: 2, visual: 100, why: 'car flips off the ramp'}]}}; };
  const {clips, status} = await judgeMoments(transcript, options, {ask, frames, look, env});
  assert.equal(status.vision.status, 'done');
  assert.equal(status.vision.looked, 2);
  assert.ok(shownCount >= 2 && shownCount <= 6, 'only the shortlist is shown (wanted + 3)');
  assert.deepEqual(request.images.slice(0, 2), ['IMG0', 'IMG1']);
  assert.match(request.user, /^\d+ images, one per candidate moment\./);
  assert.equal(clips[0].reasons[0], 'AI pick: moment 2', 'the visible crash now wins');
  assert.equal(clips[0].reasons[1], 'AI saw: car flips off the ramp');
  assert.equal(clips[0].score, Math.round((1 - VISION_WEIGHT) * 90 + VISION_WEIGHT * 100));
});

test('vision: problems never cost the clips — the text ranking is kept', async () => {
  const transcript = stream(), options = validateOptions(applyTemplate('skull-ending', {count: 3}));
  const textOnly = (await judgeMoments(transcript, options, {ask})).clips.map(c => c.start);
  const busy = await judgeMoments(transcript, options, {ask, env, frames: async c => c.map(() => 'IMG'), look: async () => { throw new Error('Gemini is busy'); }});
  assert.equal(busy.status.vision.status, 'failed');
  assert.match(busy.status.vision.error, /busy/);
  assert.deepEqual(busy.clips.map(c => c.start), textOnly);
  const noFrames = await judgeMoments(transcript, options, {ask, env, frames: async c => c.map(() => null), look: async () => assert.fail('nothing to show')});
  assert.equal(noFrames.status.vision.status, 'skipped');
  const off = await judgeMoments(transcript, options, {ask, env: {...env, VISION_JUDGE: '0'}, frames: async () => assert.fail('switched off'), look: async () => assert.fail('switched off')});
  assert.equal(off.status.vision, undefined);
});

test('vision: only providers that can see are used, and lookAtMoments ignores unknown image numbers', async () => {
  assert.deepEqual(visionProviders({GROQ_API_KEY: 'x'}), [], "Groq's default model is text-only");
  assert.deepEqual(visionProviders({OLLAMA_MODEL: 'llama3.1'}), [], 'Ollama needs a vision model');
  assert.deepEqual(visionProviders({OLLAMA_VISION_MODEL: 'qwen2.5vl', ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'g'}), ['gemini', 'ollama', 'claude']);
  assert.deepEqual(visionProviders({ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'g', METADATA_AI: 'claude'}), ['claude', 'gemini']);
  assert.equal(visionReady({GROQ_API_KEY: 'x'}), false);
  const ranked = [{start: 0, end: 30, peakAt: 20, score: 80, reasons: ['AI pick: a'], judged: true}, {start: 40, end: 70, peakAt: 20, score: 70, reasons: ['AI pick: b'], judged: true}];
  const r = await lookAtMoments(ranked, {wanted: 1, words: [], frames: async c => c.map(() => 'IMG'), look: async () => ({data: {looks: [{id: 9, visual: 100, why: 'x'}, {id: 2, visual: 100, why: 'big jump'}]}})});
  assert.equal(r.looked, 1);
  assert.deepEqual(ranked.map(c => [c.reasons[0], c.score]), [['AI pick: a', 80], ['AI pick: b', 79]], 'an unscored image keeps its text score; b: 70*.7+100*.3');
  assert.equal(ranked[1].reasons[1], 'AI saw: big jump');
  assert.match(visionPrompt([{start: 10, end: 40, peakAt: 5}], [{text: 'LETS', start: 14, end: 14.3}, {text: 'GO', start: 14.4, end: 14.7}, {text: 'far', start: 30, end: 30.2}]), /Image 1: around the peak they say "LETS GO"/);
});

test('vision: images reach Gemini as data URLs next to the prompt', async () => {
  let body;
  const fetchImpl = async (url, init) => { body = JSON.parse(init.body); return Response.json({model: 'gemini-x', choices: [{message: {content: JSON.stringify({looks: [{id: 1, visual: 50, why: 'ok'}]})}}]}); };
  const {z} = await import('zod');
  const schema = z.object({looks: z.array(z.object({id: z.number(), visual: z.number(), why: z.string()}))});
  const r = await askVision({schema, system: 'sys', user: 'look', images: ['QUJD']}, {env, fetchImpl});
  assert.equal(r.provider, 'gemini');
  const content = body.messages[1].content;
  assert.deepEqual(content[0], {type: 'text', text: 'look'});
  assert.deepEqual(content[1], {type: 'image_url', image_url: {url: 'data:image/jpeg;base64,QUJD'}});
});

test('frames: setup, peak and end, never before the peak', () => {
  assert.deepEqual(frameTimes({start: 100, end: 130, peakAt: 20}), [102, 120, 129]);
  assert.deepEqual(frameTimes({start: 0, end: 10, peakAt: 9.8}), [1, 9.8, 9.8]);
});

test('frames: one JPEG contact sheet per candidate, three frames wide', {skip: NO_FFMPEG}, async t => {
  fs.mkdirSync(path.join(CACHE, 'tmp'), {recursive: true});
  const dir = fs.mkdtempSync(path.join(CACHE, 'tmp', 'frames-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const video = path.join(dir, 'source.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=10', '-t', '20', '-pix_fmt', 'yuv420p', video], {windowsHide: true});
  const sheets = await momentSheets(video, dir, [{start: 1, end: 15, peakAt: 8}, {start: 500, end: 530, peakAt: 10}]);
  assert.equal(sheets.length, 2);
  assert.equal(sheets[1], null, 'a moment past the end of the video has no frames');
  const jpg = path.join(dir, 'sheet.jpg');
  fs.writeFileSync(jpg, Buffer.from(sheets[0], 'base64'));
  const [w, h] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', jpg], {encoding: 'utf8'}).trim().split(',').map(Number);
  assert.equal(h, FRAME_HEIGHT);
  assert.equal(w, 3 * Math.round(640 * FRAME_HEIGHT / 360 / 2) * 2);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'vision')), [], 'temporary frames are removed');
});

/**
 * Headless checks of the replay clip export's choices (src/lib/replay-clip/): the clip's size and rate, the H.264
 * level each size needs, the codec order (H.264 in MP4 first, then VP9 and AV1 in WebM), the frame count and the file
 * name. The encoding itself needs a browser's WebCodecs; it is checked by exporting a clip in Chromium.
 *
 *   npx tsx scripts/verify/verify-replay-clip.ts
 */
import { avcLevel, clipBitrate, clipCodecCandidates, clipEncoderConfig, clipExportAvailable, clipSize, CLIP_FPS, CLIP_HEIGHT } from '../../src/lib/replay-clip/clip-codec';
import { clipFrameCount } from '../../src/lib/replay-clip/clip-sink';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};

check('1080p on a desktop, 720p on a phone or tablet; 60 and 30 fps', CLIP_HEIGHT.desktop === 1080 && CLIP_HEIGHT.touch === 720 && CLIP_FPS.desktop === 60 && CLIP_FPS.touch === 30);
check('16:9 at the target height from a taller canvas', JSON.stringify(clipSize(2160, 1080)) === '{"width":1920,"height":1080}' && JSON.stringify(clipSize(1800, 720)) === '{"width":1280,"height":720}');
const small = clipSize(901, 1080);
check('never taller than the canvas, even on both sides', small.height === 900 && small.width === 1600 && small.width % 2 === 0 && small.height % 2 === 0, JSON.stringify(small));
check('at least 360 high', clipSize(200, 1080).height === 360 && clipSize(200, 1080).width === 640);
check('H.264 level by size and rate', avcLevel(1920, 1080, 60) === '2A' && avcLevel(1920, 1080, 30) === '28' && avcLevel(1280, 720, 60) === '20' && avcLevel(1280, 720, 30) === '1F', [avcLevel(1920, 1080, 60), avcLevel(1920, 1080, 30), avcLevel(1280, 720, 60), avcLevel(1280, 720, 30)].join(' '));
const order = clipCodecCandidates(1920, 1080, 60);
check('H.264 High, Main, Baseline first, then VP9, then AV1', order.map((c) => c.mux).join() === 'avc,avc,avc,vp9,vp9,av1,av1' && order[0].codec === 'avc1.64002A' && order[1].codec === 'avc1.4D402A' && order[2].codec === 'avc1.42E02A', order.map((c) => c.codec).join(' '));
check('bitrate: about 10 Mbit/s for 1080p60, 2.2 for 720p30, capped at 16', clipBitrate(1920, 1080, 60) === 9_953_280 && clipBitrate(1280, 720, 30) === 2_211_840 && clipBitrate(3840, 2160, 60) === 16_000_000);
const avc = clipEncoderConfig({ codec: 'avc1.64002A', mux: 'avc', width: 1920, height: 1080, fps: 60, bitrate: 16e6 });
const vp9 = clipEncoderConfig({ codec: 'vp09.00.41.08', mux: 'vp9', width: 1920, height: 1080, fps: 60, bitrate: 16e6 });
check('H.264 asks for the avc (MP4) layout, VP9 asks for none', avc.avc?.format === 'avc' && vp9.avc === undefined && avc.framerate === 60 && avc.latencyMode === 'quality');
check('frames in a clip', clipFrameCount(100, 120, 60) === 1200 && clipFrameCount(0, 10, 30) === 300 && clipFrameCount(5, 5, 60) === 1);
check('no browser here: no export', clipExportAvailable() === false);

void (async () => {
  const { clipFileName } = await import('../../src/lib/replay-clip/clip-export').catch(() => ({ clipFileName: null }));
  // The encoder module needs the muxers only; outside a browser it still loads (nothing runs until a clip is made)
  check('the file name: circuit and local time, no odd characters', clipFileName !== null && clipFileName('rwanda/official short', 'mp4', new Date(2026, 10, 30, 9, 5)) === 'librecorsa-rwandaofficialshort-2026-11-30-0905.mp4', String(clipFileName?.('rwanda/official short', 'mp4', new Date(2026, 10, 30, 9, 5))));
  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll replay clip checks passed.');
})();

import './player.css';
import { Link } from './stream.js';
import { videoModes } from './enhance.js';

const el = query => document.querySelector(query);
const link = new Link(el('#stage'));
const mode = el('#mode');
for (const [value, label] of Object.entries(videoModes)) mode.add(new Option(label, value));
mode.value = link.videoMode;
mode.onchange = () => link.setVideoMode(mode.value);
link.addEventListener('service', ({detail: info}) => {
  el('#title').textContent = info.name || 'Stream Render Engine';
  el('#scope').textContent = info.shared ? '共享视角' : '独立视角';
  mode.parentElement.hidden = !info.adaptiveVideo;
});
link.addEventListener('state', ({detail: {phase, message}}) => {
  const live = phase === 'live';
  el('#status').textContent = message;
  el('#connection').hidden = live;
  el('footer').hidden = !live;
  el('form').hidden = phase !== 'access';
  el('#action').hidden = !['play','ended','incompatible','auth'].includes(phase);
  el('#action').textContent = phase === 'play' ? '播放视频' : '重新连接';
  if (live) link.proof.stage('live');
});
link.addEventListener('metrics', ({detail: m}) => {
  el('#quality').textContent = [
    m.codec, m.width && `${m.width} × ${m.height}`, `${m.fps ?? '–'} FPS`,
    Number.isFinite(m.kbps) && `${(m.kbps / 1000).toFixed(2)} Mbps`, m.enhancement
  ].filter(Boolean).join('  ·  ');
});
el('form').onsubmit = e => {
  e.preventDefault();
  const input = el('input');
  link.connect(input.value);
  input.value = '';
};
el('#action').onclick = () => {
  if (link.phase !== 'play') return location.reload();
  el('video')?.play().then(() => link.showWhenStable()).catch(() => link.connect());
};
el('nav').onclick = event => {
  const op = event.target.closest('button')?.dataset.op;
  if (op) { link.touch(); link.command(op); }
};
el('#export').onclick = () => link.proof.download();
el('#full').hidden = !document.fullscreenEnabled;
el('#full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : el('main').requestFullscreen();
document.onfullscreenchange = () => { el('#full').textContent = document.fullscreenElement ? '退出全屏' : '全屏'; };
window.addEventListener('pagehide', e => { if (!e.persisted) link.dispose(); });
link.connect();

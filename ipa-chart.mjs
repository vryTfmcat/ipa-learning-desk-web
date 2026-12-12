import {encodeWavSlice} from './audio_tools.mjs';

const toneLabels = ['低', '次低', '中', '次高', '高'];
const modes = {chimera: 'Chimera', pitch: '调型示意', unavailable: '仅说明'};
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

function pitchAudio(levels, step) {
  const sampleRate = 24000;
  const duration = step ? 1.0 : 0.76;
  const signal = new Float32Array(sampleRate * duration);
  let phase = 0;
  for (let i = 0; i < signal.length; i++) {
    const x = i / (signal.length - 1);
    const point = x * (levels.length - 1);
    const left = Math.floor(point);
    const level = step ? levels[x < .5 ? 0 : levels.length - 1] :
      levels[left] + ((levels[left + 1] ?? levels[left]) - levels[left]) * (point - left);
    const frequency = 185 * 2 ** ((level - 3) * 2 / 12);
    phase += 2 * Math.PI * frequency / sampleRate;
    const edge = Math.min(1, x * 35, (1 - x) * 35);
    const gap = step ? Math.min(1, Math.max(0, (Math.abs(x - .5) - .065) * 65)) : 1;
    signal[i] = .19 * edge * gap * (Math.sin(phase) + .20 * Math.sin(2 * phase));
  }
  const wav = encodeWavSlice({channels: [signal], numberOfChannels: 1, sampleRate}, 0, duration);
  return new Blob([wav], {type: 'audio/wav'});
}

function drawVowelGrid(canvas) {
  const pen = canvas.getContext('2d');
  const line = (points) => {
    pen.beginPath();
    points.forEach(([x, y], index) => {
      const xy = [x * canvas.width / 100, y * canvas.height / 100];
      if (index) pen.lineTo(...xy);
      else pen.moveTo(...xy);
    });
    pen.stroke();
  };
  pen.strokeStyle = '#89978d';
  pen.lineWidth = 1.6;
  line([[15,14],[86,14],[86,86],[51,86],[15,14]]);
  line([[27,38],[86,38]]);
  line([[39,62],[86,62]]);
  line([[48,14],[54,38],[62,62],[70,86]]);
}

export function renderVowelMap(root, points, button, enabled = () => true) {
  root.querySelectorAll('.ipa-chart-vowel-point').forEach(point => point.remove());
  drawVowelGrid(root.querySelector('canvas'));
  for (const [left, top, symbols] of points) {
    const choices = symbols.split(' ').filter(enabled);
    if (!choices.length) continue;
    const point = element('div', '', 'ipa-chart-vowel-point');
    point.style.left = left + '%';
    point.style.top = top + '%';
    point.append(...choices.map(symbol => button(symbol)));
    root.append(point);
  }
}

export function setupIPAChart(data, {phones, begin, current, play, synthesize, available}) {
  const root = document.querySelector('#view-chart');
  const $ = (id) => root.querySelector(id);
  const engineNote = $('#chart-engine-note');
  const inspector = $('#chart-detail');
  const controls = new Map();
  const cache = new Map();
  let selection = null;
  let renderQueue = Promise.resolve();
  let engineReady = false;

  const nameOf = (entry) => entry.name || phones.get(entry.phone).name;
  const modeOf = (entry) => entry.synthesis ? 'chimera' : entry.pitch ? 'pitch' : 'unavailable';

  function getAudio(entry, symbol, ticket) {
    if (modeOf(entry) === 'pitch') return Promise.resolve(pitchAudio(entry.pitch, /[ꜜꜛ]/u.test(symbol)));
    if (!cache.has(entry.synthesis)) {
      const job = renderQueue.then(async () => {
        if (!current(ticket)) return null;
        return synthesize(entry.synthesis);
      });
      renderQueue = job.catch(() => {});
      cache.set(entry.synthesis, job);
      job.then(blob => { if (!blob) cache.delete(entry.synthesis); }, () => cache.delete(entry.synthesis));
      return job;
    }
    return cache.get(entry.synthesis);
  }

  async function select(symbol) {
    const ticket = begin();
    const entry = data.entries[symbol];
    const phone = phones.get(entry.phone);
    const mode = modeOf(entry);
    if (selection) controls.get(selection).setAttribute('aria-pressed', 'false');
    selection = symbol;
    controls.get(symbol).setAttribute('aria-pressed', 'true');
    $('#chart-active-symbol').textContent = symbol;
    $('#chart-active-name').textContent = nameOf(entry);
    $('#chart-active-mode').textContent = modes[mode];
    $('#chart-active-mode').dataset.mode = mode;
    const detail = entry.tip || phone?.tip;
    $('#chart-active-tip').textContent = detail;
    $('#chart-active-example').textContent = entry.synthesis ? '[' + entry.synthesis + ']' :
      entry.example ? '[' + entry.example + ']' :
      entry.pitch ? entry.pitch.map(level => toneLabels[level - 1]).join(' → ') : '';
    $('#chart-replay').disabled = mode === 'unavailable';
    inspector.hidden = false;
    const status = $('#chart-play-status');
    if (mode === 'unavailable') {
      status.textContent = 'Chimera 暂无可核实的发音示例。';
      return;
    }
    if (mode === 'chimera' && !engineReady) {
      status.textContent = '本机 Chimera 暂不可用。';
      return;
    }
    status.textContent = mode === 'chimera' ? '正在准备合成音…' : '正在准备调型示意…';
    try {
      let blob = await getAudio(entry, symbol, ticket);
      if (!current(ticket)) return;
      // A previous click on the same sound may have been skipped while rendering another symbol.
      if (!blob) blob = await getAudio(entry, symbol, ticket);
      if (!blob || !current(ticket)) return;
      const url = URL.createObjectURL(blob);
      try {
        status.textContent = '正在播放 · ' + modes[mode];
        await play(url, modes[mode] + ' [' + symbol + ']', ticket);
        if (current(ticket)) status.textContent = '播放结束。';
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (error) {
      if (current(ticket)) status.textContent = error.message;
    }
  }

  function symbolButton(symbol, expanded = false) {
    const entry = data.entries[symbol];
    const mode = modeOf(entry);
    const button = element('button', '', expanded ? 'ipa-chart-button ipa-chart-expanded' : 'ipa-chart-button');
    button.type = 'button';
    button.dataset.symbol = symbol;
    button.dataset.mode = mode;
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-label', symbol + ' ' + nameOf(entry) + '，' + modes[mode]);
    button.title = nameOf(entry) + ' · ' + modes[mode];
    button.append(element('span', symbol, 'ipa-chart-glyph'));
    if (expanded) {
      const example = entry.alternate || entry.example;
      button.append(element('span', nameOf(entry), 'ipa-chart-caption'));
      if (example) button.append(element('small', example, 'ipa-chart-example'));
    }
    button.onclick = () => select(symbol);
    controls.set(symbol, button);
    return button;
  }

  const header = $('#chart-pulmonic thead tr');
  for (const place of data.places) {
    const th = element('th', place);
    th.scope = 'col';
    header.append(th);
  }
  const tbody = $('#chart-pulmonic tbody');
  for (const [label, cells] of data.pulmonic) {
    const row = element('tr');
    const th = element('th', label);
    th.scope = 'row';
    row.append(th);
    for (const cell of cells) {
      const td = element('td');
      td.colSpan = cell.span;
      if (cell.blocked) td.className = 'ipa-chart-blocked';
      const pair = element('div', '', 'ipa-chart-pair');
      for (const symbol of cell.symbols) {
        if (symbol === '-') pair.append(element('span', '', cell.half ? 'ipa-chart-blocked' : ''));
        else pair.append(symbolButton(symbol));
      }
      if (!cell.symbols.length && cell.half) pair.append(element('span'), element('span', '', 'ipa-chart-blocked'));
      td.append(pair);
      row.append(td);
    }
    tbody.append(row);
  }

  renderVowelMap($('#chart-vowel-map'), data.vowels, symbolButton);

  for (const section of data.groups) {
    const card = element('section', '', 'card ipa-chart-section');
    card.id = section.id;
    card.append(element('h2', section.title));
    for (const [title, symbols] of section.groups) {
      const group = element('div', '', 'ipa-chart-group');
      group.append(element('h3', title));
      const grid = element('div', '', 'ipa-chart-symbols');
      grid.append(...symbols.split(' ').map(symbol => symbolButton(symbol, true)));
      group.append(grid);
      card.append(group);
    }
    $('#chart-sections').append(card);
  }
  for (const button of root.querySelectorAll('[data-chart-section]')) {
    button.onclick = () => $(button.dataset.chartSection).scrollIntoView({block: 'start'});
  }
  $('#chart-replay').onclick = () => select(selection);

  return async () => {
    engineReady = await available().catch(() => false);
    engineNote.textContent = engineReady ? '' : '本机 Chimera 暂不可用，调型示意仍可试听。';
  };
}

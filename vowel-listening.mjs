import {renderVowelMap} from './ipa-chart.mjs';

function shuffled(values) {
  const remaining = [...values];
  for (let i = remaining.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
  }
  return remaining;
}

export function setupVowelListening(root, chart, data, {play, stop}) {
  const get = (name) => root.querySelector('#vowel-listen-' + name);
  const map = get('map');
  const mode = get('bank');
  const speed = get('speed');
  const playButton = get('play');
  const nextButton = get('next');
  const answer = get('answer');
  const progress = get('progress');
  const groups = get('groups');
  const reference = get('reference');
  const isolated = get('isolated');
  const isolatedSource = get('isolated-source');
  let question, heard, answered, playing, isolatedSample;
  let round = [], correct = 0, total = 0;
  let choices = new Map();
  const buttons = new Map();
  let lastKey = null;

  function showProgress() {
    progress.textContent = choices.size + ' 类 · 答对 ' + correct + ' / ' + total;
  }

  function reveal(key) {
    if (!heard || answered || playing) return;
    answered = true;
    const match = question.key === key;
    total++;
    if (match) correct++;
    showProgress();
    for (const [value, button] of buttons) {
      if (value === question.key) button.dataset.answer = 'correct';
      if (!match && value === key) button.dataset.answer = 'incorrect';
      button.disabled = true;
    }
    const source = document.createElement('a');
    source.href = question.clip.source;
    source.target = '_blank';
    source.rel = 'noreferrer';
    source.textContent = '录音来源';
    source.title = question.clip.credit;
    answer.replaceChildren(
      document.createTextNode(`${match ? '答对了' : `你选了 ${choices.get(key).label}`}。答案是 ${question.label} · ${question.clip.hint}（${question.language}）。 `),
      source
    );
    const samples = question.isolated ?? [];
    isolatedSample = samples[Math.floor(Math.random() * samples.length)];
    reference.hidden = !isolatedSample;
    if (isolatedSample) {
      isolatedSource.href = isolatedSample.source;
      isolatedSource.textContent = isolatedSample.credit;
    }
    nextButton.disabled = false;
  }

  function next() {
    stop();
    if (!round.length) {
      round = shuffled(choices.keys());
      if (round.length > 1 && round[0] === lastKey) [round[0], round[1]] = [round[1], round[0]];
    }
    const key = round.shift();
    const choice = choices.get(key);
    question = choice.variants[Math.floor(Math.random() * choice.variants.length)];
    lastKey = key;
    heard = answered = playing = false;
    for (const button of buttons.values()) {
      delete button.dataset.answer;
      button.disabled = true;
    }
    playButton.disabled = false;
    playButton.textContent = '播放题目';
    nextButton.disabled = true;
    reference.hidden = true;
    answer.textContent = '先播放，再选出你听到的元音或韵母。';
  }

  function option(key, onMap = false) {
    const {label, symbol} = choices.get(key);
    const button = document.createElement('button');
    button.type = 'button';
    if (onMap) button.className = 'ipa-chart-button ipa-chart-glyph';
    button.textContent = onMap ? symbol : label;
    button.setAttribute('aria-label', '选择 ' + label);
    button.onclick = () => reveal(key);
    buttons.set(key, button);
    return button;
  }

  function changeBank() {
    const active = data.banks.filter(bank => mode.value === 'mixed' || bank.id === mode.value);
    choices = new Map();
    const grouped = new Map();
    for (const bank of active) {
      for (const item of bank.items) {
        const key = item.group ? bank.id + ':' + item.symbol : item.symbol;
        if (!choices.has(key)) {
          const label = item.label ?? '[' + item.symbol + ']';
          choices.set(key, {label, symbol: item.symbol, variants: []});
          if (item.group) {
            if (!grouped.has(item.group)) grouped.set(item.group, []);
            grouped.get(item.group).push(key);
          }
        }
        const choice = choices.get(key);
        for (const clip of item.clips) {
          choice.variants.push({...item, key, label: choice.label, clip, language: bank.label});
        }
      }
    }
    get('note').textContent = mode.value === 'mixed'
      ? '英语听单词里的目标元音，普通话听整个韵母。两种语言在舌位图上共用相同的 IPA 符号。'
      : active[0].note;
    buttons.clear();
    renderVowelMap(map, chart.vowels, key => option(key, true), key => choices.has(key));
    groups.replaceChildren();
    for (const [label, keys] of grouped) {
      const row = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = label;
      row.append(legend, ...keys.map(key => option(key)));
      groups.append(row);
    }
    round = [];
    lastKey = null;
    correct = total = 0;
    showProgress();
    next();
  }

  mode.replaceChildren(...data.banks.map(bank => new Option(bank.label, bank.id)));
  if (data.banks.length > 1) mode.append(new Option('混合题库', 'mixed'));
  mode.onchange = changeBank;
  playButton.onclick = async () => {
    const current = question;
    playing = true;
    playButton.disabled = true;
    for (const button of buttons.values()) button.disabled = true;
    try {
      await play(current.clip.url, '元音听辨题目', false, null, 1, Number(speed.value));
      if (current !== question) return;
      heard = true;
      if (!answered) answer.textContent = '你听到的是哪一个？';
    } catch (error) {
      if (current !== question) return;
      if (!answered) answer.textContent = error.message;
    } finally {
      if (current === question) {
        playing = false;
        playButton.disabled = false;
        if (heard) playButton.textContent = '重听题目';
        for (const button of buttons.values()) button.disabled = !heard || answered;
      }
    }
  };
  nextButton.onclick = () => {
    next();
    void playButton.onclick();
  };
  isolated.onclick = () => {
    const current = question;
    if (!answered || !isolatedSample) return;
    play(isolatedSample.url, '单独听元音示例').catch(error => {
      if (current === question) answer.append(' ' + error.message);
    });
  };
  changeBank();
}

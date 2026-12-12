import {
  advanceTyping, appendBoundary, appendPhoneme, createTypingState, defaultProgress,
  matchingWords, migrateProgress, phonemeForKeyboardEvent, recordCompletedWord,
  recordKey, removeLastToken, shortcutLabel,
} from './core.mjs';

const storageKey = 'english-speaking-typist-progress-v1';

export function setupEnglish({phonemes, request, play, stop, toast}) {
  const root = document.querySelector('#view-compose');
  const $ = id => root.querySelector('#' + id);
  const tabs = [...root.querySelectorAll('[data-english-mode]')];
  const panels = [...root.querySelectorAll('[data-english-panel]')];
  const lookup = new Map(phonemes.map(phone => [phone.id, phone]));
  let mode = 'phoneme';
  let tokens = [];
  let lessons = [];
  let filtered = [];
  let index = 0;
  let typing;
  let progress = defaultProgress();
  let queue = Promise.resolve();
  let revision = 0;
  let lastSound;
  try { progress = migrateProgress(localStorage.getItem(storageKey)); } catch {}

  function report(error) {
    toast(error.message || String(error), true);
  }

  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(progress)); }
    catch { toast('浏览器无法保存拼写记录，请先导出。', true); }
  }

  function cancel() {
    revision++;
    queue = Promise.resolve();
  }

  function sound(soundMode, value) {
    if (progress.settings.muted || !phonemes.length) return;
    const spec = {mode: soundMode, value};
    lastSound = spec;
    $('english-replay').disabled = false;
    const ticket = revision;
    queue = queue.then(async () => {
      if (ticket === revision) await play(spec, progress.settings);
    }).catch(error => { if (ticket === revision) report(error); });
  }

  function focus() {
    if (mode === 'practice') $('english-key-input').focus();
    else if (mode === 'free') $('english-free-input').focus();
    else $('english-keyboard').focus();
  }

  function setMode(name) {
    stop();
    mode = name;
    tabs.forEach(tab => {
      const active = tab.dataset.englishMode === mode;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-pressed', String(active));
    });
    panels.forEach(panel => { panel.hidden = panel.dataset.englishPanel !== mode; });
    focus();
  }

  const asIPA = ids => ids.map(id => id === 'BOUNDARY' ? ' ' : lookup.get(id)?.ipa ?? id).join('');
  function renderTokens() {
    $('buffer').textContent = tokens.length ? asIPA(tokens) : '选择下方音素';
    const matches = matchingWords(tokens, lessons);
    $('english-matches').textContent = matches.length ? '词库匹配：' + matches.join('、') : '';
    $('compose-play').disabled = !tokens.some(id => id !== 'BOUNDARY');
    for (const id of ['compose-back', 'compose-clear', 'compose-copy']) $(id).disabled = !tokens.length;
  }

  function addPhone(phone) {
    if (tokens.length >= 80) return toast('最多 80 个音素和边界。', true);
    tokens = appendPhoneme(tokens, phone.id);
    renderTokens();
    sound('phonemes', [phone.id]);
  }

  function compose() {
    if ($('compose-play').disabled) return;
    stop();
    sound('phonemes', tokens);
  }

  const categories = new Map();
  for (const phone of phonemes) {
    if (!categories.has(phone.category)) {
      const group = document.createElement('section');
      const title = Object.assign(document.createElement('h3'), {textContent: phone.category});
      const grid = Object.assign(document.createElement('div'), {className: 'legacy-grid'});
      group.append(title, grid);
      $('legacy-grid').append(group);
      categories.set(phone.category, grid);
    }
    const button = Object.assign(document.createElement('button'), {type: 'button', textContent: phone.ipa});
    button.dataset.phonemeId = phone.id;
    button.append(Object.assign(document.createElement('small'), {textContent: phone.example + ' · ' + shortcutLabel(phone)}));
    button.addEventListener('click', () => addPhone(phone));
    categories.get(phone.category).append(button);
  }
  $('engine-status').textContent = phonemes.length
    ? phonemes.length + ' 个英语音素 · 播放和文本转写使用本机 eSpeak NG。'
    : '音素库暂不可用。探索音标、真人示范和录音仍可使用。';
  $('english-free-form').querySelector('button').disabled = !phonemes.length;

  function renderStats() {
    const {totalKeys, correctKeys, completedWords, words} = progress;
    const accuracy = totalKeys ? Math.round(correctKeys * 100 / totalKeys) + '%' : '—';
    const hardest = Object.entries(words).sort((a, b) => (b[1]?.errors || 0) - (a[1]?.errors || 0))[0];
    $('english-stats').textContent = '正确率 ' + accuracy + ' · 已完成 ' + completedWords
      + (hardest?.[1]?.errors ? ' · 最常出错 ' + hardest[0] : '');
  }

  function renderLesson() {
    const lesson = filtered[index];
    if (!lesson) return;
    $('english-lesson-category').textContent = lesson.category;
    $('english-lesson-count').textContent = (index + 1) + ' / ' + filtered.length;
    $('english-meaning').textContent = lesson.meaning;
    const letters = Array.from(lesson.word, (letter, i) => {
      const span = document.createElement('span');
      if (i < typing.position) span.classList.add('done');
      else if (i === typing.position) span.classList.add('cursor');
      span.textContent = typing.revealed || i < typing.position ? letter : '•';
      return span;
    });
    $('english-word').replaceChildren(...letters);
    $('english-answer').textContent = typing.revealed ? '隐藏答案' : '显示答案';
    $('english-spelling-hint').textContent = typing.completed
      ? '完成，错误 ' + typing.mistakes + ' 次。按 Enter 练下一个。'
      : '输入英文拼写。输错时留在当前字母。';
    $('english-next').disabled = !typing.completed;
    $('english-previous').disabled = filtered.length < 2;
    $('english-lesson-result').hidden = !typing.completed;
    if (typing.completed) {
      $('english-lesson-ipa').textContent = lesson.word + ' /' + lesson.ipa + '/';
      $('english-segments').textContent = lesson.segments.map(part => part.letters + ' /' + asIPA(part.phonemes) + '/').join(' · ');
      $('english-example').textContent = lesson.example;
    }
    renderStats();
  }

  function selectLesson(position) {
    if (!filtered.length) return;
    if (!root.hidden) stop();
    index = (position + filtered.length) % filtered.length;
    typing = createTypingState(filtered[index]);
    renderLesson();
  }

  function applyCategory() {
    const category = $('english-category').value;
    filtered = category === '全部' ? lessons : lessons.filter(lesson => lesson.category === category);
    selectLesson(0);
  }

  function typeLetter(key) {
    if (!typing || !/^[a-z]$/i.test(key)) return;
    const lesson = filtered[index];
    const result = advanceTyping(typing, lesson, key);
    if (result.ignored) return;
    typing = result.state;
    progress = recordKey(progress, lesson.word, result.accepted);
    if (result.accepted) {
      sound('text', key.toLowerCase());
      if (result.segment) sound('phonemes', result.segment.phonemes);
      if (typing.completed) {
        progress = recordCompletedWord(progress, lesson.word);
        sound('text', lesson.word);
      }
    } else {
      const word = $('english-word');
      word.classList.add('wrong');
      window.setTimeout(() => word.classList.remove('wrong'), 180);
      toast('再试一次。');
    }
    save();
    renderLesson();
  }

  function renderSettings() {
    $('english-volume').value = progress.settings.volume;
    $('english-rate').value = progress.settings.rate;
    $('english-rate-value').value = progress.settings.rate;
    $('english-mute').textContent = progress.settings.muted ? '取消静音' : '静音';
    $('english-mute').setAttribute('aria-pressed', String(progress.settings.muted));
  }

  for (const tab of tabs) tab.addEventListener('click', () => setMode(tab.dataset.englishMode));
  $('english-volume').addEventListener('input', event => {
    progress.settings.volume = Number(event.target.value);
    save();
  });
  $('english-rate').addEventListener('input', event => {
    progress.settings.rate = Number(event.target.value);
    $('english-rate-value').value = event.target.value;
    save();
  });
  $('english-mute').addEventListener('click', () => {
    stop();
    progress.settings.muted = !progress.settings.muted;
    renderSettings();
    save();
  });
  $('english-replay').addEventListener('click', () => {
    stop();
    if (lastSound) sound(lastSound.mode, lastSound.value);
  });
  $('compose-play').addEventListener('click', compose);
  $('compose-back').addEventListener('click', () => { tokens = removeLastToken(tokens); renderTokens(); });
  $('compose-clear').addEventListener('click', () => { stop(); tokens = []; renderTokens(); });
  $('compose-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(asIPA(tokens).trim()); toast('已复制 IPA。'); }
    catch (error) { report(error); }
  });

  $('english-category').addEventListener('change', () => { applyCategory(); focus(); });
  $('english-answer').addEventListener('click', () => {
    if (typing) { typing.revealed = !typing.revealed; renderLesson(); }
    focus();
  });
  for (const [id, delta] of [['english-previous', -1], ['english-repeat', 0], ['english-next', 1]]) {
    $(id).addEventListener('click', () => { selectLesson(index + delta); focus(); });
  }
  $('english-key-input').addEventListener('input', event => {
    if (event.isComposing) return;
    for (const letter of event.target.value) typeLetter(letter);
    event.target.value = '';
  });
  $('english-key-input').addEventListener('compositionend', event => {
    for (const letter of event.target.value) typeLetter(letter);
    event.target.value = '';
  });
  $('english-free-input').addEventListener('keydown', event => {
    if (!event.repeat && !event.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey && /^[a-z]$/i.test(event.key)) {
      sound('text', event.key.toLowerCase());
    }
  });
  $('english-free-form').addEventListener('submit', async event => {
    event.preventDefault();
    const text = $('english-free-input').value.trim();
    if (!text) return;
    stop();
    const ticket = revision;
    try {
      const result = await request('/api/english/analyze', {text});
      if (ticket !== revision) return;
      $('english-free-ipa').textContent = '/' + result.ipa + '/';
      $('english-free-espeak').textContent = result.espeak;
      $('english-free-result').hidden = false;
      sound('text', result.text);
    } catch (error) { if (ticket === revision) report(error); }
  });

  root.addEventListener('keydown', event => {
    if (event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (mode === 'practice' && typing?.completed && event.target === $('english-key-input') && event.key === 'Enter') {
      event.preventDefault();
      selectLesson(index + 1);
      return;
    }
    if (mode !== 'phoneme' || event.target !== $('english-keyboard')) return;
    const phone = phonemeForKeyboardEvent(phonemes, event);
    if (phone) addPhone(phone);
    else if (event.key === 'Backspace') tokens = removeLastToken(tokens);
    else if (event.key === 'Escape') { stop(); tokens = []; }
    else if (event.key === ' ' && tokens.length < 80) tokens = appendBoundary(tokens);
    else if (event.key === 'Enter') compose();
    else return;
    event.preventDefault();
    renderTokens();
  });

  $('english-export').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(progress, null, 2)], {type: 'application/json'}));
    const link = Object.assign(document.createElement('a'), {href: url, download: 'english-typing-progress.json'});
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $('english-import').addEventListener('click', () => $('english-import-file').click());
  $('english-import-file').addEventListener('change', async event => {
    const [file] = event.target.files;
    try {
      if (!file) return;
      if (file.size > 1024 * 1024) throw new Error('拼写记录超过 1 MiB。');
      const raw = JSON.parse(await file.text());
      if (raw?.schemaVersion !== 1 || !raw.words || typeof raw.words !== 'object' || Array.isArray(raw.words)) {
        throw new Error('这不是有效的拼写练习记录。');
      }
      if ((progress.totalKeys || progress.completedWords) && !confirm('用这份记录替换当前浏览器的拼写记录？建议先导出当前记录。')) return;
      stop();
      progress = migrateProgress(raw);
      save();
      renderSettings();
      renderStats();
      toast('已导入拼写记录。');
    } catch (error) { report(error); }
    finally { event.target.value = ''; }
  });
  $('english-reset').addEventListener('click', () => {
    if (!confirm('清空当前浏览器内的拼写进度和声音设置？')) return;
    stop();
    progress = defaultProgress();
    save();
    renderSettings();
    selectLesson(index);
  });

  renderSettings();
  renderStats();
  renderTokens();
  request('/english/lessons.json').then(data => {
    lessons = data;
    applyCategory();
    renderTokens();
  }).catch(report);
  return {cancel, focus};
}

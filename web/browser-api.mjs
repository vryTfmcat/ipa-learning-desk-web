const site = new URL('../', import.meta.url);
const asset = path => new URL(path, site);
const json = value => Response.json(value);
const bytes = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
const filenameTypes = {'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/wav': 'wav'};
const limit = 12 * 1024 * 1024;
const urls = new Map();
const questions = new Map();
const decks = new Map();
let database, worker, workerQueue = Promise.resolve();

function getData(path) {
  return fetch(asset(path)).then(async response => {
    if (!response.ok) throw new Error('无法加载网页资料');
    return response.json();
  });
}
const catalog = () => getData('data/catalog.json');
let phonemeData, exerciseData;
const phonemes = () => phonemeData ??= getData('data/english-phonemes.json');
const exercises = () => exerciseData ??= getData('exercises.json');

function editStore(names, mode, operation) {
  database ??= new Promise((resolve, reject) => {
    const open = indexedDB.open('ipa-learning-desk-web', 1);
    open.onupgradeneeded = () => {
      for (const name of ['recordings', 'attempts']) open.result.createObjectStore(name, {keyPath: 'id'});
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  }).catch(error => { database = undefined; throw error; });
  return database.then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    const set = value => { result = value; };
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error('浏览器无法保存这次修改'));
    operation(tx, set);
  }));
}

const sortTime = (a, b) => a.created.localeCompare(b.created);
const info = ({blob, ...rest}) => rest;
function stateData() {
  return editStore(['recordings', 'attempts'], 'readonly', (tx, set) => {
    const recordings = tx.objectStore('recordings').getAll();
    const attempts = tx.objectStore('attempts').getAll();
    attempts.onsuccess = () => set({
      version: 1,
      recordings: recordings.result.sort(sortTime),
      attempts: attempts.result.sort(sortTime),
    });
  });
}
function remember(recording) {
  if (!urls.has(recording.file)) urls.set(recording.file, URL.createObjectURL(recording.blob));
  return info(recording);
}
export function recordingURL(file) {
  return urls.get(file);
}
function save(body) {
  const mime = body.mime.split(';')[0];
  const audio = bytes(body.audio);
  if (!filenameTypes[mime] || audio.length < 32 || audio.length > limit) {
    throw new Error('音频格式无效或超过 12 MiB');
  }
  const id = crypto.randomUUID();
  const recording = {
    id, file: id + '.' + filenameTypes[mime], phone: body.phone, sample: body.sample,
    mime, created: new Date().toISOString(), note: '', blob: new Blob([audio], {type: mime}),
    segments: body.segments,
  };
  if (body.lesson) recording.lesson = body.lesson;
  if (recording.segments?.recording) recording.segments.recording.audio_id = id;
  return editStore(['recordings'], 'readwrite', tx => tx.objectStore('recordings').add(recording))
    .then(() => json(remember(recording)));
}
async function updateRecording(path, body) {
  const changed = await editStore(['recordings'], 'readwrite', (tx, set) => {
    const store = tx.objectStore('recordings');
    const request = store.get(body.id);
    request.onsuccess = () => {
      const record = request.result;
      if (!record) return;
      if (path === '/api/note') record.note = body.note.slice(0, 2000);
      else record.segments = body.segments;
      store.put(record);
      set(true);
    };
  });
  if (!changed) throw new Error('录音不存在');
  return json({ok: true});
}
function shuffle(values) {
  const items = [...values];
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}
async function question(mode) {
  const [groups, {samples}] = await Promise.all([exercises(), catalog()]);
  let deck = decks.get(mode);
  if (!deck?.length) {
    deck = shuffle(groups.filter(group => ['all', group.category, group.id].includes(mode))
      .flatMap(group => group.samples.map(sample => ({group, sample}))));
    if (!deck.length) throw new Error('没有这组听辨题');
    decks.set(mode, deck);
  }
  if (questions.size >= 50) questions.delete(questions.keys().next().value);
  const current = deck.pop();
  const id = crypto.randomUUID();
  questions.set(id, current);
  const sample = samples.find(entry => entry.id === current.sample);
  return json({id, group: current.group.id, options: shuffle(current.group.samples), audio: '/' + sample.file});
}
async function answer({id, choice}) {
  const current = questions.get(id);
  if (!current?.group.samples.includes(choice)) throw new Error('请选择有效的题目选项');
  const {sample, group} = current;
  const item = {id, sample, choice, group: group.id, kind: 'sample-choice',
    correct: choice === sample, created: new Date().toISOString()};
  await editStore(['attempts'], 'readwrite', tx => tx.objectStore('attempts').add(item));
  questions.delete(id);
  return json(item);
}
function synthesize(input) {
  const job = workerQueue.then(() => new Promise((resolve, reject) => {
    worker ??= new Worker(new URL('./chimera-worker.mjs', import.meta.url), {type: 'module'});
    worker.onmessage = ({data}) => {
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onerror = () => {
      worker.terminate();
      worker = undefined;
      reject(new Error('无法启动浏览器中的 Chimera'));
    };
    worker.postMessage(input);
  }));
  workerQueue = job.catch(() => {});
  return job;
}
async function speech(path, body) {
  let spec;
  if (path === '/api/chimera/speech') {
    const ipa = body.ipa.trim().normalize('NFC');
    if (!ipa || ipa.length > 96 || ipa.split('/').length > 8) throw new Error('请输入最多 96 个字符和 8 个音段组');
    spec = {kind: 'ipa', ipa, voice: body.voice};
  } else if (body.mode === 'text') {
    spec = {kind: 'text', text: body.value.trim().slice(0, 256), rate: body.rate};
  } else {
    const ids = body.value ?? body.ids;
    const symbols = new Map((await phonemes()).map(entry => [entry.id, entry.ipa]));
    const ipa = ids.map(id => id === 'BOUNDARY' ? ' ' : symbols.get(id)).join('');
    spec = {kind: 'ipa', ipa, rate: body.rate};
  }
  const {wav, warnings, marks} = await synthesize(spec);
  return new Response(wav, {headers: {
    'Content-Type': 'audio/wav',
    'X-Chimera-Warnings': encodeURIComponent(warnings),
    'X-Chimera-Marks': encodeURIComponent(marks),
  }});
}
export async function browserRequest(path, body) {
  const url = new URL(path, site);
  if (!url.pathname.startsWith('/api/')) return fetch(new URL(path.replace(/^\//, ''), site));
  switch (url.pathname) {
    case '/api/catalog': return json({...await catalog(), personalLessons: []});
    case '/api/phonemes': return json(await phonemes());
    case '/api/state': {
      const state = await stateData();
      return json({...state, recordings: state.recordings.map(remember)});
    }
    case '/api/recordings': return save(body);
    case '/api/note':
    case '/api/segments': return updateRecording(url.pathname, body);
    case '/api/question': return question(url.searchParams.get('mode'));
    case '/api/answer': return answer(body);
    case '/api/chimera/status': return json(await synthesize({kind:'status'}));
    case '/api/chimera/speech':
    case '/api/english/speech':
    case '/api/speech': return speech(url.pathname, body);
    case '/api/english/analyze': return json(await synthesize({kind: 'analyze', text: body.text.trim().slice(0, 256)}));
    case '/api/export': return exportBackup();
    case '/api/import': return importBackup(body);
    default: throw new Error('此功能仅在本机版提供');
  }
}
async function exportBackup() {
  const [{zipSync, strToU8}, state] = await Promise.all([import('./fflate.mjs'), stateData()]);
  const files = {'state.json': strToU8(JSON.stringify({...state, recordings: state.recordings.map(info)}))};
  for (const record of state.recordings) files['recordings/' + record.file] = new Uint8Array(await record.blob.arrayBuffer());
  return new Response(zipSync(files, {level: 0}), {headers: {'Content-Type':'application/zip'}});
}
async function importBackup(file) {
  const [{unzipSync, strFromU8}, catalogData, groups] = await Promise.all([import('./fflate.mjs'), catalog(), exercises()]);
  let total = 0, count = 0;
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {filter: entry => {
    total += entry.originalSize;
    if (++count > 500 || total > 64 * 1024 * 1024 || entry.originalSize > limit) throw new Error('恢复包过大');
    return entry.name === 'state.json' || /^recordings\/[a-f\d-]+\.(webm|ogg|m4a|wav)$/.test(entry.name);
  }});
  const raw = files['state.json'];
  if (!raw || raw.length > 2 * 1024 * 1024) throw new Error('恢复包索引无效');
  const state = JSON.parse(strFromU8(raw));
  if (state.version !== 1 || !Array.isArray(state.recordings) || !Array.isArray(state.attempts)) throw new Error('恢复包格式无效');
  const phones = new Set(catalogData.phones.map(phone => phone.id));
  const samples = new Map(catalogData.samples.map(sample => [sample.id, sample]));
  const validId = id => /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/.test(id);
  const recordings = state.recordings.map(record => {
    const file = record.id + '.' + filenameTypes[record.mime];
    const bytes = files['recordings/' + file];
    if (!validId(record.id) || !phones.has(record.phone) || !filenameTypes[record.mime] ||
        file !== record.file || !bytes || bytes.length < 32 ||
        (record.sample != null && samples.get(record.sample)?.phone !== record.phone)) throw new Error('恢复包录音无效');
    return {...record, note: String(record.note ?? '').slice(0, 2000),
      created: String(record.created ?? ''), blob: new Blob([bytes], {type: record.mime})};
  });
  const attempts = state.attempts.map(item => {
    const options = groups.find(group => group.id === item.group)?.samples;
    const sampleChoice = item.kind === 'sample-choice';
    if (!validId(item.id) || !samples.has(item.sample) || (sampleChoice
      ? !options?.includes(item.sample) || !options.includes(item.choice)
      : !phones.has(item.choice))) throw new Error('恢复包练习记录无效');
    return {...item, created: String(item.created ?? ''), correct: item.choice === (sampleChoice ? item.sample : samples.get(item.sample).phone)};
  });
  return json(await editStore(['recordings', 'attempts'], 'readwrite', (tx, set) => {
    let added = 0;
    set({added});
    for (const [name, items] of Object.entries({recordings, attempts})) {
      const store = tx.objectStore(name);
      for (const record of items) {
        const add = store.add(record);
        add.onsuccess = () => {
          if (name === 'recordings') set({added: ++added});
        };
        add.onerror = event => {
          if (add.error.name === 'ConstraintError') { event.preventDefault(); event.stopPropagation(); }
        };
      }
    }
  }));
}

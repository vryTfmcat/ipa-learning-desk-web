import {setupVowelListening} from './vowel-listening.mjs';
import {setupIPAChart} from './ipa-chart.mjs';
import {SegmentDesk} from './segments.js';
import {setupEnglish} from './english/typing.mjs';
const $ = (q) => document.querySelector(q);
const $$ = (q) => [...document.querySelectorAll(q)];
const webEdition = !!document.querySelector('meta[name="ipa-web-edition"]');
const webRuntime = webEdition ? import('./web/browser-api.mjs') : null;
let recordingURL;
const siteURL = path => webEdition && path.startsWith('/') ? new URL('.' + path, import.meta.url) : path;

let catalog, state, phones, legacy = [], selected = 'i', token, currentSample, samples, exercises;
let recorder = null, stream = null, pending = null, selectedRecording = null, recordingTarget = null;
let context, playing = null, generation = 0, quiz = null, quizHeard = false, english;
let quizBusy = false;
let chartSetup, vowelListeningSetup;
let chimeraAvailable = null, chimeraBusy = false, chimeraResultURL = null, chimeraReference = null;
let pendingURL = null, toastTimer, recordingTimer, desk, micOpening = false;
let mandarin, learningMode='ipa', lessonId='zh-i', ipaSelected='i';
const lesson=()=>learningMode==='mandarin'?mandarin.lessons.find(l=>l.id===lessonId):null;

function toast(text, error = false) {
  $('#toast').textContent = text; $('#toast').className = error ? 'error' : ''; $('#toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').hidden = true, 5500);
}
async function request(path, body, raw = false) {
  if (webEdition) return (await webRuntime).browserRequest(path, body);
  const options = body === undefined ? {} : {method:'POST', headers:{'X-IPA-Token': token, ...(raw ? {} : {'Content-Type':'application/json'})}, body: raw ? body : JSON.stringify(body)};
  const response = await fetch(path, options);
  if (!response.ok) { let message = `请求失败 ${response.status}`; try {message = (await response.json()).error || message;} catch {} throw new Error(message); }
  return response;
}
const json = async (path, body) => (await request(path, body)).json();
function stop() {
  desk?.stop();
  if (webEdition) globalThis.speechSynthesis?.cancel();
  english?.cancel();
  generation++;
  if (playing) { playing.pause(); playing.currentTime = 0; playing = null; }
  $('#playing').textContent = '播放已停止';
}
async function play(url, label, loop = false, sequence = null, volume = 1, rate = 1) {
  if(micOpening||recorder?.state==='recording') throw new Error('请先停止录音，再播放示范或回听');
  desk?.stop();
  const ticket = sequence ?? ++generation;
  if (ticket !== generation) return;
  if (playing) { playing.pause(); playing.currentTime = 0; }
  const audio = new Audio(siteURL(url)); audio.loop = loop; audio.volume = volume; audio.playbackRate = rate; playing = audio;
  $('#playing').textContent = '正在播放 · ' + label;
  return new Promise((resolve, reject) => {
    const finish = () => { if(playing === audio) { playing = null; $('#playing').textContent = '播放结束 · ' + label; } resolve(); };
    audio.onended = finish; audio.onpause = () => { if (!audio.ended) resolve(); };
    audio.onerror = () => reject(new Error('音频无法播放，请检查文件或浏览器格式支持'));
    audio.play().catch(reject);
  });
}
async function sequence(items) {
  stop(); const ticket = generation;
  for (const item of items) { if (ticket !== generation) break; await play(item.url, item.label, false, ticket); }
}
function audioContext() { context ??= new AudioContext(); return context; }
function wave(source, canvas, guard = null) {
  const kind=canvas.id==='record-wave'?'recording':'reference';
  const id=kind==='reference'?currentSample?.id:(pending?'pending':selectedRecording?.id);
  return desk.load(kind,source,id??null,guard);
}
function sampleFor(id) { return catalog.samples.find(x=>x.phone===id&&!x.lessons); }
function view(name) {
  stop();
  if(micOpening||recorder?.state==='recording'){toast('请先停止当前录音');return;}
  $$('.view').forEach(x=>x.hidden = x.id !== 'view-'+name);
  $$('nav button[data-view]').forEach(x=>x.classList.toggle('active',x.dataset.view === name));
  const labels = {learn:['从一个声音开始','看音标，听示范，录下自己的发音。'],chart:['互动国际音标表','点击音标试听，或查看写法与说明。'],compare:['听见细微的差别','从一组对比，理解一个发音特征。'],practice:['把声音认出来','先听，再选择，最后揭晓。'],'vowel-listening':['元音听辨','听真人录音，在舌位图或韵母选项里选答案。'],compose:['英语发声','拼写、查询美式 IPA，或直接用音素合成。'],chimera:['Chimera 合成','用模拟声道合成 IPA，试听后可导出 WAV。']};
  $('#page-title').textContent=labels[name][0]; $('#page-subtitle').textContent=labels[name][1];
  if(name==='compose') english?.focus();
  if(name==='chimera') refreshChimeraStatus();
  if(name==='chart') openIPAChart();
  if(name==='vowel-listening') {
    vowelListeningSetup ??= Promise.all([json('/ipa-chart.json'), json('/vowel-listening/banks.json')])
      .then(([chart, banks]) => setupVowelListening($('#view-vowel-listening'), chart, banks, {play, stop}))
      .catch(caught => {
        vowelListeningSetup = null;
        $('#vowel-listen-answer').textContent = '题库加载失败，请切回后重试。';
        error(caught);
      });
  }
  if(name==='learn') renderPhone(); if(name==='practice' && !quiz) newQuestion().catch(error);
}
function error(e) { toast(e.message || String(e), true); }
function renderTiles(filter=$('.segmented .selected')?.dataset.filter||'常用') {
  const root=$('#phone-grid'); root.replaceChildren();
  const category=$('#phone-kind-filter').value, query=$('#phone-search').value.trim().normalize('NFD').toLocaleLowerCase();
  const visible=catalog.phones.filter(p=>(filter==='全部'||p.common!==false)&&(category==='全部分类'||p.kind===category)&&(!query||[p.ipa,p.name,p.kind,...p.features,p.example||''].join(' ').normalize('NFD').toLocaleLowerCase().includes(query)));
  $('#inventory-count').textContent=`${visible.length} / ${catalog.phones.length}`;
  for(const p of visible) {
    const b=document.createElement('button'); b.className='phone-tile'+(p.id===selected?' active':''); b.dataset.phone=p.id;
    const sym=document.createElement('span');sym.className='ipa';sym.textContent=p.ipa;
    const info=document.createElement('small');info.textContent=sampleFor(p.id)?'真人参考':p.legacy?'可合成':['附加符','超音段','声调'].includes(p.kind)?'转写标记':'待补音频';b.append(sym,info);
    if(sampleFor(p.id)){const dot=document.createElement('span');dot.className='audio-dot';b.append(dot);}
    b.onclick=()=>selectPhone(p.id); root.append(b);
  }
  if(!visible.length){const empty=document.createElement('p');empty.className='empty-inventory';empty.textContent='未找到匹配项。可切换“完整目录”，或清空搜索和分类。';root.append(empty);}
}
function selectPhone(id) {
  if(micOpening||recorder?.state==='recording') {toast('请先停止当前录音');return;}
  if(pending && !confirm('当前录音尚未保存。切换音标会丢弃这次未保存录音，是否继续？')) return;
  stop(); clearPending(); selected=id; selectedRecording=null;
  $$('.phone-tile').forEach(b=>b.classList.toggle('active',b.dataset.phone===selected));renderPhone();
}
function renderPhone() {
  const p=phones.get(selected), activeLesson=lesson();
  const example=activeLesson&&catalog.samples.find(sample=>sample.lessons?.includes(activeLesson.id));
  currentSample=example||(activeLesson?.reference===false?null:sampleFor(selected));
  $('#big-ipa').textContent=p.ipa;$('#phone-name').textContent=p.name;$('#phone-kind').textContent=p.kind;
  $('#tip').textContent=lesson()?lesson().tip:p.tip;$('#features').replaceChildren(...p.features.map(f=>{const s=document.createElement('span');s.textContent=f;return s;}));
  $('#codepoints').textContent=[...(p.raw||p.ipa)].map(c=>'U+'+c.codePointAt(0).toString(16).toUpperCase().padStart(4,'0')).join(' · ');
  const toneLesson=lesson()?.group==='声调';$('.phone-detail').classList.toggle('tone-detail',toneLesson);
  if(toneLesson){
    $('#big-ipa').textContent=lesson().ipa;$('#phone-name').textContent=`${lesson().text} ${lesson().pinyin} · 单字调型`;$('#phone-kind').textContent='声调';
    $('#features').replaceChildren(...['单字调','调型示意','相对音高'].map(f=>Object.assign(document.createElement('span'),{textContent:f})));
    $('#codepoints').textContent='调型是学习示意；具体实现随语境变化。';
  }
  $('#sample-badge').textContent=currentSample?'真人 · 来源页标注':'素材待补';
  $('#sample-description').textContent=currentSample?`${currentSample.transcription} · ${currentSample.author} · 原始录音`:(p.kind==='附加符'||p.kind==='超音段'||p.kind==='声调')?'这是转写标记，不是独立的音。按说明中的组合或示例练习。':'此条目暂缺本地真人参考。可查看说明、录音或使用已支持的英语映射合成。';
  $('#try-chimera').hidden = !!activeLesson || !['元音','辅音','组合音','非肺部气流'].includes(p.kind);
  $('#play-reference').disabled=!currentSample;$('#loop-reference').disabled=!currentSample;
  $('#play-synth').hidden=learningMode==='mandarin';$('#play-synth').disabled=learningMode==='mandarin'||!p.legacy||!legacy.length;
  const detail=$('#source-detail'); detail.replaceChildren();
  if(currentSample) {
    const s=currentSample;const text=document.createElement('p');text.textContent=`作者：${s.author}。目标/内容：${s.transcription}。${s.description||''} ${s.review}。${s.changes}。取得日期：${s.retrieved}。`;
    const source=document.createElement('a');source.href=s.source;source.target='_blank';source.rel='noreferrer';source.textContent='原文件说明 ↗';
    const license=document.createElement('a');license.href=s.license_url;license.target='_blank';license.rel='noreferrer';license.textContent=s.license+' ↗';
    const hash=document.createElement('small');hash.textContent='SHA-256 '+s.sha256; detail.append(text,source,license,document.createElement('br'),hash);
  } else detail.textContent=p.legacy_note||'暂未收录本地示范；可查官方音标表和发音动作来源。转写标记应放入组合或语境中学习。';
  if(example){
    $('#sample-badge').textContent='普通话真人例字';
    $('#sample-description').textContent=example.transcription+' · '+example.author;
  }else if(activeLesson){
    $('#sample-badge').textContent=currentSample?'通用 IPA 真人参考':'普通话真人待补';
    $('#sample-description').textContent=currentSample?`${currentSample.transcription} · ${currentSample.author} · 这是通用 IPA 素材，不是“${lesson().text}”的普通话录音。`:'本课暂无已授权的普通话真人参考；可听上方本机合成、录音并单独选段循环。';
    if(!currentSample)detail.textContent='本课未收录普通话真人录音。上方合成例字由本机 Windows 中文音色生成，不能替代真人审音。';
  }
  renderRecordings();
}
function renderRecordings() {
  const list=state.recordings.filter(r=>r.phone===selected&&(lesson()?r.lesson===lessonId:!r.lesson)).slice().reverse();const select=$('#record-select');select.replaceChildren();
  if(!list.length){const o=new Option('还没有保存的录音','');select.add(o);selectedRecording=null;}
  else {
    for(const r of list)select.add(new Option(`${new Date(r.created).toLocaleString('zh-CN')} · ${r.note||'未写备注'}`,r.id));
    selectedRecording=list.find(r=>r.id===selectedRecording?.id)||list[0];select.value=selectedRecording.id;
  }
  $('#note').value=selectedRecording?.note||'';$('#save-note').disabled=!selectedRecording;
  $('#mandarin-note').disabled=!selectedRecording||!!pending;
  $('#record-status').textContent=pending?'新录音未保存':selectedRecording?'已保存 '+list.length+' 次':'等待录音';
  $('#play-recording').disabled=!pending&&!selectedRecording;
  $('#play-ab').disabled=(!pending&&!selectedRecording)||!currentSample;
  desk.restore(pending?'pending':selectedRecording?.id||(lesson()?'lesson:'+lessonId:'phone:'+selected),pending?.segments||selectedRecording?.segments);
  const target=selected, rid=selectedRecording?.id, draft=pending;
  wave(currentSample?'/'+currentSample.file:null,$('#reference-wave'),()=>selected===target).catch(error);
  wave(pending?pending.blob:recordURL(),$('#record-wave'),()=>selected===target&&pending===draft&&selectedRecording?.id===rid).catch(error);
  $('#save-segments').disabled=!pending&&!selectedRecording;
  renderStats();
}
function recordURL() {
  if (pendingURL || !selectedRecording) return pendingURL;
  const file = selectedRecording.file;
  return webEdition ? recordingURL(file) : '/recordings/' + file;
}
function clearPending() { if(pendingURL)URL.revokeObjectURL(pendingURL);pendingURL=null;pending=null;$('#unsaved').hidden=true; }
async function toggleRecord() {
  if(recorder?.state==='recording') {recorder.stop();return;}
  if(pending && !confirm('上一段录音尚未保存，重新录音会丢弃它，是否继续？'))return;
  stop();clearPending();
  desk.restore('pending',{...desk.snapshot(null),recording:null});desk.load('recording',null,null);
  if(!navigator.mediaDevices?.getUserMedia)throw new Error('此浏览器无法使用麦克风，请使用 HTTPS 网页或本机地址');
  micOpening=true;
  try {stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});}
  catch(e) {throw new Error(e.name==='NotAllowedError'?'麦克风权限未开启。请在地址栏允许麦克风后重试。':e.name==='NotFoundError'?'未找到可用麦克风。连接麦克风后重试。':'无法打开麦克风：'+e.message);}finally{micOpening=false;}
  const mime=['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find(x=>MediaRecorder.isTypeSupported(x));
  if(!mime){stream.getTracks().forEach(t=>t.stop());throw new Error('浏览器没有支持的录音格式');}
  recordingTarget={phone:selected,sample:currentSample?.id??null,...(lesson()?{lesson:lessonId}:{})};const chunks=[];
  try {recorder=new MediaRecorder(stream,{mimeType:mime});}catch(e){stream.getTracks().forEach(t=>t.stop());throw e;}
  recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
  recorder.onerror=e=>{error(e.error||new Error('录音失败'));recorder.stop();};
  recorder.onstop=()=>{
    clearTimeout(recordingTimer);stream.getTracks().forEach(t=>t.stop());
    const blob=new Blob(chunks,{type:recorder.mimeType});
    $('#record').textContent='● 开始录音';$('#record').classList.remove('is-recording');
    if(blob.size<32){toast('没有取得有效音频，请重试',true);return;}
    pending={blob,...recordingTarget};pendingURL=URL.createObjectURL(blob);$('#unsaved').hidden=false;
    renderRecordings();toast('录音已停止。回听后点击“保存这次录音”。');
  };
  recorder.start();$('#record').textContent='■ 停止录音';$('#record').classList.add('is-recording');$('#record-status').textContent='正在录音 · 最长 60 秒';
  $('#record-wave-info').textContent='正在录音，停止后生成整段波形。';
  recordingTimer=setTimeout(()=>{if(recorder.state==='recording')recorder.stop();},60000);
}
async function saveRecording() {
  if(!pending)return;
  const snapshot=pending;const button=$('#save-recording');button.disabled=true;
  try {
    const bytes=new Uint8Array(await snapshot.blob.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
    const item=await json('/api/recordings',{phone:snapshot.phone,sample:snapshot.sample,mime:snapshot.blob.type,audio:btoa(binary),...(snapshot.lesson?{lesson:snapshot.lesson}:{}),segments:desk.snapshot('pending')});
    state.recordings.push(item);selectedRecording=item;clearPending();renderRecordings();desk.savedNow(item.segments);toast('已保存到本机。重新打开后仍可回听。');
  }finally{button.disabled=false;}
}
async function synth(ids) {
  if(micOpening||recorder?.state==='recording')throw new Error('请先停止录音再试听合成音');
  stop(); const ticket=generation;
  $('#playing').textContent='正在生成机械合成音…';
  const blob=await (await request('/api/speech',{ids})).blob();if(ticket!==generation)return;
  const url=URL.createObjectURL(blob);try{await play(url,'英语机械合成',false,ticket);}finally{URL.revokeObjectURL(url);}
}
const exerciseCategories = {
  vowels: 'IPA 元音',
  consonants: 'IPA 辅音',
  mandarin: '普通话送气与四声',
};
function sampleLabel(sample) {
  if (sample.lessons) {
    const course = mandarin.lessons.find(row => row.id === sample.lessons[0]);
    return `${course.text} ${course.pinyin}`;
  }
  return `[${phones.get(sample.phone).ipa}]`;
}
function comparison() {
  const group = exercises.get($('#compare-pair').value);
  return {...group, entries: group.samples.map(id => samples.get(id))};
}
function renderCompare() {
  const {title, entries} = comparison();
  const labels = entries.map(sampleLabel);
  $('#compare-description').textContent = title;
  $('#compare-ab').textContent = '▶ ' + labels.join(' → ');
  $('#compare-ba').textContent = '▶ ' + labels.slice().reverse().join(' → ');
  $('#compare-grid').replaceChildren(...entries.map(sample => {
    const card = Object.assign(document.createElement('article'), {className: 'card compare-phone'});
    const label = sampleLabel(sample);
    const symbol = Object.assign(document.createElement('div'), {className: 'big-ipa', textContent: label});
    const name = Object.assign(document.createElement('h2'), {
      textContent: sample.lessons ? sample.transcription : phones.get(sample.phone).name
    });
    const info = Object.assign(document.createElement('p'), {textContent: `${sample.transcription} · ${sample.author}`});
    const button = Object.assign(document.createElement('button'), {textContent: '▶ 听 ' + label});
    button.onclick = () => play('/'+sample.file, label).catch(error);
    card.append(symbol, name, info, button);
    return card;
  }));
}
function setQuizBusy(busy) {
  quizBusy = busy;
  $('#quiz-next').disabled = busy;
  $('#quiz-mode').disabled = busy;
  $('#quiz-play').disabled = busy || !quiz;
  $$('[data-answer]').forEach(button => button.disabled = busy || !quizHeard);
}
async function newQuestion() {
  if (quizBusy) return;
  stop();
  quiz = null;
  quizHeard = false;
  $('#quiz-result').textContent = '';
  $('.quiz-orb').textContent = '?';
  $('#quiz-play').textContent = '▶ 播放题目';
  $('#quiz-options').replaceChildren();
  setQuizBusy(true);
  try {
    const mode = $('#quiz-mode').value;
    const question = await json('/api/question?mode='+encodeURIComponent(mode));
    const group = exercises.get(question.group);
    if (!group) throw new Error('请重启学习台以加载新版听辨题库');
    quiz = question;
    $('#quiz-instructions').textContent = `${exerciseCategories[group.category]} · ${group.title}。先听，再选择。`;
    $('#quiz-options').replaceChildren(...quiz.options.map(id => {
      const sample = samples.get(id);
      const button = document.createElement('button');
      button.dataset.answer = id;
      const label = Object.assign(document.createElement('span'), {textContent: sampleLabel(sample)});
      button.append(label);
      if (!sample.lessons) button.append(phones.get(sample.phone).name);
      button.onclick = () => answer(id).catch(error);
      return button;
    }));
  } finally {
    setQuizBusy(false);
  }
}
async function playQuestion() {
  if (!quiz || quizBusy) return;
  const current = quiz;
  const ticket = ++generation;
  const sample = current.revealed && samples.get(current.revealed);
  await play(sample ? '/'+sample.file : current.audio, sample ? sampleLabel(sample) : '听辨题目', false, ticket);
  if (quiz !== current || ticket !== generation || sample) return;
  quizHeard = true;
  setQuizBusy(false);
}
async function answer(choice) {
  if (!quiz || !quizHeard || quizBusy) return;
  const current = quiz;
  setQuizBusy(true);
  try {
    const result = await json('/api/answer', {id: current.id, choice});
    state.attempts.push(result);
    quizHeard = false;
    current.revealed = result.sample;
    const sample = samples.get(result.sample);
    $('.quiz-orb').textContent = sampleLabel(sample);
    $('#quiz-result').textContent = `${result.correct ? '辨认正确。' : '本题答案是 '+sampleLabel(sample)+'。'} ${sample.transcription} · ${sample.author}`;
    $('#quiz-play').textContent = '▶ 重听答案';
    renderStats();
  } finally {
    setQuizBusy(false);
  }
}
function renderStats(){
  const a=state.attempts,n=a.length,correct=a.filter(x=>x.correct).length;
  $('#stats-number').replaceChildren(document.createTextNode(String(n)),Object.assign(document.createElement('span'),{textContent:'次作答'}));
  $('#stats-detail').textContent=n?`辨认正确 ${correct} 次 · 待复习 ${n-correct} 次`:'作答记录会保存在本机。';
  $('#attempt-list').replaceChildren(...a.slice(-5).reverse().map(x=>{
    const d=document.createElement('div'); d.className='attempt';
    const label=x.kind==='sample-choice'?sampleLabel(samples.get(x.choice)):`[${phones.get(x.choice)?.ipa||x.choice}]`;
    d.textContent=`${x.correct?'✓':'↻'} 选择 ${label} · ${new Date(x.created).toLocaleString('zh-CN')}`;
    return d;
  }));
}
async function playEnglish(spec, settings) {
  const ticket = generation;
  const response = await request('/api/english/speech', {...spec, rate: settings.rate});
  if (ticket !== generation) return;
  const url = URL.createObjectURL(await response.blob());
  try { await play(url, '英语机械合成', false, ticket, settings.volume); }
  finally { URL.revokeObjectURL(url); }
}
function saveModePreference(){try{localStorage.setItem('ipa-learning-mode',JSON.stringify({mode:learningMode,lesson:lessonId}));}catch{}}
function canChangeMode(){
  stop();
  if(micOpening||recorder?.state==='recording'){toast('请先停止当前录音');return false;}
  if(pending){toast('请先保存新录音，再切换模式或普通话课程');return false;}
  if(desk.dirty&&!confirm('当前选段设置尚未保存。切换会丢弃这些范围，是否继续？'))return false;
  return true;
}
function setLearningMode(next){
  if(!canChangeMode())return;
  if(next==='mandarin'&&learningMode!=='mandarin')ipaSelected=selected;
  learningMode=next;selected=lesson()?.phone||ipaSelected;selectedRecording=null;
  saveModePreference();renderMode();renderTiles();view('learn');
}
function selectLesson(id){
  if(!canChangeMode())return;
  lessonId=id;selected=lesson().phone;selectedRecording=null;saveModePreference();renderMode();renderPhone();
}
function renderMode(){
  const zh=learningMode==='mandarin';$('#ipa-inventory').hidden=zh;$('#mandarin-mode').hidden=!zh;
  for(const [id,active] of [['mode-ipa',!zh],['mode-mandarin',zh]]){$('#'+id).classList.toggle('active',active);$('#'+id).setAttribute('aria-pressed',String(active));}
  if(!zh)return;
  const l=lesson();$('#mandarin-title').textContent=`${l.text} · ${l.pinyin}`;$('#mandarin-group-label').textContent=l.group;
  const personal=$('#mandarin-personal');
  personal.hidden=!catalog.personalLessons.includes(l.id);
  if(!personal.hidden) personal.textContent=`▶ 听我的拼音录音（${l.personal_pinyin}）`;
  $('#mandarin-target').textContent=`${l.group==='声调'?'音节调型':'目标部分'} [${l.ipa}]`;
  $('#mandarin-tip').textContent=l.tip;$('#mandarin-checks').replaceChildren(...l.checks.map(x=>Object.assign(document.createElement('li'),{textContent:x})));
  $('#mandarin-contrast').textContent=l.contrast+' '+l.scope;
  $('#mandarin-sources').replaceChildren(...mandarin.sources.map(x=>{const a=document.createElement('a');a.textContent=x.title+' ↗';a.href=x.url;a.target='_blank';a.rel='noreferrer';return a;}));
  const q=$('#mandarin-search').value.trim().normalize('NFD').toLowerCase(),group=$('#mandarin-group').value;
  const rows=mandarin.lessons.filter(x=>(group==='全部课程'||x.group===group)&&(!q||[x.text,x.pinyin,x.ipa,x.search,x.tip].join(' ').normalize('NFD').toLowerCase().includes(q)));
  $('#mandarin-grid').replaceChildren(...rows.map(x=>{const b=document.createElement('button');b.dataset.lesson=x.id;b.className='mandarin-tile'+(x.id===lessonId?' active':'');const word=document.createElement('strong');word.textContent=x.text;const py=document.createElement('span');py.textContent=x.pinyin;const ipa=document.createElement('small');ipa.textContent='['+x.ipa+']';b.append(word,py,ipa);b.onclick=()=>selectLesson(x.id);return b;}));
  if(!rows.length)$('#mandarin-grid').textContent='未找到课程，请清空搜索或切换分类。';
}
async function speakMandarin(){
  if(micOpening||recorder?.state==='recording')throw new Error('请先停止录音再听合成例字');
  stop();const ticket=generation,l=lesson();$('#playing').textContent='正在生成普通话合成例字…';
  if (webEdition) {
    const synth = globalThis.speechSynthesis;
    const voice = synth?.getVoices().find(voice => voice.localService && /^zh[-_]?(CN|Hans)/i.test(voice.lang));
    if (!voice) {
      $('#playing').textContent = '当前浏览器没有可用的本机普通话语音';
      throw new Error('请启用系统普通话音色，或使用真人示范与普通话听辨题库');
    }
    const utterance = new SpeechSynthesisUtterance(l.tts_text);
    utterance.voice = voice;
    utterance.onend = () => { if (ticket === generation) $('#playing').textContent = '播放结束 · 普通话合成'; };
    utterance.onerror = () => {
      if (ticket === generation) $('#playing').textContent = '浏览器无法播放本机普通话音色';
    };
    synth.speak(utterance);
    return;
  }
  const blob=await(await request('/api/mandarin-speech',{lesson:l.id})).blob();if(ticket!==generation)return;
  const url=URL.createObjectURL(blob);try{await play(url,`普通话本机合成 · ${l.text} ${l.pinyin}`,false,ticket);}finally{URL.revokeObjectURL(url);}
}
async function openIPAChart() {
  try {
    chartSetup ??= json('/ipa-chart.json').then(data => setupIPAChart(data, {
      phones,
      begin: () => { stop(); return generation; },
      current: ticket => ticket === generation,
      play: (url, label, ticket) => play(url, label, false, ticket),
      available: async () => (await json('/api/chimera/status')).available,
      synthesize: async ipa => {
        const response = await request('/api/chimera/speech', {ipa, voice: 'male'});
        const warning = decodeURIComponent(response.headers.get('X-Chimera-Warnings') || '');
        if (warning) throw new Error('这个示例未完整发音 · ' + warning);
        return response.blob();
      },
    }));
    await (await chartSetup)();
  } catch (exc) {
    chartSetup = null;
    $('#chart-engine-note').textContent = exc.message;
  }
}
function resetChimeraResult() {
  stop();
  if (chimeraResultURL) URL.revokeObjectURL(chimeraResultURL);
  chimeraResultURL = null;
  $('#chimera-download').removeAttribute('href');
  for (const id of ['download', 'replay', 'warnings', 'marks']) $('#chimera-'+id).hidden = true;
  $('#chimera-status').textContent = chimeraAvailable === null ? '正在检查本机引擎。' : chimeraAvailable ? '本机引擎已就绪。' : '本机尚未配置 Chimera。';
}
async function refreshChimeraStatus() {
  try {
    chimeraAvailable = (await json('/api/chimera/status')).available;
    if (!chimeraResultURL && !chimeraBusy) {
      $('#chimera-status').textContent = chimeraAvailable ? '本机引擎已就绪。' : '本机尚未配置 Chimera。';
    }
  } catch {
    chimeraAvailable = false;
    $('#chimera-status').textContent = '请重启学习台以加载 Chimera 接口。';
  }
  $('#chimera-render').disabled = !chimeraAvailable || chimeraBusy;
}
async function renderChimera() {
  if (!chimeraAvailable || chimeraBusy) return;
  resetChimeraResult();
  const ticket = generation;
  const status = $('#chimera-status');
  chimeraBusy = true;
  $('#chimera-render').disabled = true;
  status.textContent = '正在合成…';
  try {
    const response = await request('/api/chimera/speech', {
      ipa: $('#chimera-ipa').value, voice: $('#chimera-voice').value,
    });
    const audio = await response.blob();
    if (ticket !== generation) return;
    chimeraResultURL = URL.createObjectURL(audio);
    const download = $('#chimera-download');
    download.href = chimeraResultURL;
    download.hidden = false;
    $('#chimera-replay').hidden = false;
    const warnings = decodeURIComponent(response.headers.get('X-Chimera-Warnings') || '');
    const notices = $('#chimera-warnings');
    notices.textContent = warnings ? '部分输入未发音 · '+warnings : '';
    notices.hidden = !warnings;
    $('#chimera-marks p').textContent = decodeURIComponent(response.headers.get('X-Chimera-Marks') || '');
    $('#chimera-marks').hidden = !$('#chimera-marks p').textContent;
    status.textContent = '已生成 WAV。';
    await play(chimeraResultURL, 'Chimera 合成', false, ticket);
  } catch (exc) {
    if (ticket === generation) status.textContent = exc.message;
  } finally {
    chimeraBusy = false;
    $('#chimera-render').disabled = !chimeraAvailable;
    if ($('#view-chimera').hidden && !chimeraResultURL) status.textContent = '';
    if (status.textContent === '正在合成…') status.textContent = '合成已取消。';
  }
}
function fillChimera(ipa, reference = null) {
  resetChimeraResult();
  $('#chimera-ipa').value = ipa;
  chimeraReference = reference;
  $('#chimera-reference').hidden = !reference;
}
function bindChimera() {
  $('#chimera-form').onsubmit = event => { event.preventDefault(); renderChimera(); };
  $('#chimera-ipa').oninput = () => fillChimera($('#chimera-ipa').value);
  $('#chimera-voice').onchange = resetChimeraResult;
  for (const button of $$('[data-chimera-example]')) {
    button.onclick = () => fillChimera(button.dataset.chimeraExample);
  }
  $('#chimera-replay').onclick = () => play(chimeraResultURL, 'Chimera 合成').catch(error);
  $('#chimera-reference').onclick = () => play('/'+chimeraReference.file, chimeraReference.transcription).catch(error);
  $('#try-chimera').onclick = () => {
    const phone = phones.get(selected);
    const ipa = phone.kind === '辅音' ? 'a'+phone.ipa+'a' : phone.ipa;
    view('chimera');
    if (!$('#view-chimera').hidden) fillChimera(ipa, sampleFor(phone.id));
  };
  window.addEventListener('pagehide', () => {
    if (chimeraResultURL) URL.revokeObjectURL(chimeraResultURL);
  });
}
function bind(){
  bindChimera();
  $('#mode-ipa').onclick=()=>setLearningMode('ipa');$('#mode-mandarin').onclick=()=>setLearningMode('mandarin');
  $('#mandarin-search').oninput=renderMode;$('#mandarin-group').onchange=renderMode;
  $('#mandarin-speak').onclick=()=>speakMandarin().catch(error);
  $('#mandarin-personal').onclick=()=>play(`/api/mandarin-personal/${lessonId}`,`我的拼音录音 · ${lesson().personal_pinyin}`).catch(error);
  $('#mandarin-note').onclick=()=>{const l=lesson();$('#note').value=[$('#note').value,`普通话：${l.text} ${l.pinyin} [${l.ipa}]`,...l.checks.map(x=>'待确认：'+x)].filter(Boolean).join('\n').slice(0,2000);toast('已加入备注草稿，请点“保存备注”');};
  $$('nav button[data-view]').forEach(button => button.onclick = () => {
    const name = button.dataset.view;
    view(name);
    if (!$('#view-'+name).hidden) history.replaceState(null, '', '#'+(name === 'learn' && lesson() ? 'mandarin' : name));
  });
  window.addEventListener('hashchange', openHashView);
  $('#phone-search').oninput=()=>renderTiles();$('#phone-kind-filter').onchange=()=>renderTiles();
  $('#copy-phone').onclick=async()=>{try{const p=phones.get(selected),text=lesson()?.ipa||p.raw||p.ipa;await navigator.clipboard.writeText(text);toast('已复制 '+text);}catch(e){error(e);}};
  $$('.segmented button').forEach(b=>b.onclick=()=>{$$('.segmented button').forEach(x=>x.classList.toggle('selected',x===b));renderTiles(b.dataset.filter);});
  $('#play-reference').onclick=()=>play('/'+currentSample.file,'真人参考 ['+selected+']',$('#loop-reference').getAttribute('aria-pressed')==='true').catch(error);
  $('#loop-reference').onclick=()=>{const b=$('#loop-reference'),value=b.getAttribute('aria-pressed')!=='true';b.setAttribute('aria-pressed',String(value));b.textContent=value?'↻ 循环开启':'↻ 循环';if(playing)playing.loop=value;};
  $('#play-synth').onclick=()=>synth([phones.get(selected).legacy]).catch(error);
  $('#record').onclick=async()=>{const b=$('#record');b.disabled=true;try{await toggleRecord();}catch(e){error(e);}finally{b.disabled=false;}};$('#save-recording').onclick=()=>saveRecording().catch(error);
  $('#play-recording').onclick=()=>play(recordURL(),'我的录音').catch(error);
  $('#play-ab').onclick=()=>sequence([{url:'/'+currentSample.file,label:'真人示范'},{url:recordURL(),label:'我的录音'}]).catch(error);
  $('#record-select').onchange=()=>{if(micOpening||recorder?.state==='recording'||pending){toast('请先停止并保存新录音再切换历史录音');$('#record-select').value=selectedRecording?.id||'';return;}stop();selectedRecording=state.recordings.find(r=>r.id===$('#record-select').value);renderRecordings();};
  $('#save-note').onclick=async()=>{try{await json('/api/note',{id:selectedRecording.id,note:$('#note').value});selectedRecording.note=$('#note').value;renderRecordings();toast('备注已保存');}catch(e){error(e);}};
  $('#stop-all').onclick=stop;
  $('#save-segments').onclick=async()=>{
    try{
      if(pending){toast('请点击“保存这次录音”，同时保存音频与选段');return;}
      if(!selectedRecording)return;
      const item=selectedRecording,segments=desk.snapshot(item.id);
      await json('/api/segments',{id:item.id,segments});item.segments=segments;
      if(selectedRecording===item&&!pending)desk.savedNow(segments);
      toast('选段设置已保存，原音频未修改');
    }catch(e){error(e);}
  };
  $('#compare-pair').replaceChildren(...Object.entries(exerciseCategories).map(([category, label]) => {
    const section = Object.assign(document.createElement('optgroup'), {label});
    for (const group of exercises.values()) {
      if (group.category === category) {
        section.append(new Option(group.samples.map(id => sampleLabel(samples.get(id))).join(' – '), group.id));
      }
    }
    return section;
  }));
  $('#compare-pair').onchange=()=>{stop();renderCompare();};
  const pair=reverse=>{
    const {entries}=comparison();
    return sequence((reverse?entries.reverse():entries).map(sample=>({url:'/'+sample.file,label:sampleLabel(sample)})));
  };
  $('#compare-ab').onclick=()=>pair(false).catch(error);$('#compare-ba').onclick=()=>pair(true).catch(error);
  $('#go-record').onclick=()=>view('learn');
  $('#quiz-mode').append(...Object.entries(exerciseCategories).map(([value,label])=>new Option(label,value)));
  $('#quiz-mode').append(...Array.from(exercises.values(), group => new Option(group.title,group.id)));
  $('#quiz-mode').onchange=()=>newQuestion().catch(error);
  $('#quiz-play').onclick=()=>playQuestion().catch(error);
  $('#quiz-next').onclick=()=>newQuestion().catch(error);
  $('#export').onclick = async () => {
    if (pending) toast('未保存的新录音不在导出包中');
    const button = $('#export');
    try {
      if (webEdition) {
        button.disabled = true;
        const ready = $('#export-ready');
        const previous = ready.getAttribute('href');
        ready.hidden = true;
        if (previous) URL.revokeObjectURL(previous);
        ready.href = URL.createObjectURL(await (await request('/api/export')).blob());
        ready.hidden = false;
        ready.focus();
        toast('备份已生成，点击「下载 ZIP 备份」保存。');
      } else {
        const link = document.createElement('a');
        link.href = '/api/export';
        link.download = 'ipa-study-backup.zip';
        link.click();
      }
    } catch (e) { error(e); }
    finally { button.disabled = false; }
  };
  $('#import').onclick=()=>$('#import-file').click();$('#import-file').onchange=async()=>{const f=$('#import-file').files[0];if(!f)return;try{if(f.size>24*1024*1024)throw new Error('恢复包上限 24 MiB');const result=await(await request('/api/import',f,true)).json();state=await json('/api/state');renderRecordings();toast('已合并恢复，新增 '+result.added+' 条录音');}catch(e){error(e);}finally{$('#import-file').value='';}};
  window.addEventListener('pagehide',()=>{stop();if(recorder?.state==='recording')recorder.stop();stream?.getTracks().forEach(t=>t.stop());});
  window.addEventListener('beforeunload',e=>{stop();if(pending||desk.dirty||micOpening||recorder?.state==='recording'){e.preventDefault();e.returnValue='';}});
}
async function init(){
  if (webEdition) {
    ({recordingURL} = await webRuntime);
    $('#mandarin-speak').textContent = '▶ 听例字（系统普通话音色）';
    $('#mandarin-audio-note').textContent = '使用浏览器可用的本机普通话音色。真人练习可打开「元音听辨」并选择普通话题库。';
    $('#english-free-espeak').closest('dd').previousElementSibling.textContent = '合成引擎';
  }
  let groups;
  [catalog,mandarin,groups]=await Promise.all([json('/api/catalog'),json('/mandarin.json'),json('/exercises.json')]);token=catalog.token;phones=new Map(catalog.phones.map(p=>[p.id,p]));
  samples=new Map(catalog.samples.map(sample=>[sample.id,sample]));
  exercises=new Map(groups.map(group=>[group.id,group]));
  $('#inventory-summary').textContent=`${catalog.phones.length} 个条目 · ${catalog.samples.filter(s=>!s.lessons).length} 段通用 IPA 真人参考 · 录音保存在${webEdition ? '此浏览器' : '本机'}`;
  [state,legacy]=await Promise.all([json('/api/state'),json('/api/phonemes')]);
  desk=new SegmentDesk({context:audioContext,interrupt:stop,canPlay:()=>{if(micOpening||recorder?.state==='recording')throw new Error('请先停止录音，再播放选段');},notify:toast,changed:()=>{},read:async url=>(await request(url)).arrayBuffer(),phone:()=>phones.get(selected)?.ipa||selected});
  try{const pref=JSON.parse(localStorage.getItem('ipa-learning-mode'));if(pref?.mode==='mandarin'){learningMode='mandarin';if(mandarin.lessons.some(x=>x.id===pref.lesson))lessonId=pref.lesson;selected=lesson().phone;}}catch{}
  bind();renderMode();renderTiles();renderStats();renderCompare();
  english=setupEnglish({phonemes:legacy, request:json, play:playEnglish, stop, toast});
  openHashView();
}
function openHashView() {
  const name = location.hash.slice(1);
  if (name === 'mandarin') setLearningMode('mandarin');
  else view(['chart','compare','practice','vowel-listening','compose','chimera'].includes(name) ? name : 'learn');
}
init().catch(error);

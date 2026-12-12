const MIN_SEGMENT = 0.020;

export function validSegment(start,end,duration){
  return Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end>start&&end<=duration&&
    end-start>=MIN_SEGMENT-Number.EPSILON*Math.max(1,end);
}

export function fftRadix2(real,imag){
  const size=real.length;
  if(!size||size!==imag.length||(size&(size-1)))throw new RangeError('FFT size must be a power of two');
  for(let index=1,reversed=0;index<size;index++){
    let bit=size>>1;
    while(reversed&bit){reversed^=bit;bit>>=1;}
    reversed^=bit;
    if(index<reversed){
      const swapReal=real[index],swapImag=imag[index];
      real[index]=real[reversed];imag[index]=imag[reversed];
      real[reversed]=swapReal;imag[reversed]=swapImag;
    }
  }
  for(let span=2;span<=size;span*=2){
    const half=span/2,angle=-2*Math.PI/span,stepReal=Math.cos(angle),stepImag=Math.sin(angle);
    for(let offset=0;offset<size;offset+=span){
      let phaseReal=1,phaseImag=0;
      for(let index=offset;index<offset+half;index++){
        const pair=index+half;
        const evenReal=real[index],evenImag=imag[index];
        const oddReal=real[pair]*phaseReal-imag[pair]*phaseImag;
        const oddImag=real[pair]*phaseImag+imag[pair]*phaseReal;
        real[index]=evenReal+oddReal;imag[index]=evenImag+oddImag;
        real[pair]=evenReal-oddReal;imag[pair]=evenImag-oddImag;
        const nextReal=phaseReal*stepReal-phaseImag*stepImag;
        phaseImag=phaseReal*stepImag+phaseImag*stepReal;phaseReal=nextReal;
      }
    }
  }
}

export function spectrogram(channels,sampleRate,{frameCount,fftSize=2048}={}){
  const length=channels[0]?.length??0,duration=length/sampleRate;
  if(!Number.isFinite(sampleRate)||sampleRate<=0||!channels.length||channels.some(channel=>channel.length!==length))throw new RangeError('Invalid audio channels or sample rate');
  if(!Number.isSafeInteger(fftSize)||fftSize<4||(fftSize&(fftSize-1)))throw new RangeError('Invalid FFT size');
  frameCount??=Math.max(1,Math.ceil(length/(fftSize/4)));
  if(!Number.isSafeInteger(frameCount)||frameCount<1)throw new RangeError('Invalid spectrogram frame count');
  const maxFreq=Math.min(8000,sampleRate/2),binHz=sampleRate/fftSize;
  const binCount=Math.floor(maxFreq/binHz)+1,frames=[];
  const window=Float64Array.from({length:fftSize},(_,index)=>0.5-0.5*Math.cos(2*Math.PI*index/fftSize));
  const real=new Float64Array(fftSize),imag=new Float64Array(fftSize),power=new Float64Array(binCount);
  const scale=2/fftSize,half=fftSize/2;
  for(let frame=0;frame<frameCount&&length;frame++){
    const time=(frame+0.5)*duration/frameCount,offset=Math.round(time*sampleRate)-half;
    power.fill(0);
    for(const channel of channels){
      imag.fill(0);
      for(let index=0;index<fftSize;index++)real[index]=(channel[offset+index]??0)*window[index];
      fftRadix2(real,imag);
      for(let bin=0;bin<binCount;bin++){
        const gain=bin===0||bin===half?scale:2*scale;
        power[bin]+=(real[bin]**2+imag[bin]**2)*gain**2;
      }
    }
    const db=Float32Array.from(power,value=>10*Math.log10(Math.max(1e-12,value/channels.length)));
    frames.push({time,db});
  }
  return {duration,maxFreq,binHz,frames};
}

export function encodeWavSlice({channels,sampleRate,numberOfChannels},start,end){
  const length=channels[0]?.length??0,blockAlign=2*numberOfChannels;
  if(!Number.isInteger(numberOfChannels)||numberOfChannels<1||blockAlign>0xffff||channels.length!==numberOfChannels||
    !Number.isInteger(sampleRate)||sampleRate<1||sampleRate*blockAlign>0xffffffff||channels.some(channel=>channel.length!==length))throw new RangeError('无效的音频通道或采样率');
  if(!validSegment(start,end,length/sampleRate))throw new RangeError('选段须在音频时长内，且至少 0.020 秒');
  const first=Math.round(start*sampleRate),last=Math.round(end*sampleRate),dataSize=(last-first)*blockAlign;
  if(!dataSize||dataSize>0xffffffff-36)throw new RangeError('选段的 WAV 大小超出范围');
  const bytes=new Uint8Array(44+dataSize),header=new DataView(bytes.buffer);
  const tag=(offset,text)=>{for(let index=0;index<text.length;index++)bytes[offset+index]=text.charCodeAt(index);};
  tag(0,'RIFF');header.setUint32(4,36+dataSize,true);tag(8,'WAVE');tag(12,'fmt ');
  header.setUint32(16,16,true);header.setUint16(20,1,true);header.setUint16(22,numberOfChannels,true);
  header.setUint32(24,sampleRate,true);header.setUint32(28,sampleRate*blockAlign,true);
  header.setUint16(32,blockAlign,true);header.setUint16(34,16,true);
  tag(36,'data');header.setUint32(40,dataSize,true);
  let offset=44;
  for(let index=first;index<last;index++)for(const channel of channels){
    const sample=Math.max(-1,Math.min(1,channel[index]));
    header.setInt16(offset,Math.round(sample*(sample<0?32768:32767)),true);offset+=2;
  }
  return bytes;
}

export function wavFilename(phone,kind,start,end){
  const safe=(value,fallback)=>[...String(value??'').normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}_-]+/gu,'-').replace(/^[-_]+|[-_]+$/g,'')].slice(0,32).join('')||fallback;
  const phoneName=safe(phone,'ipa');
  const stem=/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(phoneName)?`ipa-${phoneName}`:phoneName;
  return `${stem}-${safe(kind,'segment')}-${start.toFixed(3)}s-${end.toFixed(3)}s.wav`;
}

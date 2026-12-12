// From Chimera at bd269c5, MIT. See CHIMERA-LICENSE.txt.
export const LAYOUT_VERSION = 1;
export const GESTURE_RECORD = 272;
export const CONTROL_KEYS = [
    "jaw",
    "tbX",
    "tbY",
    "ttX",
    "ttY",
    "ttCurl",
    "root",
    "lipAp",
    "lipProt",
    "lipWidth",
    "labiodental",
    "velum",
    "larynx",
    "epilarynx",
    "ventricular",
    "lateral",
    "dorsum",
    "abduction",
    "closure",
    "breath",
    "f0",
    "vibrato"
];
const KEY_INDEX = Object.fromEntries(CONTROL_KEYS.map((k, i)=>[
        k,
        i
    ]));
const LABEL_CAP = 24;
export function utf8(s) {
    const out = [];
    for (const ch of s){
        const c = ch.codePointAt(0);
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xc0 | c >> 6, 0x80 | c & 63);
        else if (c < 0x10000) out.push(0xe0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63);
        else out.push(0xf0 | c >> 18, 0x80 | c >> 12 & 63, 0x80 | c >> 6 & 63, 0x80 | c & 63);
    }
    return out;
}
export function fromUtf8(b) {
    let s = "";
    for(let i = 0; i < b.length;){
        const c = b[i];
        let cp;
        if (c < 0x80) cp = c, i += 1;
        else if (c < 0xe0) cp = (c & 31) << 6 | b[i + 1] & 63, i += 2;
        else if (c < 0xf0) cp = (c & 15) << 12 | (b[i + 1] & 63) << 6 | b[i + 2] & 63, i += 3;
        else cp = (c & 7) << 18 | (b[i + 1] & 63) << 12 | (b[i + 2] & 63) << 6 | b[i + 3] & 63, i += 4;
        s += String.fromCodePoint(cp);
    }
    return s;
}
export function writeGestures(buf, at, gestures, max) {
    const n = Math.min(gestures.length, max);
    const dv = new DataView(buf, at, n * GESTURE_RECORD);
    const bytes = new Uint8Array(buf, at, n * GESTURE_RECORD);
    for(let i = 0; i < n; i++){
        const g = gestures[i];
        const o = i * GESTURE_RECORD;
        const head = [
            g.t0,
            g.t1,
            g.rampIn,
            g.rampOut,
            g.strength,
            g.speed ?? NaN,
            g.releaseHold ?? NaN,
            g.tag ?? NaN
        ];
        for(let j = 0; j < 8; j++)dv.setFloat64(o + j * 8, head[j], true);
        for(let k = 0; k < CONTROL_KEYS.length; k++)dv.setFloat64(o + 64 + k * 8, NaN, true);
        for (const [key, value] of Object.entries(g.targets)){
            const k = KEY_INDEX[key];
            if (k !== undefined && value !== undefined) dv.setFloat64(o + 64 + k * 8, value, true);
        }
        if (g.label === undefined) bytes[o + 240] = 255;
        else {
            let b = utf8(g.label);
            if (b.length > LABEL_CAP) {
                let n = LABEL_CAP;
                while(n > 0 && (b[n] & 0xc0) === 0x80)n--;
                b = b.slice(0, n);
            }
            bytes[o + 240] = b.length;
            bytes.set(b, o + 241);
        }
    }
    return n;
}

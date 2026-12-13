import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

// config.js 가 비어 있으면 체험 모드: 이 브라우저(localStorage)에만 저장
export const isShared = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

// 서버 주소 후보: ① 이 사이트 주소의 /sb (Netlify가 Supabase로 대신 전달 → 학교·회사망에서 supabase.co가 막혀도 동작)
//                ② Supabase 직접 주소. 앞의 주소가 연결 실패하면 다음 주소로 자동 재시도해요.
const onNetlify = typeof location !== 'undefined' && /^https?:$/.test(location.protocol)
  && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const BASES = [...(onNetlify ? [location.origin + '/sb'] : []), SUPABASE_URL];
let goodBase = 0; // 마지막으로 성공한 주소

async function post(base, fn, args) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    return await fetch(`${base}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: ctrl.signal,
    });
  } finally { clearTimeout(timer); }
}

const PREFIX = 'promise-cal:';
export const local = {
  get(key) {
    try { return JSON.parse(localStorage.getItem(PREFIX + key)); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* 저장 불가 환경 */ }
  },
};

const MESSAGES = {
  WRONG_CODE_OR_PASSWORD: '참여코드나 비밀번호가 달라요',
  CODE_TAKEN: '이미 있는 참여코드예요. 다른 코드를 써주세요',
  INVALID_INPUT: '참여코드는 2자, 비밀번호는 4자 이상이어야 해요',
  NETWORK: '서버에 연결하지 못했어요. 인터넷 연결을 확인하고 잠시 뒤 다시 눌러주세요',
};
const fail = (code) => { throw new Error(MESSAGES[code] || code); };

async function rpc(fn, args) {
  let res = null;
  for (let i = 0; i < BASES.length && !res; i++) {
    const idx = (goodBase + i) % BASES.length;
    try {
      const r = await post(BASES[idx], fn, args);
      // 프록시가 없거나(404 페이지) 게이트웨이 오류(5xx, JSON 아님)면 다음 주소로
      const isJson = (r.headers.get('content-type') || '').includes('json');
      const proxyBroken = !isJson && (r.status === 404 || r.status >= 500);
      if (proxyBroken && i < BASES.length - 1) continue;
      res = r;
      goodBase = idx;
    } catch { /* 연결 실패 → 다음 주소 */ }
  }
  if (!res) fail('NETWORK');
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* JSON 아님 */ }
  if (!res.ok) {
    const msg = (body && body.message) || `서버 오류 (${res.status})`;
    fail(Object.keys(MESSAGES).find((k) => msg.includes(k)) || msg);
  }
  return body;
}

// ---------- 체험 모드 저장소 ----------
// promises: { code: { password, data, members: [{ name, data }] } }
const all = () => local.get('promises') || {};
function localCheck(code, password) {
  const p = all()[code];
  if (!p || p.password !== password) fail('WRONG_CODE_OR_PASSWORD');
  return p;
}
function localUpdate(code, password, fn) {
  const db = all();
  localCheck(code, password);
  fn(db[code], db);
  local.set('promises', db);
}

// ---------- API ----------
// 약속: { code, data: { title, emoji, months, expected, host, place }, people: [{ name, data }] }
// 참여자 data: { days: { 'YYYY-MM-DD': { s: 'ok'|'am'|'pm'|'all', h?, t?: 'until'|'from', memo? } }, region, done }

export async function createPromise(code, password, data) {
  if (!isShared) {
    const db = all();
    if (db[code]) fail('CODE_TAKEN');
    db[code] = { password, data, members: [] };
    return local.set('promises', db);
  }
  await rpc('create_promise', { p_code: code, p_password: password, p_data: data });
}

export async function openPromise(code, password) {
  if (!isShared) {
    const p = localCheck(code, password);
    return { code, data: p.data, people: p.members };
  }
  const res = await rpc('open_promise', { p_code: code, p_password: password });
  return { code, data: res.data, people: res.people };
}

export async function joinPromise(code, password, name) {
  if (!isShared) {
    return localUpdate(code, password, (p) => {
      if (!p.members.some((m) => m.name === name)) p.members.push({ name, data: { days: {} } });
    });
  }
  await rpc('join_promise', { p_code: code, p_password: password, p_name: name });
}

export async function saveMember(code, password, name, data) {
  if (!isShared) {
    return localUpdate(code, password, (p) => {
      const m = p.members.find((x) => x.name === name);
      if (m) m.data = data;
    });
  }
  await rpc('save_member', { p_code: code, p_password: password, p_name: name, p_data: data });
}

export async function savePromiseData(code, password, data) {
  if (!isShared) return localUpdate(code, password, (p) => { p.data = data; });
  await rpc('save_promise_data', { p_code: code, p_password: password, p_data: data });
}

export async function leavePromise(code, password, name) {
  if (!isShared) return localUpdate(code, password, (p) => { p.members = p.members.filter((m) => m.name !== name); });
  await rpc('leave_promise', { p_code: code, p_password: password, p_name: name });
}

export async function deletePromise(code, password) {
  if (!isShared) return localUpdate(code, password, (p, db) => { delete db[code]; });
  await rpc('delete_promise', { p_code: code, p_password: password });
}

// ---------- 이 기기에서 들어갔던 약속 (참여코드·비밀번호·내 이름 기억) ----------
export const sessions = {
  all: () => local.get('sessions') || {},
  get: (code) => sessions.all()[code] || null,
  set(code, patch) {
    const s = sessions.all();
    s[code] = { ...s[code], ...patch, at: new Date().toISOString() };
    local.set('sessions', s);
  },
  remove(code) {
    const s = sessions.all();
    delete s[code];
    local.set('sessions', s);
  },
};

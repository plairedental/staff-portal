import { initializeApp } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signOut, sendPasswordResetEmail, setPersistence, browserLocalPersistence, browserSessionPersistence,
  reauthenticateWithCredential, EmailAuthProvider
} from 'firebase/auth';
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection,
  getDocs, query, where, orderBy, limit, serverTimestamp
} from 'firebase/firestore/lite';

const app = initializeApp({
  apiKey: 'AIzaSyBQzIIEdv4Iu8xACElqTN5SI2oiC6GqWKU',
  authDomain: 'plairedental-clinic.firebaseapp.com',
  projectId: 'plairedental-clinic',
  storageBucket: 'plairedental-clinic.firebasestorage.app',
  messagingSenderId: '117623545923',
  appId: '1:117623545923:web:b57dc6805b606bce12b4f6'
});
const auth = getAuth(app);
const db = getFirestore(app);

// ---------- 휴대폰 알림 (웹 푸시) ----------
// VAPID: Firebase 콘솔 > 프로젝트 설정 > 클라우드 메시징 > 웹 푸시 인증서 · URL: 알림 보내는 함수 주소
const PUSH = { vapid: 'BP4534Z9uKOysE3ahWaS20ibCBMxW-nB9l75J03hX7mF0HNNnugPkkDrSTQmkMly_pRiT7oiMTXKWPfC_YcxepA', url: 'https://asia-northeast3-plairedental-clinic.cloudfunctions.net/notify' };
const pushOn = () => !!(PUSH.vapid && PUSH.url);
const pushSupported = () => 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
// 상태: off(준비 안 됨) | ios-home(아이폰은 홈 화면 추가 필요) | unsupported | denied | ask | on
function pushState() {
  if (!pushOn()) return 'off';
  if (!pushSupported()) return isIOS() && !isStandalone() ? 'ios-home' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'granted') return 'on';
  return 'ask';
}
async function enablePush(ask) {
  if (!pushOn() || !pushSupported() || !me) return false;
  if (Notification.permission !== 'granted') {
    if (!ask) return false;
    if ((await Notification.requestPermission()) !== 'granted') return false;
  }
  const { getMessaging, getToken } = await import('firebase/messaging');
  const reg = await navigator.serviceWorker.register('./sw.js');
  await navigator.serviceWorker.ready;
  const token = await getToken(getMessaging(app), { vapidKey: PUSH.vapid, serviceWorkerRegistration: reg });
  if (!token) return false;
  const old = localStorage.getItem('pushTok');
  if (old !== token + '|' + me.uid) {
    await setDoc(doc(db, 'pushTokens', token), { uid: me.uid, name: me.name || '', role: me.role || '', at: serverTimestamp(), dev: isIOS() ? 'iOS' : /Android/.test(navigator.userAgent) ? 'Android' : 'PC' });
    localStorage.setItem('pushTok', token + '|' + me.uid);
  }
  return true;
}
async function disablePush() {
  const v = localStorage.getItem('pushTok'); if (!v) return;
  const token = v.split('|')[0];
  try { const { getMessaging, deleteToken } = await import('firebase/messaging'); await deleteToken(getMessaging(app)); } catch (e) { /* 무시 */ }
  try { await deleteDoc(doc(db, 'pushTokens', token)); } catch (e) { /* 무시 */ }
  localStorage.removeItem('pushTok');
}
// 공지를 올린 뒤 직원들에게 알림 보내기 (권한은 서버가 다시 확인해요)
async function sendPush(payload) {
  if (!pushOn()) return null;
  const idToken = await auth.currentUser.getIdToken();
  const r = await fetch(PUSH.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
// 신청 알림(연차·비번·서류·면담): 조용히 보내고, 실패해도 신청은 그대로 돼요
const pushReq = (kind, id) => { if (pushOn()) sendPush({ kind, id }).catch((e) => console.warn('push', e)); };
let offPushT = null, offPushId = null;
const flushOffPush = () => { if (offPushT) { clearTimeout(offPushT); offPushT = null; pushReq('offreq', offPushId); } };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushOffPush(); });
function pushBanner() {
  const st = pushState();
  if (localStorage.getItem('pushHide') === '1') return '';
  if (st === 'ask') return `<section class="card pushBan"><b>🔔 새 공지가 올라오면 휴대폰으로 알려 드릴까요?</b><div class="row"><button class="primary" id="pushOn">알림 켜기</button><button class="ghost sm" id="pushLater">나중에</button></div></section>`;
  if (st === 'ios-home') return `<section class="card pushBan"><b>🔔 아이폰은 홈 화면에 추가해야 알림을 받을 수 있어요</b><p class="sm muted">사파리 아래 공유 버튼(□↑) → '홈 화면에 추가' → 홈 화면의 플레르치과 아이콘으로 다시 열어 주세요.</p><button class="ghost sm" id="pushLater">닫기</button></section>`;
  return '';
}
function bindPushBanner(after) {
  document.getElementById('pushOn')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { const ok = await enablePush(true); toast(ok ? '알림을 켰어요' : '알림이 허용되지 않았어요'); }
    catch (err) { console.error(err); alert('알림을 켜지 못했어요: ' + (err.code || err.message)); }
    after?.();
  });
  document.getElementById('pushLater')?.addEventListener('click', () => { localStorage.setItem('pushHide', '1'); document.querySelector('.pushBan')?.remove(); });
}

const ROLES = { admin: '관리자', doctor: '원장', chief: '총괄실장', leader: '팀장', staff: '직원', common: '공용 PC' };
// 공용 PC 계정: 공지·근무표·조직도·매뉴얼만 봐요 (개인 메뉴·직원 목록에서 빠져요)
const isCommon = () => me?.role === 'common';
// 공용 PC에서 글을 쓸 때: 누가 썼는지 이름을 고르게 해요 (선택한 이름이 작성자로 보여요)
let commonWriter = sessionStorage.getItem('commonWriter') || '';
async function writerField() {
  if (!isCommon()) return '';
  const list = await loadStaffList().catch(() => []);
  return `<label>✍️ 작성자 <small class="muted">(공용 PC에서는 쓰는 사람 이름을 골라 주세요)</small><select id="wrBy"><option value="">선택</option>${list.filter((p) => p.name).map((p) => `<option ${p.name === commonWriter ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`;
}
function writerName() {
  if (!isCommon()) return me.name;
  const v = document.getElementById('wrBy')?.value || '';
  if (!v) { alert('작성자 이름을 골라 주세요.'); return null; }
  commonWriter = v; sessionStorage.setItem('commonWriter', v); return v;
}
const PERSONAL = ['work:offreq', 'work:leave', 'work:ot', 'slips', 'docreq', 'mymeet', 'my', 'edu'];
const WORK = ['재직', '휴직', '퇴사'];

// ---------- 화면 설정 (글씨체·크기·색·이름·로고) ----------
const FONTS = {
  basic: { label: '기본', family: '-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif' },
  pretendard: { label: '프리텐다드', family: 'Pretendard, sans-serif', css: 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.min.css' },
  nanumgothic: { label: '나눔고딕', family: '"Nanum Gothic", sans-serif', css: 'https://fonts.googleapis.com/css2?family=Nanum+Gothic:wght@400;700;800&display=swap' },
  nanumsquare: { label: '나눔스퀘어', family: 'NanumSquare, sans-serif', css: 'https://cdn.jsdelivr.net/gh/moonspam/NanumSquare@2.0/nanumsquare.css' }
};
const SIZES = { normal: ['보통', 16], large: ['크게', 18], xlarge: ['아주 크게', 20] };
const COLORS = ['#1c2a4d', '#1f7a74', '#2c4a8a', '#2b6cb0', '#6b46c1', '#b83280', '#c05621', '#8a5a2b', '#4a5568'];
const DEFAULT_THEME = { font: 'basic', size: 'normal', color: '#1c2a4d', clinicName: '플레르치과', logo: '' };
let theme = { ...DEFAULT_THEME, ...JSON.parse(localStorage.getItem('theme') || '{}') };

function applyTheme() {
  const f = FONTS[theme.font] || FONTS.basic;
  if (f.css && !document.querySelector(`link[data-font="${theme.font}"]`)) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = f.css; l.dataset.font = theme.font;
    document.head.appendChild(l);
  }
  const mySize = me?.fontSize && SIZES[me.fontSize] ? me.fontSize : theme.size;
  const r = document.documentElement.style;
  r.setProperty('--font', f.family);
  r.setProperty('--c', theme.color);
  r.fontSize = (SIZES[mySize] || SIZES.normal)[1] + 'px';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme.color);
  document.title = theme.clinicName;
}
async function loadTheme() {
  try {
    const d = await getDoc(doc(db, 'settings', 'app'));
    theme = { ...DEFAULT_THEME, ...(d.exists() ? d.data() : {}) };
    localStorage.setItem('theme', JSON.stringify(theme));
  } catch (e) { console.warn('설정 불러오기 실패', e); }
  applyTheme();
}
function brand(cls = '') {
  // 화면 설정에서 로고를 따로 올리지 않았으면 플레르치과 기본 로고를 써요
  if (!theme.logo) return cls === 'small'
    ? `<div class="brand small brandImg"><img src="logo-h.png" alt="${esc(theme.clinicName)}"><span>직원포털</span></div>`
    : `<div class="brand brandImg ${cls}"><img class="logoV" src="logo-v.png" alt="${esc(theme.clinicName)}"><span>직원포털</span></div>`;
  return `<div class="brand ${cls}"><img src="${theme.logo}" alt="">${esc(theme.clinicName)}<span>직원포털</span></div>`;
}

const $app = document.getElementById('app');
let me = null;          // 내 users 문서 (+uid)
let view = 'home';      // home | my | hr | work | manual | perf | settings
let sub = null;         // 하위 화면 상태
let signingUp = false;  // 가입 처리 중에는 자동 로그인 처리 건너뜀

// ---------- 유틸 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const won = (n) => (n || n === 0) && n !== '' ? Number(n).toLocaleString('ko-KR') + '원' : '-';
const can = {
  hr: () => me.role === 'admin',   // 직원 명부는 관리자만
  editHr: () => me.role === 'admin',
  editManual: () => ['admin', 'chief'].includes(me.role)
};
// Ctrl+S (맥은 ⌘+S): 어느 화면에서든 지금 보이는 '저장' 버튼을 눌러요. 쓰던 칸 가까이에 있는 버튼이 먼저예요
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.key || '').toLowerCase() !== 's') return;
  e.preventDefault();
  const act = document.activeElement;
  // 바로 저장되는 칸(입력하면 저장)은 change를 먼저 보내요
  if (act && /^(INPUT|TEXTAREA|SELECT)$/.test(act.tagName)) act.dispatchEvent(new Event('change', { bubbles: true }));
  const vis = (b) => !b.disabled && b.offsetParent !== null && b.getClientRects().length;
  const isSave = (b) => { const t = (b.textContent || '').trim(); return !/인쇄|PDF/.test(t) && (/save/i.test(b.id || '') || /저장/.test(t)); };
  const all = [...document.querySelectorAll('button')].filter((b) => vis(b) && isSave(b));
  if (!all.length) { if (!(act && /^(INPUT|TEXTAREA|SELECT)$/.test(act.tagName))) toast('이 화면에는 저장할 게 없어요'); return; }
  let pick = null;
  for (let n = act && act !== document.body ? act : null; n && !pick; n = n.parentElement) pick = all.find((b) => n.contains(b));
  if (!pick) pick = all.find((b) => b.closest('.modal, .pop, .sheet, [role=dialog]')) || all.find((b) => b.classList.contains('primary')) || all[0];
  pick.click();
});
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2500);
}
function authError(e) {
  const m = {
    'auth/invalid-email': '이메일 형식이 올바르지 않아요.',
    'auth/invalid-credential': '이메일 또는 비밀번호가 맞지 않아요.',
    'auth/wrong-password': '이메일 또는 비밀번호가 맞지 않아요.',
    'auth/user-not-found': '이메일 또는 비밀번호가 맞지 않아요.',
    'auth/email-already-in-use': '이미 가입된 이메일이에요.',
    'auth/weak-password': '비밀번호는 6자 이상이어야 해요.',
    'auth/too-many-requests': '시도가 너무 많아요. 잠시 후 다시 해 주세요.',
    'auth/missing-password': '비밀번호를 입력해 주세요.'
  };
  return m[e.code] || '문제가 생겼어요: ' + (e.code || e.message);
}
const val = (id) => document.getElementById(id)?.value.trim() ?? '';

// ---------- 로그인 / 가입 ----------
function renderAuth(mode = 'login', msg = '') {
  const signup = mode === 'signup';
  $app.innerHTML = `
    <div class="auth">
      ${brand()}
      <form id="f" class="card">
        ${signup ? `<label>이름<input id="name" required autocomplete="name"></label>
                    <label>연락처<input id="phone" inputmode="tel" placeholder="010-0000-0000"></label>` : ''}
        <label>이메일<input id="email" type="email" required autocomplete="email" value="${signup ? '' : esc(localStorage.getItem('savedEmail') || '')}"></label>
        <label>비밀번호<input id="pw" type="password" required minlength="6" autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
        ${signup ? `<div class="pwTip">🔒 <b>안전한 비밀번호를 써 주세요</b><ul>
          <li>다른 사이트(포털·쇼핑몰·SNS)에서 쓰는 비밀번호는 쓰지 마세요.</li>
          <li>8자 이상, 영문·숫자를 섞으면 좋아요.</li>
          <li>생년월일, 전화번호, 1234 같은 쉬운 조합은 피해 주세요.</li></ul>
          <span class="muted">포털에는 급여·개인정보가 있어서 내 비밀번호가 곧 내 정보의 열쇠예요.</span></div>` : ''}
        ${signup ? '' : `<div class="loginOpts">
          <label><input type="checkbox" id="remId" ${localStorage.getItem('savedEmail') ? 'checked' : ''}> 아이디 기억</label>
          <label><input type="checkbox" id="autoIn" ${localStorage.getItem('autoLogin') !== '0' ? 'checked' : ''}> 자동 로그인</label>
        </div>`}
        ${msg ? `<p class="msg">${esc(msg)}</p>` : ''}
        <button class="primary">${signup ? '가입 신청' : '로그인'}</button>
      </form>
      <div class="links">
        ${signup ? `<a href="#" id="toLogin">로그인으로 돌아가기</a>`
                 : `<a href="#" id="toSignup">처음이에요 (가입)</a><a href="#" id="reset">비밀번호 찾기</a>`}
      </div>
    </div>`;
  document.getElementById('f').onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = ev.target.querySelector('button'); btn.disabled = true;
    try {
      if (signup) {
        const pw = document.getElementById('pw').value;
        const weak = pw.length < 8 || /^\d+$/.test(pw) || /^[a-zA-Z]+$/.test(pw) || /(.)\1{3,}/.test(pw) || /0123|1234|2345|3456|4567|5678|6789|abcd|qwer|asdf|password/i.test(pw)
          || (val('phone') && pw.includes(val('phone').replace(/\D/g, '').slice(-4))) || pw.toLowerCase().includes(val('email').split('@')[0].toLowerCase());
        if (weak && !confirm('비밀번호가 너무 쉬워 보여요.\n(8자 이상, 영문·숫자 섞기를 권해요)\n\n그래도 이 비밀번호로 가입할까요?')) { btn.disabled = false; return; }
        signingUp = true;
        const cred = await createUserWithEmailAndPassword(auth, val('email'), document.getElementById('pw').value);
        await setDoc(doc(db, 'users', cred.user.uid), {
          name: val('name'), email: val('email'), phone: val('phone'),
          role: 'staff', status: 'pending', createdAt: serverTimestamp()
        });
        signingUp = false;
        await loadMe(cred.user);
      } else {
        const auto = document.getElementById('autoIn').checked;
        if (document.getElementById('remId').checked) localStorage.setItem('savedEmail', val('email')); else localStorage.removeItem('savedEmail');
        localStorage.setItem('autoLogin', auto ? '1' : '0');
        // 자동 로그인: 브라우저를 닫아도 로그인 유지 / 끄면 창을 닫을 때 로그아웃
        await setPersistence(auth, auto ? browserLocalPersistence : browserSessionPersistence);
        await signInWithEmailAndPassword(auth, val('email'), document.getElementById('pw').value);
      }
    } catch (e) { signingUp = false; renderAuth(mode, authError(e)); }
  };
  if (!signup && val('email')) document.getElementById('pw').focus();
  document.getElementById('toSignup')?.addEventListener('click', (e) => { e.preventDefault(); renderAuth('signup'); });
  document.getElementById('toLogin')?.addEventListener('click', (e) => { e.preventDefault(); renderAuth('login'); });
  document.getElementById('reset')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const email = val('email');
    if (!email) return renderAuth('login', '이메일을 먼저 입력한 뒤 "비밀번호 찾기"를 눌러 주세요.');
    try { await sendPasswordResetEmail(auth, email); renderAuth('login', '비밀번호 재설정 메일을 보냈어요. 메일함을 확인해 주세요.'); }
    catch (err) { renderAuth('login', authError(err)); }
  });
}

function renderWaiting() {
  const quit = me.status === 'active' && me.work === '퇴사';
  const rejected = me.status === 'rejected' || quit;
  $app.innerHTML = `
    <div class="auth">
      ${brand()}
      <div class="card center">
        <p class="big">${quit ? '퇴사 처리된 계정이에요.' : rejected ? '가입이 승인되지 않았어요.' : '가입 신청이 완료됐어요.'}</p>
        <p>${rejected ? '관리자에게 문의해 주세요.' : '관리자가 승인하면 바로 사용할 수 있어요.<br>승인 후 이 화면을 새로고침해 주세요.'}</p>
        <button id="reload" class="primary">새로고침</button>
        <button id="out" class="ghost">로그아웃</button>
      </div>
    </div>`;
  document.getElementById('reload').onclick = () => location.reload();
  document.getElementById('out').onclick = async () => { await disablePush().catch(() => null); idb.clear(); mcache = null; signOut(auth); };
}

// ---------- 화면 틀: 상단 카테고리 + 좌측 메뉴 ----------
// 메뉴 항목: [키, 이름, 아이콘, 설명, 보이는 조건]
// 큰 메뉴 순서: 병원(함께 보는 것) · 매뉴얼 · 관리(승인·직원·경영) · 마이(내 것, 늘 마지막). 묶음(groups)은 [제목, 메뉴들]
function categories() {
  const isAdmin = () => me.role === 'admin';
  const ok = (i) => (!i[4] || i[4]()) && (!isCommon() || !PERSONAL.includes(i[0])) && !(isPart(me) && PART_HIDE.includes(i[0]));
  return [
    { key: 'hosp', label: '업무', icon: '💼', groups: [
      ['함께 보는 것', [
        ['notice', '공지사항', '📢', '원내 공지를 보고 확인 버튼을 눌러요.'],
        ['log', '업무일지', '📋', '업무 요청·지시를 올리고 확인·완료를 눌러요.'],
        ['routine', '반복 업무', '🔁', '매일·매주·매월 하는 일을 정하고 체크해요.'],
        ['work:schedule', '근무표', '🗓️', '그날 쉬는 사람을 달력으로 확인해요.'],
        ['perf', '성과 대시보드', '🏅', '이번 달 목표 대비 성과와 인센티브를 확인해요.', canPerf],   // 역할마다 보이는 내용이 달라요 (관리자·총괄실장 전체, 진료팀 자기 팀, 지원팀 전체+내 몫, 원장 전체+원장별)
        ['org', '조직도', '👥', '부서·팀 구성과 담당 업무를 확인해요.'],
        ['meet', '회의 자료', '📊', '주간·월간 회의용 핵심 지표를 지난 기간과 비교해 봐요.', isCommon]   // 공용 PC는 회의 때 여기서 열어요
      ]],
      ['병원 살림', [
        ['lab', '원내 기공', '🦷', '원내 기공 작업을 올리고 완료를 표시해요.'],
        ['meal', '식사 주문', '🍱', '다음 주 점심 도시락(밥·샐러드)을 고르고 모두의 주문을 봐요.'],
        ['equip', '고장·수리', '🔧', '고장을 신고하고 수리가 어디까지 됐는지 봐요.'],
        ['equiplist', '장비 대장', '🧰', '장비별 상태, A/S 연락처, 수리 기록을 봐요.']
      ]]
    ] },
    { key: 'manual', label: '매뉴얼', icon: '📘', show: canManual, groups: [   // 누구까지 볼지는 '교육 담당'에서 관리자가 정해요
      ['함께 만들기', [
        ['manual', '매뉴얼 홈', '🏠', '매뉴얼을 만든 이유와 읽는 법이에요.'],
        ['m:notes', '현장노트', '📝', '어려웠던 것, 꿀팁, 매뉴얼에 빠진 것을 나눠요.']
      ]],
      ['교육', [
        ['train:course', '교육 과정', '🗺️', '신규·경력·데스크 과정을 봐요.', canTrain],
        ['train:prac', '실습', '🧤', '실습 방법을 보고 기록을 남겨요.', canTrain],
        ['train:mentor', '교육 담당', '👩‍🏫', '과제를 주고, 누가 어디까지 읽었는지 확인해요.', () => canTrain() && isMentor()]
      ]],
      ['매뉴얼 편집', [
        ['m:new', '새 매뉴얼 페이지', '✏️', '새 페이지를 직접 써요.', can.editManual],
        ['m:log', '매뉴얼 업데이트', '🔄', '언제 무엇이 바뀌었는지 보고 수정 제안을 검토해요.', can.editManual],
        ['m:ask', '원장님 확인 목록', '❓', '아직 정하지 않은 것을 모아 보고 답을 적어요.', can.editManual],
        ['m:admin', '목차·가져오기', '🗂️', '목차 순서를 바꾸고 매뉴얼 파일을 가져와요.', can.editManual],
        ['m:gloss', '용어 설명', '📚', '기본기구·레진카처럼 묶음 이름을 누르면 구성품이 보이게 해요.', can.editManual]
      ]]
    ] },
    { key: 'adm', label: '관리', icon: '🔒', show: () => !isCommon(), groups: [
      ['승인할 것', [
        ['work:offreq', '비번 승인', '📝', '직원 비번 신청을 승인해요.', canApprove],   // 화면은 비번 신청과 같아요
        ['work:all', '연차 승인·현황', '✅', '직원 연차 신청을 승인하고 사용 현황을 봐요.', canApprove],
        ['work:otall', '오버타임 승인·현황', '⏱️', '초과근무를 승인하고 이번 달 직원별 누적 시간을 봐요.', canApprove],
        ['docs', '서류 발급', '🖨️', '근로계약서·재직증명서를 만들어 인쇄해요.', isAdmin]
      ]],
      ['직원', [
        ['hr', '직원 명부', '📇', '직원 정보, 연봉, 가입 승인을 관리해요.', can.hr],
        ['payroll', '직원 급여 관리', '💰', '전체 직원 급여대장과 총 인건비를 봐요.', isAdmin],
        ['parttime', '파트타임 직원 관리', '🧽', '파트타임 직원의 근무 요일·출근일을 관리하고 세무사용 엑셀을 받아요.', isAdmin],
        ['slipsAdm', '급여명세서 관리', '🧾', '직원을 골라 그 직원이 보는 급여명세서를 확인해요.', isAdmin],
        ['meet1', '면담 기록', '🗣️', '직원 면담 일정·기록·합의 목표를 관리해요.', canMeetAny]
      ]],
      ['경영', [
        ['dash', '대시보드', '📊', '이번 달 매출·환자·핵심 진료와 목표 대비 성과를 한눈에 봐요.', isBiz],
        ['meet', '회의 자료', '🗓️', '주간·월간 회의용 핵심 지표를 지난 기간과 비교해 봐요.', isBiz],
        ['daily', '일계표', '🧮', '날짜별 수입·지출·구강용품 판매와 마감을 기록해요.', isBiz],
        ['goods', '구강용품', '🪥', '구강용품 품목·가격·재고·매입·판매를 관리해요.', isBiz],
        ['incentive', '목표매출·인센티브', '🎯', '인건비 비율로 목표 매출을 정하고 팀별 인센티브를 계산해요.', isAdmin]
      ]]
    ] },
    { key: 'me', label: '마이', icon: '👤', show: () => !isCommon(), groups: [
      ['신청하기', [
        ['work:offreq', '비번 신청', '📝', '달력에서 내 비번일을 골라 신청해요.'],
        ['work:leave', '연차 신청', '🌴', '연차를 신청하고 남은 일수를 확인해요.'],
        ['work:ot', '오버타임 신청', '⏱️', '초과근무를 신청하고 이번 달 누적 시간을 확인해요.'],
        ['docreq', '서류 신청', '📨', '재직증명서 발급을 신청해요.']
      ]],
      ['내 기록', [
        ['slips', '내 급여명세서', '🧾', '매달 내 급여명세서를 확인하고 인쇄해요.'],
        ['mymeet', '내 면담', '🎯', '면담 전 셀프체크를 쓰고, 면담에서 정한 목표를 확인해요.'],
        ['train:me', '내 교육', '🎓', '과제와 과정, 매뉴얼을 어디까지 읽었는지 봐요.', canTrain],
        ['edu', '자기계발 기록', '📚', '내가 들은 강의·교육·세미나를 기록하고 발자취를 봐요.']
      ]],
      ['내 계정', [
        ['my', '내 정보', '👤', '내 기본정보, 비밀번호, 글씨 크기를 확인해요.'],
        ['security', '보안정책', '🛡️', '내 정보가 어떻게 보호되는지 확인해요.']
      ]]
    ] }
  ].filter((c) => !c.show || c.show())
   .map((c) => { const groups = c.groups.map(([t, l]) => [t, l.filter(ok)]).filter((g) => g[1].length); return { ...c, groups, items: groups.flatMap((g) => g[1]) }; })
   .filter((c) => c.items.length);
}
// PIN으로 지키는 화면 (급여·면담·직원 정보). 큰 메뉴가 바뀌어도 이 목록은 그대로예요
const PIN_KEYS = ['slips', 'mymeet', 'hr', 'payroll', 'parttime', 'slipsAdm', 'meet1'];
// 메뉴 옆에 붙는 숫자
const badgeOf = (k) => ({ 'm:log': mcache?.pending, docs: docPending, mymeet: !canMeetAny() && meetPending, meet1: canMeetAny() && meetPending, notice: noticeUnread, log: taskMine, equip: eqTodo() }[k]) || 0;
const badgeSum = (c) => c.items.reduce((n, i) => n + badgeOf(i[0]), 0);
// 휴대폰·세로 태블릿: 아래 탭을 쓰고, 탭을 누르면 메뉴 목록부터 보여요
const isSmall = () => window.matchMedia('(max-width: 900px)').matches;
// 경영·통계: 관리자 + 총괄실장 (목표매출·인센티브는 관리자만)
const isBiz = () => ['admin', 'chief'].includes(me?.role);
// 회의 자료: 관리자·총괄실장 + 공용 PC(회의 때 회의실 PC로 띄워 보려고). 공용 PC는 경영·통계 중 회의 자료만 보여요
const canPerf = () => !isCommon() && !isPart(me);   // 성과 대시보드: 공용 PC·파트타임만 빼고 모두 (보이는 내용은 역할마다 달라요)
// 매뉴얼·교육을 볼 수 있는 사람: settings/manualOpen {lv: boss 관리자·총괄실장만 | lead 팀장까지(기본) | all 전 직원}
let mOpen = 'lead';
// 아직 검토 중인 매뉴얼: 관리자·총괄실장만 보여요. settings/manualOpen {hide:[묶음 이름], hidePages:[페이지 id]}
let mHide = { g: [], p: [] };
const isHid = (p) => mHide.g.includes(p?.group) || mHide.p.includes(p?.id);
const canManual = () => isBiz() || (mOpen !== 'boss' && me?.role === 'leader') || mOpen === 'all';
const canTrain = () => canManual() && !isCommon();
const canMeetView = () => isBiz() || isCommon();
// 진료팀 소속(진료팀1·2 등, 진료지원팀 제외) — 성과 탭에서 자기 팀만 봐요
const isClinicStaff = () => !!me && me.role !== 'common' && /진료/.test(me.team || '') && !/지원/.test(me.team || '');   // 화면 설정은 오른쪽 위 ⚙️ 버튼으로 옮김 (관리자만)
let lastCat = 'hosp';
const curKey = () => {
  if (view === 'prac') return 'train:prac';
  if (view === 'train') return 'train:' + (sub?.tab === 'self' ? 'me' : sub?.tab || 'me');
  if (view === 'work') return 'work:' + (sub?.tab || 'schedule');
  if (view === 'manual') {
    if (sub?.edit === null) return 'm:new';
    const id = sub?.edit ?? sub?.id;
    if (id === '_check') return 'm:check';
    if (id === '_home') return 'manual';
    if (id) return 'mp:' + id;
    return sub?.tab ? 'm:' + sub.tab : 'manual';
  }
  return view;
};
// 같은 화면이 두 곳(비번 신청·승인)에 있으면 지금 보던 큰 메뉴 쪽으로 봐요
const catOf = (key) => {
  const has = (c) => (c.key === 'manual' && /^mp?:/.test(key)) || c.items.some((i) => i[0] === key), cs = categories();
  return cs.find((c) => c.key === lastCat && has(c)) || cs.find(has);
};
function goKey(key) {
  eduWho = null;   // 메뉴·목차를 직접 누르면 다른 직원이 아니라 내 기록으로 돌아와요
  if (key === 'equip:new') return go('equip', { new: 1 });
  if (key === 'work:schedule') return go('work', { tab: 'schedule' });
  if (key === 'work:leave') return go('work', { tab: 'leave' });
  if (key === 'work:all') return go('work', { tab: 'all' });
  if (key.startsWith('work:')) return go('work', { tab: key.slice(5) });
  if (key.startsWith('train:')) return go('train', { tab: key.slice(6) });
  if (key === 'm:new') return go('manual', { edit: null });
  if (key.startsWith('mp:')) return go('manual', { id: key.slice(3) });
  if (key.startsWith('m:')) return go('manual', { tab: key.slice(2) });
  go(key);
}

// 메뉴를 눌러 화면을 다시 그려도 왼쪽 목차는 보던 자리에 그대로 둬요 (누른 항목이 같은 높이에 남아요)
const sideItem = (a, key) => [...a.querySelectorAll('[data-k]')].find((b) => b.dataset.k === key && b.offsetParent && !b.closest('#mresult'));
function sideSpot(key, c) {
  const a = $app.querySelector('aside.side'); if (!a || a.dataset.c !== c) return null;
  const b = sideItem(a, key);
  return { top: a.scrollTop, left: a.scrollLeft, y: b ? b.getBoundingClientRect().top - a.getBoundingClientRect().top : null, same: a.dataset.key === key };
}
function keepSide(key, k) {
  const a = $app.querySelector('aside.side'); if (!a) return;
  if (k) { a.scrollTop = k.top; a.scrollLeft = k.left; }
  const b = sideItem(a, key); if (!b) return;
  const y = () => b.getBoundingClientRect().top - a.getBoundingClientRect().top;
  if (k && k.y !== null) a.scrollTop += y() - k.y;
  // 본문 링크나 검색으로 옮겨 왔는데 목차에서 안 보이면 그때만 보이는 곳으로
  if (!k?.same && (y() < 0 || y() + b.offsetHeight > a.clientHeight)) a.scrollTop += y() - a.clientHeight / 3;
}

// PC: 위 큰 메뉴 + 왼쪽 작은 메뉴 / 휴대폰·세로 태블릿: 아래 탭
function shell(content) {
  const cats = categories();
  const key = curKey();
  const hit = view === 'menu' ? cats.find((c) => c.key === sub?.c) : catOf(key);
  if (hit) lastCat = hit.key;
  const cat = hit || cats.find((c) => c.key === lastCat) || cats[0];
  const num2 = (n) => (n ? ` <span class="badgeN">${n}</span>` : '');
  const btn = ([k, t, i]) => `<button data-k="${k}" class="${key === k ? 'on' : ''}"><i>${i}</i>${t}${num2(badgeOf(k))}</button>`;
  const group = ([t, l]) => `<div class="sideGroup"><div class="sideTitle">${t}</div>${l.map(btn).join('')}</div>`;
  const tabs = [{ key: 'home', label: '홈', icon: '🏠', items: [] }, ...cats];
  const tab = (c) => { const on = view === 'home' ? c.key === 'home' : hit?.key === c.key; return `<button data-cat="${c.key}" class="${on ? 'on' : ''}" ${on ? 'aria-current="page"' : ''}><i>${c.icon}</i><span>${c.label}</span>${badgeSum(c) ? `<span class="badgeN catB">${badgeSum(c)}</span>` : ''}</button>`; };
  const keep = sideSpot(key, cat.key);
  const isM = cat.key === 'manual';
  $app.innerHTML = `
    <header class="top">
      <a href="#" id="home" class="homeLink">${brand('small')}</a>
      <nav class="cats" aria-label="큰 메뉴">${tabs.map(tab).join('')}</nav>
      <div class="who">
        ${me.role === 'admin' ? `<button id="setBtn" class="ghost sm ${key === 'settings' ? 'on' : ''}" title="화면 설정 (글씨체·색상·로고)">⚙️<span class="hideM"> 화면 설정</span></button>` : ''}
        <a href="#" id="me">${esc(me.name)} <small>${ROLES[me.role]}</small></a>
        <button id="out" class="ghost sm">로그아웃</button>
      </div>
    </header>
    <div class="body ${view === 'home' ? 'isHome' : ''}">
      <aside class="side ${isM ? 'mcat' : ''}" data-c="${cat.key}" data-key="${esc(key)}">
        <div class="sideTop">${isM ? group(cat.groups[0]) + manualSide(key) + cat.groups.slice(1).map(group).join('') : cat.groups.map(group).join('')}</div>
      </aside>
      <main class="${['work:schedule', 'payroll', 'work:all', 'org', 'm:log', 'docs', 'incentive', 'dash', 'meet', 'daily', 'goods', 'perf', 'edu', 'train:me', 'train:course', 'train:prac', 'train:mentor'].includes(key) ? 'wide' : ''}">${hit && view !== 'menu' ? `<button class="upBtn" data-up="${hit.key}">‹ ${hit.label} 메뉴</button>` : ''}${content}</main>
    </div>
    <nav class="btabs" aria-label="큰 메뉴" style="--n:${tabs.length}">${tabs.map(tab).join('')}</nav>`;
  $app.querySelectorAll('[data-cat]').forEach((b) => b.onclick = () => {
    if (b.dataset.cat === 'home') return go('home');
    const c = cats.find((x) => x.key === b.dataset.cat);
    if (isSmall()) return go('menu', { c: c.key });
    lastCat = c.key; goKey(c.items[0][0]);
  });
  $app.querySelector('[data-up]')?.addEventListener('click', (e) => go('menu', { c: e.target.dataset.up }));
  $app.querySelectorAll('aside [data-k]').forEach((b) => b.onclick = () => goKey(b.dataset.k));
  document.getElementById('setBtn')?.addEventListener('click', () => go('settings'));
  if (isM) bindManualSide();
  keepSide(key, keep);
  document.getElementById('home').onclick = (e) => { e.preventDefault(); go('home'); };
  document.getElementById('me').onclick = (e) => { e.preventDefault(); go('my'); };
  document.getElementById('out').onclick = async () => { await disablePush().catch(() => null); idb.clear(); mcache = null; signOut(auth); };
}
// 휴대폰에서 아래 탭을 눌렀을 때 나오는 메뉴 목록. 매뉴얼은 목차가 바로 보여요
async function renderMenu() {
  const c = categories().find((x) => x.key === sub?.c);
  if (!c) { view = 'home'; sub = null; return renderHome(); }
  const isM = c.key === 'manual';
  if (isM) await loadManual();
  const list = ([t, l]) => `<h2 class="mmT">${t}</h2><div class="mmL">${l.map(([k, n, i]) => `<button data-k="${k}"><i>${i}</i><span>${n}</span>${badgeOf(k) ? `<span class="badgeN">${badgeOf(k)}</span>` : ''}<em>›</em></button>`).join('')}</div>`;
  shell(`<div class="mmenu"><h1>${c.icon} ${c.label}</h1>
    ${isM ? `<input class="msearch" id="msearch3" type="search" placeholder="🔍 매뉴얼 검색" aria-label="매뉴얼 검색"><div class="mmTree"><div id="mresult3"></div><div id="mgroups3">${manualGroups('menu')}</div></div>` : ''}
    ${c.groups.map(list).join('')}</div>`);
  const root = $app.querySelector('.mmenu');
  const nav = (k) => { lastCat = c.key; goKey(k); };
  root.querySelectorAll('[data-k]').forEach((b) => b.onclick = () => nav(b.dataset.k));
  if (isM) bindManualSide(root, '3', nav);
}
// 앱 안 이동을 브라우저 기록에 남겨서, 휴대폰·브라우저 '뒤로가기'로 이전 화면에 돌아가게 함
let navDepth = 0;
const navState = (v, s) => { try { return { v, s: JSON.parse(JSON.stringify(s ?? null)) }; } catch { return { v, s: null }; } };
// 저장 안 한 편집이 있으면 다른 화면으로 가기 전에 물어봐요 (매뉴얼 편집 등). { dirty: () => bool, save: async () => bool }
let leaveGuard = null;
window.addEventListener('beforeunload', (e) => { if (leaveGuard?.dirty()) { e.preventDefault(); e.returnValue = ''; } });
function askLeave(onPick) {
  const w = document.createElement('div'); w.className = 'modal';
  w.innerHTML = `<div class="card modalBox" style="max-width:420px"><h3>💾 저장하지 않은 내용이 있어요</h3>
    <p>지금까지 고친 내용을 저장할까요?</p>
    <div class="row"><button class="primary" data-lv="save">저장하고 이동</button><button class="ghost" data-lv="drop">저장 안 하고 이동</button><button class="ghost" data-lv="stay">계속 편집</button></div></div>`;
  document.body.appendChild(w);
  w.querySelectorAll('[data-lv]').forEach((b) => b.onclick = () => { w.remove(); onPick(b.dataset.lv); });
}
function go(v, s = null, fromPop = false) {
  if (leaveGuard?.dirty()) {
    const g = leaveGuard, here = history.state;
    if (fromPop && here?.v !== view) history.pushState(navState(view, sub), '');   // 뒤로 가기로 왔으면 주소를 지금 화면으로 되돌려 놓아요
    askLeave(async (pick) => {
      if (pick === 'stay') return;
      if (pick === 'save' && !(await g.save())) return;
      leaveGuard = null; go(v, s);
    });
    return;
  }
  leaveGuard = null;
  const st = navState(v, s);
  if (!fromPop) {
    const cur = history.state;
    if (cur && cur.v === st.v && JSON.stringify(cur.s) === JSON.stringify(st.s)) history.replaceState(st, '');
    else { history.pushState(st, ''); navDepth++; }
  }
  view = v; sub = s; render(); window.scrollTo(0, 0);
}
let popOverlay = null;   // 사진 크게 보기처럼 '뒤로 가기'로 먼저 닫을 창
window.addEventListener('popstate', (e) => {
  if (popOverlay) { const f = popOverlay; popOverlay = null; f(); return; }
  if (!me) return;
  const st = e.state;
  navDepth = Math.max(0, navDepth - 1);
  if (st && st.v) go(st.v, st.s, true);
  else go('home', null, true);
});

function renderHome() {
  const all = [...categories()].reverse().flatMap((c) => c.items);   // 비번은 '승인'보다 내 '신청'이 먼저
  const quick = ['work:offreq', 'work:leave', 'work:schedule', 'equip', 'meal', 'notice', 'log'].map((k) => all.find((i) => i[0] === k)).filter(Boolean).slice(0, 4).map((i) => i[0] === 'equip' ? ['equip:new', '고장 신고', i[2]] : i);
  const now = new Date();
  shell(`
    <div class="welcome sm2"><img class="${theme.logo ? '' : 'mark'}" src="${theme.logo || 'mark.png'}" alt="">
      <p>${isCommon() ? `<b>${esc(theme.clinicName || '')}</b> 공용 화면이에요.` : `<b>${esc(me.name)}</b> ${ROLES[me.role]}님, 안녕하세요.`}<br><span class="muted sm">${now.getMonth() + 1}월 ${now.getDate()}일 ${'일월화수목금토'[now.getDay()]}요일</span></p></div>
    <div class="quick">${quick.map(([k, t, i]) => `<button data-k="${k}"><i>${i}</i>${t}</button>`).join('')}</div>
    <div id="today"><section class="card"><p class="muted">오늘 소식을 불러오는 중…</p></section></div>
`);
  $app.querySelectorAll('main [data-k]').forEach((b) => b.onclick = () => { if (PERSONAL.includes(b.dataset.k)) lastCat = 'me'; goKey(b.dataset.k); });
  fillToday().catch((e) => { console.error(e); const t = document.getElementById('today'); if (t) t.innerHTML = ''; });
}
// 홈 '오늘' — 쉬는 사람 · 내 연차 · 공지 · 처리할 일. 1분 안에 다시 오면 저장해 둔 값을 써요 (읽기 줄이기)
let hcache = null;
async function loadToday() {
  refreshMeetBadge().catch(() => {});
  if (hcache && hcache.uid === me.uid && Date.now() - hcache.at < 60000) return hcache;
  // 오늘이 휴진(일요일·공휴일)이면 다음 진료일 기준으로 보여 줘요
  const d = new Date(); const isOff = (x) => x.getDay() === 0 || HOLIDAYS[ymd(x)];
  const closedToday = !!isOff(d); while (isOff(d)) d.setDate(d.getDate() + 1);
  const ds = ymd(d), month = ds.slice(0, 7), day = d.getDate();
  const safe = (p) => p.catch(() => null);
  const mentor = isMentor(), lvMine = !['admin', 'common'].includes(me.role) && !noLeave(me);
  const [sch, nt, tk, rt, lb, myLv, pendLv, pendEdu, pendUsers, ppl, myEdu] = await Promise.all([
    safe(getDoc(doc(db, 'schedules', month))), safe(loadNotices()), safe(loadTasks()), safe(loadRoutines()), safe(loadLabs()),
    lvMine ? safe(getDocs(query(collection(db, 'leaves'), where('uid', '==', me.uid)))) : null,
    canApprove() ? safe(Promise.all([getDocs(query(collection(db, 'leaves'), where('status', '==', '대기'))), getDocs(query(collection(db, 'offReqs'), where('pending', '>', 0))), getDocs(query(collection(db, 'overtime'), where('status', '==', '대기'))).catch(() => ({ size: 0 }))]).then(([a, b, c]) => { a.offPending = b.docs.reduce((s2, x) => s2 + num(x.data().pending), 0); a.otPending = c.size; return a; })) : null,
    mentor ? safe(getDocs(query(collection(db, 'eduStatus'), where('status', 'in', ['신청', '일정 확정', '확인 요청'])))) : null,
    me.role === 'admin' ? safe(getDocs(query(collection(db, 'users'), where('status', '==', 'pending')))) : null,
    me.role === 'leader' ? safe(loadPeople()) : null, canTrain() ? safe(getDocs(query(collection(db, 'eduStatus'), where('uid', '==', me.uid)))) : null]);
  // 오늘 쉬는 사람
  const off = [];
  if (sch?.exists()) { const sd = sch.data(); (sd.people || []).forEach((p) => { const c = codeOf(sd.cells?.[p.uid]?.[day]); if (c) off.push({ name: p.name, code: c }); }); }
  // 내 연차
  let bal = null;
  if (myLv) bal = balanceOf(me, myLv.docs.map((x) => ({ id: x.id, ...x.data() })));
  // 처리할 일
  const todo = [];
  await safe(loadEqOpen(true)); paintMeetBadge();
  if (eqTodo()) todo.push(['equip', '🔧', '고장·수리 · 처리할 일', eqTodo()]);
  const nUnread = isCommon() ? 0 : (nt?.list || []).filter((n) => n.by !== me.uid && !nt.reads['n_' + n.id]).length;
  if (nUnread) todo.push(['notice', '📢', '안 읽은 공지', nUnread]);
  if (taskMine) todo.push(['log', '📋', '업무일지 · 내 확인이 필요해요', taskMine]);
  const myLab = (lb || []).filter((x) => !x.done && (isCommon() || x.who === me.uid)).length;
  if (myLab) todo.push(['lab', '🦷', isCommon() ? '원내 기공 · 아직 안 끝난 작업' : '원내 기공 · 내 담당 작업', myLab]);
  const rLeft = rt ? todayRoutines(rt.list).filter((r) => !rt.done[r.id]).length : 0;
  if (rLeft) todo.push(['routine', '🔁', '오늘 반복 업무 · 남은 일', rLeft]);
  if (pendUsers?.size) todo.push(['hr', '👤', '가입 승인 대기', pendUsers.size]);
  if (pendLv?.size) todo.push(['work:all', '🌴', '연차 승인 대기', pendLv.size]);
  if (pendLv?.otPending) todo.push(['work:otall', '⏱️', '오버타임 승인 대기', pendLv.otPending]);
  if (pendLv?.offPending) todo.push(['work:offreq', '📝', '비번 신청 승인 대기', pendLv.offPending]);
  if (me.role === 'admin' && docPending) todo.push(['docs', '📨', '서류 발급 신청', docPending]);
  if (meetPending) todo.push([canMeetAny() ? 'meet1' : 'mymeet', '🗣️', canMeetAny() ? '면담 요청 · 답이 필요해요' : '면담 일정 · 내 답이 필요해요', meetPending]);
  // 이번 분기에 아직 면담 기록이 없는 직원(팀장은 자기 팀원)
  if (canMeetAny()) { try { const [tg, ms] = await Promise.all([loadMeetTargets(), getDocs(meetQuery())]); const q0 = quarterStart();
    const done = new Set(ms.docs.map((d) => d.data()).filter((x) => (x.date || '') >= q0).map((x) => x.pid)); const left = tg.filter((p) => p.status === 'active' && !done.has(p.uid)).length;
    if (left) todo.push(['meet1', '📌', `이번 분기(${quarterLabel()}) 면담 남은 ${isMeetLead() ? '팀원' : '직원'}`, left]); } catch (e) { console.warn(e); } }
  // 아직 안 읽은 매뉴얼 과제
  if (myEdu) { const d = eduSplit(myEdu.docs.map((x) => ({ id: x.id, ...x.data() })), []), l = d.hw.map((h) => ({ h, n: hwSt(d, h).left.length })).filter((x) => x.n), due = l.map((x) => x.h.due || '').filter(Boolean).sort()[0];
    if (l.length) todo.push(['train:me', '📖', `매뉴얼 과제${due ? ` · ${due < today() ? '마감이 지났어요' : md2(due) + '까지'}` : ''}`, l.reduce((a, x) => a + x.n, 0)]); }
  if (pendEdu) {
    if (me.role === 'leader') await loadTeach();
    const mineT = (x) => me.role === 'leader' && (teachC?.p[String(x.progId).replace(/^m_/, '')] === me.uid || teachC?.r[x.progId] === me.uid);
    const team = me.role === 'leader' && me.team ? new Set((ppl || []).filter((p) => p.team === me.team).map((p) => p.uid)) : null;
    const n = pendEdu.docs.map((x) => x.data()).filter((x) => !x.learn && x.uid !== me.uid && (!team || team.has(x.uid) || mineT(x))).length;
    if (n && canTrain()) todo.push(['train:mentor', '🎓', '교육 · 이수 확인 요청', n]);
  }
  // 현장노트: 내 글의 답글·반영 소식, 관리자·총괄실장은 새 글
  if (canTrain()) { const q = (c, f, v) => safe(getDocs(query(collection(db, c), where(f, '==', v)))), L = (...a) => a.flatMap((s) => (s?.docs || []).map((x) => ({ id: x.id, ...x.data() }))).filter((x) => x.kind !== 'me2');
    const [a, b, c, e] = await Promise.all([q('notes', 'uid', me.uid), q('manualReqs', 'uid', me.uid), isBiz() ? q('notes', 'status', '접수') : null, isBiz() ? q('manualReqs', 'status', '접수') : null]);
    const nw = fnNews(L(a, b), nt?.reads), up = nw.filter((x) => x.status === '반영').length; if (nw.length) todo.push(['m:notes', '🙌', up ? '내 글이 매뉴얼에 반영됐어요' : '내 현장노트에 답글이 있어요', nw.length]);
    const fresh = L(c, e).filter((x) => x.uid !== me.uid).length; if (fresh) todo.push(['m:notes', '📝', '현장노트 · 새 글', fresh]); }
  if (isBiz() && can.editManual() && mcache?.pending) todo.push(['m:log', '🔄', '매뉴얼 수정 제안', mcache.pending]);
  // 식사 주문: 금요일 마감 전까지 내 다음 주 주문을 확인하지 않았으면 알려 줘요
  if (!isCommon()) {
    const nowD = new Date(), wk = mealOrderWeek(), [cf, md] = await Promise.all([safe(getDoc(doc(db, 'meals', '_config'))), safe(getDoc(doc(db, 'meals', wk)))]);
    const inList = cf?.exists() ? (cf.data().uids || []).includes(me.uid) : true;
    const dl = new Date(wk + 'T14:00:00'); dl.setDate(dl.getDate() - 3);
    if (inList && nowD.getDay() >= 3 && nowD < dl && !md?.data()?.ok?.[me.uid] && !md?.data()?.ordered) todo.push(['meal', '🍱', '다음 주 식사 주문 확인 (금 2시 마감)', '']);
  }
  // 내 이번 달 오버타임
  let ot = null;
  if (!isCommon() && me.role !== 'admin') {
    const cm = ymd(new Date()).slice(0, 7);
    const md = (mo) => getDoc(doc(db, 'otMonth', `${mo}__${me.uid}`)).then((x) => (x.exists() ? x.data() : null)).catch(() => null);
    const [os, pp, pv] = await Promise.all([safe(getDocs(query(collection(db, 'overtime'), where('uid', '==', me.uid)))), md(prevMonth(prevMonth(cm))), md(prevMonth(cm))]);
    if (os) { const l = os.docs.map((x) => x.data()); const s0 = otSum(l, me.uid, cm, { prev: pv, pp }); if (s0.total || s0.waitN || s0.carry) ot = s0; }
  }
  hcache = { uid: me.uid, at: Date.now(), ds, closedToday, off, bal, ot, todo, notices: nt?.list || [], reads: nt?.reads || {}, tasks: tk?.list || [], routines: rt ? todayRoutines(rt.list) : [], rdone: rt?.done || {}, labs: lb || [] };
  return hcache;
}
async function fillToday() {
  const t = await loadToday(); const box = document.getElementById('today'); if (!box || view !== 'home') return;
  if (!document.querySelector('.pushBan')) { const pb = pushBanner(); if (pb) { box.insertAdjacentHTML('beforebegin', pb); bindPushBanner(() => document.querySelector('.pushBan')?.remove()); } }
  const d = new Date(t.ds + 'T00:00:00');
  const offTitle = t.closedToday ? `${d.getMonth() + 1}/${d.getDate()}(${'일월화수목금토'[d.getDay()]}) 쉬는 사람 <small class="muted">· 오늘은 휴진</small>` : '오늘 쉬는 사람';
  const unread = isCommon() ? [] : t.notices.filter((n) => n.by !== me.uid && !t.reads['n_' + n.id]);
  const lvTxt = t.bal?.period ? `<b class="${t.bal.left < 0 ? 'neg' : 'accent'}">${fmtD(t.bal.left)}</b><small>${t.bal.pendDays ? `승인 대기 ${fmtD(t.bal.pendDays)} 포함 · ` : ''}사용기한 ${t.bal.period.last}</small>` : '<b>-</b><small>입사일 등록 필요</small>';
  const head = (k, title, n) => `<div class="row between hHead"><h3><a href="#" data-k="${k}">${title}</a>${n ? ` <span class="badgeN">${n}</span>` : ''}</h3></div>`;
  const tasks = [...t.tasks.filter(needMe), ...t.tasks.filter((x) => !needMe(x))];
  box.innerHTML = `
    <section class="card tdCard todo"><h4>✅ 처리할 일</h4>
      ${t.todo.length ? t.todo.map(([k, i, l, n]) => `<button class="todoRow" data-k="${k}"><span>${i} ${l}</span><b>${n}</b></button>`).join('') : '<p class="muted sm">지금 처리할 일이 없어요 👍</p>'}</section>
    ${eqOpen.some((i) => i.lv !== 'warn') ? `<section class="card eqHome" data-k="equip"><h4>🚫 지금 쓰면 안 되는 장비</h4><div class="offList">${eqOpen.filter((i) => i.lv !== 'warn').map((i) => `<span>${esc(i.eqName)}${i.way === '수리 보냄' ? ' <em>수리 나감</em>' : ''}</span>`).join('')}</div></section>` : ''}
    <section class="card hBox">${head('notice', '📢 공지사항', unread.length)}
      <div class="scrollBox">${t.notices.length ? t.notices.map((n) => { const rd = isCommon() || n.by === me.uid || t.reads['n_' + n.id]; return `<div class="hItem ${rd ? '' : 'unread'}">
        <div class="row between"><b>${n.pin ? '📌 ' : ''}${n.imp ? '<span class="impTag">중요</span> ' : ''}${esc(n.title)}</b>${rd ? '' : '<span class="newDot">NEW</span>'}</div>
        <div class="muted sm">${nDate(n.at)} · ${esc(n.byName || '')}</div><div class="hText">${linkify(n.body || '')}</div>
        ${rd ? '' : `<button class="primary sm" data-hread="${n.id}">확인했어요</button>`}</div>`; }).join('') : '<p class="muted sm">공지가 없어요.</p>'}</div></section>
    <section class="card hBox">${head('log', '📋 진행 중 업무', taskMine)}
      <div class="scrollBox">${tasks.length ? tasks.map((x) => `<div class="hItem ${needMe(x) ? 'unread' : ''}">
        <div class="row between"><span><span class="tcat">${esc(x.cat || '업무')}</span> <span class="muted sm">${nDate(x.at)} · ${esc(x.byName || '')} → <b>${esc(toLabel(x))}</b></span></span>${needMe(x) ? '<span class="newDot">내 확인</span>' : ''}</div>
        <div class="hText">${linkify(x.text || '')}</div>
        ${needMe(x) ? `<button class="primary sm" data-tck="${x.id}">${x.to === 'all' ? '확인했어요' : '완료했어요'}</button>` : ''}</div>`).join('') : '<p class="muted sm">진행 중인 업무가 없어요 👍</p>'}</div></section>
    <section class="card hBox">${head('routine', '🔁 오늘 반복 업무', 0)}
      ${routineList(t.routines, t.rdone)}</section>
    <section class="card hBox">${head('lab', '🦷 원내 기공', t.labs.filter((x) => !x.done).length)}
      <div class="scrollBox">${labList(t.labs)}</div></section>
    <div class="todayGrid">
      <section class="card tdCard" data-k="work:schedule"><h4>🗓️ ${offTitle}</h4>
        ${t.off.length ? `<div class="offList">${t.off.map((o) => `<span>${esc(o.name)} <em>${esc(o.code)}</em></span>`).join('')}</div>` : '<p class="big2">모두 근무</p><small class="muted">근무표 기준</small>'}</section>
      ${t.bal ? `<section class="card tdCard" data-k="work:leave"><h4>🌴 내 남은 연차</h4><div class="lvNum">${lvTxt}</div></section>` : ''}
      ${t.ot ? `<section class="card tdCard" data-k="work:ot"><h4>⏱️ 이번 달 오버타임</h4><div class="lvNum"><b class="accent">${fmtM(t.ot.total)}</b><small>${t.ot.carry ? `이월 ${fmtM(t.ot.carry)} 포함` : '승인된 시간 기준'}${t.ot.waitN ? ` · 승인 대기 ${t.ot.waitN}건` : ''}</small></div></section>` : ''}
    </div>`;
  box.querySelectorAll('[data-k]').forEach((b) => b.onclick = (e) => { e.preventDefault(); goKey(b.dataset.k); });
  box.querySelectorAll('[data-nopen]').forEach((b) => b.onclick = () => go('notice', { open: b.dataset.nopen }));
  const again = () => { hcache = null; fillToday(); };
  box.querySelectorAll('[data-hread]').forEach((b) => b.onclick = async () => { b.disabled = true; try { await readNotice(b.dataset.hread); toast('확인했어요'); again(); } catch (e) { b.disabled = false; alert('저장하지 못했어요: ' + (e.code || e.message)); } });
  bindTasks(t.tasks, again); bindRoutines(again); bindLabs(t.labs, again);
}

// ---------- 인사·급여 PIN ----------
// 인사·급여 탭은 들어갈 때마다 PIN을 물어요 (다른 탭에 갔다 오거나 5분 지나면 다시). pins/{uid}: { h: 해시 }
let hrUnlockedAt = 0;   // 마지막으로 손댄 시각 (입력·클릭할 때마다 새로 고쳐요)
const HR_IDLE = 5 * 60 * 1000;
['keydown', 'pointerdown', 'input', 'wheel'].forEach((ev) => document.addEventListener(ev, () => { if (hrUnlockedAt && view !== 'menu' && !document.getElementById('pinCover')) hrUnlockedAt = Date.now(); }, { passive: true, capture: true }));
// 5분 동안 아무것도 안 하면 내용 부분에만 잠금막을 덮어요(위·왼쪽 메뉴는 그대로 쓸 수 있어요). 쓰던 글은 그대로 남고, PIN을 넣으면 이어서 써요
setInterval(() => {
  if (!me || !hrUnlockedAt || document.getElementById('pinCover')) return;
  if (!PIN_KEYS.includes(curKey()) || Date.now() - hrUnlockedAt < HR_IDLE) return;
  const host = document.querySelector('main') || document.body;
  const c = document.createElement('div'); c.id = 'pinCover'; c.className = 'pinCover' + (host === document.body ? '' : ' inMain');
  c.innerHTML = `<div class="pinGate card"><div class="pinIcon">🔒</div><h3>잠시 자리를 비웠나요?</h3><p class="sm">5분 동안 움직임이 없어서 가렸어요. 쓰던 내용은 그대로 있어요.<br><span class="muted">다른 메뉴는 위쪽·왼쪽에서 바로 눌러도 돼요.</span></p>
    <input type="password" id="pcPin" class="pinIn" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="PIN"><button class="primary" id="pcGo">계속하기</button><p id="pcMsg" class="sm neg"></p></div>`;
  host.appendChild(c);
  const tryIt = async () => {
    const pd = await getDoc(doc(db, 'pins', me.uid)).catch(() => null);
    if (pd?.exists() && (await pinHash(document.getElementById('pcPin').value.trim())) === pd.data().h) { c.remove(); hrUnlockedAt = Date.now(); }
    else { document.getElementById('pcMsg').textContent = 'PIN이 맞지 않아요.'; document.getElementById('pcPin').value = ''; }
  };
  c.querySelector('#pcGo').onclick = tryIt; c.querySelector('#pcPin').addEventListener('keydown', (e) => { if (e.key === 'Enter') tryIt(); });
  setTimeout(() => document.getElementById('pcPin')?.focus(), 50);
}, 20 * 1000);
const pinHash = async (pin) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`plaire:${me.uid}:${pin}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
async function renderPinGate() {
  const pd = await getDoc(doc(db, 'pins', me.uid)).catch(() => null); const has = !!pd?.exists() && !!pd.data().h;
  const reset = !!sub?.pinReset;
  shell(`<div class="pinGate card">
    <div class="pinIcon">🔒</div><h2>급여·면담</h2>
    ${reset ? `<p class="sm">PIN을 다시 정하려면 <b>로그인 비밀번호</b>를 먼저 확인해요.</p><label>로그인 비밀번호<input type="password" id="pwChk" autocomplete="current-password"></label>`
      : `<p class="sm">${has ? '급여·면담 같은 내 정보를 보호하려고 PIN을 확인해요.' : '처음이에요. 급여·면담을 열 때 쓸 <b>PIN 4~6자리</b>를 정해 주세요.'}</p>`}
    ${reset || !has ? `<label>새 PIN (숫자 4~6자리)<input type="password" id="pin1" inputmode="numeric" maxlength="6" autocomplete="off"></label><label>한 번 더<input type="password" id="pin2" inputmode="numeric" maxlength="6" autocomplete="off"></label>`
      : `<input type="password" id="pin1" class="pinIn" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="PIN" autofocus>`}
    <button class="primary" id="pinGo">${reset || !has ? 'PIN 정하고 열기' : '열기'}</button>
    <p id="pinMsg" class="sm neg"></p>
    ${has && !reset ? '<a href="#" id="pinForgot" class="sm muted">PIN을 잊었어요</a>' : ''}
    <p class="muted xs">공용 PC에서 개인 아이디로 들어가 있어도 다른 사람이 급여·면담을 못 보게 하려는 장치예요. 다른 탭에 다녀오거나 5분 동안 아무것도 안 하면 다시 물어봐요. 글을 쓰는 중에는 잠기지 않아요.</p></div>`);
  const msg = (t) => { document.getElementById('pinMsg').textContent = t; };
  document.getElementById('pinForgot')?.addEventListener('click', (e) => { e.preventDefault(); sub = { ...(sub || {}), pinReset: 1 }; render(); });
  const go2 = async () => {
    const p1 = val('pin1').trim();
    if (!/^\d{4,6}$/.test(p1)) return msg('PIN은 숫자 4~6자리예요.');
    if (reset || !has) {
      if (p1 !== val('pin2').trim()) return msg('두 번 넣은 PIN이 달라요.');
      if (reset) { try { await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(auth.currentUser.email, val('pwChk'))); } catch (e) { return msg('로그인 비밀번호가 맞지 않아요.'); } }
      await setDoc(doc(db, 'pins', me.uid), { h: await pinHash(p1), at: serverTimestamp() });
    } else if ((await pinHash(p1)) !== pd.data().h) {
      const n = (Number(sessionStorage.getItem('pinFail')) || 0) + 1; sessionStorage.setItem('pinFail', n);
      if (n >= 5) { sessionStorage.removeItem('pinFail'); sub = { ...(sub || {}), pinReset: 1 }; toast('5번 틀려서 로그인 비밀번호로 확인할게요'); return render(); }
      document.getElementById('pin1').value = ''; return msg(`PIN이 맞지 않아요. (${n}/5)`);
    }
    sessionStorage.removeItem('pinFail'); hrUnlockedAt = Date.now(); if (sub?.pinReset) { const { pinReset, ...rest } = sub; sub = Object.keys(rest).length ? rest : null; } render();
  };
  document.getElementById('pinGo').onclick = go2;
  $app.querySelectorAll('#pin1,#pin2,#pwChk').forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') go2(); }));
  document.getElementById('pin1')?.focus();
}
async function render() {
  // 인사·급여: 들어올 때마다 PIN. 다른 탭으로 가면 잠그고, 5분 안 쓰면 다시 물어요
  const inHr = PIN_KEYS.includes(curKey());
  if (view === 'menu') { /* 메뉴 목록만 볼 때는 시간만 흘러가요 (5분이 지나면 다시 물어요) */ }
  else if (!inHr) hrUnlockedAt = 0;
  else if (!hrUnlockedAt || Date.now() - hrUnlockedAt > HR_IDLE || document.getElementById('pinCover')) { document.getElementById('pinCover')?.remove(); hrUnlockedAt = 0; return renderPinGate(); }
  else hrUnlockedAt = Date.now();
  shell('<p class="muted">불러오는 중…</p>');
  if (isCommon() && (PERSONAL.includes(view) || (view === 'work' && sub?.tab && sub.tab !== 'schedule') || view === 'prac' || view === 'train')) { view = 'home'; sub = null; }
  if (!canManual() && ['manual', 'train', 'prac'].includes(view)) { view = 'home'; sub = null; }   // 매뉴얼을 아직 안 연 직원
  try {
    if (view === 'menu') return await renderMenu();
    if (view === 'hr' && can.hr()) return await renderHr();
    if (view === 'manual') return await renderManual();
    if (view === 'work') return await renderWork();
    if (view === 'settings' && me.role === 'admin') return renderSettings();
    if (view === 'incentive' && me.role === 'admin') return await renderIncentive();
    if (view === 'dash' && isBiz()) return await renderDash();
    if (view === 'meet' && canMeetView()) return await renderMeet();
    if (view === 'perf' && canPerf()) return await renderPerfDash();
    if (view === 'edu') return await renderEdu();
    if (view === 'train') return await renderTrain();
    if (view === 'prac') return await renderPractice();
    if (view === 'daily' && isBiz()) return await renderDaily();
    if (view === 'goods' && isBiz()) return await renderGoods();
    if (view === 'payroll' && me.role === 'admin') return await renderPayroll();
    if (view === 'parttime' && me.role === 'admin') return await renderPartTime();
    if (view === 'docs' && me.role === 'admin') return await renderDocs();
    if (view === 'docreq') return await renderDocReq();
    if (view === 'meet1' && canMeetAny()) return await renderMeet1();
    if (view === 'mymeet') return await renderMyMeet();
    if (view === 'notice') return await renderNotice();
    if (view === 'log') return await renderLog();
    if (view === 'logdone') { view = 'log'; sub = { done: 1 }; return await renderLog(); }   // 예전 주소
    if (view === 'routine') return await renderRoutine();
    if (view === 'equip') return await renderEquip();
    if (view === 'equiplist') return await renderEquipList();
    if (view === 'lab') return await renderLab();
    if (view === 'meal') return await renderMeal();
    if (view === 'slips') return await renderMySlips(false);
    if (view === 'slipsAdm' && me.role === 'admin') return await renderMySlips(true);
    if (view === 'security') return renderSecurity();
    if (view === 'org') return await renderOrg();
    if (view === 'my') return await renderMy();
    view = 'home'; return renderHome();
  } catch (e) {
    console.error(e);
    shell(`<p class="msg">불러오지 못했어요. (${esc(e.code || e.message)})</p>`);
  }
}

// 개인정보(주민등록번호·주소·계약기간·급여계좌): privInfo/{uid} — 본인과 관리자
// 연봉: salaries/{uid} — 관리자만
const PRIV_KEYS = ['rrn', 'address', 'contractStart', 'contractEnd', 'bankName', 'bankHolder', 'bankAccount'];
async function loadPriv(uid) {
  const pv = await getDoc(doc(db, 'privInfo', uid)).catch(() => null);
  if (pv?.exists()) return pv.data();
  const s = await getDoc(doc(db, 'salaries', uid)).catch(() => null);   // 옮기기 전 자료
  const d = s?.exists() ? s.data() : {}; const out = {}; PRIV_KEYS.forEach((k) => { if (d[k]) out[k] = d[k]; }); return out;
}
const savePriv = (uid, obj) => setDoc(doc(db, 'privInfo', uid), { ...obj, updatedAt: serverTimestamp() }, { merge: true });
// 예전에 salaries에 같이 있던 개인정보를 privInfo로 옮겨요 (관리자가 직원 명부를 열 때 한 번)
async function migratePriv() {
  if (me.role !== 'admin') return;
  const ss = await getDocs(collection(db, 'salaries'));
  for (const d of ss.docs) {
    const x = d.data(); const pv = {}; PRIV_KEYS.forEach((k) => { if (k in x) pv[k] = x[k]; });
    if (!Object.keys(pv).length) continue;
    const cur = await getDoc(doc(db, 'privInfo', d.id));
    await setDoc(doc(db, 'privInfo', d.id), { ...pv, ...(cur.exists() ? cur.data() : {}), updatedAt: serverTimestamp() });
    const rest = { ...x }; PRIV_KEYS.forEach((k) => delete rest[k]);
    await setDoc(doc(db, 'salaries', d.id), rest);
  }
}
const maskRrn = (v) => String(v || '').replace(/^(\d{6})-?(\d)\d{6}$/, '$1-$2******');

// ---------- 내 정보 ----------
function infoRows(u) {
  return `
    <dl class="info">
      <dt>이름</dt><dd>${esc(u.name)}</dd>
      <dt>직무</dt><dd>${esc(u.job) || '-'}</dd>
      <dt>부서</dt><dd>${esc(u.dept) || '-'}</dd>
      <dt>팀</dt><dd>${esc(u.team) || '-'}</dd>
      <dt>역할</dt><dd>${ROLES[u.role] || '-'}</dd>
      <dt>연락처</dt><dd>${esc(u.phone) || '-'}</dd>
      <dt>이메일</dt><dd>${esc(u.email)}</dd>
      <dt>입사일</dt><dd>${esc(u.hireDate) || '-'}</dd>
    </dl>`;
}
async function renderMy() {
  const pv = await loadPriv(me.uid);
  shell(`
    <p class="eyebrow">MY PAGE</p><h1>내 정보</h1>
    <section class="card">${infoRows(me)}
      <div class="row"><input id="phone" value="${esc(me.phone)}" placeholder="연락처"><button id="savePhone">연락처 저장</button></div>
    </section>
    <section class="card"><h2>🔒 비밀번호</h2>
      <p class="sm">다른 사이트와 같은 비밀번호를 쓰고 있거나, 크롬에서 '유출된 비밀번호' 경고가 떴다면 바꿔 주세요.</p>
      <button class="ghost" id="pwChange">비밀번호 바꾸기 (메일로 링크 받기)</button></section>
    <section class="card">
      <h2>내 개인정보</h2>
      <dl class="info">
        <dt>주민등록번호</dt><dd>${pv.rrn ? esc(maskRrn(pv.rrn)) : '-'}</dd>
        <dt>주소</dt><dd>${esc(pv.address) || '-'}</dd>
        <dt>계약 기간</dt><dd>${pv.contractStart || pv.contractEnd ? `${esc(pv.contractStart || '')} ~ ${esc(pv.contractEnd || '기간 없음')}` : '-'}</dd>
        <dt>급여계좌</dt><dd>${pv.bankAccount ? `${esc(pv.bankName || '')} ${esc(pv.bankAccount)}${pv.bankHolder ? ` (${esc(pv.bankHolder)})` : ''}` : '-'}</dd>
      </dl>
      <p class="muted sm">본인과 관리자만 볼 수 있어요. 바뀐 내용이 있으면 관리자에게 알려 주세요. 매달 급여명세서는 "마이 → 내 급여명세서"에서 확인하세요.</p>
    </section>
    <section class="card">
      <h2>내 글씨 크기</h2>
      <div class="chips" id="mySize">
        ${[['', '기본'], ...Object.entries(SIZES).map(([k, v]) => [k, v[0]])].map(([k, t]) => `<button data-s="${k}" class="${(me.fontSize || '') === k ? 'on' : ''}">${t}</button>`).join('')}
      </div>
      <p class="muted sm">이 기기와 내 계정에만 적용돼요. '기본'은 관리자가 정한 크기예요.</p>
    </section>
    ${pushOn() ? `<section class="card"><h2>🔔 휴대폰 알림</h2>${{
      on: `<p>이 기기에서 알림을 받고 있어요.</p><div class="row"><button class="ghost" id="pushTest">시험 알림 보내기</button><button class="ghost" id="pushOff">이 기기 알림 끄기</button></div>`,
      ask: '<p>새 공지가 올라오면 이 기기로 알려 드려요.</p><button class="primary" id="pushOn">알림 켜기</button>',
      denied: '<p>이 기기에서 알림이 막혀 있어요.</p><p class="muted sm">휴대폰 설정 → 알림(또는 브라우저 사이트 설정)에서 플레르치과 포털 알림을 허용한 뒤 다시 열어 주세요.</p>',
      'ios-home': '<p>아이폰은 홈 화면에 추가해야 알림을 받을 수 있어요.</p><p class="muted sm">사파리 아래 공유 버튼(□↑) → \'홈 화면에 추가\' → 홈 화면 아이콘으로 열어서 여기서 알림을 켜 주세요. (iOS 16.4 이상)</p>',
      unsupported: '<p class="muted">이 브라우저는 알림을 지원하지 않아요. 크롬이나 사파리(홈 화면 추가)로 열어 주세요.</p>'
    }[pushState()] || ''}</section>` : ''}`);
  bindPushBanner(() => go('my'));
  document.getElementById('pwChange').onclick = async (e) => {
    e.target.disabled = true;
    try { await sendPasswordResetEmail(auth, auth.currentUser.email); alert(`${auth.currentUser.email} 로 비밀번호 바꾸기 링크를 보냈어요.\n메일의 링크에서 새 비밀번호를 정해 주세요. (스팸함도 확인해 주세요)`); }
    catch (err) { alert('메일을 보내지 못했어요: ' + (err.code || err.message)); }
    e.target.disabled = false;
  };
  document.getElementById('pushOff')?.addEventListener('click', async () => { await disablePush(); toast('이 기기 알림을 껐어요'); go('my'); });
  document.getElementById('pushTest')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await enablePush(false); const r = await sendPush({ test: true }); toast(r?.sent ? '시험 알림을 보냈어요. 곧 도착해요' : '보낼 기기가 없어요'); }
    catch (err) { alert('보내지 못했어요: ' + err.message + (me.role === 'staff' ? '\n(시험 알림은 공지 작성 권한이 있는 사람만 보낼 수 있어요)' : '')); }
    e.target.disabled = false;
  });
  document.getElementById('savePhone').onclick = async () => {
    await updateDoc(doc(db, 'users', me.uid), { phone: val('phone') });
    me.phone = val('phone'); toast('저장했어요');
  };
  $app.querySelectorAll('#mySize button').forEach((b) => b.onclick = async () => {
    me.fontSize = b.dataset.s;
    await updateDoc(doc(db, 'users', me.uid), { fontSize: me.fontSize });
    applyTheme(); render();
  });
}

// ---------- 인사관리 ----------
// 보직: 면담 양식을 고르는 기준
const JOBS = ['치과의사', '치과위생사', '간호사', '간호조무사', '코디네이터', '소독사'];
const POSTS = ['진료팀 팀장', '진료팀 팀원', '고객지원팀 데스크', '고객지원팀 코디네이터', '진료지원팀', '총괄실장'];
const monthsSince = (d) => { if (!d) return 0; const h = parseD(d), t = new Date(); let m = (t.getFullYear() - h.getFullYear()) * 12 + t.getMonth() - h.getMonth(); if (t.getDate() < h.getDate()) m--; return Math.max(0, m); };
// 총 경력(개월) = 면허 취득일부터 오늘까지 − 쉰 기간. 면허일이 없으면 입사 전 경력 + 우리 치과 근속
const careerMonths = (p) => (p?.licenseDate ? Math.max(0, monthsSince(p.licenseDate) - num(p.careerGap)) : num(p?.careerPrior) + monthsSince(p?.hireDate));
const ymStr = (m) => (m >= 12 ? `${Math.floor(m / 12)}년${m % 12 ? ' ' + (m % 12) + '개월' : ''}` : `${m}개월`);
// 보직을 안 적었으면 역할·팀으로 짐작
const postOf = (p) => p?.post || (p?.role === 'chief' ? '총괄실장' : p?.role === 'leader' ? '진료팀 팀장' : /데스크|고객/.test((p?.team || '') + (p?.dept || '')) ? '고객지원팀 데스크' : /지원/.test(p?.team || '') ? '진료지원팀' : '진료팀 팀원');
function tenure(hire) {
  if (!hire) return '<span class="muted">-</span>';
  const h = parseD(hire), t = new Date();
  let m = (t.getFullYear() - h.getFullYear()) * 12 + t.getMonth() - h.getMonth();
  if (t.getDate() < h.getDate()) m--;
  if (m < 0) return '입사 전';
  const y = Math.floor(m / 12), r = m % 12;
  return y ? `${y}년${r ? ` ${r}개월` : ''}` : `${r}개월`;
}
// 전 직원 이름 명단: 직원 명부를 다 읽을 수 있는 사람(관리자·총괄실장·원장)은 명부에서,
// 그 밖의 사람(팀장·직원)은 관리자·총괄실장이 저장해 둔 이름 명단(식사 설정) → 없으면 이번 달 근무표 명단에서
async function loadRoster() {
  if (['admin', 'chief', 'doctor'].includes(me.role)) return (await loadPeople()).filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사' && p.role !== 'common');
  const cf = await getDoc(doc(db, 'meals', '_config')).catch(() => null);
  const ps = cf?.exists() ? cf.data().people || [] : [];
  if (ps.length) return ps.map((x) => ({ ...x, partTime: !!x.part }));
  const sc = await getDoc(doc(db, 'schedules', ymd(new Date()).slice(0, 7))).catch(() => null);
  return (sc?.exists() ? sc.data().people || [] : []).map((x) => ({ uid: x.uid, name: x.name || '' }));
}
async function loadPeople(all = false) {
  const col = collection(db, 'users');
  const q = me.role === 'leader' ? query(col, where('team', '==', me.team || '')) : col;
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ uid: d.id, ...d.data() })).filter((p) => all || p.role !== 'common')
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
}

async function renderHr() {
  await keepBasis().catch((e) => console.warn(e));
  if (sub?.uid) return renderPerson(sub.uid);
  await migratePriv().catch((e) => console.warn('개인정보 옮기기', e));
  const people = await loadPeople(true);
  const pending = people.filter((p) => p.status === 'pending');
  const roster = people.filter((p) => p.status === 'roster');
  const staff = people.filter((p) => p.status === 'active' || p.status === 'roster');
  const order = orgOrder(await loadOrg());
  // 연봉: 관리자만 (salaries)
  const sal = {}; if (me.role === 'admin') (await getDocs(collection(db, 'salaries')).catch(() => ({ docs: [] }))).docs.forEach((d) => { sal[d.id] = d.data(); });
  const annOf = (p) => num(sal[p.uid]?.annual) || 0;
  const salCell = (p) => annOf(p) ? `${comma(annOf(p))}원<br><small class="muted">월 ${comma(Math.round(annOf(p) / 12))}</small>`
    : isPart(p) ? '<span class="muted sm">파트타임</span>' : '<span class="muted">-</span>';
  const rankOf = (n) => { const i = order.findIndex((o) => o.name === n); return i < 0 ? 999 : i; };
  const shown = (sub?.showAll ? staff : staff.filter((p) => (p.work || '재직') !== '퇴사'))
    .sort((a, b) => rankOf(a.name) - rankOf(b.name) || a.name.localeCompare(b.name, 'ko'));
  const digits = (s) => String(s || '').replace(/\D/g, '');
  const matchOf = (p) => roster.find((r) => r.email && p.email && r.email.toLowerCase() === p.email.toLowerCase())
    || roster.find((r) => digits(r.phone) && digits(r.phone) === digits(p.phone))
    || roster.find((r) => r.name && r.name === p.name);

  shell(`
    <div class="row between"><div><p class="eyebrow">STAFF LIST</p><h1>직원 명부</h1></div>${can.editHr() ? '<div class="row"><label class="upload ghostUp">📥 기존 직원명부 엑셀로 채우기<input type="file" id="rosterX" accept=".xlsx,.xls" hidden></label><button id="add" class="primary">+ 직원 추가</button></div>' : ''}</div>
    ${can.editHr() && pending.length ? `
      <section class="card warn">
        <h2>가입 승인 대기 (${pending.length})</h2>
        ${pending.map((p) => { const m = matchOf(p); return `
          <div class="pending">
            <div><b>${esc(p.name)}</b> <span class="muted sm">${esc(p.email)} ${esc(p.phone)}</span></div>
            <label class="sm">연결할 직원 명부
              <select id="l_${p.uid}" data-link="${p.uid}">
                <option value="">명부에 없음 (새 직원으로 등록)</option>
                ${roster.map((r) => `<option value="${r.uid}" ${m?.uid === r.uid ? 'selected' : ''}>${esc(r.name)}${r.team ? ' · ' + esc(r.team) : ''}${r.phone ? ' · ' + esc(r.phone) : ''}</option>`).join('')}
              </select></label>
            <div class="row" id="rt_${p.uid}" style="${m ? 'display:none' : ''}">
              <select id="r_${p.uid}">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${k === 'staff' ? 'selected' : ''}>${v}</option>`).join('')}</select>
              <input id="t_${p.uid}" placeholder="팀 (예: 진료1팀)">
            </div>
            <p class="muted sm" id="hint_${p.uid}">${m ? '명부에 입력해 둔 정보(역할, 팀, 입사일, 급여 등)가 이 계정으로 옮겨져요.' : ''}</p>
            <div class="row"><button data-ok="${p.uid}" class="primary">승인</button><button data-no="${p.uid}" class="ghost">거절</button></div>
          </div>`; }).join('')}
      </section>` : ''}
    <section class="card">
      <div class="row between"><h2>직원 ${shown.length}명${roster.length ? ` <span class="muted sm">(미가입 ${roster.length})</span>` : ''}</h2>
        <label class="sm"><input type="checkbox" id="showAll" ${sub?.showAll ? 'checked' : ''}> 퇴사자 포함</label></div>
      <div class="tbl"><table class="staffT">
        <tr><th>이름</th><th>직무</th><th>팀</th><th>역할</th><th>입사일</th><th>근속기간</th><th>총 경력</th>${me.role === 'admin' ? '<th class="num">연봉</th>' : ''}<th>상태</th>${can.editHr() ? '<th></th>' : ''}</tr>
        ${shown.map((p) => `<tr>
          <td><a href="#" data-p="${p.uid}"><b>${esc(p.name)}</b></a></td>
          <td>${esc(p.job || '-')}</td><td>${esc(p.team || '-')}</td><td><span class="tag">${ROLES[p.role] || '직원'}</span></td>
          <td>${p.hireDate || '<span class="muted">-</span>'}</td><td>${tenure(p.hireDate)}</td><td>${p.hireDate || p.careerPrior || p.licenseDate ? ymStr(careerMonths(p)) : '<span class="muted">-</span>'}</td>${me.role === 'admin' ? `<td class="num nowrap">${salCell(p)}</td>` : ''}
          <td>${p.status === 'roster' ? '<span class="tag gray">미가입</span>' : ''}${(p.work && p.work !== '재직') ? ` <span class="tag gray">${esc(p.work)}</span>` : ''}</td>
          ${can.editHr() ? `<td class="nowrap"><button data-p="${p.uid}" class="ghost sm">✏️ 수정</button>${p.uid !== me.uid ? `<button data-delp="${p.uid}" class="ghost sm danger">🗑️ 삭제</button>` : ''}</td>` : ''}
        </tr>`).join('') || '<tr><td colspan="8" class="muted">아직 직원이 없어요.</td></tr>'}
        ${me.role === 'admin' && shown.some(annOf) ? (() => { const on = shown.filter((p) => (p.work || '재직') !== '퇴사' && annOf(p)); const tot = on.reduce((a, p) => a + annOf(p), 0);
          return `<tr class="sumRow"><td colspan="7"><b>연봉 합계</b> <span class="muted sm">(재직 중 · 연봉 입력된 ${on.length}명)</span></td><td class="num nowrap"><b>${comma(tot)}원</b><br><small class="muted">월 ${comma(Math.round(tot / 12))}</small></td><td colspan="${can.editHr() ? 2 : 1}"></td></tr>`; })() : ''}
      </table></div>
      <p class="muted sm">조직도 순서로 보여요. 퇴사한 직원은 삭제보다 재직상태를 "퇴사"로 바꾸는 걸 권해요.</p>
    </section>`);

  $app.querySelectorAll('[data-p]').forEach((b) => b.onclick = (e) => { e.preventDefault(); go('hr', { uid: b.dataset.p }); });
  $app.querySelectorAll('[data-delp]').forEach((b) => b.onclick = async () => {
    const p = people.find((x) => x.uid === b.dataset.delp);
    if (!confirm(`${p.name} 님을 직원 명부에서 삭제할까요?\n연봉·주소·계좌 정보도 함께 지워지고 되돌릴 수 없어요.\n(퇴사자는 삭제 대신 재직상태를 "퇴사"로 바꾸는 걸 권해요)`)) return;
    await deleteDoc(doc(db, 'salaries', p.uid)).catch(() => {}); await deleteDoc(doc(db, 'privInfo', p.uid)).catch(() => {});
    await deleteDoc(doc(db, 'users', p.uid));
    toast('삭제했어요'); go('hr', sub?.showAll ? { showAll: true } : null);
  });
  document.getElementById('add')?.addEventListener('click', () => go('hr', { uid: 'new' }));
  document.getElementById('rosterX')?.addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const rows = await importRosterExcel(f, people);
      const hit = rows.filter((r) => r.p), miss = rows.filter((r) => !r.p);
      if (!hit.length) { alert('직원 명부와 이름이 같은 직원을 찾지 못했어요.'); return; }
      if (!confirm(`${hit.length}명의 주민등록번호·주소·계약기간을 채울까요?\n(${hit.map((r) => r.name).join(', ')})` +
        (miss.length ? `\n\n명부에 없어서 건너뛸 사람: ${miss.map((r) => r.name).join(', ')}` : '') +
        '\n\n연락처·부서·직위·입사일·연봉은 비어 있는 칸만 채워요.')) return;
      const n = await applyRosterRows(rows);
      toast(`${n}명의 정보를 채웠어요`); renderHr();
    } catch (er) { console.error(er); alert(er.message || '엑셀을 읽지 못했어요.'); }
  });
  document.getElementById('showAll').onchange = (e) => go('hr', { showAll: e.target.checked });
  $app.querySelectorAll('[data-link]').forEach((s) => s.onchange = () => {
    const uid = s.dataset.link;
    document.getElementById('rt_' + uid).style.display = s.value ? 'none' : '';
    document.getElementById('hint_' + uid).textContent = s.value ? '명부에 입력해 둔 정보(역할, 팀, 입사일, 급여 등)가 이 계정으로 옮겨져요.' : '';
  });
  $app.querySelectorAll('[data-ok]').forEach((b) => b.onclick = async () => {
    const uid = b.dataset.ok;
    const linkId = val('l_' + uid);
    b.disabled = true;
    if (linkId) {
      const p = pending.find((x) => x.uid === uid);
      const r = roster.find((x) => x.uid === linkId);
      await linkRoster(r, p);
    } else {
      await updateDoc(doc(db, 'users', uid), {
        status: 'active', role: document.getElementById('r_' + uid).value, team: val('t_' + uid), work: '재직'
      });
    }
    toast('승인했어요'); render();
  });
  $app.querySelectorAll('[data-no]').forEach((b) => b.onclick = async () => {
    if (!confirm('가입을 거절할까요?')) return;
    await updateDoc(doc(db, 'users', b.dataset.no), { status: 'rejected' });
    toast('거절했어요'); render();
  });
}

// 미리 입력한 명부(r)를 가입한 계정(p)에 연결: 정보·급여·근무표를 옮기고 명부는 지움
async function linkRoster(r, p) {
  const keep = ['name', 'job', 'dept', 'team', 'role', 'hireDate', 'work', 'annualAdjust', 'post', 'careerPrior', 'licenseDate', 'careerGap'];
  const data = { status: 'active', phone: r.phone || p.phone || '' };
  keep.forEach((k) => { if (r[k] !== undefined && r[k] !== '') data[k] = r[k]; });
  data.role ||= 'staff'; data.work ||= '재직';
  await updateDoc(doc(db, 'users', p.uid), data);
  const s = await getDoc(doc(db, 'salaries', r.uid));
  if (s.exists()) { await setDoc(doc(db, 'salaries', p.uid), s.data()); await deleteDoc(doc(db, 'salaries', r.uid)); }
  // 인센티브 설정·지난달 명단에 적힌 직원 번호도 새 계정 번호로 (안 바꾸면 '인건비에서 빼기' 체크가 풀려요)
  for (const d of (await getDocs(collection(db, 'incentive'))).docs) {
    const x = d.data(), up = {};
    ['payIn', 'workPct', 'crossDays', 'doctorRates', 'doctorRatios', 'rows'].forEach((k) => { if (x[k] && r.uid in x[k]) { const o = { ...x[k] }; o[p.uid] = o[r.uid]; delete o[r.uid]; up[k] = o; } });
    if (Object.keys(up).length) await updateDoc(doc(db, 'incentive', d.id), up);
  }
  // 업무일지 담당자도 새 계정으로 (안 바꾸면 본인 화면에 '완료했어요'가 안 나와요)
  for (const d of (await getDocs(collection(db, 'tasks'))).docs) {
    const x = d.data(), sw = (a) => a.map((u) => (u === r.uid ? p.uid : u)), up = {};
    if ((x.targets || []).includes(r.uid)) up.targets = sw(x.targets);
    if (Array.isArray(x.to) && x.to.includes(r.uid)) up.to = sw(x.to);
    if (x.checks && r.uid in x.checks) { up.checks = { ...x.checks, [p.uid]: x.checks[r.uid] }; delete up.checks[r.uid]; }
    if (Object.keys(up).length) await updateDoc(d.ref, up);
  }
  const pvr = await getDoc(doc(db, 'privInfo', r.uid));
  if (pvr.exists()) { await setDoc(doc(db, 'privInfo', p.uid), pvr.data()); await deleteDoc(doc(db, 'privInfo', r.uid)); }
  const sch = await getDocs(collection(db, 'schedules'));
  for (const d of sch.docs) {
    const x = d.data();
    const inPeople = (x.people || []).some((q) => q.uid === r.uid);
    if (!inPeople && !x.cells?.[r.uid]) continue;
    x.people = (x.people || []).map((q) => q.uid === r.uid ? { ...q, uid: p.uid } : q);
    if (x.cells?.[r.uid]) { x.cells[p.uid] = { ...(x.cells[p.uid] || {}), ...x.cells[r.uid] }; delete x.cells[r.uid]; }
    await setDoc(d.ref, x);
  }
  const pay = await getDocs(collection(db, 'payroll'));
  for (const d of pay.docs) {
    const x = d.data();
    if (!x.rows?.[r.uid]) continue;
    x.rows[p.uid] = x.rows[r.uid]; delete x.rows[r.uid];
    await setDoc(d.ref, x);
  }
  for (const d of (await getDocs(query(collection(db, 'leaves'), where('uid', '==', r.uid)))).docs) await updateDoc(d.ref, { uid: p.uid });
  for (const d of (await getDocs(query(collection(db, 'leaveFiles'), where('uid', '==', r.uid)))).docs) await updateDoc(d.ref, { uid: p.uid });
  const slips = await getDocs(query(collection(db, 'payslips'), where('uid', '==', r.uid)));
  for (const d of slips.docs) {
    const x = d.data();
    await setDoc(doc(db, 'payslips', `${x.month}_${p.uid}`), { ...x, uid: p.uid });
    await deleteDoc(d.ref);
  }
  await deleteDoc(doc(db, 'users', r.uid));
}

async function renderPerson(uid) {
  const isNew = uid === 'new';
  let p = { uid, name: '', role: 'staff', status: 'roster' };
  if (!isNew) {
    const d = await getDoc(doc(db, 'users', uid));
    if (!d.exists()) return go('hr');
    p = { uid, ...d.data() };
  }
  const isRoster = p.status === 'roster';
  const back = '<button id="back" class="ghost">← 목록</button>';

  if (!can.editHr()) {
    shell(`${back}<h1>${esc(p.name)}</h1><section class="card">${infoRows(p)}</section>`);
    document.getElementById('back').onclick = () => go('hr');
    return;
  }

  let sal = {};
  let pv = {};
  if (!isNew) { const s = await getDoc(doc(db, 'salaries', uid)); sal = s.exists() ? s.data() : {}; pv = await loadPriv(uid); }
  const orgP = await loadOrg(), tmP = {}; (orgP.groups || []).forEach((g) => (g.members || []).forEach((m) => { tmP[m.name] = m.title || ''; }));
  const nmP = (p.name || '').trim(), ogP = (orgP.groups || []).find((g) => (g.members || []).some((m) => (m.name || '').trim() === nmP && nmP));
  // 묶기만 하는 부서(진료팀)는 고르지 않고, 그 아래 팀(진료팀1·2)을 골라요
  const ogList = orgTreeList(orgP).map((x) => x.g).filter((g) => (g.members || []).length || !orgP.groups.some((y) => y.parent === g.id));
  const plStr = (d, t) => `부서 <b>${esc(d || '-')}</b> · 팀 <b>${esc(t || '없음')}</b>`;
  const f = (id, label, v, type = 'text') => `<label>${label}<input id="${id}" type="${type}" value="${esc(v ?? '')}"></label>`;
  shell(`
    ${back}<h1>${isNew ? '직원 추가' : esc(p.name)}</h1>
    ${isRoster ? '<p class="muted sm">아직 가입하지 않은 직원이에요. 나중에 이 직원이 가입하면 승인할 때 이 명부와 연결돼요. 이메일이나 연락처를 넣어 두면 자동으로 찾아줘요.</p>' : ''}
    <section class="card form">
      <h2>기본 정보 <span class="muted sm">(본인과 관리자가 볼 수 있어요)</span></h2>
      ${f('name', '이름', p.name)}
      <label>직무<select id="jobSel"><option value="">선택</option>${JOBS.map((x) => `<option ${p.job === x ? 'selected' : ''}>${x}</option>`).join('')}<option value="__" ${p.job && !JOBS.includes(p.job) ? 'selected' : ''}>직접 입력</option></select>
        <input id="job" value="${esc(p.job ?? '')}" placeholder="직무를 적어 주세요" ${p.job && !JOBS.includes(p.job) ? '' : 'hidden'}></label>
      <label>조직도 자리 <small class="muted">(고르면 부서와 팀이 저절로 들어가고, 조직도에도 반영돼요)</small>
        <select id="ogSel">${ogP ? '' : '<option value="">조직도에 없음</option>'}${ogList.map((g) => `<option value="${g.id}" ${ogP === g ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>
        <span class="muted sm" id="ogView">${ogP ? plStr(...Object.values(orgPlace(orgP.groups, ogP.name))) : plStr(p.dept, p.team)}${tmP[nmP] ? ` · 직책 <b>${esc(tmP[nmP])}</b>` : ''}</span></label>
      <label>역할<select id="role">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${p.role === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      ${f('rrn', '주민등록번호 (근로계약서·재직증명서에 들어가요)', pv.rrn ?? '')}
      ${f('address', '주소', pv.address ?? '')}
      ${f('phone', '연락처', p.phone)}
      ${isRoster ? f('email', '이메일 (가입할 때 쓸 이메일)', p.email, 'email') : `<label>이메일<input value="${esc(p.email)}" disabled></label>`}
      ${f('hireDate', '입사일', p.hireDate, 'date')}
      <div class="two">${f('contractStart', '계약 시작일', pv.contractStart ?? '', 'date')}${f('contractEnd', '계약 만료일 (없으면 비워 두기)', pv.contractEnd ?? '', 'date')}</div>
      <div class="two">${f('bankName', '급여 은행', pv.bankName ?? '')}${f('bankHolder', '예금주', pv.bankHolder ?? '')}</div>
      ${f('bankAccount', '계좌번호', pv.bankAccount ?? '')}
    </section>
    <section class="card form adminOnly">
      <h2>🔒 관리자 전용 <span class="muted sm">(관리자만 입력하고 볼 수 있어요)</span></h2>
      <label>보직 <small class="muted">(면담 양식이 보직에 맞게 바뀌어요)</small><select id="post"><option value="">선택</option>${POSTS.map((x) => `<option ${p.post === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label>면허 취득일 <small class="muted">(넣으면 총 경력이 오늘 날짜로 자동 계산돼요)</small><input id="licenseDate" type="date" value="${esc(p.licenseDate ?? '')}"></label>
      <label id="gapBox">쉰 기간 <small class="muted">(면허를 딴 뒤 일하지 않은 기간. 없으면 비워 두세요)</small>
        <div class="row"><input id="cgY" type="number" min="0" style="width:6em" value="${Math.floor(num(p.careerGap) / 12) || ''}" placeholder="0"> 년 <input id="cgM" type="number" min="0" max="11" style="width:6em" value="${num(p.careerGap) % 12 || ''}" placeholder="0"> 개월</div></label>
      <label id="priorBox">입사 전 경력 <small class="muted">(면허가 없는 직무이거나 취득일을 모를 때만)</small>
        <div class="row"><input id="cpY" type="number" min="0" style="width:6em" value="${Math.floor(num(p.careerPrior) / 12) || ''}" placeholder="0"> 년 <input id="cpM" type="number" min="0" max="11" style="width:6em" value="${num(p.careerPrior) % 12 || ''}" placeholder="0"> 개월</div></label>
      <p class="sm" id="carView"></p>
      ${f('annualAdjust', '연차 조정 (일, 예: 2 또는 -1)', p.annualAdjust ?? '', 'number')}
      <label class="row sm"><input type="checkbox" id="partTime" ${isPart(p) ? 'checked' : ''}> 파트타임 (예: 소독사 · 연차·비번·오버타임 없음 → 그 메뉴와 근무표·연차·오버타임 명단에서 빠져요)</label>
      <label class="row sm"><input type="checkbox" id="noLeave" ${p.noLeave === true || (p.noLeave === undefined && noLeave({ ...p, partTime: false }, tmP)) ? 'checked' : ''}> 연차 대상 아님 (연차 현황 목록에서 빼기)</label>
      <label class="row sm"><input type="checkbox" id="noPay" ${noPay(p, tmP) ? 'checked' : ''}> 급여 관리 대상 아님 (직원 급여 관리에서 빼기)</label>
      <h3 class="subH">연봉</h3>
      <label>연봉 (원)
        <div class="row"><input id="annual" inputmode="numeric" value="${sal.annual ? comma(sal.annual) : ''}" placeholder="예: 36,000,000">
          <span class="stamp">${sal.annualDate ? `📅 ${sal.annualDate} 입력${sal.annualBy ? ' · ' + esc(sal.annualBy) : ''}` : '아직 입력 안 됨'}</span></div></label>
      <label>세전 월급여 (연봉 ÷ 12, 자동 계산)<input id="monthlyView" disabled value="${sal.annual ? comma(Math.round(sal.annual / 12)) + '원' : sal.monthly ? comma(sal.monthly) + '원' : ''}"></label>
      ${f('note', '메모 (예: 식대 포함, 2026년 연봉협상)', sal.note ?? '')}
      ${(sal.history || []).length ? `<div class="hist"><b class="sm">연봉 변경 이력</b>
        ${[...sal.history].reverse().map((h) => `<div class="sm"><span>${h.date}</span><span>${comma(h.annual)}원</span><span class="muted">${esc(h.by || '')}</span></div>`).join('')}</div>` : ''}
      <h3 class="subH">재직</h3>
      <label>재직상태<select id="work">${WORK.map((w) => `<option ${(p.work || '재직') === w ? 'selected' : ''}>${w}</option>`).join('')}</select></label>
      ${f('leaveDate', '퇴사일 (퇴사자만)', p.leaveDate, 'date')}
    </section>
    <div class="row"><button id="save" class="primary">${isNew ? '추가' : '저장'}</button>
      ${!isNew && uid !== me.uid ? `<button id="del" class="ghost danger">${isRoster ? '명부에서 삭제' : '계정 정보 삭제'}</button>` : ''}</div>`);

  document.getElementById('back').onclick = () => go('hr');
  const jobSel = document.getElementById('jobSel'), jobIn = document.getElementById('job');
  jobSel.onchange = () => { const o = jobSel.value === '__'; jobIn.hidden = !o; jobIn.value = o ? '' : jobSel.value; if (o) jobIn.focus(); };
  const ogSel = document.getElementById('ogSel');
  ogSel.onchange = () => { const g = orgP.groups.find((x) => x.id === ogSel.value), v = g ? orgPlace(orgP.groups, g.name) : p; document.getElementById('ogView').innerHTML = plStr(v.dept, v.team); };
  const carNow = () => ({ licenseDate: val('licenseDate'), careerGap: num(val('cgY')) * 12 + num(val('cgM')), careerPrior: num(val('cpY')) * 12 + num(val('cpM')), hireDate: val('hireDate') });
  const carDraw = () => { const c = carNow(), L = !!c.licenseDate;
    document.getElementById('gapBox').hidden = !L; document.getElementById('priorBox').hidden = L;
    document.getElementById('carView').innerHTML = L ? `총 경력 <b>${ymStr(careerMonths(c))}</b> <span class="muted">= 면허 취득 후 ${ymStr(monthsSince(c.licenseDate))}${c.careerGap ? ` − 쉰 기간 ${ymStr(c.careerGap)}` : ''}</span>`
      : c.hireDate || c.careerPrior ? `총 경력 <b>${ymStr(careerMonths(c))}</b> <span class="muted">= 입사 전 ${ymStr(c.careerPrior)} + 우리 치과 ${ymStr(monthsSince(c.hireDate))}</span>` : ''; };
  ['licenseDate', 'cgY', 'cgM', 'cpY', 'cpM', 'hireDate'].forEach((id) => document.getElementById(id).addEventListener('input', carDraw)); carDraw();
  const an = document.getElementById('annual');
  an.oninput = () => { const v = num(an.value); document.getElementById('monthlyView').value = v ? comma(Math.round(v / 12)) + '원' : ''; };
  an.onblur = () => { an.value = num(an.value) ? comma(num(an.value)) : ''; };
  document.getElementById('save').onclick = async () => {
    if (!val('name')) return toast('이름을 입력해 주세요');
    await keepBasis();
    const ogNew = orgP.groups.find((x) => x.id === ogSel.value), place = ogNew ? orgPlace(orgP.groups, ogNew.name) : { dept: p.dept || '', team: p.team || '' };
    const data = {
      name: val('name'), job: val('job'), ...place,
      role: document.getElementById('role').value, phone: val('phone'),
      hireDate: val('hireDate'), work: document.getElementById('work').value, leaveDate: val('leaveDate'),
      post: document.getElementById('post').value, careerPrior: carNow().careerPrior, licenseDate: val('licenseDate'), careerGap: carNow().careerGap,
      annualAdjust: val('annualAdjust') === '' ? 0 : Number(val('annualAdjust')),
      noLeave: document.getElementById('noLeave').checked,
      partTime: document.getElementById('partTime').checked,
      noPay: document.getElementById('noPay').checked
    };
    if (isRoster) data.email = val('email');
    let id = uid;
    if (isNew) { const r = await addDoc(collection(db, 'users'), { ...data, status: 'roster', createdAt: serverTimestamp() }); id = r.id; }
    else await updateDoc(doc(db, 'users', uid), data);
    // 자리나 이름이 바뀌었으면 조직도에도 반영 (업무 내용 등은 그대로 들고 옮겨요)
    if (ogNew && (ogNew !== ogP || data.name !== nmP)) {
      const cur = await loadOrg(), to = cur.groups.find((x) => x.id === ogNew.id);
      if (to) {
        const from = cur.groups.find((x) => (x.members || []).some((m) => (m.name || '').trim() === nmP && nmP));
        const k = from ? from.members.findIndex((m) => (m.name || '').trim() === nmP) : -1;
        const m = { ...(from ? from.members[k] : { title: '', rr: '', duty: '', backup: '' }), name: data.name };
        if (from === to) to.members[k] = m; else { if (from) from.members.splice(k, 1); (to.members ||= []).push(m); }
        await setDoc(doc(db, 'org', 'main'), { groups: cur.groups, updatedAt: serverTimestamp(), updatedBy: me.name });
      }
    }
    const annual = num(val('annual'));
    const priv = { rrn: val('rrn'), address: val('address'), contractStart: val('contractStart'), contractEnd: val('contractEnd'), bankName: val('bankName'), bankHolder: val('bankHolder'), bankAccount: val('bankAccount') };
    if (Object.values(priv).some(Boolean) || !isNew) await savePriv(id, priv);
    if (annual || val('note') || !isNew) {
      const next = { ...sal, note: val('note'), updatedAt: serverTimestamp() }; PRIV_KEYS.forEach((k) => delete next[k]);
      if (annual !== num(sal.annual)) {   // 연봉이 바뀌면 오늘 날짜와 함께 이력에 남김
        next.annual = annual || null;
        next.monthly = annual ? Math.round(annual / 12) : null;
        next.annualDate = ymd(new Date()); next.annualBy = me.name;
        next.history = [...(sal.history || []), { annual, date: next.annualDate, by: me.name }];
      }
      await setDoc(doc(db, 'salaries', id), next);
    }
    if (id === me.uid) await loadMe(auth.currentUser, false);
    toast(isNew ? '추가했어요' : '저장했어요');
    go('hr');
  };
  document.getElementById('del')?.addEventListener('click', async () => {
    if (!confirm(`${p.name} 님의 정보를 삭제할까요?${isRoster ? '' : " 퇴사자는 삭제 대신 재직상태를 '퇴사'로 바꾸는 걸 권해요."}`)) return;
    await deleteDoc(doc(db, 'salaries', uid)).catch(() => {}); await deleteDoc(doc(db, 'privInfo', uid)).catch(() => {});
    await deleteDoc(doc(db, 'users', uid));
    toast('삭제했어요'); go('hr');
  });
}

// ---------- 성과 (모든 직원) ----------
// 관리자가 경영 대시보드/성과를 열 때 요약을 공개: perf/{월} (전체·원장·차트) · perfTeam/{월}__{팀} (그 팀만)
async function publishPerf(month, D) {
  const { target, total, totalAdj, totalOver, paid, patients, newPts, claimTotal, claimByDay, byDay, byDoctor, doctorPts, clinicTeams, teamCards, staff, byStaff, staffClaim, staffPts, days, adj, inc } = D;
  const leaderClaim = staff.filter((p) => p.role === 'leader').reduce((s, p) => s + num(staffClaim[p.name]), 0);
  const clinicMembers = staff.filter((p) => clinicTeams.includes(D.teamOf(p)));
  await setDoc(doc(db, 'perf', month), {
    month, target: Math.round(target), total, adjTotal: totalAdj, over: Math.round(totalOver), paid, patients, newPts, claimTotal,
    claimLeader: leaderClaim, claimMember: clinicMembers.reduce((s, p) => s + num(staffClaim[p.name]), 0) - leaderClaim,
    daily: byDay.map((x) => ({ d: x.d, fee: x.v, claim: num(claimByDay[x.d]) })),
    doctors: [],   // 원장별 매출은 perfLead(__docs, 관리자·총괄실장)와 perfMine(원장 본인)에만
    clinicTeams, staffCount: clinicMembers.length, lastDay: days.filter((x) => num(x.dw?.fee)).map((x) => x.id).sort().pop() || '', feeAt: days.map((x) => x.dw?.feeAt || '').sort().pop() || '',
    teams: teamCards.map((c) => ({ name: c.t, target: Math.round(c.tg), rev: c.rev })), mode: D.mode || 'mock',
    zeroTeams: D.zeroHas ? (D.zeroTeams || []).map((z) => ({ t: z.t, tot: z.tot, other: z.other })) : [], zeroInfo: D.zeroInfo || null, updatedAt: serverTimestamp()
  });
  for (const c of teamCards) {
    const mem = staff.filter((p) => D.teamOf(p) === c.t).map((p) => ({ name: p.name, role: p.role, fee: num(byStaff[p.name]), claim: num(staffClaim[p.name]), pts: num(staffPts[p.name]) }));
    const dailyT = byDay.map((x) => { const dd = days.find((y) => y.id === x.d); const bs = dd?.dw?.byStaff || {}, sc = dd?.dw?.staffClaim || {};
      return { d: x.d, fee: mem.reduce((s, p) => s + num(bs[p.name]), 0), claim: mem.reduce((s, p) => s + num(sc[p.name]), 0) }; });
    // perfTeam: 팀 요약(팀원 누구나) · perfLead: 팀원별 매출·인센티브(팀장) · perfMine: 내 매출·내 인센티브(본인)
    await setDoc(doc(db, 'perfTeam', `${month}__${c.t}`), {
      month, team: c.t, target: Math.round(c.tg), rev: c.rev, adj: adj[c.t] || {}, adjSum: c.a, over: Math.round(c.over), incentive: Math.round(c.amt),
      rate: num(inc?.clinicRate), mode: D.mode, lw: D.lw, daily: dailyT, pts: Math.round(mem.reduce((a2, x) => a2 + x.pts, 0)), updatedAt: serverTimestamp()
    });
    await setDoc(doc(db, 'perfLead', `${month}__${c.t}`), { month, team: c.t, people: c.people || [], members: mem, updatedAt: serverTimestamp() });
  }
  const mine = {};
  for (const c of teamCards) {
    staff.filter((p) => D.teamOf(p) === c.t).forEach((p) => { mine[p.uid] ||= { month, uid: p.uid, name: p.name, team: c.t, leader: p.role === 'leader', fee: num(byStaff[p.name]), claim: num(staffClaim[p.name]), pts: num(staffPts[p.name]), amt: 0 }; });
    (c.people || []).forEach((x) => { const sp = staff.find((p) => p.name === x.name); if (!sp) return; mine[sp.uid] ||= { month, uid: sp.uid, name: sp.name, team: D.teamOf(sp) || c.t, leader: sp.role === 'leader', fee: num(byStaff[sp.name]), claim: num(staffClaim[sp.name]), pts: num(staffPts[sp.name]), amt: 0 }; mine[sp.uid].amt += num(x.amt); });
  }
  // 비진료부(고객지원팀·진료지원팀·실장 등): 사람별 몫은 본인에게, 전체 표는 관리자·총괄실장만 (perfLead의 '__units')
  for (const u of (D.unitRes || [])) (u.people || []).forEach((x) => { const sp = staff.find((p) => p.uid === x.uid); if (!sp) return;
    mine[sp.uid] ||= { month, uid: sp.uid, name: sp.name, team: D.teamOf(sp) || '', leader: false, fee: num(byStaff[sp.name]), claim: num(staffClaim[sp.name]), pts: num(staffPts[sp.name]), amt: 0 };
    mine[sp.uid].amt += num(x.amt); mine[sp.uid].unit = u.name; });
  await setDoc(doc(db, 'perfLead', `${month}__비진료부`), { month, team: '__units', units: (D.unitRes || []).map((u) => ({ name: u.name, rate: u.rate, amt: Math.round(u.amt), people: (u.people || []).map((x) => ({ name: x.name, amt: x.amt })) })), updatedAt: serverTimestamp() });
  for (const v of Object.values(mine)) await setDoc(doc(db, 'perfMine', `${month}__${v.uid}`), { ...v, amt: Math.round(v.amt), updatedAt: serverTimestamp() });
  const docList = Object.entries(byDoctor).filter(([n]) => n !== '(미입력)').map(([name, fee]) => ({ name, fee, pts: num(doctorPts[name]) }));
  await setDoc(doc(db, 'perfLead', `${month}__원장`), { month, team: '__docs', doctors: docList, updatedAt: serverTimestamp() });
  // 담당직원 전체(관리자·총괄실장만): 덴트웹 담당직원으로 들어간 모든 이름 + 담당직원 없이 들어간 매출
  const staffAll = Object.keys(byStaff).map((name) => { const sp = staff.find((p) => p.name === name);
    return { name, fee: num(byStaff[name]), claim: num(staffClaim[name]), pts: num(staffPts[name]), team: sp ? (D.teamOf(sp) || '') : '', role: sp?.role || '', none: name === '(미입력)', unknown: !sp && name !== '(미입력)' }; });
  await setDoc(doc(db, 'perfLead', `${month}__담당직원`), { month, team: '__staff', members: staffAll, updatedAt: serverTimestamp() });
  for (const dp of (D.doctors || [])) { const x = docList.find((z) => z.name === dp.name);
    await setDoc(doc(db, 'perfMine', `${month}__${dp.uid}`), { month, uid: dp.uid, name: dp.name, doctor: true, fee: x?.fee || 0, pts: x?.pts || 0, amt: 0, updatedAt: serverTimestamp() }); }
}

const W0 = (n) => comma(Math.round(num(n)));
// 덴트웹 자료가 언제까지 들어와 있는지
function freshH(lastDay, feeAt, month) {
  if (!lastDay) return '<p class="fresh warn">📅 이 달 덴트웹 자료가 아직 없어요.</p>';
  const y = new Date(); y.setDate(y.getDate() - 1);
  const thisMonth = month === today().slice(0, 7);
  const stale = thisMonth && lastDay < ymd(y);
  return `<p class="fresh ${stale ? 'warn' : ''}">📅 <b>${lastDay.slice(5).replace('-', '월 ')}일 진료분까지</b> 반영됐어요${feeAt ? ` · ${feeAt.slice(5).replace('-', '/')} 업로드` : ''}${stale ? ' — ⚠️ 그 뒤 자료는 아직 안 올라왔어요' : ''}</p>`;
}
const pctOf = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
const ringH = (p, label = '') => `<div class="ring" style="--p:${Math.max(0, Math.min(100, p))}"><span>${p}%</span></div>${label ? `<p class="center sm muted">${label}</p>` : ''}`;
const dlH = (rows) => `<dl>${rows.map(([k, v, cls = '']) => `<dt>${k}</dt><dd class="${cls}">${v}</dd>`).join('')}</dl>`;
const overCls = (v) => v >= 0 ? 'accent' : 'neg';
const sign = (v) => (v >= 0 ? '+' : '') + W0(v);
function barsH(daily, key2) {
  const max = Math.max(1, ...daily.map((x) => num(x.fee)));
  return `<div class="bars">${daily.map((x) => `<div class="bar1" title="${x.d} 총진료비 ${W0(x.fee)}${key2 ? ' · 청구액 ' + W0(x[key2]) : ''}"><i style="height:${Math.round(num(x.fee) / max * 100)}%">${key2 ? `<em style="height:${num(x.fee) ? Math.round(num(x[key2]) / num(x.fee) * 100) : 0}%"></em>` : ''}</i><small>${+x.d.slice(8)}</small></div>`).join('')}</div>
    ${key2 ? '<p class="sm muted"><span class="lg a"></span> 총진료비 <span class="lg b"></span> 청구액(총진료비에 포함)</p>' : ''}`;
}
function memberTable(mem) {
  return `<div class="tbl"><table class="mt incT"><tr><th>이름</th><th class="r">총매출</th><th class="r">청구액</th><th class="r">환자수</th><th class="r">객단가</th></tr>
    ${[...mem].sort((a, b) => b.fee - a.fee).map((p) => `<tr><td>${esc(p.name)}${p.role === 'leader' ? ' <small class="tag">팀장</small>' : ''}${p.team ? ` <small class="muted">${esc(p.team)}</small>` : ''}</td><td class="r accent">${W0(p.fee)}</td><td class="r">${W0(p.claim)}</td><td class="r">${comma(Math.round(p.pts))}</td><td class="r">${p.pts ? W0(p.fee / p.pts) : 0}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">자료가 없어요.</td></tr>'}</table></div>`;
}
// 관리자·총괄실장용: 담당직원으로 들어간 모든 사람 + 담당직원 없는 매출
function staffTableAll(list, total) {
  const people = list.filter((p) => !p.none).sort((a, b) => b.fee - a.fee);
  const none = list.find((p) => p.none);
  const row = (p, label) => `<tr${p.none ? ' class="noneRow"' : ''}><td>${label}</td><td class="r accent">${W0(p.fee)}</td><td class="r">${total ? Math.round(pctOf(p.fee, total)) + '%' : '-'}</td><td class="r">${W0(p.claim)}</td><td class="r">${comma(Math.round(p.pts))}</td><td class="r">${p.pts ? W0(p.fee / p.pts) : 0}</td></tr>`;
  const nameH = (p) => `${esc(p.name)}${p.role === 'leader' ? ' <small class="tag">팀장</small>' : ''}${p.team ? ` <small class="muted">${esc(p.team)}</small>` : ''}${p.unknown ? ' <small class="muted">명부에 없음</small>' : ''}`;
  return `<div class="tbl"><table class="mt incT"><tr><th>이름</th><th class="r">총매출</th><th class="r">비중</th><th class="r">청구액</th><th class="r">환자수</th><th class="r">객단가</th></tr>
    ${people.map((p) => row(p, nameH(p))).join('') || '<tr><td colspan="6" class="muted">자료가 없어요.</td></tr>'}
    ${none ? row(none, '<b>담당직원 없음</b>') : ''}</table></div>
    <p class="muted sm">담당직원이 여러 명이면 매출을 나눠 넣어요. '담당직원 없음'은 덴트웹에서 담당직원 칸이 비어 있던 진료예요.${list.some((p) => p.unknown) ? " '명부에 없음'은 포털 직원 명부와 이름이 달라 팀에 잡히지 않은 사람이에요." : ''}</p>`;
}
function doctorCards(doctors) {
  return doctors.map((d) => `<div class="card dCard"><h4><span class="tnum">${esc(d.name.slice(0, 1))}</span>${esc(d.name)}</h4>${dlH([['당월 매출', W0(d.fee), 'accent'], ['객단가', d.pts ? W0(d.fee / d.pts) : '-'], ['환자 수', d.pts ? comma(Math.round(d.pts)) : '-']])}</div>`).join('') || '<p class="muted">자료가 없어요.</p>';
}

async function renderPerfDash() {
  const now = new Date();
  const month = sub?.month || `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const [y, m] = month.split('-').map(Number);
  const shift = (k) => { const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  if (me.role === 'admin') { try { await publishPerf(month, await dashData(month)); } catch (e) { console.error(e); } }
  const ps = await getDoc(doc(db, 'perf', month));
  const P = ps.exists() ? ps.data() : null;
  const full = ['admin', 'chief'].includes(me.role);
  const myTeam = (me.team || '').trim();
  const isTeam = !full && P && (P.clinicTeams || []).includes(myTeam);
  let teams = [];
  const isLeader = me.role === 'leader';
  let mineD = null, unitsAll = [], docsAll = [], staffAll = null;
  if (P && full) {
    const [tq, lq] = await Promise.all([getDocs(query(collection(db, 'perfTeam'), where('month', '==', month))), getDocs(query(collection(db, 'perfLead'), where('month', '==', month))).catch(() => ({ docs: [] }))]);
    const lead = Object.fromEntries(lq.docs.map((d) => [d.data().team, d.data()]));
    unitsAll = lead.__units?.units || []; docsAll = lead.__docs?.doctors || P.doctors || []; staffAll = lead.__staff?.members || null;
    teams = tq.docs.map((d) => ({ ...d.data(), ...(lead[d.data().team] ? { people: lead[d.data().team].people, members: lead[d.data().team].members } : {}) }));
  } else if (P && !isTeam) {
    const mm = await getDoc(doc(db, 'perfMine', `${month}__${me.uid}`)).catch(() => null); mineD = mm?.exists() ? mm.data() : null;
  } else if (isTeam) {
    const [t, l, mm] = await Promise.all([getDoc(doc(db, 'perfTeam', `${month}__${myTeam}`)),
      isLeader ? getDoc(doc(db, 'perfLead', `${month}__${myTeam}`)).catch(() => null) : null,
      getDoc(doc(db, 'perfMine', `${month}__${me.uid}`)).catch(() => null)]);
    if (t.exists()) teams = [{ ...t.data(), ...(l?.exists() ? { people: l.data().people, members: l.data().members } : {}) }];
    mineD = mm?.exists() ? mm.data() : null;
  }
  teams.sort((a, b) => (P.clinicTeams || []).indexOf(a.team) - (P.clinicTeams || []).indexOf(b.team));
  const head = `<div class="row between"><div><p class="eyebrow">PERFORMANCE</p><h1>성과 대시보드${isTeam ? ` <small class="muted">${esc(myTeam)}</small>` : ''}</h1></div>
    <div class="row"><button class="ghost" id="mPrev">◀</button><b class="monthLbl">${y}년 ${m}월</b><button class="ghost" id="mNext">▶</button></div></div>
    ${P ? freshH(P.lastDay, P.feeAt, month) : ''}`;
  if (!P) {
    shell(head + `<section class="card"><p class="muted">이 달 성과 자료가 아직 없어요.${me.role === 'admin' ? ' 경영·통계에서 목표매출·인센티브를 저장하고 일계표에 덴트웹 자료를 올려 주세요.' : ''}</p></section>`);
  } else if (full) {
    const tAll = { rev: P.total, pts: P.patients };
    const incAll = teams.reduce((s, t) => s + num(t.incentive), 0);
    const allMembers = teams.flatMap((t) => (t.members || []).map((p) => ({ ...p, team: t.team })));
    shell(head + `
      <div class="kpis dashK">
        <div class="kpi"><span>성과</span><b class="${P.over >= 0 ? 'accent' : ''}">${P.over >= 0 ? `목표 달성! ${pctOf(P.total - P.adjTotal, P.target)}%` : `목표까지 ${W0(-P.over / 10000)}만원`}</b></div>
        <div class="kpi"><span>내원 수 · 신환</span><b>${comma(P.patients)}명 · ${comma(P.newPts)}명</b></div>
        <div class="kpi"><span>환자 객단가</span><b>${P.patients ? W0(P.total / P.patients / 10000) + '만원' : '-'}</b></div>
        <div class="kpi"><span>1인당 매출 <small class="muted">(진료팀)</small></span><b>${P.staffCount ? W0(P.total / P.staffCount / 10000) + '만원' : '-'}</b></div></div>
      ${P.mode !== 'live' ? '<p class="mockNow">🧪 <b>모의 운영 중</b> — 숫자만 계산해서 보여 주고, 실제로 지급하지 않아요.</p>' : ''}
      ${me.role === 'admin' ? '<p class="muted sm">차감매출 입력·이 달 마감은 왼쪽 <b>목표매출·인센티브</b>에서 해요.</p>' : ''}
      <h3 class="dashH">목표 대비 성과</h3><div class="dashGrid">
        <div class="card dCard"><h4>📈 전체 성과</h4>${ringH(pctOf(tAll.rev - P.adjTotal, P.target))}${dlH([['목표매출', W0(P.target)], ['달성매출', W0(P.total), 'accent'], ['차감매출', W0(P.adjTotal)], ['초과매출', sign(P.over), overCls(P.over)]])}</div>
        ${teams.map((t, i) => `<div class="card dCard"><h4><span class="tnum">${i + 1}</span>${esc(t.team)}</h4>${ringH(pctOf(t.rev - t.adjSum, t.target))}${dlH([['목표매출', W0(t.target)], ['달성매출', W0(t.rev), 'accent'], ['차감매출', W0(t.adjSum)], ['초과매출', sign(t.over), overCls(t.over)], ['진료 환자 수', comma(Math.round(num(t.pts) || (t.members || []).reduce((a2, x) => a2 + num(x.pts), 0))) + '명']])}</div>`).join('')}</div>
      <h3 class="dashH">인센티브</h3><div class="dashGrid">
        <div class="card dCard"><h4>🏆 진료팀 전체</h4>${dlH([['합계', W0(incAll), 'accent'], ...teams.map((t) => [esc(t.team), W0(t.incentive)])])}</div>
        ${teams.map((t, i) => `<div class="card dCard"><h4><span class="tnum">${i + 1}</span>${esc(t.team)}</h4>${dlH([['합계', W0(t.incentive), 'accent'], ...(t.people || []).map((x) => [esc(x.name) + (x.leader ? ' <small class="muted">팀장</small>' : ''), W0(x.amt)])])}</div>`).join('')}</div>
      ${unitsAll.length ? `<div class="dashGrid">${unitsAll.map((u) => `<div class="card dCard"><h4>🏆 ${esc(u.name)} <small class="muted">전체 초과의 ${u.rate}%</small></h4>${dlH([['합계', W0(u.amt), 'accent'], ...(u.people || []).map((x) => [esc(x.name), W0(x.amt)])])}${(u.people || []).length ? '' : '<p class="muted sm">대상자가 없어요 — 항목 이름을 조직도 부서·직함과 맞춰 주세요.</p>'}</div>`).join('')}</div>` : ''}
      ${(P.zeroTeams || []).length || P.zeroInfo?.missing?.length ? `<h3 class="dashH">🩺 무수가 진료 지원 <small class="muted">진료비 0원 진료(세팅·실밥 제거·조정 등) 건수</small></h3><div class="dashGrid">${(P.zeroTeams || []).map((z) => `<div class="card dCard"><h4>${esc(z.t)}</h4>${dlH([['무수가 진료', z.tot + '건', 'accent'], ['그중 다른 팀 환자', (z.other || 0) + '건']])}</div>`).join('')}${P.zeroInfo ? `<div class="card dCard"><h4>🔎 집계 점검</h4>${dlH([['집계된 날', `${P.zeroInfo.feeDays - P.zeroInfo.missing.length} / ${P.zeroInfo.feeDays}일`, P.zeroInfo.missing.length ? 'neg' : 'accent'], ['담당직원 없음', P.zeroInfo.none + '건'], ['진료팀 밖 직원', P.zeroInfo.out + '건']])}${P.zeroInfo.missing.length ? `<p class="sm neg">⚠️ ${P.zeroInfo.missing.map((d) => +d.slice(8)).join(', ')}일은 무수가 집계가 없어요. 무수가 세기 기능이 생기기 전에 올린 자료라서예요. 일계표에서 이 날짜가 들어 있는 덴트웹 진료비 파일을 다시 올려 주세요.</p>` : ''}<p class="muted sm">담당직원 없음·진료팀 밖 직원 건수는 팀 카드에 들어가지 않아요.</p></div>` : ''}</div>` : ''}
      <h3 class="dashH">보험청구</h3><div class="dashGrid">
        <div class="card dCard"><h4>🧾 전체</h4>${dlH([['합계', W0(P.claimTotal), 'accent'], ['팀장', W0(P.claimLeader)], ['팀원', W0(P.claimMember)]])}</div>
        ${teams.map((t, i) => { const sum = (t.members || []).reduce((s, p) => s + p.claim, 0); return `<div class="card dCard"><h4><span class="tnum">${i + 1}</span>${esc(t.team)}</h4>${dlH([['합계', W0(sum)], ...(t.members || []).map((p) => [`${esc(p.name)} <small class="muted">(${p.role === 'leader' ? '팀장' : '팀원'}) ${Math.round(pctOf(p.claim, sum))}%</small>`, W0(p.claim), 'accent'])])}</div>`; }).join('')}</div>
      <h3 class="dashH">차감매출</h3><div class="dashGrid">
        ${teams.map((t, i) => `<div class="card dCard"><h4><span class="tnum">${i + 1}</span>${esc(t.team)}</h4>${dlH([['합계', W0(t.adjSum), 'neg'], ['보험 조정', W0(t.adj?.ins)], ['전월 미달성', W0(t.adj?.prev)]])}</div>`).join('') || '<p class="muted">자료가 없어요.</p>'}</div>
      <div class="dashGrid two"><div class="card"><h4>📊 매출 차트</h4>${barsH(P.daily || [], 'claim')}</div><div class="card"><h4>👤 개인 성과 <small class="muted">담당직원 전체</small></h4>${staffAll ? staffTableAll(staffAll, P.total) : memberTable(allMembers)}</div></div>
      <h3 class="dashH">원장별 매출 현황</h3><div class="dashGrid">${doctorCards(docsAll)}</div>
      ${me.role === 'admin' ? '' : '<p class="muted sm">자료는 원장님이 경영·통계나 성과 화면을 열 때 갱신돼요.</p>'}`);
  } else if (isTeam && teams[0]) {
    // 진료팀: 우리 팀 목표 대비 성과 · 인센티브 · 개인 성과 (팀장은 팀원 전체, 팀원은 본인만)
    const t = teams[0];
    const mem = isLeader ? (t.members || []) : mineD ? [{ name: mineD.name, role: mineD.leader ? 'leader' : 'staff', fee: mineD.fee, claim: mineD.claim, pts: mineD.pts }] : [];
    const incRows = isLeader ? (t.people || []).map((x) => [esc(x.name) + (x.leader ? ' <small class="muted">팀장</small>' : '') + (x.capped ? ' <small class="muted">상한</small>' : ''), W0(x.amt)])
      : [['내 몫', mineD ? W0(mineD.amt) : '-', 'accent']];
    shell(head + `
      <h3 class="dashH">목표 대비 성과</h3><div class="dashGrid">
        <div class="card dCard"><h4>📈 ${esc(t.team)}</h4>${ringH(pctOf(t.rev - t.adjSum, t.target))}${dlH([['목표매출', W0(t.target)], ['달성매출', W0(t.rev), 'accent'], ['차감매출', W0(t.adjSum)], ['초과매출', sign(t.over), overCls(t.over)], ['진료 환자 수', comma(Math.round(num(t.pts))) + '명']])}</div>
        <div class="card dCard"><h4>🏆 인센티브${t.mode !== 'live' ? ' <small class="muted">(모의)</small>' : ''}</h4>${dlH([['팀 합계', W0(t.incentive), isLeader ? 'accent' : ''], ...incRows])}
          <p class="muted sm">${t.over > 0 ? '팀 초과매출로 계산한 예상 금액이에요.' : '목표를 넘으면 초과매출만큼 생겨요.'}</p></div></div>
      <div class="card" style="margin-top:1rem"><h4>👤 개인 성과 <small class="muted">${isLeader ? '우리 팀' : '나'}</small></h4>${mem.length ? memberTable(mem) : '<p class="muted">아직 이 달 내 매출 자료가 없어요.</p>'}
        <p class="muted sm">덴트웹 진료일 기준 통계의 담당직원으로 나눠요. 담당직원이 여러 명이면 똑같이 나눠요.</p></div>
      <p class="muted sm">자료는 원장님이 경영·통계나 성과 화면을 열 때 갱신돼요.</p>`);
  } else if (isTeam) {
    shell(head + `<section class="card"><p class="muted">이 달 ${esc(myTeam)} 성과 자료가 아직 없어요. 원장님이 자료를 올리면 보여요.</p></section>`);
  } else {
    // 원장(페이닥터): 전체 성과 + 원장별 매출 · 그 밖(고객지원팀·진료지원팀 등): 전체 성과 + 내 인센티브
    const isDoc = me.role === 'doctor';
    const allCard = `<div class="card dCard"><h4>📈 전체 성과</h4>${ringH(pctOf(P.total - P.adjTotal, P.target))}${dlH([['목표매출', W0(P.target)], ['달성매출', W0(P.total), 'accent'], ['차감매출', W0(P.adjTotal)], ['초과매출', sign(P.over), overCls(P.over)]])}</div>`;
    const myInc = `<div class="card dCard"><h4>🏆 내 인센티브${P.mode !== 'live' ? ' <small class="muted">(모의)</small>' : ''}</h4>${mineD && num(mineD.amt) ? dlH([[mineD.unit ? esc(mineD.unit) + ' 몫' : '내 몫', W0(mineD.amt), 'accent']]) : dlH([['내 몫', '0']])}
      <p class="muted sm">${P.over > 0 ? '병원 전체 초과매출로 계산한 예상 금액이에요.' : '병원 전체가 목표를 넘으면 초과매출만큼 생겨요.'}</p></div>`;
    shell(head + `
      <h3 class="dashH">목표 대비 성과</h3><div class="dashGrid">${allCard}${isDoc ? '' : myInc}</div>
      ${isDoc ? `<h3 class="dashH">내 매출 현황</h3><div class="dashGrid">${mineD ? doctorCards([{ name: mineD.name, fee: mineD.fee, pts: mineD.pts }]) : '<p class="muted">아직 이 달 내 매출 자료가 없어요.</p>'}</div>` : ''}
      <p class="muted sm">자료는 원장님이 경영·통계나 성과 화면을 열 때 갱신돼요.</p>`);
  }
  document.getElementById('mPrev').onclick = () => go('perf', { month: shift(-1) });
  document.getElementById('mNext').onclick = () => go('perf', { month: shift(1) });
}

// ---------- 자기계발 기록 · 원내 교육 프로그램 ----------
// eduLogs/{id}: {uid, name, date, place:'원내'|'원외', kind, title, org, hours, learned}
// eduPrograms/{id}: {order, category, title, desc, hours}
// eduStatus/{progId}__{uid}: {progId, uid, name, title, status:'신청'|'일정 확정'|'수강 완료', schedule, reqDate, doneDate}
const EDU_KINDS = ['강의', '교육', '세미나', '학회', '온라인 강의', '실습', '독서', '기타'];
const isBoss = () => ['admin', 'chief'].includes(me.role);

async function renderEdu() {
  const who = isBoss() && sub?.who ? sub.who : me.uid;
  const [ls, ss, people] = await Promise.all([
    getDocs(isBoss() && who === 'all' ? collection(db, 'eduLogs') : query(collection(db, 'eduLogs'), where('uid', '==', who))),
    getDocs(isBoss() && who === 'all' ? collection(db, 'eduStatus') : query(collection(db, 'eduStatus'), where('uid', '==', who))),
    isBoss() ? loadPeople() : Promise.resolve([])]);
  const logs = ls.docs.map((d) => ({ id: d.id, ...d.data() }));
  const done = ss.docs.map((d) => d.data()).filter((x) => x.status === '수강 완료');
  // 원내에서 배운 기록: 매뉴얼 한 쪽을 한 줄로 묶고, 누구에게 어디까지 배웠는지 보여요
  const learn = {}; ss.docs.map((d) => d.data()).filter((x) => x.learn && !x.cfg).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.ms || 0) - (a.ms || 0)).forEach((x) => (learn[x.uid + '|' + x.page] ||= []).push(x));
  const lHtml = (ls2) => ls2 ? `<ul>${ls2.map((l) => `<li>${lLine(l)}</li>`).join('')}</ul>` : '';
  const lH = (l) => Math.round((l || []).reduce((a, x) => a + num(x.min), 0) / 6) / 10;
  const doneKey = new Set(done.map((x) => x.uid + '|' + String(x.progId || '').replace(/^m_/, '')));
  const items = [...logs.map((l) => ({ ...l, type: 'log' })),
    ...done.map((x) => ({ type: 'prog', date: x.doneDate || '', title: x.title, place: '원내', kind: '이수', org: `이수 인정: ${x.doneBy || '-'}`, html: lHtml(learn[x.uid + '|' + String(x.progId || '').replace(/^m_/, '')]), hours: lH(learn[x.uid + '|' + String(x.progId || '').replace(/^m_/, '')]), name: x.name, uid: x.uid })),
    ...Object.entries(learn).filter(([k]) => !doneKey.has(k)).map(([, l]) => ({ type: 'prog', date: l[0].date, title: l[0].title, place: '원내', kind: '배우는 중', html: lHtml(l), hours: lH(l), name: l[0].name, uid: l[0].uid }))]
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const years = {}; items.forEach((it) => { const yy = (it.date || '').slice(0, 4) || '날짜 없음'; (years[yy] ||= []).push(it); });
  const hrs = (arr) => Math.round(arr.reduce((s, x) => s + num(x.hours), 0) * 10) / 10;
  const mine = who === me.uid;
  const staffList = people.filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사');
  shell(`
    <div class="row between"><div><p class="eyebrow">GROWTH</p><h1>자기계발 기록</h1></div>
      ${isBoss() ? `<select id="who" style="width:11rem;flex:none"><option value="${me.uid}" ${who === me.uid ? 'selected' : ''}>내 기록</option><option value="all" ${who === 'all' ? 'selected' : ''}>직원 전체</option>${staffList.filter((p) => p.uid !== me.uid).map((p) => `<option value="${p.uid}" ${who === p.uid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>` : ''}</div>
    <p class="muted">원내·원외에서 들은 강의, 교육, 세미나를 기록해요. 매뉴얼에서 남긴 교육 기록은 여기에 저절로 들어와요. 쌓인 기록이 나의 발자취가 돼요. 기록은 본인과 관리자·총괄실장만 볼 수 있어요.</p>
    <div class="kpis"><div class="kpi"><span>전체 기록</span><b>${items.length}건</b></div><div class="kpi"><span>올해</span><b>${(years[String(new Date().getFullYear())] || []).length}건 · ${hrs(years[String(new Date().getFullYear())] || [])}시간</b></div><div class="kpi"><span>원내 교육 수강</span><b>${done.length}건</b></div></div>
    ${mine ? `<details class="card" id="wbox"><summary class="primaryLink">✍️ 새 기록 쓰기</summary><div class="form">
      <div class="row wrapRow"><label>날짜<input type="date" id="eDate" value="${today()}"></label>
        <label>구분<select id="ePlace"><option>원외</option><option>원내</option></select></label>
        <label>종류<select id="eKind">${EDU_KINDS.map((k) => `<option>${k}</option>`).join('')}</select></label>
        <label>시간(선택)<input id="eHours" inputmode="decimal" placeholder="예: 3"></label></div>
      <label>제목<input id="eTitle" placeholder="예: 임플란트 보철 어시스트 세미나"></label>
      <label>주최·강사 (선택)<input id="eOrg" placeholder="예: ○○학회, ○○ 원장님"></label>
      <label>배운 점·적용할 점 <small class="muted">(사진·글꼴·색·상자 등 매뉴얼처럼 꾸밀 수 있어요)</small></label>
      ${editorToolbar()}<div class="mdoc editor eduEd" id="eLearn" contenteditable="true"><p></p></div>
      <button class="primary" id="eSave">저장</button></div></details>` : ''}
    ${Object.keys(years).sort().reverse().map((yy) => `<h3 class="dashH">${yy} <small class="muted">${years[yy].length}건 · ${hrs(years[yy])}시간</small></h3>
      <div class="timeline">${years[yy].map((it) => `<div class="tlItem ${it.type}"><div class="tlDot"></div><div class="card">
        <div class="row between"><div><b>${esc(it.title)}</b> <span class="stTag">${esc(it.place || '')}</span> <span class="stTag">${esc(it.kind || '')}</span>${who === 'all' ? ` <b class="sm">· ${esc(it.name)}</b>` : ''}</div>
          <span class="muted sm">${esc(it.date)}${it.hours ? ` · ${it.hours}시간` : ''}</span></div>
        ${it.org ? `<p class="sm muted">${esc(it.org)}</p>` : ''}${it.html ? `<div class="mdoc eduView">${cleanHtml(it.html)}</div>` : it.learned ? `<p class="ntext">${esc(it.learned)}</p>` : ''}
        ${it.type === 'log' && it.uid === me.uid ? `<button class="ghost sm" data-ldel="${it.id}">삭제</button>` : ''}</div></div>`).join('')}</div>`).join('') || '<section class="card muted">아직 기록이 없어요.</section>'}`);
  const eduImgs = {};
  if (document.getElementById('eLearn')) bindEditor(document.getElementById('eLearn'), eduImgs, 'eimg-');
  $app.querySelectorAll('.eduView').forEach((v) => { wrapTables(v); bindLightbox(v); hydrateImages(v); });
  document.getElementById('who')?.addEventListener('change', (e) => go('edu', { who: e.target.value }));
  document.getElementById('eSave')?.addEventListener('click', async () => {
    const title = val('eTitle'); if (!title) return toast('제목을 적어 주세요');
    const ed = document.getElementById('eLearn'); await ed._adoptImgs?.(); const html = bodyForSave(ed);
    if (html.length > 900000) return alert('내용이 너무 커요. 사진 수를 줄여 주세요.');
    await saveImages(eduImgs, html);
    await addDoc(collection(db, 'eduLogs'), { uid: me.uid, name: me.name, date: val('eDate'), place: val('ePlace'), kind: val('eKind'), hours: num(val('eHours')), title, org: val('eOrg'), learned: ed.textContent.trim().slice(0, 300), html, at: serverTimestamp() });
    toast('기록했어요'); go('edu');
  });
  $app.querySelectorAll('[data-ldel]').forEach((b) => b.onclick = async () => { if (!confirm('이 기록을 지울까요?')) return; await deleteDoc(doc(db, 'eduLogs', b.dataset.ldel)); go('edu'); });
}

// eduPrograms/{id}: {order, category, title, desc, hours, type:'이론'|'실습', manualId, unit:'none'|'tooth'|'area', areas:[], slots:[], checks:[], target}
// eduStatus/{progId}__{uid}: {status:'신청'|'일정 확정'|'확인 요청'|'수강 완료', schedule, doneDate, doneBy}
// practice/{id}: 실습 기록 {progId, uid, name, date, unit, minutes, photos:{칸:imageId}, self:{항목:true}, memo, mentor:{name, scores, comment, result}}
const isMentor = () => ['admin', 'chief', 'leader'].includes(me.role);
const TEETH = [[18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28], [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38]];
// 교육 담당 집계: 누가 몇 번·몇 분·누구를 가르쳤는지 (관리자·총괄실장은 전체, 팀장은 내 것만)
function teachSum(el, list, all) {
  const months = [...new Set([today().slice(0, 7), ...list.map((x) => (x.date || '').slice(0, 7)).filter(Boolean)])].sort().reverse(); let mon = months[0];
  const hm = (m) => m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`;
  const draw = () => {
    const by = {}; list.filter((x) => !mon || (x.date || '').startsWith(mon)).forEach((x) => (by[x.teacherUid || x.teacher] ||= []).push(x));
    const rows = Object.values(by).map((l) => ({ l, name: l[0].teacher, min: l.reduce((a, x) => a + num(x.min), 0) })).sort((a, b) => b.min - a.min);
    el.innerHTML = `<div class="row between"><h3>👩‍🏫 ${all ? '교육 담당 집계' : '내가 가르친 기록'}</h3><select style="width:auto" title="기간">${months.map((m) => `<option value="${m}" ${m === mon ? 'selected' : ''}>${m.replace('-', '년 ')}월</option>`).join('')}<option value="" ${mon ? '' : 'selected'}>전체 기간</option></select></div>
      ${rows.length ? `<div class="tbl"><table class="mt"><tr><th>가르친 사람</th><th>시간</th><th>횟수</th><th>배운 사람</th><th>내용</th></tr>${rows.map((r) => `<tr><td><b>${esc(r.name)}</b></td><td class="nowrap"><b>${hm(r.min)}</b></td><td class="nowrap">${r.l.length}회</td><td>${esc([...new Set(r.l.map((x) => x.name))].join(', '))}</td>
        <td><details><summary>자세히</summary>${[...r.l].sort((a, b) => (b.date || '').localeCompare(a.date || '')).map((x) => `<div class="sm">${esc(x.date)} · ${esc(x.name)} · ${esc(x.title)} · ${num(x.min)}분</div>`).join('')}</details></td></tr>`).join('')}</table></div>` : '<p class="muted sm">이 기간에는 기록이 없어요. 매뉴얼 아래 ‘기록하기’에 남기면 여기에 모여요.</p>'}`;
    el.querySelector('select').onchange = (e) => { mon = e.target.value; draw(); };
  };
  draw();
}
// ---------- 교육 (바깥 큰 메뉴 하나): 내 교육 · 교육 과정 · 실습 · 교육 담당 ----------
// 과정표의 원본은 매뉴얼 페이지 COURSE(d-15)의 표 3개(신규·경력·데스크). 표를 고치면 여기에 바로 반영돼요
// 실습은 eduPrograms: {grp, wks:[신규 주차], cars:[경력 칸], steps:[연습 순서], checks, target, manualId …}
// 과정 선택: eduStatus/T__{uid} = {learn:true, cfg:true, track, start}  (learn이라 신청 목록에 안 나와요)
// 실습 확인 칸: practice/C_{매뉴얼}__{uid} = {check:true, page, on:[체크한 문장]}
// 술기 자가 체크: practice/S_{uid} = {skillSelf:true, skills:{실습id: 0 안 해 봤어요 | 1 해 봤어요 | 2 혼자 할 수 있어요}, date}
const TRACKS = ['신규 12주', '경력 4주', '데스크 4단계'];
const SELF_TXT = ['안 해 봤어요', '해 봤어요', '혼자 할 수 있어요'];
const P_STAGES = ['보기', '도움받아 하기', '혼자 하기'];
let progCache = null;
async function loadProgs(force, all) {
  if (!progCache || force) progCache = (await getDocs(collection(db, 'eduPrograms'))).docs.map((d) => ({ id: d.id, type: '이론', ...d.data() })).filter((p) => p.type === '실습').sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
  // 검토 중인 묶음의 실습은 매뉴얼을 열 때까지 직원에게 안 보여요. 관리자는 실습 목록(all)에서만 모두 보고 고쳐요
  if (all) return progCache;
  if (mHide.g.length && !mcache) await loadManual();
  const off = !mHide.g.length || mOpen === 'boss' ? () => false : (p) => p.manualId && (!mcache.pages[p.manualId] || isHid(mcache.pages[p.manualId]));
  return progCache.filter((p) => !off(p));
}
function courseRows() {
  const b = mcache.pages[COURSE]?.body; if (!b) return [];
  const d = document.createElement('div'); d.innerHTML = b;
  return [...d.querySelectorAll('table')].filter((t) => !t.closest('details')).slice(0, 3).map((t) => [...t.rows].filter((r) => r.querySelector('td')).map((r) => {
    const [a, c, e] = r.cells, links = [...(c?.querySelectorAll('a[data-pg]') || [])].filter((x) => mcache.pages[x.dataset.pg]);
    const star = [...(c?.querySelectorAll('p') || [])].find((p) => p.textContent.includes('⭐'));
    const must = links.filter((x) => (star ? x.closest('p') === star : true)).map((x) => x.dataset.pg);
    const w = a.textContent.trim(), m = w.match(/(\d+)\s*~\s*(\d+)/), n = parseInt(w, 10) || 0;
    const txt = [...(c?.childNodes || [])].map((x) => x.textContent || '').join('\n'), own = txt.match(/🙋[^\n]*/), meet = txt.match(/💬[^\n]*/);
    return { w, from: m ? +m[1] : n, to: m ? +m[2] : n, title: (c?.querySelector('b')?.textContent || c?.textContent || '').trim(), must: [...new Set(must)], rest: [...new Set(links.map((x) => x.dataset.pg))].filter((x) => !must.includes(x)), own: own ? own[0].replace(/^🙋\s*(선배와 직접|직접)?\s*/, '') : '', meet: meet ? meet[0].replace(/^💬\s*(면담)?\s*/, '') : '', ev: (e?.textContent || '').trim() };
  }));
}
const rowName = (t, r) => t === 0 ? `${r.w}주` : r.w;
const rowProgs = (progs, t, r, i) => progs.filter((p) => t === 0 ? (p.wks || []).some((w) => w >= r.from && w <= r.to) : t === 1 ? (p.cars || []).includes(i + 1) : false);
// 오늘이 과정의 몇 번째 칸인지 (신규=주, 경력=근무일 5일 뒤 2~4주차, 데스크=아직 안 끝난 첫 단계)
function nowRow(t, rows, start, doneFn) {
  if (t === 2 || !start) { const i = rows.findIndex((r) => r.must.some((x) => !doneFn(x))); return i < 0 ? rows.length - 1 : i; }
  const s = parseD(start), n = Math.max(0, Math.floor((parseD(today()) - s) / 864e5));
  if (t === 0) { const w = Math.min(12, Math.floor(n / 7) + 1); return Math.max(0, rows.findIndex((r) => w >= r.from && w <= r.to)); }
  // 경력: 첫 5일은 근무일 하루씩, 그다음은 5일(한 주)씩
  let k = 0; for (let i = 0; i <= Math.min(n, 60); i++) { const x = new Date(s); x.setDate(x.getDate() + i); if (x.getDay() && x.getDay() < 6) k++; }
  return Math.min(rows.length - 1, k <= 5 ? Math.max(0, k - 1) : 5 + Math.floor((k - 6) / 5));
}
const pState = (d, p) => {
  const rr = d.recs.filter((r) => r.progId === p.id), pass = rr.filter((r) => r.mentor?.result === '통과').length;
  if (d.st[p.id]?.status === '수강 완료') return { lv: 4, pass, n: rr.length };
  return { lv: rr.reduce((a, r) => Math.max(a, (P_STAGES.indexOf(r.stage) + 1) || 2), 0), pass, n: rr.length };
};
const pTarget = (p, cfg) => cfg?.track === 1 ? 1 : p.target;   // 경력 과정은 한 번만 통과하면 돼요
const P_TXT = ['시작 전', '선배가 하는 것을 봤어요', '도움받아 하는 중', '혼자 하는 중', '통과'];
const stepBar = (lv) => `<span class="tBar" aria-hidden="true">${[1, 2, 3, 4].map((i) => `<i class="${lv === 4 ? 'ok' : i <= lv ? 'on' : ''}"></i>`).join('')}</span>`;
const R_TXT = { done: ['ok', '이수'], read: ['ok', '읽었어요'], ask: ['wait', '확인 중'], ing: ['ing', '배우는 중'], '': ['', '읽기 전'] };
async function trainPeople() {
  if (!isMentor()) return [];
  const all = await loadPeople().catch(() => []);
  return all.filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사' && p.uid !== me.uid && (me.role !== 'leader' || p.team === me.team));
}
const whoSel = (people, w) => people.length ? `<select id="tWho" class="tWho" aria-label="누구의 교육을 볼까요"><option value="">내 교육</option>${people.map((p) => `<option value="${esc(p.uid)}" ${p.uid === w.uid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>` : '';
function bindWho(people) {
  const s = document.getElementById('tWho'); if (!s) return;
  s.onchange = () => { const p = people.find((x) => x.uid === s.value); eduWho = p ? { uid: p.uid, name: p.name, by: me.uid } : null; go('train', { tab: sub?.tab || 'me' }); };
}
const saveTrack = async (w, track, start) => {
  const ref = doc(db, 'eduStatus', `T__${w.uid}`);
  await deleteDoc(ref).catch(() => null);
  await setDoc(ref, { learn: true, cfg: true, progId: 'T', uid: w.uid, name: w.name, title: '교육 과정', status: '신청', track, start });
};
function bindTrainLinks(root, back = {}) {
  root.querySelectorAll('[data-rd]').forEach((b) => b.onclick = () => go('manual', { id: b.dataset.rd, back: '교육 과정', ...back }));
  root.querySelectorAll('[data-pr]').forEach((b) => b.onclick = () => go('prac', { pid: b.dataset.pr, uid: eduMe().uid }));
}
async function renderTrain() {
  await loadManual();
  const tab = sub?.tab || 'me';
  if (tab === 'course') return trainCourse();
  if (tab === 'prac') return trainPrac();
  if (tab === 'mentor' && isMentor()) return trainMentor();
  if (tab === 'self') return trainSelf();
  return trainMe();
}
async function trainMe() {
  const w = eduMe(), mine = w.uid === me.uid;
  const [d, progs, people] = await Promise.all([eduData(w.uid), loadProgs(true), trainPeople(), loadTeach()]);
  const cs = courseRows(), cfg = d.cfg, p = people.find((x) => x.uid === w.uid) || (mine ? me : {});
  const head = (v) => `<div class="row between tHead"><div><p class="eyebrow">교육</p><h1>${mine ? '내 교육' : esc(w.name) + '님의 교육'}</h1></div>${whoSel(people, w)}</div>${meSeg(v)}`;
  if (sub?.v === 'read') { shell(head('read') + readBoard(d)); bindWho(people); bindMeSeg(); bindBoard(); return bindTrainLinks($app); }
  // 기존 직원(과정이 없고 입사 100일이 지남): 과제와 읽은 현황만 봐요
  if (!cfg && !sub?.pick && !(p.hireDate && parseD(today()) - parseD(p.hireDate) < 100 * 864e5)) {
    shell(`${head('')}${hwCards(d, mine) || `<section class="card"><h3>📖 ${mine ? '읽어 올 과제' : '받은 과제'}</h3><p class="muted">지금은 받은 과제가 없어요.${mine ? ' 아래에서 아직 안 읽은 매뉴얼을 골라 읽어도 좋아요.' : ''}</p></section>`}${mine ? myTeach(progs) : ''}${readBoard(d)}
      <p class="muted sm">신규·경력·데스크 과정으로 처음부터 배우려면 <button class="ghost sm" id="tPickC">과정 고르기</button></p>`);
    bindWho(people); bindMeSeg(); bindBoard(); bindTrainLinks($app); document.getElementById('tPickC').onclick = () => go('train', { tab: 'me', pick: 1 }); return;
  }
  if (!cfg || sub?.pick) {
    shell(`<div class="row between tHead"><div><p class="eyebrow">교육</p><h1>${mine ? '어떤 과정으로 배우나요?' : `${esc(w.name)}님의 과정을 골라 주세요`}</h1></div>${whoSel(people, w)}</div>${cfg ? '' : hwCards(d, mine)}
      <section class="card form tPick"><div class="tOpts">${TRACKS.map((t, i) => `<label class="tOpt"><input type="radio" name="trk" value="${i}" ${(cfg?.track ?? 0) === i ? 'checked' : ''}><b>${t}</b><span>${['처음 진료실에서 일해요', '다른 치과에서 일해 봤어요', '데스크를 맡아요'][i]}</span></label>`).join('')}</div>
      <label>교육 시작일<input type="date" id="tStart" value="${esc(cfg?.start || (p.hireDate && parseD(today()) - parseD(p.hireDate) < 100 * 864e5 ? p.hireDate : today()))}"></label>
      <div class="row"><button class="primary" id="tGo">이 과정으로 시작하기</button>${cfg ? '<button class="ghost" id="tNo">취소</button>' : ''}</div></section>`);
    bindWho(people); bindTrainLinks($app);
    document.getElementById('tGo').onclick = async (e) => { e.target.disabled = true; try { await saveTrack(w, Number($app.querySelector('[name=trk]:checked').value), val('tStart') || today()); go('train', { tab: 'me' }); } catch (x) { console.warn(x); e.target.disabled = false; toast('저장하지 못했어요. 다시 눌러 주세요'); } };
    document.getElementById('tNo')?.addEventListener('click', () => go('train', { tab: 'me' }));
    return;
  }
  const t = cfg.track, rows = cs[t] || [], isDone = (x) => lState(d, x) === 'done';
  if (!rows.length) return shell('<section class="card">교육 과정표를 찾지 못했어요. 교육 과정 화면에서 과정표를 확인해 주세요.</section>');
  const now = nowRow(t, rows, cfg.start, isDone), cur = Math.min(sub?.row ?? now, rows.length - 1), r = rows[cur];
  const ps = rowProgs(progs, t, r, cur), nRead = r.must.filter((x) => lState(d, x)).length;
  const rowOk = (x, i) => x.must.every(isDone) && rowProgs(progs, t, x, i).every((p) => pState(d, p).lv === 4);
  const hand = d.logs.find((l) => l.next && mcache.pages[l.page] && !isDone(l.page) && l === d.logs.find((y) => y.page === l.page));
  const nextP = ps.find((p) => { const s = pState(d, p).lv; return s > 0 && s < 4; }) || ps.find((p) => !pState(d, p).lv), nextR = r.must.find((x) => !lState(d, x));
  const next = hand ? { t: mcache.pages[hand.page].title, s: `${hand.next} <span class="muted">(${esc((hand.date || '').slice(5).replace('-', '/'))}에 남긴 메모)</span>`, a: `data-rd="${esc(hand.page)}"`, raw: 1 }
    : nextR ? { t: mcache.pages[nextR].title, s: '아직 읽지 않은 매뉴얼이에요', a: `data-rd="${esc(nextR)}"` } : nextP ? { t: nextP.title, s: '이번에 할 실습이에요', a: `data-pr="${nextP.id}"` } : null;
  const rd = (x) => { const [c, s] = R_TXT[(r.must.includes(x) ? lState : restState)(d, x)]; return `<li><button class="tRow" data-rd="${esc(x)}"><i class="tDot ${c}"></i><span>${esc(mcache.pages[x].title)}</span>${tchTag(tchPage(x))}<small class="${c}">${s}</small></button></li>`; };
  shell(`${head('')}${hwCards(d, mine)}
    <section class="card tHero"><div class="row between"><div><p class="tTrk">${TRACKS[t]} · ${esc(cfg.start)} 시작 <button class="ghost sm" id="tPickB">바꾸기</button></p><h2>${rowName(t, r)}${t === 0 ? '차' : ''}, ${esc(r.title)}</h2></div>${cur !== now ? '<button class="sm" id="tNow">지금 배우는 곳으로</button>' : ''}</div>
      <ol class="tWeeks" style="--n:${rows.length}">${rows.map((x, i) => `<li><button data-wk="${i}" class="${rowOk(x, i) ? 'ok' : ''} ${i === now ? 'now' : ''} ${i === cur ? 'cur' : ''}" title="${esc(x.title)}"><i></i>${rowName(t, x)}</button></li>`).join('')}</ol>
      ${next ? `<div class="tNext"><div><b>이어서 할 것</b><br>${esc(next.t)} — ${next.raw ? next.s : esc(next.s)}</div><button class="primary" ${next.a}>이어서 하기</button></div>` : '<div class="tNext"><b>여기까지 모두 했어요. 다음 칸을 미리 봐도 좋아요.</b></div>'}</section>
    ${t < 2 && (t === 1 || d.self) ? `<section class="card tSelfC ${d.self ? '' : 'need'}"><div><b>${d.self ? '술기 자가 체크' : '먼저 술기 자가 체크를 해 주세요'}</b><br><span class="muted">${d.self ? [2, 1, 0].map((k) => `${SELF_TXT[k]} ${progs.filter((p) => d.self.skills?.[p.id] === k).length}`).join(' · ') : '할 수 있는 것은 확인만 하고, 안 해 본 것에 시간을 쓸 수 있어요. 5분이면 돼요.'}</span></div><button class="${d.self ? '' : 'primary'}" id="tSelfB">${d.self ? '보기 · 고치기' : mine ? '체크하기' : '보기'}</button></section>` : ''}
    <div class="tCols"><section class="card"><h3>읽을 매뉴얼</h3><p class="muted sm">꼭 볼 ${r.must.length}쪽 중 ${nRead}쪽을 배웠어요</p><ul class="tList">${r.must.map(rd).join('')}</ul>
        ${r.rest.length ? `<details class="tMore"><summary>시간 날 때 이어서 볼 것 ${r.rest.length}쪽 <small>읽으면 끝나요</small></summary><ul class="tList">${r.rest.map(rd).join('')}</ul></details>` : ''}</section>
      <section class="card"><h3>실습</h3>${ps.length ? `<p class="muted sm">보기 → 도움받아 → 혼자 → 통과</p><ul class="tList">${ps.map((p) => { const s = pState(d, p); return `<li><button class="tRow tP" data-pr="${p.id}"><span><b>${esc(p.title)}</b><small>${P_TXT[s.lv]}${pTarget(p, d.cfg) && s.lv < 4 ? ` · 통과 ${s.pass}/${pTarget(p, d.cfg)}번` : ''}${s.lv < 4 && selfOf(d, p) ? ` · 스스로: ${selfOf(d, p)}` : ''}</small></span>${tchTag(tchProg(p))}${stepBar(s.lv)}</button></li>`; }).join('')}</ul>` : '<p class="muted">이 칸에는 따로 기록할 실습이 없어요.</p>'}
        ${r.own ? `<p class="tOwn"><b>선배와 직접 볼 것</b><br>${esc(r.own)}</p>` : ''}${r.ev ? `<p class="tEv"><b>${t === 1 ? '전과 다른지 확인할 것' : '평가'}</b><br>${esc(r.ev)}</p>` : ''}${r.meet ? `<div class="tMeet"><b>면담</b><p>${esc(r.meet)}</p><div class="row">${mcache.pages['edu-meet'] ? '<button class="sm" data-rd="edu-meet">무엇을 이야기하나요</button>' : ''}${mine ? '<button class="sm" id="tMeetB">면담 전 셀프체크 쓰기</button>' : ''}</div></div>` : ''}</section></div>${mine ? myTeach(progs) : ''}`);
  document.getElementById('tSelfB')?.addEventListener('click', () => go('train', { tab: 'self' }));
  document.getElementById('tMeetB')?.addEventListener('click', () => go('mymeet'));
  bindWho(people); bindMeSeg(); bindTrainLinks($app, { c: t });
  $app.querySelectorAll('[data-wk]').forEach((b) => b.onclick = () => go('train', { tab: 'me', row: +b.dataset.wk }));
  document.getElementById('tNow')?.addEventListener('click', () => go('train', { tab: 'me' }));
  document.getElementById('tPickB').onclick = () => go('train', { tab: 'me', pick: 1 });
}
const selfOf = (d, p) => { const v = d.self?.skills?.[p.id]; return v === undefined ? '' : SELF_TXT[v]; };
// 술기 자가 체크: 첫날 실습 목록에 스스로 표시해요 (경력직은 꼭, 신규는 원하면)
async function trainSelf() {
  const w = eduMe(), mine = w.uid === me.uid, [d, progs] = await Promise.all([eduData(w.uid), loadProgs(true)]), v = { ...(d.self?.skills || {}) };
  const grps = [...new Set(progs.map((p) => p.grp || '기타'))], cnt = () => [0, 1, 2].map((k) => progs.filter((p) => v[p.id] === k).length);
  shell(`<div class="tHead"><p class="eyebrow">교육</p><h1>${mine ? '술기 자가 체크' : `${esc(w.name)}님의 술기 자가 체크`}</h1><p class="muted">${mine ? '시험이 아니에요. 솔직하게 표시할수록 필요한 것만 배울 수 있어요.' : '안 해 본 것부터 먼저 가르쳐 주세요.'}${d.self ? ` · ${esc(d.self.date)}에 저장` : ''}</p></div>
    <p class="tCnt" id="sCnt" role="status"></p>
    <div class="tGrid">${grps.map((g) => `<section class="card"><h3>${esc(g)}</h3>${progs.filter((p) => (p.grp || '기타') === g).map((p) => `<div class="tSk"><b>${esc(p.title)}</b><div class="tSeg3" role="group" aria-label="${esc(p.title)}">${SELF_TXT.map((t, k) => `<button data-s="${p.id}" data-v="${k}" aria-pressed="${v[p.id] === k}" class="${v[p.id] === k ? 'on v' + k : ''}" ${mine ? '' : 'disabled'}>${t}</button>`).join('')}</div></div>`).join('')}</section>`).join('')}</div>
    <div class="row tSave">${mine ? '<button class="primary" id="sSave">저장</button>' : ''}<button class="ghost" id="sBack">내 교육으로</button></div>`);
  const cn = () => { const [a, b, c] = cnt(); document.getElementById('sCnt').textContent = `혼자 할 수 있어요 ${c} · 해 봤어요 ${b} · 안 해 봤어요 ${a} · 남은 것 ${progs.length - a - b - c}`; }; cn();
  $app.querySelectorAll('[data-s]').forEach((b) => b.onclick = () => { v[b.dataset.s] = +b.dataset.v; $app.querySelectorAll(`[data-s="${b.dataset.s}"]`).forEach((x) => { const on = x === b; x.className = on ? 'on v' + x.dataset.v : ''; x.setAttribute('aria-pressed', on); }); cn(); });
  document.getElementById('sBack').onclick = () => go('train', { tab: 'me' });
  document.getElementById('sSave')?.addEventListener('click', async (e) => { const left = progs.filter((p) => v[p.id] === undefined).length; if (left && !confirm(`아직 ${left}가지를 표시하지 않았어요. 이대로 저장할까요?`)) return;
    e.target.disabled = true; try { await setDoc(doc(db, 'practice', `S_${me.uid}`), { skillSelf: true, uid: me.uid, name: me.name, skills: v, date: today() }); toast('저장했어요'); go('train', { tab: 'me' }); } catch (x) { console.warn(x); e.target.disabled = false; toast('저장하지 못했어요. 다시 눌러 주세요'); } });
}
async function trainCourse() {
  const w = eduMe(), [d, progs] = await Promise.all([eduData(w.uid), loadProgs(), loadTeach()]);
  const cs = courseRows(), t = sub?.t ?? d.cfg?.track ?? 0, rows = cs[t] || [];
  const inC = new Set(cs.flat().flatMap((r) => [...r.must, ...r.rest])), page = mcache.pages[COURSE]; const tmp = document.createElement('div'); tmp.innerHTML = page?.body || '';
  tmp.querySelectorAll('table a[data-pg]').forEach((a) => inC.add(a.dataset.pg));
  const miss = can.editManual() ? mPages().filter((p) => p.id !== COURSE && p.group !== '부록' && !inC.has(p.id)).sort(mSort) : [];
  const chip = (x, k) => { const s = R_TXT[(k === 'rest' ? restState : lState)(d, x)][0]; return `<button class="tChip ${s}" data-rd="${esc(x)}">${esc(mcache.pages[x].title)}${tchTag(tchPage(x))}</button>`; };
  shell(`<div class="row between tHead"><div><p class="eyebrow">교육</p><h1>교육 과정</h1><p class="muted">${['매뉴얼을 읽은 그 주에 바로 손으로 해 봐요.', '첫 주에는 안전과 우리 병원만의 방식, 2~4주차에는 진료별로 배워요. 실습은 한 번 해 보고 통과하면 끝이에요.', '신규도 경력도 같은 순서로 배워요.'][t]}</p></div>
      <div class="tSeg" role="group" aria-label="과정 고르기">${TRACKS.map((x, i) => `<button data-t="${i}" aria-pressed="${i === t}" class="${i === t ? 'on' : ''}">${x}</button>`).join('')}</div></div>
    ${miss.length ? `<div class="box warn"><p><b>과정표에 아직 없는 매뉴얼 ${miss.length}쪽</b> <small>(관리자만 보여요)</small></p><p>${miss.map((p) => `<button class="tChip" data-rd="${esc(p.id)}">${esc(p.title)}</button>`).join(' ')}</p></div>` : ''}
    <section class="card tCourse">${rows.map((r, i) => { const ps = rowProgs(progs, t, r, i); return `<div class="tC"><b class="tW">${rowName(t, r)}</b><div class="tCm"><h3>${esc(r.title)}</h3><div class="tChips">${r.must.map((x) => chip(x)).join('')}</div>${r.rest.length ? `<details class="tMore"><summary>이어서 볼 것 ${r.rest.length}쪽</summary><div class="tChips">${r.rest.map((x) => chip(x, 'rest')).join('')}</div></details>` : ''}${r.own ? `<p class="sm muted">선배와 직접: ${esc(r.own)}</p>` : ''}</div>
        <div class="tCp">${ps.length ? `<small class="muted">실습</small><div class="tChips">${ps.map((p) => `<button class="tChip pr ${pState(d, p).lv === 4 ? 'ok' : ''}" data-pr="${p.id}">${esc(p.title)}${tchTag(tchProg(p))}</button>`).join('')}</div>` : ''}${r.ev ? `<small class="muted">${t === 1 ? '전과 다른지 확인할 것' : '평가'}</small><p>${esc(r.ev)}</p>` : ''}${r.meet ? `<small class="muted">면담</small><p>${esc(r.meet)}</p>` : ''}</div></div>`; }).join('')}</section>
    <div class="row"><button class="ghost" id="tDoc">교육 안내와 기록 서식 보기</button>${can.editManual() ? '<button class="ghost" id="tEdit">과정표 고치기</button>' : ''}</div>`);
  $app.querySelectorAll('[data-t]').forEach((b) => b.onclick = () => go('train', { tab: 'course', t: +b.dataset.t }));
  bindTrainLinks($app, { c: t });
  document.getElementById('tDoc').onclick = () => go('manual', { id: COURSE, raw: 1 });
  document.getElementById('tEdit')?.addEventListener('click', () => go('manual', { edit: COURSE }));
}
async function trainPrac() {
  const w = eduMe(), mine = w.uid === me.uid, [d, progs, people] = await Promise.all([eduData(w.uid), loadProgs(true, isBiz()), trainPeople(), loadTeach()]);
  const grps = [...new Set(progs.map((p) => p.grp || p.category || '기타'))], ok = progs.filter((p) => pState(d, p).lv === 4).length;
  shell(`<div class="row between tHead"><div><p class="eyebrow">교육</p><h1>실습</h1><p class="muted">${progs.length}가지 중 ${ok}가지를 통과했어요. 이름을 누르면 방법과 기록이 나와요.</p></div><div class="row">${whoSel(people, w)}${isBoss() ? '<button class="primary" id="pAdd">+ 실습 추가</button>' : ''}</div></div>
    <div class="tGrid">${grps.map((g) => { const l = progs.filter((p) => (p.grp || p.category || '기타') === g); return `<section class="card"><div class="row between"><h3>${esc(g)}</h3><small class="muted">${l.length}가지</small></div><ul class="tList">${l.map((p) => { const s = pState(d, p);
      return `<li class="tPl"><button class="tRow tP" data-pr="${p.id}"><span><b>${esc(p.title)}</b><small>${P_TXT[s.lv]}${pTarget(p, d.cfg) && s.lv < 4 ? ` · 통과 ${s.pass}/${pTarget(p, d.cfg)}번` : ''}${p.wks?.length ? ` · 신규 ${p.wks[0]}주` : ''}</small></span>${tchTag(tchProg(p))}${stepBar(s.lv)}</button>${isBoss() ? `<button class="ghost sm" data-pe="${p.id}" aria-label="${esc(p.title)} 고치기">✏️</button>` : ''}</li>`; }).join('')}</ul></section>`; }).join('')}</div>`);
  bindWho(people); bindTrainLinks($app);
  document.getElementById('pAdd')?.addEventListener('click', () => progEdit(null, progs));
  $app.querySelectorAll('[data-pe]').forEach((b) => b.onclick = () => progEdit(progs.find((p) => p.id === b.dataset.pe), progs));
}
function progEdit(p, progs) {
  const w = document.createElement('div'); w.className = 'modal'; const L = (a) => esc((a || []).join(', '));
  w.innerHTML = `<div class="modalBox form"><h2>${p ? '실습 고치기' : '실습 추가'}</h2>
    <div class="two"><label>실습 이름<input id="qTitle" value="${esc(p?.title || '')}"></label><label>묶음<input id="qGrp" list="qGrps" value="${esc(p?.grp || p?.category || '')}"><datalist id="qGrps">${[...new Set(progs.map((x) => x.grp || x.category))].map((g) => `<option value="${esc(g)}">`).join('')}</datalist></label></div>
    <div class="two"><label>신규 몇 주차 (쉼표로)<input id="qWks" value="${L(p?.wks)}" placeholder="5, 11"></label><label>경력 몇 번째 칸 (1~5일은 1~5, 2~4주는 6~8)<input id="qCars" value="${L(p?.cars)}" placeholder="3"></label></div>
    <label>연습 순서 (한 줄에 하나)<textarea id="qSteps" rows="5">${esc((p?.steps || []).join('\n'))}</textarea></label>
    <label>통과 기준 (한 줄에 하나)<textarea id="qChecks" rows="4">${esc((p?.checks || []).join('\n'))}</textarea></label>
    <div class="two"><label>통과 횟수<input id="qTarget" inputmode="numeric" value="${p?.target || ''}"></label><label>연결할 매뉴얼<select id="qMan"><option value="">(없음)</option>${mPages().sort(mSort).map((m) => `<option value="${m.id}" ${p?.manualId === m.id ? 'selected' : ''}>${esc(m.group)} · ${esc(m.title)}</option>`).join('')}</select></label></div>
    <div class="two"><label>나눠서 기록<select id="qUnit"><option value="none" ${(p?.unit || 'none') === 'none' ? 'selected' : ''}>나누지 않음</option><option value="tooth" ${p?.unit === 'tooth' ? 'selected' : ''}>치아번호별</option><option value="area" ${p?.unit === 'area' ? 'selected' : ''}>부위별</option></select></label><label>부위 (부위별일 때, 쉼표로)<input id="qAreas" value="${L(p?.areas)}"></label></div>
    <div class="two"><label>사진 칸 (쉼표로)<input id="qSlots" value="${L(p?.slots)}" placeholder="상악, 하악"></label><label>순서<input id="qOrder" inputmode="numeric" value="${p?.order ?? progs.length + 1}"></label></div>
    <div class="row"><button class="primary" id="qSave">저장</button><button class="ghost" id="qX">취소</button>${p ? '<button class="ghost danger" id="qDel">삭제</button>' : ''}</div></div>`;
  document.body.appendChild(w);
  const arr = (id, sep = ',') => val(id).split(sep).map((x) => x.trim()).filter(Boolean), nums = (id) => arr(id).map(Number).filter((n) => n > 0);
  document.getElementById('qX').onclick = () => w.remove();
  document.getElementById('qSave').onclick = async () => {
    const title = val('qTitle').trim(); if (!title) return toast('실습 이름을 적어 주세요');
    const grp = val('qGrp').trim() || '기타';
    await setDoc(p ? doc(db, 'eduPrograms', p.id) : doc(collection(db, 'eduPrograms')), { type: '실습', title, grp, category: grp, wks: nums('qWks'), cars: nums('qCars'), steps: arr('qSteps', '\n'), checks: arr('qChecks', '\n'), target: num(val('qTarget')), manualId: val('qMan'), unit: val('qUnit'), areas: arr('qAreas'), slots: arr('qSlots'), order: num(val('qOrder')) }, { merge: true });
    w.remove(); toast('저장했어요'); go('train', { tab: 'prac' });
  };
  document.getElementById('qDel')?.addEventListener('click', async () => { if (!confirm('이 실습을 지울까요? 직원이 남긴 기록은 지워지지 않아요.')) return; await deleteDoc(doc(db, 'eduPrograms', p.id)); w.remove(); go('train', { tab: 'prac' }); });
}
async function trainMentor() {
  const [people, progs, ss, rs] = await Promise.all([trainPeople(), loadProgs(true), getDocs(collection(db, 'eduStatus')), getDocs(collection(db, 'practice')), loadTeach(true)]);
  const st = ss.docs.map((x) => ({ id: x.id, ...x.data() })), pr = rs.docs.map((x) => ({ id: x.id, ...x.data() })), cs = courseRows(), ids = new Set(people.map((p) => p.uid));
  const data = Object.fromEntries(people.map((p) => [p.uid, eduSplit(st.filter((x) => x.uid === p.uid), pr.filter((x) => x.uid === p.uid))]));
  if (sub?.m === 'teach' && isBoss()) return mentorTeach(progs);
  if (sub?.m === 'read') return mentorRead(people, data);
  // 팀장은 자기 팀원 것과, 담당자로 정해진 내용의 확인 요청을 받아요
  const mineT = (id) => me.role === 'leader' && (tchPage(String(id).replace(/^m_/, '')) === me.uid || tchProg(progs.find((p) => p.id === id) || { id }) === me.uid);
  const asks = st.filter((x) => !x.learn && ['신청', '일정 확정', '확인 요청'].includes(x.status) && x.uid !== me.uid && (ids.has(x.uid) || mineT(x.progId)));
  const recs = pr.filter((r) => r.progId && !r.mentor?.result && r.uid !== me.uid && (ids.has(r.uid) || mineT(r.progId)) && r.stage !== P_STAGES[0]).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const plan = st.find((x) => x.id === 'WEEK__plan')?.plan || {}, DAYS = ['월', '화', '수', '목', '금'];
  const line = people.map((p) => { const cfg = st.find((x) => x.id === `T__${p.uid}`); const d = data[p.uid];
    if (!cfg) return { p, d }; const rows = cs[cfg.track] || [], must = [...new Set(rows.flatMap((r) => r.must))], isDone = (x) => lState(d, x) === 'done', i = nowRow(cfg.track, rows, cfg.start, isDone);
    const mp = progs.filter((x) => cfg.track === 0 ? x.wks?.length : cfg.track === 1 ? x.cars?.length : false), hand = d.logs.find((l) => l.next);
    return { p, d, cfg, where: `${TRACKS[cfg.track].split(' ')[0]} ${rows[i] ? rowName(cfg.track, rows[i]) : ''}${cfg.track === 0 ? '차' : ''}`, a: must.filter(isDone).length, an: must.length, b: mp.filter((x) => pState(d, x).lv === 4).length, bn: mp.length, next: hand?.next || '' }; });
  const bar = (a, n, c) => `<span class="tProg"><i class="${c}" style="width:${n ? Math.round(a / n * 100) : 0}%"></i></span>`;
  const noC = learners(line.filter((x) => !x.cfg).map((x) => x.p)), onC = line.filter((x) => x.cfg);
  shell(`${mtHead('')}
    <div class="tCols wide1"><section class="card"><h3>확인을 기다리는 것 ${asks.length + recs.length}건</h3>
      ${asks.map((x) => `<div class="tAsk"><div><b>${esc(x.name)}</b> · ${esc(x.title)}<br><small class="muted">${x.status === '신청' ? '교육 신청' : '설명할 수 있어요'} · ${esc(x.reqDate || '')}${x.teacher ? ` · ${esc(x.teacher)}님에게 배움` : ''}</small></div><button class="sm" data-no="${x.id}">한 번 더</button><button class="primary sm" data-ok="${x.id}">이수</button></div>`).join('')}
      ${recs.map((r) => `<div class="tAsk"><div><b>${esc(r.name)}</b> · ${esc(r.title)} 실습<br><small class="muted">${esc(r.date)}${r.unit ? ` · ${esc(r.unit)}` : ''} · ${esc(r.stage || '')} · 사진 ${Object.keys(r.photos || {}).length}장</small></div><button class="primary sm" data-see="${r.progId}" data-u="${r.uid}" data-n="${esc(r.name)}">보고 확인하기</button></div>`).join('')}
      ${asks.length + recs.length ? '' : '<p class="muted">지금은 기다리는 것이 없어요.</p>'}</section>
      <section class="card"><h3>이번 주 20분 교육</h3><p class="muted sm">13:40 ~ 14:00</p>${DAYS.map((x) => `<label class="tDay"><b>${x}</b><input data-day="${x}" value="${esc(plan[x] || '')}" maxlength="80" placeholder="예: 알지네이트 트레이 고르기"></label>`).join('')}<button class="sm" id="plSave">저장</button></section></div>
    ${hwList(data, learners(people))}
    <section class="card"><h3>과정으로 배우는 직원 <small class="muted">신규·경력·데스크</small></h3>${onC.map((x) => `<button class="tPer" data-open="${x.p.uid}" data-n="${esc(x.p.name)}"><span><b>${esc(x.p.name)}</b><small>${esc(x.where) + (x.cfg.track === 1 && !x.d.self ? ' · 자가 체크 전' : '')}</small></span><span><small>꼭 볼 매뉴얼 ${x.a} / ${x.an}쪽</small>${bar(x.a, x.an, 'm')}</span><span><small>실습 ${x.b} / ${x.bn}가지</small>${bar(x.b, x.bn, 'p')}</span><span><small>다음에 이어서</small>${esc(x.next) || '-'}</span></button>`).join('') || '<p class="muted">지금은 과정으로 배우는 직원이 없어요.</p>'}
      ${noC.length ? `<details class="tMore"><summary>과정이 없는 직원 ${noC.length}명 — 새로 온 직원은 여기서 과정을 정해 주세요</summary><div class="tChips">${noC.map((p) => `<button class="tChip" data-set="${esc(p.uid)}" data-n="${esc(p.name)}">${esc(p.name)}</button>`).join('')}</div></details>` : ''}</section>
    <section class="card" id="tSum"></section>`);
  teachSum(document.getElementById('tSum'), st.filter((x) => x.learn && !x.cfg && x.teacher && (isBoss() || x.teacherUid === me.uid || x.teacher === me.name)), isBoss());
  const as = (uid, name) => { eduWho = { uid, name, by: me.uid }; }, again = () => go('train', { tab: 'mentor' });
  bindMtSeg(); bindOpen(); bindHwList(data, learners(people));
  $app.querySelectorAll('[data-set]').forEach((b) => b.onclick = () => { as(b.dataset.set, b.dataset.n); go('train', { tab: 'me', pick: 1 }); });
  $app.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => { as(b.dataset.open, b.dataset.n); go('train', { tab: 'me' }); });
  $app.querySelectorAll('[data-see]').forEach((b) => b.onclick = () => { as(b.dataset.u, b.dataset.n); go('prac', { pid: b.dataset.see, uid: b.dataset.u, from: 'mentor' }); });
  $app.querySelectorAll('[data-ok]').forEach((b) => b.onclick = async () => { b.disabled = true; try { await updateDoc(doc(db, 'eduStatus', b.dataset.ok), { status: '수강 완료', doneDate: today(), doneBy: me.name }); toast('이수로 인정했어요'); again(); } catch (e) { console.warn(e); b.disabled = false; toast('저장하지 못했어요'); } });
  $app.querySelectorAll('[data-no]').forEach((b) => b.onclick = async () => { if (!confirm('한 번 더 배우도록 돌려보낼까요? 배운 기록은 남아요.')) return; try { await deleteDoc(doc(db, 'eduStatus', b.dataset.no)); again(); } catch (e) { console.warn(e); toast('저장하지 못했어요'); } });
  document.getElementById('plSave').onclick = async () => { const o = {}; $app.querySelectorAll('[data-day]').forEach((i) => { o[i.dataset.day] = i.value.trim(); }); try { await setDoc(doc(db, 'eduStatus', 'WEEK__plan'), { learn: true, cfg: true, uid: '-', status: '계획', title: '이번 주 20분 교육', plan: o, by: me.name, date: today() }); toast('저장했어요'); } catch (e) { console.warn(e); toast('저장하지 못했어요'); } };
}

// ---------- 읽은 현황 · 과제 · 교육 담당자 ----------
// 과제: eduStatus/A_{묶음}__{uid} = {learn:true, cfg:true, hw:true, b:묶음, pages:[], goal:0|1|2, due, memo, by, byUid, date, status:'과제'}  (읽은 만큼은 배운 기록으로 저절로 계산해요)
// 교육 담당자: eduPrograms/_teach = {type:'설정', g:{파트:uid}, p:{매뉴얼:uid}, rg:{실습 묶음:uid}, r:{실습:uid}, n:{uid:이름}}  (쪽마다 정한 사람이 먼저, 없으면 파트 담당자)
const LV_TXT = ['읽기 전', '읽었어요', '설명을 들었어요', '설명할 수 있어요', '이수'];
const GOALS = ['읽기', '설명 듣기', '설명할 수 있게'];
const rPages = () => mPages().filter((p) => p.id !== COURSE && p.group !== '부록' && !isHid(p));   // 직원에게 안 보이는 묶음은 과제·읽은 현황에서도 빼요
const rGroups = () => { const l = rPages(); return [...new Set([...(mcache.tree.groups || []).map((g) => g.name), ...l.map((p) => p.group)])].map((g) => ({ g, ps: l.filter((p) => p.group === g).sort(mSort) })).filter((x) => x.ps.length); };
const pLv = (d, id) => { const s = d.st['m_' + id]?.status; if (s === '수강 완료') return 4; if (s === '확인 요청') return 3; return d.logs.reduce((a, l) => (l.page === id ? Math.max(a, L_STAGES.indexOf(l.stage) + 1 || 1) : a), 0); };
const hwSt = (d, h) => { const ps = (h.pages || []).filter((x) => !mcache || mcache.pages[x]), left = ps.filter((x) => pLv(d, x) < num(h.goal) + 1); return { n: ps.length, left, ok: ps.length - left.length }; };
const hwDue = (h, fin) => { if (fin) return '<span class="stTag st-ok">✅ 다 했어요</span>'; if (!h.due) return ''; const n = ddayOf(h.due); return `<span class="ddTag ${n < 0 ? 'dd-red' : n <= 2 ? 'dd-yellow' : ''}">${n < 0 ? `${-n}일 지남` : ddayTxt(n)}</span>`; };
const md2 = (s) => (s || '').slice(5).replace('-', '/');
let teachC = null;
async function loadTeach(force) { if (!teachC || force) { const d = await getDoc(doc(db, 'eduPrograms', '_teach')).catch(() => null); teachC = { g: {}, p: {}, rg: {}, r: {}, n: {}, ...(d?.exists() ? d.data() : {}) }; } return teachC; }
const tchPage = (id) => teachC?.p[id] || teachC?.g[mcache?.pages[id]?.group] || '';
const tchProg = (p) => teachC?.r[p.id] || teachC?.rg[p.grp || p.category || '기타'] || '';
const tchName = (uid) => (uid && teachC?.n[uid]) || '';
const tchTag = (uid) => tchName(uid) ? `<em class="tT">담당 ${esc(tchName(uid))}</em>` : '';
// 직원 본인 화면의 과제 카드
function hwCards(d, mine) {
  const l = (d.hw || []).map((h) => ({ h, s: hwSt(d, h) })).filter((x) => x.s.n).sort((a, b) => (a.h.due || '9').localeCompare(b.h.due || '9'));
  const on = l.filter((x) => x.s.left.length), fin = l.filter((x) => !x.s.left.length);
  if (!l.length) return '';
  const li = (x) => `<li><button class="tRow" data-rd="${esc(x)}"><i class="tDot eL${pLv(d, x)}"></i><span>${esc(mcache.pages[x].title)}</span>${tchTag(tchPage(x))}</button></li>`;
  return `<section class="card hwMy"><h3>📖 ${mine ? '읽어 올 과제' : '받은 과제'}</h3>${on.map(({ h, s }) => `<div class="hwI"><div class="row between"><div><b>${esc(h.memo || '매뉴얼 읽기')}</b><br><small class="muted">${md2(h.due)}까지 · 목표: ${GOALS[num(h.goal)]} · ${esc(h.by || '')}님</small></div>${hwDue(h)}</div>
      <div class="hwB"><span class="tProg"><i class="m" style="width:${Math.round(s.ok / s.n * 100)}%"></i></span><small>${s.ok} / ${s.n}쪽</small>${mine ? `<button class="primary sm" data-rd="${esc(s.left[0])}">이어서 읽기</button>` : ''}</div>
      <ul class="tList">${s.left.slice(0, 4).map(li).join('')}</ul>${s.left.length > 4 ? `<details class="tMore"><summary>남은 것 ${s.left.length - 4}쪽 더 보기</summary><ul class="tList">${s.left.slice(4).map(li).join('')}</ul></details>` : ''}</div>`).join('') || '<p>지금 할 과제를 모두 했어요 👍</p>'}
    ${fin.length ? `<details class="tMore"><summary>끝낸 과제 ${fin.length}개</summary>${fin.map(({ h, s }) => `<p class="sm">✅ ${esc(h.memo || '매뉴얼 읽기')} · ${s.n}쪽 · ${md2(h.due)}까지</p>`).join('')}</details>` : ''}</section>`;
}
// 매뉴얼 전체를 파트별로, 어디까지 배웠는지 색으로
function readBoard(d) {
  const gs = rGroups(), all = gs.flatMap((x) => x.ps), cnt = [0, 0, 0, 0, 0]; all.forEach((p) => { cnt[pLv(d, p.id)]++; });
  const bar = (ps) => { const c = [0, 0, 0, 0, 0]; ps.forEach((p) => { c[pLv(d, p.id)]++; }); return `<span class="eBar">${[4, 3, 2, 1].map((k) => c[k] ? `<i class="eL${k}" style="width:${c[k] / ps.length * 100}%"></i>` : '').join('')}</span>`; };
  return `<section class="card rTop"><div class="row between"><h3>매뉴얼 ${all.length}쪽 중 ${all.length - cnt[0]}쪽을 읽었어요</h3><label class="chk sm"><input type="checkbox" id="rOnly"> 안 읽은 것만 보기</label></div>${bar(all)}
      <div class="eLeg">${LV_TXT.map((t, k) => `<span><i class="eL${k}"></i>${t} <b>${cnt[k]}</b></span>`).join('')}</div></section>
    <div class="tGrid rGrid">${gs.map(({ g, ps }) => { const r = ps.filter((p) => pLv(d, p.id)).length; return `<details class="card rG" ${isSmall() ? '' : 'open'}><summary><b>${esc(g)}</b><small>${r} / ${ps.length}쪽</small>${bar(ps)}</summary><div class="tChips">${ps.map((p) => { const k = pLv(d, p.id); return `<button class="tChip eL${k}" data-rd="${esc(p.id)}" title="${LV_TXT[k]}">${k === 4 ? '✓ ' : ''}${esc(p.title)}</button>`; }).join('')}</div></details>`; }).join('')}</div>`;
}
const bindBoard = () => document.getElementById('rOnly')?.addEventListener('change', (e) => { $app.querySelector('.rGrid').classList.toggle('only0', e.target.checked); });
// 내가 가르칠 내용 (교육 담당자로 정해진 사람에게만)
function myTeach(progs) {
  const ps = rPages().filter((p) => tchPage(p.id) === me.uid).sort(mSort), pr = progs.filter((p) => tchProg(p) === me.uid); if (!ps.length && !pr.length) return '';
  return `<details class="card tMore"><summary><b>👩‍🏫 내가 가르칠 내용</b> 매뉴얼 ${ps.length}쪽 · 실습 ${pr.length}가지</summary><p class="muted sm">신규·경력 직원이 오면 이 내용을 설명해 주세요. 가르친 뒤에는 배운 직원이 매뉴얼 아래에 기록을 남겨요.</p><div class="tChips">${ps.map((p) => `<button class="tChip" data-rd="${esc(p.id)}">${esc(p.title)}</button>`).join('')}${pr.map((p) => `<button class="tChip pr" data-pr="${p.id}">🧤 ${esc(p.title)}</button>`).join('')}</div></details>`;
}
const meSeg = (v) => `<div class="tSeg meSeg" role="group"><button data-mv="" class="${v ? '' : 'on'}">과제 · 과정</button><button data-mv="read" class="${v ? 'on' : ''}">매뉴얼 읽은 현황</button></div>`;
const bindMeSeg = () => $app.querySelectorAll('[data-mv]').forEach((b) => b.onclick = () => go('train', { tab: 'me', ...(b.dataset.mv ? { v: 'read' } : {}) }));
// 교육 담당 화면의 작은 탭
const mtSeg = (m) => `<div class="tSeg meSeg" role="group">${[['', '확인 · 과제'], ['read', '읽은 현황'], ...(isBoss() ? [['teach', '담당자 정하기']] : [])].map(([k, t]) => `<button data-mm="${k}" class="${m === k ? 'on' : ''}">${t}</button>`).join('')}</div>`;
const bindMtSeg = () => $app.querySelectorAll('[data-mm]').forEach((b) => b.onclick = () => go('train', { tab: 'mentor', ...(b.dataset.mm ? { m: b.dataset.mm } : {}) }));
const mtHead = (m) => `<div class="tHead"><p class="eyebrow">교육</p><h1>교육 담당</h1><p class="muted">${me.role === 'leader' ? '우리 팀 직원의' : '전체 직원의'} 교육을 확인해요. 팀장은 자기 팀원만 보여요.</p></div>${openBar()}${mtSeg(m)}`;
const learners = (people) => people.filter((p) => !['admin', 'doctor'].includes(p.role) && !isPart(p));
// 매뉴얼을 누구까지 열지 (관리자만 바꿔요)
const OPENS = [['boss', '관리자·총괄실장만'], ['lead', '팀장까지'], ['all', '전 직원']];
function openBar() {
  if (me.role !== 'admin') return mOpen === 'all' ? '' : '<p class="box warn sm">매뉴얼이 아직 일반 직원에게 열려 있지 않아요. 직원이 과제를 읽으려면 원장님이 열어 주셔야 해요.</p>';
  return `<section class="card opBar ${mOpen === 'all' ? '' : 'need'}"><div><b>매뉴얼을 볼 수 있는 사람</b><br><small class="muted">${mOpen === 'all' ? '직원 모두 매뉴얼을 읽고 기록을 남길 수 있어요.' : '직원에게 과제를 주려면 ‘전 직원’으로 바꿔 주세요. 언제든 되돌릴 수 있어요.'}</small></div><div class="tSeg" role="group">${OPENS.map(([k, t]) => `<button data-op="${k}" class="${mOpen === k ? 'on' : ''}">${t}</button>`).join('')}</div>${mOpen === 'boss' || !mcache ? '' : `<details class="hidBox"><summary>🔒 검토 중이라 직원에게 안 보이는 묶음 <b>${mHide.g.length}개</b>${mHide.p.length ? ` · 페이지 ${mHide.p.length}개` : ''}</summary><p class="muted sm">누르면 바로 바뀌어요. 🔒는 관리자·총괄실장만 보여요.</p><div class="tChips">${mcache.tree.groups.map((g) => `<button class="tChip ${mHide.g.includes(g.name) ? 'hid' : ''}" data-hg="${esc(g.name)}">${mHide.g.includes(g.name) ? '🔒' : '👁️'} ${esc(g.name)}</button>`).join('')}${mHide.p.filter((x) => mcache.pages[x] && !mHide.g.includes(mcache.pages[x].group)).map((x) => `<button class="tChip hid" data-hp="${esc(x)}">🔒 ${esc(mcache.pages[x].title)}</button>`).join('')}</div></details>`}</section>`;
}
const bindOpen = () => {
  const save = async (d, msg) => { try { await setDoc(doc(db, 'settings', 'manualOpen'), { ...d, at: serverTimestamp(), by: me.name }, { merge: true }); if (d.hide) mHide.g = d.hide; if (d.hidePages) mHide.p = d.hidePages; toast(msg); await go('train', { ...(sub || {}) }); const b = document.querySelector('.hidBox'); if (b) b.open = true; } catch (e) { console.warn(e); toast('저장하지 못했어요'); } };
  $app.querySelectorAll('[data-hg]').forEach((b) => b.onclick = () => { const g = b.dataset.hg, on = mHide.g.includes(g); if (on && !confirm(`‘${g}’ 매뉴얼을 직원에게 열까요?`)) return; save({ hide: on ? mHide.g.filter((x) => x !== g) : [...mHide.g, g] }, on ? '직원에게 열었어요' : '직원에게 안 보이게 했어요'); });
  $app.querySelectorAll('[data-hp]').forEach((b) => b.onclick = () => { if (confirm('이 페이지를 직원에게 열까요?')) save({ hidePages: mHide.p.filter((x) => x !== b.dataset.hp) }, '직원에게 열었어요'); });
  bindOpenLv();
};
const bindOpenLv = () => $app.querySelectorAll('[data-op]').forEach((b) => b.onclick = async () => {
  const k = b.dataset.op; if (k === mOpen) return; if (k === 'all' && !confirm('전 직원이 매뉴얼과 교육 메뉴를 볼 수 있게 할까요?')) return;
  try { await setDoc(doc(db, 'settings', 'manualOpen'), { lv: k, at: serverTimestamp(), by: me.name }, { merge: true }); mOpen = k; toast('바꿨어요. 직원은 새로고침하면 적용돼요'); go('train', { ...(sub || {}) }); } catch (e) { console.warn(e); toast('저장하지 못했어요'); } });
// 과제 목록 (교육 담당): 한 번에 준 것끼리 묶어서 사람별 진행을 봐요
function hwList(data, people) {
  const nm = Object.fromEntries(people.map((p) => [p.uid, p.name])), by = {};
  people.forEach((p) => (data[p.uid].hw || []).forEach((h) => (by[h.b || h.id] ||= []).push({ h, u: p.uid, s: hwSt(data[p.uid], h) })));
  const l = Object.values(by).map((x) => ({ x, h: x[0].h, open: x.some((y) => y.s.left.length) })).sort((a, b) => b.open - a.open || (a.h.due || '').localeCompare(b.h.due || ''));
  const one = ({ x, h, open }) => `<div class="hwI"><div class="row between"><div><b>${esc(h.memo || '매뉴얼 읽기')}</b> ${hwDue(h, !open)}<br><small class="muted">${h.pages.length}쪽 · 목표: ${GOALS[num(h.goal)]} · ${md2(h.date)}에 ${esc(h.by || '')}님이 줌 · ${md2(h.due)}까지</small></div>
      ${isBoss() || h.byUid === me.uid ? `<div class="row"><button class="ghost sm" data-hd="${esc(h.b)}">기한 바꾸기</button><button class="ghost sm danger" data-hx="${esc(h.b)}">지우기</button></div>` : ''}</div>
      ${x.sort((a, b) => a.s.ok / a.s.n - b.s.ok / b.s.n).map(({ u, s }) => `<details class="hwP"><summary><b>${esc(nm[u])}</b><span class="tProg"><i class="${s.left.length ? 'm' : 'p'}" style="width:${s.n ? Math.round(s.ok / s.n * 100) : 0}%"></i></span><small>${s.ok} / ${s.n}쪽${s.left.length ? '' : ' ✅'}</small></summary>${s.left.length ? `<p class="sm">아직: ${s.left.map((i) => esc(mcache.pages[i].title)).join(' · ')}</p>` : '<p class="sm">모두 했어요.</p>'}</details>`).join('')}</div>`;
  const on = l.filter((x) => x.open), fin = l.filter((x) => !x.open);
  return `<section class="card"><div class="row between"><h3>📖 과제 ${on.length ? `<small class="muted">진행 중 ${on.length}개</small>` : ''}</h3><button class="primary sm" id="hwNew">+ 과제 주기</button></div>${on.map(one).join('') || '<p class="muted">진행 중인 과제가 없어요. 직원과 읽을 매뉴얼을 골라 과제를 줄 수 있어요.</p>'}${fin.length ? `<details class="tMore"><summary>모두 끝낸 과제 ${fin.length}개</summary>${fin.map(one).join('')}</details>` : ''}</section>`;
}
function bindHwList(data, people) {
  const all = people.flatMap((p) => data[p.uid].hw || []), again = () => go('train', { tab: 'mentor' });
  document.getElementById('hwNew')?.addEventListener('click', () => hwForm(people, data, {}));
  $app.querySelectorAll('[data-hx]').forEach((b) => b.onclick = async () => { const l = all.filter((h) => h.b === b.dataset.hx); if (!confirm(`이 과제를 ${l.length}명에게서 지울까요? 직원이 읽은 기록은 남아요.`)) return;
    try { await Promise.all(l.map((h) => deleteDoc(doc(db, 'eduStatus', h.id)))); toast('지웠어요'); } catch (e) { console.warn(e); toast('지우지 못했어요'); } again(); });
  $app.querySelectorAll('[data-hd]').forEach((b) => b.onclick = () => { const l = all.filter((h) => h.b === b.dataset.hd), w = document.createElement('div'); w.className = 'modal';
    w.innerHTML = `<div class="modalBox form" style="max-width:360px"><h3>언제까지로 바꿀까요?</h3><label>마감일<input type="date" id="hdD" value="${esc(l[0].due || today())}"></label><div class="row"><button class="primary" id="hdS">저장</button><button class="ghost" id="hdX">취소</button></div></div>`; document.body.appendChild(w);
    w.querySelector('#hdX').onclick = () => w.remove(); w.querySelector('#hdS').onclick = async () => { const due = w.querySelector('#hdD').value; if (!due) return; try { await Promise.all(l.map((h) => updateDoc(doc(db, 'eduStatus', h.id), { due }))); toast('바꿨어요'); } catch (e) { console.warn(e); toast('저장하지 못했어요'); } w.remove(); again(); }; });
}
// 과제 주기: 사람 고르기 → 매뉴얼 고르기(파트째로도) → 목표·마감일
function hwForm(people, data, pre) {
  const ps = learners(people).filter((p) => p.status === 'active' || p.status === undefined), teams = [...new Set(ps.map((p) => p.team).filter(Boolean))], who = new Set(pre.uids || []), sel = new Set(pre.pages || []), gs = rGroups();
  const w = document.createElement('div'); w.className = 'modal'; const due0 = new Date(); due0.setDate(due0.getDate() + 7);
  w.innerHTML = `<div class="modalBox form hwF"><h2>과제 주기</h2>
    <h3>1. 누구에게</h3><div class="chips"><button type="button" class="chip" data-ht="*">전체</button>${teams.map((t) => `<button type="button" class="chip" data-ht="${esc(t)}">${esc(t)}</button>`).join('')}</div><div class="chips hwWho">${ps.map((p) => `<button type="button" class="chip" data-hu="${esc(p.uid)}">${esc(p.name)}</button>`).join('') || '<p class="muted">가입한 직원이 없어요.</p>'}</div>
    <h3>2. 어디까지 <small class="muted" id="hN"></small></h3><p class="muted sm">파트 옆 네모를 누르면 통째로 골라져요. 파트 이름을 누르면 한 쪽씩 고를 수 있어요.</p>
    <div class="hwG">${gs.map(({ g, ps: l }, i) => `<details ${l.some((p) => sel.has(p.id)) && sel.size < 30 ? 'open' : ''}><summary><input type="checkbox" data-hg="${i}" aria-label="${esc(g)} 모두 고르기"><b>${esc(g)}</b><small></small></summary>${[...new Set(l.map((p) => p.sub || ''))].map((s) => `<div class="hwS">${s ? `<label class="hwSt"><input type="checkbox" data-hs="${i}|${esc(s)}"> ${esc(s)}</label>` : ''}${l.filter((p) => (p.sub || '') === s).map((p) => `<label><input type="checkbox" data-hp="${esc(p.id)}"> ${esc(p.title)}</label>`).join('')}</div>`).join('')}</details>`).join('')}</div>
    <h3>3. 목표와 마감일</h3><div class="tSeg" role="group">${GOALS.map((t, i) => `<button type="button" data-go="${i}" class="${i ? '' : 'on'}">${t}</button>`).join('')}</div>
    <div class="two"><label>언제까지<input type="date" id="hD" value="${ymd(due0)}" min="${today()}"></label><label>과제 이름 (선택)<input id="hM" maxlength="60" placeholder="예: 1주차 감염관리"></label></div>
    <p class="box tip sm" id="hT"></p><div class="row"><button class="primary" id="hS">과제 주기</button><button class="ghost" id="hX">취소</button></div></div>`;
  document.body.appendChild(w); const $ = (q) => w.querySelector(q), $$ = (q) => [...w.querySelectorAll(q)]; let goal = 0;
  const set = (c, l) => { const k = l.filter((p) => sel.has(p.id)).length; c.checked = k === l.length; c.indeterminate = k > 0 && k < l.length; return k; };
  const draw = () => {
    $$('[data-hu]').forEach((b) => b.classList.toggle('on', who.has(b.dataset.hu))); $$('[data-ht]').forEach((b) => { const l = ps.filter((p) => b.dataset.ht === '*' || p.team === b.dataset.ht); b.classList.toggle('on', l.length > 0 && l.every((p) => who.has(p.uid))); });
    $$('[data-hp]').forEach((c) => { c.checked = sel.has(c.dataset.hp); });
    $$('[data-hg]').forEach((c) => { const l = gs[+c.dataset.hg].ps, k = set(c, l); c.parentElement.querySelector('small').textContent = `${k ? k + ' / ' : ''}${l.length}쪽`; });
    $$('[data-hs]').forEach((c) => { const [i, s] = c.dataset.hs.split('|'); set(c, gs[+i].ps.filter((p) => p.sub === s)); });
    const days = Math.max(1, ddayOf($('#hD').value || today())); $('#hN').textContent = sel.size ? `${sel.size}쪽 골랐어요` : '';
    const per = sel.size / days; $('#hT').textContent = !sel.size ? '한 쪽을 읽는 데 보통 5분쯤 걸려요. 한 주에 5~8쪽이면 진료하면서 읽기 좋아요.' : `${who.size}명에게 ${sel.size}쪽, 하루에 ${per < 1 ? '1쪽이 안 돼요' : `약 ${Math.ceil(per)}쪽이에요`}.${per > 3 ? ' 조금 많아요. 마감일을 늦추거나 나눠서 주세요.' : ''} 이미 읽은 쪽은 저절로 끝난 것으로 계산해요.`; };
  const tog = (s, l, on) => l.forEach((x) => (on ? s.add(x) : s.delete(x)));
  $$('[data-hu]').forEach((b) => b.onclick = () => { tog(who, [b.dataset.hu], !who.has(b.dataset.hu)); draw(); });
  $$('[data-ht]').forEach((b) => b.onclick = () => { tog(who, ps.filter((p) => b.dataset.ht === '*' || p.team === b.dataset.ht).map((p) => p.uid), !b.classList.contains('on')); draw(); });
  $$('[data-hp]').forEach((c) => c.onchange = () => { tog(sel, [c.dataset.hp], c.checked); draw(); });
  $$('[data-hg]').forEach((c) => { c.onclick = (e) => e.stopPropagation(); c.onchange = () => { tog(sel, gs[+c.dataset.hg].ps.map((p) => p.id), c.checked); draw(); }; });
  $$('[data-hs]').forEach((c) => c.onchange = () => { const [i, s] = c.dataset.hs.split('|'); tog(sel, gs[+i].ps.filter((p) => p.sub === s).map((p) => p.id), c.checked); draw(); });
  $$('[data-go]').forEach((b) => b.onclick = () => { goal = +b.dataset.go; $$('[data-go]').forEach((x) => x.classList.toggle('on', x === b)); });
  $('#hD').onchange = draw; $('#hX').onclick = () => w.remove(); draw();
  $('#hS').onclick = async (e) => {
    if (!who.size) return toast('누구에게 줄지 골라 주세요'); if (!sel.size) return toast('읽을 매뉴얼을 골라 주세요'); const due = $('#hD').value; if (!due) return toast('마감일을 골라 주세요');
    e.target.disabled = true; const b = 'h' + Date.now(), pages = gs.flatMap((x) => x.ps).filter((p) => sel.has(p.id)).map((p) => p.id);
    try { await Promise.all(ps.filter((p) => who.has(p.uid)).map((p) => setDoc(doc(db, 'eduStatus', `A_${b}__${p.uid}`), { learn: true, cfg: true, hw: true, b, progId: 'A', uid: p.uid, name: p.name, title: '과제', status: '과제', pages, goal, due, memo: $('#hM').value.trim(), by: me.name, byUid: me.uid, date: today() }))); } catch (x) { console.warn(x); e.target.disabled = false; return toast('저장하지 못했어요. 다시 눌러 주세요'); }
    w.remove(); toast(`${who.size}명에게 과제를 줬어요`); go('train', { tab: 'mentor' }); };
}
// 읽은 현황: 직원 × 파트 표. 칸을 누르면 안 읽은 쪽이 나오고 바로 과제로 줄 수 있어요
function mentorRead(people, data) {
  const ps = learners(people), gs = rGroups(), total = gs.reduce((a, x) => a + x.ps.length, 0), L = (u, p) => pLv(data[u], p.id);
  const gi = sub?.g !== undefined ? gs[+sub.g] : null;
  const cell = (u, i) => { const l = gs[i].ps, r = l.filter((p) => L(u, p) > 0).length, k = l.filter((p) => L(u, p) > 2).length, q = r / l.length; return `<td><button class="rC q${r ? Math.max(1, Math.ceil(q * 4)) : 0}" data-rc="${esc(u)}|${i}" title="설명할 수 있어요 ${k}쪽"><b>${r}</b>/${l.length}</button></td>`; };
  shell(`${mtHead('read')}<section class="card"><div class="row between"><h3>${gi ? esc(gi.g) + ' · 쪽마다 보기' : '누가 어디까지 읽었나'}</h3>${gi ? '<button class="ghost sm" id="rAll">← 전체 파트로</button>' : ''}</div>
    ${!ps.length ? '<p class="muted">볼 직원이 없어요.</p>' : gi ? `<div class="eLeg">${LV_TXT.map((t, k) => `<span><i class="eL${k}"></i>${t}</span>`).join('')}</div><div class="tbl rT"><table><tr><th>매뉴얼</th>${ps.map((p) => `<th>${esc(p.name)}</th>`).join('')}</tr>${gi.ps.map((p) => `<tr><th><a href="#" data-rd="${esc(p.id)}">${esc(p.title)}</a></th>${ps.map((x) => { const k = L(x.uid, p); return `<td><i class="eD eL${k}" title="${esc(x.name)} · ${LV_TXT[k]}" role="img" aria-label="${LV_TXT[k]}">${k === 4 ? '✓' : ''}</i></td>`; }).join('')}</tr>`).join('')}</table></div>`
    : `<p class="muted sm">숫자는 읽은 쪽 / 전체 쪽이에요. 칸을 누르면 안 읽은 쪽이 나오고, 거기서 바로 과제로 줄 수 있어요. 파트 이름을 누르면 쪽마다 볼 수 있어요.</p>
      <div class="tbl rT"><table><tr><th>직원</th><th>전체</th>${gs.map((x, i) => `<th><button data-gg="${i}">${esc(x.g)}</button></th>`).join('')}</tr>${ps.map((p) => { const r = gs.flatMap((x) => x.ps).filter((q) => L(p.uid, q) > 0).length; return `<tr><th><a href="#" data-rw="${esc(p.uid)}">${esc(p.name)}</a>${p.team ? `<small>${esc(p.team)}</small>` : ''}</th><td><b>${r ? Math.max(1, Math.round(r / total * 100)) : 0}%</b><small>${r}쪽</small></td>${gs.map((_, i) => cell(p.uid, i)).join('')}</tr>`; }).join('')}</table></div>`}</section>`);
  bindMtSeg(); bindOpen(); bindTrainLinks($app);
  $app.querySelectorAll('.rT a[data-rd]').forEach((a) => a.onclick = (e) => { e.preventDefault(); eduWho = null; go('manual', { id: a.dataset.rd }); });
  document.getElementById('rAll')?.addEventListener('click', () => go('train', { tab: 'mentor', m: 'read' }));
  $app.querySelectorAll('[data-gg]').forEach((b) => b.onclick = () => go('train', { tab: 'mentor', m: 'read', g: b.dataset.gg }));
  $app.querySelectorAll('[data-rw]').forEach((a) => a.onclick = (e) => { e.preventDefault(); const p = ps.find((x) => x.uid === a.dataset.rw); eduWho = { uid: p.uid, name: p.name, by: me.uid }; go('train', { tab: 'me', v: 'read' }); });
  $app.querySelectorAll('[data-rc]').forEach((b) => b.onclick = () => { const [u, i] = b.dataset.rc.split('|'), p = ps.find((x) => x.uid === u), x = gs[+i], left = x.ps.filter((q) => !L(u, q)), w = document.createElement('div'); w.className = 'modal';
    w.innerHTML = `<div class="modalBox"><h3>${esc(p.name)} · ${esc(x.g)}</h3><ul class="tList">${[...x.ps].sort((a, c) => L(u, a) - L(u, c)).map((q) => `<li class="rLi"><i class="tDot eL${L(u, q)}"></i><span>${esc(q.title)}</span><small>${LV_TXT[L(u, q)]}</small></li>`).join('')}</ul><div class="row">${left.length && p.status === 'active' ? `<button class="primary" id="rH">안 읽은 ${left.length}쪽 과제로 주기</button>` : ''}<button class="ghost" id="rX">닫기</button></div></div>`;
    document.body.appendChild(w); w.onclick = (e) => { if (e.target === w || e.target.id === 'rX') w.remove(); }; w.querySelector('#rH')?.addEventListener('click', () => { w.remove(); hwForm(people, data, { uids: [u], pages: left.map((q) => q.id) }); }); });
}
// 담당자 정하기 (관리자·총괄실장): 파트째로 정하고, 다른 사람이 가르칠 쪽만 따로 바꿔요. 고르면 바로 저장
async function mentorTeach(progs) {
  const T = await loadTeach(true), staff = (await loadPeople()).filter((p) => p.status === 'active' && (p.work || '재직') !== '퇴사' && !isPart(p)), gs = rGroups(), rg = [...new Set(progs.map((p) => p.grp || p.category || '기타'))];
  const opt = (v, none) => `<option value="">${none}</option>${staff.map((p) => `<option value="${esc(p.uid)}" ${v === p.uid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}${v && !staff.some((p) => p.uid === v) ? `<option value="${esc(v)}" selected>${esc(T.n[v] || '명단에 없는 직원')}</option>` : ''}`;
  const sel = (k, id, v, none) => `<select data-tk="${k}" data-ti="${esc(id)}" class="${v ? 'set' : ''}" aria-label="담당자">${opt(v, none)}</select>`;
  const box = (k, kk, name, i, items) => `<details class="tcG" data-o="${k}|${i}"><summary><b>${esc(name)}</b><small class="tcN"></small>${sel(k, name, T[k][name], '담당자 정하기')}</summary><div class="tcL"></div></details>`;
  shell(`${mtHead('teach')}<p class="muted">파트 담당자를 먼저 정하고, 다른 사람이 가르칠 것만 파트를 펼쳐 따로 바꾸세요. 고르면 바로 저장돼요.</p>
    <div class="tCols tcC"><section class="card"><h3>📘 매뉴얼</h3>${gs.map((x, i) => box('g', 'p', x.g, i, x.ps)).join('')}</section><section class="card"><h3>🧤 실습</h3>${rg.map((g, i) => box('rg', 'r', g, i)).join('')}
      <p class="box tip sm">정해진 담당자는 신규·경력 직원의 과정표와 매뉴얼 아래에 이름이 보여요. 담당자가 팀장이면 그 내용의 이수 확인 요청도 받아요. 일반 직원이 담당이면 가르치기만 하고, 이수 확인은 관리자·총괄실장이 해요.</p></section></div>`);
  bindMtSeg(); bindOpen();
  const items = (k, i) => k === 'g' ? gs[i].ps.map((p) => [p.id, p.title]) : progs.filter((p) => (p.grp || p.category || '기타') === rg[i]).map((p) => [p.id, p.title]);
  const note = (d) => { const [k, i] = d.dataset.o.split('|'), kk = k === 'g' ? 'p' : 'r', l = items(k, +i), n = l.filter(([id]) => T[kk][id]).length; d.querySelector('.tcN').textContent = `${l.length}${k === 'g' ? '쪽' : '가지'}${n ? ` · 따로 정한 것 ${n}` : ''}`; };
  const bindS = (root) => root.querySelectorAll('select[data-tk]').forEach((s) => { s.onclick = (e) => e.stopPropagation(); s.onchange = async () => { const k = s.dataset.tk, id = s.dataset.ti, old = T[k][id];
    if (s.value) { T[k][id] = s.value; T.n[s.value] = staff.find((p) => p.uid === s.value)?.name || T.n[s.value] || ''; } else delete T[k][id];
    try { await setDoc(doc(db, 'eduPrograms', '_teach'), { type: '설정', g: T.g, p: T.p, rg: T.rg, r: T.r, n: T.n, by: me.name, at: serverTimestamp() }); s.classList.toggle('set', !!s.value); note(s.closest('.tcG')); if (k === 'g' || k === 'rg') { const d = s.closest('.tcG'); d.querySelector('.tcL').innerHTML = ''; if (d.open) fill(d); } toast('저장했어요'); } catch (e) { console.warn(e); if (old) T[k][id] = old; else delete T[k][id]; s.value = old || ''; toast('저장하지 못했어요'); } }; });
  const fill = (d) => { const el = d.querySelector('.tcL'); if (el.innerHTML) return; const [k, i] = d.dataset.o.split('|'), kk = k === 'g' ? 'p' : 'r', gv = T[k][k === 'g' ? gs[+i].g : rg[+i]]; el.innerHTML = items(k, +i).map(([id, t]) => `<div class="tcI"><span>${esc(t)}</span>${sel(kk, id, T[kk][id], gv ? `파트 담당 (${T.n[gv] || ''})` : '정하지 않음')}</div>`).join(''); bindS(el); };
  $app.querySelectorAll('.tcG').forEach((d) => { note(d); d.addEventListener('toggle', () => { if (d.open) fill(d); }); bindS(d); });
}

// 실습 기록 (사진·자가 체크·멘토 피드백, 치아별로 쌓임)
async function renderPractice() {
  const pid = sub?.pid, mentor = isMentor();
  const who = mentor && sub?.uid ? sub.uid : me.uid;
  const [pd, rs, people, sd] = await Promise.all([getDoc(doc(db, 'eduPrograms', pid)), getDocs(query(collection(db, 'practice'), where('uid', '==', who))), mentor ? loadPeople() : Promise.resolve([]), getDoc(doc(db, 'eduStatus', `${pid}__${who}`))]);
  if (!pd.exists()) return go('train', { tab: 'prac' });
  const p = { id: pd.id, ...pd.data() };
  const cfg = await getDoc(doc(db, 'eduStatus', `T__${who}`)).then((x) => (x.exists() ? x.data() : null)).catch(() => null); p.target = pTarget(p, cfg);
  await Promise.all([loadManual(), loadTeach()]);
  const status = sd.exists() ? sd.data() : null;
  const all = rs.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.progId === pid).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.n || 0) - (a.n || 0));
  const whoName = who === me.uid ? me.name : people.find((x) => x.uid === who)?.name || all[0]?.name || '';
  const unitSel = sub?.unit || '';
  const list = unitSel ? all.filter((r) => String(r.unit) === String(unitSel)) : all;
  const stat = (u) => { const rr = all.filter((r) => String(r.unit) === String(u)); return { n: rr.length, pass: rr.some((r) => r.mentor?.result === '통과') }; };
  const chip = (u) => { const s = stat(u); return `<button class="tooth ${s.pass ? 'pass' : s.n ? 'try' : ''} ${String(unitSel) === String(u) ? 'on' : ''}" data-unit="${esc(u)}">${esc(u)}${s.n ? `<small>${s.n}</small>` : ''}</button>`; };
  const unitPicker = p.unit === 'tooth' ? `<div class="teeth">${TEETH.map((row) => `<div class="trow2">${row.map((t, i) => (i === 8 ? '<span class="mid"></span>' : '') + chip(t)).join('')}</div>`).join('')}</div>`
    : p.unit === 'area' ? `<div class="chips">${(p.areas || []).map(chip).join('')}</div>` : '';
  const mine = who === me.uid;
  const lvNow = pState({ recs: all, st: { [pid]: status || {} } }, p).lv;
  const scoreSel = (rid, c, v) => `<select class="sc" data-r="${rid}" data-c="${esc(c)}"><option value="">-</option>${['상', '중', '하'].map((x) => `<option ${v === x ? 'selected' : ''}>${x}</option>`).join('')}</select>`;
  shell(`
    <div class="row between"><div><p class="eyebrow">실습 · ${esc(p.grp || p.category || '')}</p><h1>${esc(p.title)} <small class="muted">${esc(whoName)}</small></h1>${tchName(tchProg(p)) ? `<p class="muted">교육 담당 · <b>${esc(tchName(tchProg(p)))}</b></p>` : ''}</div>
      <div class="row"><button class="ghost" id="back">← ${sub?.from === 'mentor' ? '교육 담당' : '실습 목록'}</button>${p.manualId && mcache.pages[p.manualId] ? '<button id="toMan">📘 매뉴얼 열기</button>' : ''}${mentor && !mine && status?.status !== '수강 완료' ? '<button class="primary" id="cert">✅ 이수 인정</button>' : ''}${mentor && (!mine || me.role === 'admin') && status?.status === '수강 완료' ? '<button class="ghost" id="uncert">↩ 이수 취소</button>' : ''}</div></div>
    <div class="kpis"><div class="kpi"><span>기록</span><b>${all.length}회</b></div><div class="kpi"><span>통과</span><b class="accent">${all.filter((r) => r.mentor?.result === '통과').length}${p.target ? ' / ' + p.target : ''}회</b></div>
      <div class="kpi"><span>이수</span><b>${status?.status === '수강 완료' ? `✅ ${esc(status.doneDate || '')}` : '아직'}</b></div></div>
    <section class="card tHow"><div class="tStage">${[['보기', '선배가 하는 것을 먼저 봐요'], ['도움받아 하기', '선배와 같이 해 봐요'], ['혼자 하기', '선배는 옆에서 보기만 해요'], ['통과', `${p.target ? `통과 기준을 갖춰 ${p.target}번 하면 돼요` : '통과 기준을 모두 갖추면 돼요'}`]].map(([a, b], i) => `<div class="${lvNow === 4 ? 'ok' : i < lvNow ? 'on' : ''}"><b>${a}</b><small>${b}</small></div>`).join('')}</div>
      ${(p.steps || []).length ? `<h3>이렇게 연습해요</h3><ol class="tSteps">${p.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}${(p.checks || []).length ? `<h3>통과 기준</h3><ul class="tChk">${p.checks.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</section>
    ${unitPicker ? `<section class="card"><div class="row between"><h3>${p.unit === 'tooth' ? '🦷 치아별 기록' : '📍 부위별 기록'}</h3>${unitSel ? `<button class="ghost sm" data-unit="">전체 보기</button>` : ''}</div>${unitPicker}
      <p class="muted sm"><span class="tooth try sample">연습</span> 기록 있음 · <span class="tooth pass sample">통과</span> 멘토 통과 · 숫자는 기록 횟수. 누르면 그 ${p.unit === 'tooth' ? '치아' : '부위'} 기록만 보여요.</p></section>` : ''}
    ${mine ? `<details class="card" id="wbox" ${all.length ? '' : 'open'}><summary class="primaryLink">➕ 새 실습 기록</summary><div class="form">
      <div class="row wrapRow"><label>날짜<input type="date" id="rDate" value="${today()}"></label>
        ${p.unit === 'tooth' ? `<label>치아번호<input id="rUnit" inputmode="numeric" value="${esc(unitSel)}" placeholder="예: 36"></label>` : p.unit === 'area' ? `<label>부위<select id="rUnit">${(p.areas || []).map((a) => `<option ${a === unitSel ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></label>` : ''}
        <label>어디까지 했나요<select id="rStage">${P_STAGES.map((x, i) => `<option ${i === Math.min(2, Math.max(0, lvNow - 1)) ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        <label>걸린 시간(분)<input id="rMin" inputmode="numeric"></label></div>
      ${(p.slots || []).length ? `<div class="slotGrid">${p.slots.map((s, i) => `<label class="slot"><span>${esc(s)}</span><input type="file" accept="image/*" data-slot="${i}" hidden><div class="ph" data-ph="${i}">📷<br><small>사진 올리기</small></div></label>`).join('')}</div>` : ''}
      ${(p.checks || []).length ? `<div class="selfChk"><b class="sm">자가 체크</b>${p.checks.map((c) => `<label><input type="checkbox" data-chk="${esc(c)}"> ${esc(c)}</label>`).join('')}</div>` : ''}
      <label>메모 (어려웠던 점 등)<textarea id="rMemo" rows="2"></textarea></label>
      <button class="primary" id="rSave">기록 저장</button></div></details>` : ''}
    <h3 class="dashH">${unitSel ? `${p.unit === 'tooth' ? '#' : ''}${esc(unitSel)} ` : ''}기록 ${list.length}건</h3>
    ${list.map((r) => `<section class="card pracCard"><div class="row between"><div><b>${esc(r.date)}</b>${r.unit ? ` · <span class="stTag">${p.unit === 'tooth' ? '#' : ''}${esc(r.unit)}</span>` : ''}${r.stage ? ` · ${esc(r.stage)}` : ''}${r.minutes ? ` · ${r.minutes}분` : ''}</div>
        ${r.mentor?.result ? `<span class="stTag ${r.mentor.result === '통과' ? 'st-ok' : 'st-hold'}">${esc(r.mentor.result)}</span>` : `<span class="muted sm">${r.stage === P_STAGES[0] ? '보기 기록' : '피드백 대기'}</span>`}</div>
      ${Object.keys(r.photos || {}).length ? `<div class="photoRow">${Object.entries(r.photos).map(([s, id]) => `<figure><img data-img="${id}" alt=""><figcaption>${esc(s)}</figcaption></figure>`).join('')}</div>` : ''}
      ${(p.checks || []).length ? `<table class="mt incT chkT"><tr><th>항목</th><th>자가 체크</th><th>멘토 평가</th></tr>${p.checks.map((c) => `<tr><td>${esc(c)}</td><td>${r.self?.[c] ? '✓' : ''}</td><td>${mentor ? scoreSel(r.id, c, r.mentor?.scores?.[c]) : esc(r.mentor?.scores?.[c] || '')}</td></tr>`).join('')}</table>` : ''}
      ${r.memo ? `<p class="ntext sm">📝 ${esc(r.memo)}</p>` : ''}
      ${r.mentor?.comment && !mentor ? `<div class="box tip"><p><b>💬 ${esc(r.mentor.name || '멘토')} 피드백</b></p><p class="ntext">${esc(r.mentor.comment)}</p></div>` : ''}
      ${mentor ? `<textarea class="fb" data-fb="${r.id}" rows="2" placeholder="멘토 피드백">${esc(r.mentor?.comment || '')}</textarea>
        <div class="row"><button class="primary sm" data-res="${r.id}" data-v="통과">✅ 통과</button><button class="ghost sm" data-res="${r.id}" data-v="재시도">🔁 재시도</button>${r.mentor?.name ? `<span class="muted sm">${esc(r.mentor.name)} · ${esc(r.mentor.date || '')}</span>` : ''}</div>` : ''}
      ${mine && !r.mentor?.result ? `<button class="ghost sm" data-rdel="${r.id}">삭제</button>` : ''}</section>`).join('') || '<section class="card muted">아직 기록이 없어요.</section>'}`);
  $app.querySelectorAll('.pracCard').forEach((c) => hydrateImages(c));
  document.getElementById('back').onclick = () => go('train', { tab: sub?.from === 'mentor' ? 'mentor' : 'prac' });
  document.getElementById('toMan')?.addEventListener('click', () => go('manual', { id: p.manualId, back: p.title + ' 실습' }));
  $app.querySelectorAll('[data-unit]').forEach((b) => b.onclick = () => go('prac', { pid, uid: who, unit: b.dataset.unit, from: sub?.from }));
  document.getElementById('cert')?.addEventListener('click', async () => {
    if (!confirm(`${whoName}님의 "${p.title}"을(를) 이수 인정할까요?`)) return;
    await setDoc(doc(db, 'eduStatus', `${pid}__${who}`), { progId: pid, uid: who, name: whoName, title: p.title, status: '수강 완료', doneDate: today(), doneBy: me.name }, { merge: true });
    toast('이수 인정했어요'); go('prac', { pid, uid: who });
  });
  document.getElementById('uncert')?.addEventListener('click', async () => {
    if (!confirm(`${whoName}님의 "${p.title}" 이수를 취소할까요?\n(실습 기록과 사진은 그대로 남아요)`)) return;
    await deleteDoc(doc(db, 'eduStatus', `${pid}__${who}`)); toast('이수를 취소했어요'); go('prac', { pid, uid: who });
  });
  const photos = {};
  $app.querySelectorAll('[data-slot]').forEach((inp) => inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return; const i = +inp.dataset.slot;
    photos[i] = await compressImage(f);
    $app.querySelector(`[data-ph="${i}"]`).innerHTML = `<img src="${photos[i]}" alt="">`;
  });
  document.getElementById('rSave')?.addEventListener('click', async () => {
    const unit = p.unit === 'none' ? '' : val('rUnit');
    if (p.unit !== 'none' && !unit) return toast(p.unit === 'tooth' ? '치아번호를 넣어 주세요' : '부위를 골라 주세요');
    const btn = document.getElementById('rSave'); btn.disabled = true;
    const ph = {};
    for (const [i, data] of Object.entries(photos)) { const id = 'pimg-' + Date.now().toString(36) + i + Math.random().toString(36).slice(2, 5); await setDoc(doc(db, 'practiceImages', id), { uid: me.uid, data, at: serverTimestamp() }); ph[p.slots[i]] = id; mimg[id] = data; }
    const self = {}; $app.querySelectorAll('[data-chk]').forEach((c) => { if (c.checked) self[c.dataset.chk] = true; });
    await addDoc(collection(db, 'practice'), { progId: pid, title: p.title, uid: me.uid, name: me.name, date: val('rDate'), unit: p.unit === 'tooth' ? unit.replace(/\D/g, '') : unit, minutes: num(val('rMin')), stage: val('rStage'), photos: ph, self, memo: document.getElementById('rMemo').value.trim(), n: Date.now(), at: serverTimestamp() });
    toast('기록했어요. 멘토 피드백을 기다려요'); go('prac', { pid, uid: who, unit: p.unit === 'tooth' ? unit.replace(/\D/g, '') : unit });
  });
  $app.querySelectorAll('[data-res]').forEach((b) => b.onclick = async () => {
    const id = b.dataset.res, scores = {};
    $app.querySelectorAll(`.sc[data-r="${id}"]`).forEach((s) => { if (s.value) scores[s.dataset.c] = s.value; });
    await updateDoc(doc(db, 'practice', id), { mentor: { name: me.name, date: today(), result: b.dataset.v, comment: $app.querySelector(`[data-fb="${id}"]`).value.trim(), scores } });
    toast(`${b.dataset.v}(으)로 저장했어요`);
    // 목표 횟수를 채우면 바로 이수로 인정할지 물어봐요
    const nPass = all.filter((r) => (r.id === id ? b.dataset.v : r.mentor?.result) === '통과').length;
    if (b.dataset.v === '통과' && status?.status !== '수강 완료' && who !== me.uid && nPass >= (p.target || 1) && confirm(`${whoName}님이 통과 ${nPass}번을 채웠어요. "${p.title}" 실습을 최종 통과로 인정할까요?`))
      await setDoc(doc(db, 'eduStatus', `${pid}__${who}`), { progId: pid, uid: who, name: whoName, title: p.title, status: '수강 완료', doneDate: today(), doneBy: me.name }, { merge: true });
    go('prac', { pid, uid: who, unit: unitSel, from: sub?.from });
  });
  $app.querySelectorAll('[data-rdel]').forEach((b) => b.onclick = async () => { if (!confirm('이 기록을 지울까요?')) return; await deleteDoc(doc(db, 'practice', b.dataset.rdel)); go('prac', { pid, uid: who, unit: unitSel }); });
}

// ---------- 일계표 · 대시보드 (관리자·총괄실장) ----------
// daily/{YYYY-MM-DD}: { month, income:[], goods:[], expense:[], close:{prevCash,toDoc,memo}, dw:{card,cash,other,receipt,byStaff:{},byDoctor:{},patients} }
const PAYWAYS = ['현금', '카드', '계좌이체'];
const dsum = (arr, f) => (arr || []).reduce((s, x) => s + num(typeof f === 'function' ? f(x) : x[f]), 0);
const goodsFinal = (g) => Math.round(num(g.price) * (num(g.qty) || 0) * (1 - num(g.disc) / 100));
function dailyTotals(d) {
  d ||= {};
  const inc = { cash: dsum(d.income, 'cash'), transfer: dsum(d.income, 'transfer'), card: dsum(d.income, 'card') };
  const gd = { cash: 0, transfer: 0, card: 0 };
  (d.goods || []).forEach((g) => { const k = g.pay === '카드' ? 'card' : g.pay === '계좌이체' ? 'transfer' : 'cash'; gd[k] += goodsFinal(g); });
  const dw = d.dw || {};
  const chart = num(dw.card) + num(dw.cash) + num(dw.other);   // 현금영수증은 현금수납 안에 포함된 금액이라 더하지 않음
  const manual = inc.cash + inc.transfer + inc.card + gd.cash + gd.transfer + gd.card;
  const cashIn = inc.cash + gd.cash + num(dw.cash);
  const cashOut = dsum(d.expense, 'amount');
  const close = d.close || {};
  return { inc, gd, chart, manual, total: chart + manual, cashIn, cashOut, goods: gd.cash + gd.transfer + gd.card,
    endCash: num(close.prevCash) + cashIn - cashOut - num(close.toDoc) };
}

async function renderDaily() {
  const date = sub?.date || today();
  const month = date.slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const [ms, ds, people, products] = await Promise.all([getDocs(query(collection(db, 'daily'), where('month', '==', month))), getDoc(doc(db, 'daily', date)), loadPeople(), loadProducts(true)]);
  const has = {}; ms.docs.forEach((x) => { const v = x.data(); has[x.id] = num(v.dw?.fee) || dailyTotals(v).total; });
  const d = ds.exists() ? JSON.parse(JSON.stringify(ds.data())) : {};
  const blank = { income: () => ({ chart: '', name: '', cash: 0, transfer: 0, card: 0, memo: '' }), goods: () => ({ chart: '', name: '', assist: '', product: '', staff: false, price: 0, qty: 1, disc: 0, pay: '', memo: '' }), expense: () => ({ item: '', amount: 0, memo: '' }) };
  ['income', 'goods', 'expense'].forEach((k) => { d[k] ||= []; while (d[k].length < 3) d[k].push(blank[k]()); });
  d.close ||= {}; d.dw ||= {};
  // 전일 시재: 비어 있으면 바로 전 기록일의 당일 시재
  if (d.close.prevCash === undefined) {
    const prev = ms.docs.map((x) => x.id).filter((k) => k < date).sort().pop();
    if (prev) d.close.prevCash = dailyTotals(ms.docs.find((x) => x.id === prev).data()).endCash;
  }
  const staffNames = people.filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사').map((p) => p.name);
  const first = new Date(y, m - 1, 1).getDay(), days = new Date(y, m, 0).getDate();
  const dayCell = (i) => { const k = `${month}-${pad(i)}`; return `<button data-day="${k}" class="${k === date ? 'on' : ''} ${has[k] !== undefined ? 'has' : ''} ${k === today() ? 'today' : ''}">${i}</button>`; };
  const wk = ['일', '월', '화', '수', '목', '금', '토'][new Date(date).getDay()];
  const inp = (sec, i, k, cls = '', ph = '') => `<input class="dIn ${cls}" data-s="${sec}" data-i="${i}" data-k="${k}" value="${esc(cls.includes('n') ? (num(d[sec][i][k]) ? comma(num(d[sec][i][k])) : '') : d[sec][i][k] ?? '')}" placeholder="${ph}" ${cls.includes('n') ? 'inputmode="numeric"' : ''}>`;
  shell(`
    <div class="row between"><div><p class="eyebrow">DAILY REPORT</p><h1>일계표</h1></div>
      <div class="row"><button class="ghost" id="dPrev">◀</button><b class="monthLbl">${date} (${wk})</b><button class="ghost" id="dNext">▶</button><button class="primary" id="dSave">💾 저장</button></div></div>
    <div class="dailyGrid">
      <aside class="card dCal"><div class="row between"><button class="ghost sm" id="cPrev">◀</button><b>${y}년 ${m}월</b><button class="ghost sm" id="cNext">▶</button></div>
        <div class="calGrid">${['일', '월', '화', '수', '목', '금', '토'].map((w) => `<span>${w}</span>`).join('')}${'<span></span>'.repeat(first)}${Array.from({ length: days }, (_, i) => dayCell(i + 1)).join('')}</div>
        <p class="muted sm"><span class="dot has"></span> 입력된 날 · 이번 달 합계(총진료비) <b>${comma(Object.values(has).reduce((a, b) => a + b, 0))}</b>원</p></aside>
      <div>
        <section class="card"><h3>수입 입력 <small class="muted">환불은 −로 적어요 (예: -10000)</small></h3>
          <div class="tbl"><table class="mt dT" id="tIncome"><tr><th>#</th><th>차트번호</th><th>이름</th><th class="r">현금수납</th><th class="r">계좌이체</th><th class="r">카드수납</th><th>메모</th><th></th></tr>
          ${d.income.map((r, i) => `<tr><td>${i + 1}</td><td>${inp('income', i, 'chart', '', '차트번호')}</td><td>${inp('income', i, 'name', '', '이름')}</td><td>${inp('income', i, 'cash', 'n r')}</td><td>${inp('income', i, 'transfer', 'n r')}</td><td>${inp('income', i, 'card', 'n r')}</td><td>${inp('income', i, 'memo', '', '메모')}</td><td><button class="ghost sm" data-del="income:${i}">🗑️</button></td></tr>`).join('')}
          <tr class="sum"><th colspan="3">합계</th><th class="r" data-sum="income:cash"></th><th class="r" data-sum="income:transfer"></th><th class="r" data-sum="income:card"></th><th colspan="2"></th></tr></table></div>
          <button class="ghost sm" data-add="income">+ 행 추가</button></section>

        <section class="card"><h3>구강용품 판매내역</h3>
          <div class="tbl"><table class="mt dT"><tr><th>#</th><th>차트번호</th><th>이름</th><th>어시스트</th><th>제품명</th><th>직원</th><th class="r">판매가</th><th class="r">수량</th><th class="r">할인(%)</th><th class="r">최종금액</th><th>결제</th><th>메모</th><th></th></tr>
          ${d.goods.map((r, i) => `<tr><td>${i + 1}</td><td>${inp('goods', i, 'chart', '', '차트번호')}</td><td>${inp('goods', i, 'name', '', '이름')}</td>
            <td><select class="dIn" data-s="goods" data-i="${i}" data-k="assist"><option value="">선택</option>${staffNames.map((n) => `<option ${r.assist === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></td>
            <td>${inp('goods', i, 'product', '', '제품 검색').replace('<input', '<input list="plist"')}</td><td class="c"><input type="checkbox" class="dIn" data-s="goods" data-i="${i}" data-k="staff" ${r.staff ? 'checked' : ''}></td>
            <td>${inp('goods', i, 'price', 'n r')}</td><td>${inp('goods', i, 'qty', 'n r s')}</td><td>${inp('goods', i, 'disc', 'n r s')}</td><td class="r" data-gf="${i}"></td>
            <td><select class="dIn" data-s="goods" data-i="${i}" data-k="pay"><option value="">선택</option>${PAYWAYS.map((w) => `<option ${r.pay === w ? 'selected' : ''}>${w}</option>`).join('')}</select></td>
            <td>${inp('goods', i, 'memo', '', '메모')}</td><td><button class="ghost sm" data-del="goods:${i}">🗑️</button></td></tr>`).join('')}
          <tr class="sum"><th colspan="9">합계</th><th class="r" data-sum="goods"></th><th colspan="3"></th></tr></table></div>
          <datalist id="plist">${products.map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>
          ${products.length ? '<p class="muted sm">제품을 고르면 판매가가 자동으로 들어가요. "직원"에 체크하면 직원단가로 바뀌어요.</p>' : '<p class="muted sm">구강용품 메뉴에서 품목을 등록하면 여기서 골라 쓸 수 있어요.</p>'}
          <button class="ghost sm" data-add="goods">+ 행 추가</button></section>

        <section class="card"><h3>지출 입력</h3>
          <div class="tbl"><table class="mt dT"><tr><th>#</th><th>지출내역</th><th class="r">금액</th><th>메모</th><th></th></tr>
          ${d.expense.map((r, i) => `<tr><td>${i + 1}</td><td>${inp('expense', i, 'item', '', '지출내역')}</td><td>${inp('expense', i, 'amount', 'n r')}</td><td>${inp('expense', i, 'memo', '', '메모')}</td><td><button class="ghost sm" data-del="expense:${i}">🗑️</button></td></tr>`).join('')}
          <tr class="sum"><th colspan="2">합계</th><th class="r" data-sum="expense"></th><th colspan="2"></th></tr></table></div>
          <button class="ghost sm" data-add="expense">+ 행 추가</button></section>

        <section class="card"><h3>덴트웹 자료 올리기</h3>
          <p class="muted sm">덴트웹 <b>진료일 기준 통계</b> 또는 <b>수납일 기준 통계</b> 엑셀을 올리세요. 한 달 파일을 올리면 날짜별로 나눠서 각 날짜에 채워져요. 환자 이름은 저장하지 않고 합계만 저장해요.</p>
          <div class="row"><label class="upload">📤 덴트웹 통계 엑셀 올리기<input type="file" id="dwFile" accept=".xlsx,.xls" hidden></label>
            <span class="muted sm">${d.dw.feeAt ? `진료 통계 ${esc(d.dw.feeAt)} 반영 · ` : ''}${d.dw.payAt ? `수납 통계 ${esc(d.dw.payAt)} 반영` : ''}</span></div>
          ${d.dw.fee !== undefined ? `<div class="dwSum">
            <div><span>총진료비</span><b>${comma(num(d.dw.fee))}</b></div><div><span>공단 청구액</span><b>${comma(num(d.dw.claim))}</b></div><div><span>본인부담</span><b>${comma(num(d.dw.copay))}</b></div>
            <div><span>비급여</span><b>${comma(num(d.dw.nonpay))}</b></div><div><span>할인</span><b>${comma(num(d.dw.discount))}</b></div><div><span>미수(+)/선수(−)</span><b>${comma(num(d.dw.unpaid))}</b></div>
            <div><span>환자 수</span><b>${num(d.dw.patients)}명</b></div><div><span>신환</span><b>${num(d.dw.newPatients)}명</b></div></div>
            <p class="sm"><b>원장별</b> ${Object.entries(d.dw.byDoctor || {}).map(([k, v]) => `${esc(k)} ${comma(v)}`).join(' · ')}</p>
            <p class="sm"><b>담당직원별</b> ${Object.entries(d.dw.byStaff || {}).sort((a, b2) => b2[1] - a[1]).map(([k, v]) => `${esc(k)} ${comma(v)}`).join(' · ')}</p>
            ${Object.keys(d.dw.routes || {}).length ? `<p class="sm"><b>신환 내원경로</b> ${Object.entries(d.dw.routes).map(([k, v]) => `${esc(k)} ${v}`).join(' · ')}</p>` : ''}` : ''}
        </section>

        <section class="card"><h3>일계 마감</h3>
          <div class="tbl"><table class="mt dT closeT"><tr><th>전일 시재</th><th>현금수납</th><th>현금지출</th><th>원장님 드린 돈</th><th>당일 시재</th></tr>
            <tr><td><input class="dIn r" data-c="prevCash" inputmode="numeric" value="${num(d.close.prevCash) ? comma(num(d.close.prevCash)) : ''}" placeholder="0"></td><td class="r" id="cIn"></td><td class="r" id="cOut"></td>
              <td><input class="dIn r" data-c="toDoc" inputmode="numeric" value="${num(d.close.toDoc) ? comma(num(d.close.toDoc)) : ''}" placeholder="0"></td><td class="r"><b id="cEnd"></b></td></tr></table></div>
          <textarea id="cMemo" rows="2" placeholder="메모">${esc(d.close.memo || '')}</textarea></section>

        <section class="card"><h3>매출 통계</h3>
          <div class="tbl"><table class="mt dT statT">
            <tr><th rowspan="2">총 매출</th><th colspan="4" class="blueH">전자차트 총 수납액</th><th colspan="3" class="yelH">수동 총 수납액 (수입 + 구강용품)</th></tr>
            <tr><th class="blueH">카드수납</th><th class="blueH">현금수납</th><th class="blueH">기타(온라인)</th><th class="blueH">현금영수증<br><small>(현금 중 발행분)</small></th><th class="yelH">현금</th><th class="yelH">계좌이체</th><th class="yelH">카드</th></tr>
            <tr><td class="r"><b id="sTotal"></b></td>${['card', 'cash', 'other', 'receipt'].map((k) => `<td><input class="dIn r" data-dw="${k}" inputmode="numeric" value="${num(d.dw[k]) ? comma(num(d.dw[k])) : ''}" placeholder="0"></td>`).join('')}<td class="r" id="sMc"></td><td class="r" id="sMt"></td><td class="r" id="sMk"></td></tr>
          </table></div>
          <p class="muted sm">전자차트 금액은 덴트웹 자료를 연결하면 자동으로 들어가요.</p></section>
      </div>
    </div>`);
  let dirty = false;
  const recalc = () => {
    const t = dailyTotals(d);
    const S = (k, v) => { const e = $app.querySelector(`[data-sum="${k}"]`); if (e) e.textContent = comma(v); };
    S('income:cash', t.inc.cash); S('income:transfer', t.inc.transfer); S('income:card', t.inc.card); S('goods', t.goods); S('expense', t.cashOut);
    d.goods.forEach((g, i) => { const e = $app.querySelector(`[data-gf="${i}"]`); if (e) e.textContent = comma(goodsFinal(g)); });
    document.getElementById('cIn').textContent = comma(t.cashIn); document.getElementById('cOut').textContent = comma(t.cashOut); document.getElementById('cEnd').textContent = comma(t.endCash);
    document.getElementById('sTotal').textContent = comma(t.total);
    document.getElementById('sMc').textContent = comma(t.inc.cash + t.gd.cash); document.getElementById('sMt').textContent = comma(t.inc.transfer + t.gd.transfer); document.getElementById('sMk').textContent = comma(t.inc.card + t.gd.card);
  };
  recalc();
  const isNum = (el) => el.classList.contains('n') || el.dataset.c || el.dataset.dw;
  $app.querySelectorAll('.dIn').forEach((el) => {
    const set = () => {
      const v = el.type === 'checkbox' ? el.checked : isNum(el) ? (el.value.trim() === '' ? 0 : Number(String(el.value).replace(/[^\d.-]/g, '')) || 0) : el.value;
      if (el.dataset.s) d[el.dataset.s][+el.dataset.i][el.dataset.k] = v;
      else if (el.dataset.c) d.close[el.dataset.c] = v;
      else if (el.dataset.dw) d.dw[el.dataset.dw] = v;
      if (el.dataset.s === 'goods' && ['product', 'staff'].includes(el.dataset.k)) {
        const g = d.goods[+el.dataset.i]; const pr = products.find((x) => x.name === String(g.product || '').trim());
        if (pr) { g.productId = pr.id; g.price = g.staff && num(pr.staffPrice) ? num(pr.staffPrice) : num(pr.price);
          const pi = $app.querySelector(`[data-s="goods"][data-i="${el.dataset.i}"][data-k="price"]`); if (pi) pi.value = comma(g.price); }
        else if (el.dataset.k === 'product') delete g.productId;
      }
      dirty = true; recalc();
    };
    el.oninput = set; el.onchange = set;
    if (isNum(el)) { el.onfocus = () => { el.value = el.value ? String(num(el.value)) : ''; el.select(); }; el.onblur = () => { el.value = num(el.value) ? comma(num(el.value)) : ''; }; }
  });
  document.getElementById('cMemo').oninput = (e) => { d.close.memo = e.target.value; dirty = true; };
  document.getElementById('dwFile').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      if (dirty) await save(true);
      const ks = await getDoc(doc(db, 'settings', 'kpi'));
      const parsed = await parseDentweb(f, kpiList(ks.exists() ? ks.data() : null));
      const keys = Object.keys(parsed.days).sort();
      if (!parsed.kind || !keys.length) return alert('덴트웹 진료일·수납일 기준 통계 파일이 아닌 것 같아요.');
      const known = new Set(people.map((p) => p.name));
      const unknown = [...parsed.names, ...parsed.doctors].filter((n) => n !== '(미입력)' && !known.has(n));
      if (!confirm(`${parsed.kind === 'pay' ? '수납일 기준' : '진료일 기준'} 통계예요.\n${parsed.from} ~ ${parsed.to}${parsed.rangeGuess ? ' (자료가 있는 날 기준)' : ''} (자료 ${keys.length}일)에 채울까요?\n이 기간의 덴트웹 숫자는 새 파일 기준으로 바뀌어요.` +
        (unknown.length ? `\n\n⚠️ 직원 명부에 없는 이름: ${[...new Set(unknown)].join(', ')}\n(덴트웹 이름과 포털 이름이 같아야 팀·개인 성과에 잡혀요)` : ''))) return;
      toast('올리는 중…');
      const res = await applyDentweb(parsed);
      if (res.locked) return alert(`${res.locked.map((m) => Number(m.slice(5)) + '월').join(', ')}은(는) 마감한 달이라 덴트웹 자료를 바꿀 수 없어요.\n바꿔야 하면 대시보드에서 먼저 '마감 풀기'를 눌러 주세요.`);
      toast(`${keys.length}일치를 채웠어요${res.cleared ? ` · 결제가 옮겨간 ${res.cleared}일은 비웠어요` : ''}`);
      if (res.skipped.length) alert(`일별 숫자는 새 파일로 바꿨어요.\n\n${res.skipped.map((m) => Number(m.slice(5)) + '월').join(', ')}의 월 실인원·신환·내원경로는 그대로 두었어요.\n이 숫자는 그 달 1일부터 들어 있는 파일을 올릴 때 바뀌어요. (예: 토요일에 '이번 달 1일 ~ 오늘' 파일)`); go('daily', { date: keys.includes(date) ? date : keys[0] });
    } catch (er) { console.error(er); alert('파일을 읽지 못했어요: ' + (er.message || er)); }
  };
  const save = async (silent) => {
    const clean = { ...d, month };
    ['income', 'goods', 'expense'].forEach((k) => { clean[k] = d[k].filter((r) => Object.entries(r).some(([kk, v]) => v && !(kk === 'qty' && v === 1))); });
    await setDoc(doc(db, 'daily', date), { ...JSON.parse(JSON.stringify(clean)), updatedAt: serverTimestamp(), updatedBy: me.name });
    if (clean.dw) dwMirror(date, clean);
    dirty = false; if (!silent) toast('저장했어요');
  };
  const leave = async (to) => { if (dirty && confirm('저장하지 않은 내용이 있어요. 저장할까요?')) await save(true); go('daily', { date: to }); };
  document.getElementById('dSave').onclick = async () => { await save(); go('daily', { date }); };
  $app.querySelectorAll('[data-add]').forEach((b) => b.onclick = () => { d[b.dataset.add].push(blank[b.dataset.add]()); save(true).then(() => go('daily', { date })); });
  $app.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => { const [k, i] = b.dataset.del.split(':'); d[k].splice(+i, 1); save(true).then(() => go('daily', { date })); });
  $app.querySelectorAll('[data-day]').forEach((b) => b.onclick = () => leave(b.dataset.day));
  const shiftD = (n) => { const x = new Date(date); x.setDate(x.getDate() + n); return ymd(x); };
  document.getElementById('dPrev').onclick = () => leave(shiftD(-1));
  document.getElementById('dNext').onclick = () => leave(shiftD(1));
  document.getElementById('cPrev').onclick = () => leave(`${ymd(new Date(y, m - 2, 1))}`);
  document.getElementById('cNext').onclick = () => leave(`${ymd(new Date(y, m, 1))}`);
}


// 핵심진료 항목: 진료내역 글자로 세요. by: 'teeth'(치아 수) | 'visit'(진료 건수)
const KPI_CATS = ['수면진료', '임플란트', '보철', '보존', '치주'];
// kw는 덴트웹 진료내역 글자 (| 로 여러 개, (?!…) 같은 정규식도 됨)
const KPI_DEFAULT = [
  { cat: '수면진료', name: '수면치료', kw: '의식하 ?진정|정주 ?진정|수면 ?(마취|치료|진정)|N2O|아산화질소', by: 'visit' },
  { cat: '임플란트', name: '임플란트 식립', kw: '임플란트 1차 수술', by: 'teeth' },
  { cat: '보철', name: '인레이', kw: '[인온]레이 ?(셋팅|세팅|접착)|c\\. ?(in|on) ?set', by: 'teeth' },
  { cat: '보철', name: '오버레이', kw: '오버레이 ?(셋팅|세팅|접착)|c\\. ?ov(erlay)? ?set', by: 'teeth' },
  { cat: '보철', name: '크라운', kw: '영구접착 ?[(\\[] ?P ?[./]? ?S', by: 'teeth' },
  { cat: '보존', name: '근관치료', kw: '^(?!.*추가근관).*발수', by: 'teeth' },
  { cat: '보존', name: 'VPT', kw: 'MTA', by: 'teeth' },
  { cat: '보존', name: '레진 수복', kw: '구치부 ?레진|전치부 ?레진|광중합형 ?복합레진', by: 'teeth' },
  { cat: '보존', name: '치경부 레진', kw: '치경부 ?레진', by: 'teeth' },
  { cat: '보존', name: '스탬프 레진', kw: '[Ss]tamp ?[Aa]lgi', by: 'teeth' },
  { cat: '치주', name: '스케일링', kw: '치석제거[(\\[]연1회', by: 'visit' },
  { cat: '치주', name: '치주치료', kw: '치주 ?소파술', by: 'visit' },
];
// 예전에 저장한 항목(분류 없음)은 새 기본값으로
const kpiList = (d) => (d?.items?.length && d.items.some((x) => x.cat) ? d.items.map((x) => (x.cat === '수면진료' && /진정처치/.test(x.kw) ? { ...x, kw: KPI_DEFAULT[0].kw } : x)) : KPI_DEFAULT);
// "#16,15 임플란트 1차 수술, #36 발수, 근관확대" → [{teeth:[16,15], text:'임플란트 1차 수술'}, ...] (# 없는 항목은 앞 치아를 이어 받음)
// 치아 범위: 같은 악궁에서 화면 순서대로 (예: 18~15 → 18,17,16,15 / 13~26 → 13…11,21…26 / 37~31 → 37…31)
const ARCH = [[18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28], [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38],
  [55, 54, 53, 52, 51, 61, 62, 63, 64, 65], [85, 84, 83, 82, 81, 71, 72, 73, 74, 75]];
function toothRange(a, b) {
  for (const arc of ARCH) { const i = arc.indexOf(a), j = arc.indexOf(b); if (i >= 0 && j >= 0) return arc.slice(Math.min(i, j), Math.max(i, j) + 1); }
  return [a, b];
}
function splitTreat(t) {
  const out = []; let teeth = [];
  String(t || '').split(/,\s*(?=[^\d~\s])/).forEach((seg) => {
    seg = seg.trim(); const m = seg.match(/^#([\d,\s~]+)\s*(.*)$/);
    if (m) { teeth = []; m[1].split(/,\s*/).forEach((x) => { const r = x.split('~').map((y) => parseInt(y, 10)).filter((y) => !isNaN(y)); if (r.length === 2) teeth.push(...toothRange(r[0], r[1])); else if (r.length) teeth.push(...r); }); seg = m[2]; }
    else if (/^\d/.test(seg)) return;
    if (seg) out.push({ teeth: [...teeth], text: seg });
  });
  return out;
}
// 덴트웹 통계 엑셀(진료일 기준 / 수납일 기준) → 날짜별 합계 (환자 개인 정보는 저장하지 않음)
async function parseDentweb(file, kpis = KPI_DEFAULT) {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer());
  const out = { kind: '', days: {}, months: {}, names: new Set(), doctors: new Set() };
  for (const n of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' });
    const h = rows.findIndex((r) => r.includes('순번') && (r.includes('진료일') || r.includes('수납일')));
    if (h < 0) continue;
    const head = rows[h].map((x) => String(x).trim()); const c = (k) => head.indexOf(k);
    const isPay = c('수납일') >= 0 && c('수납구분') >= 0;
    const isFee = !isPay && c('총진료비') >= 0;
    if (!isPay && !isFee) continue;
    out.kind = isPay ? 'pay' : 'fee';
    const dateOf = (v) => { if (typeof v === 'number') { const d = XLSX.SSF.parse_date_code(v); return `${d.y}-${pad(d.m)}-${pad(d.d)}`; } const m = String(v).match(/(\d{4})\D(\d{1,2})\D(\d{1,2})/); return m ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : ''; };
    const V = (r, k) => (c(k) >= 0 ? num(r[c(k)]) : 0);
    const S = (r, k) => (c(k) >= 0 ? String(r[c(k)] ?? '').trim() : '');
    for (const r of rows.slice(h + 1)) {
      if (!/^\d+$/.test(String(r[c('순번')]).trim())) continue;
      const day = dateOf(r[c(isPay ? '수납일' : '진료일')]); if (!day) continue;
      const D = out.days[day] ||= isPay ? { card: 0, cash: 0, other: 0, receipt: 0, refund: 0, payCount: 0 }
        : { fee: 0, claim: 0, copay: 0, nonpay: 0, discount: 0, unpaid: 0, feePaid: 0, charts: new Set(), newCharts: new Set(), routes: {}, byDoctor: {}, byStaff: {}, staffClaim: {}, staffPts: {}, doctorPts: {}, zeroBy: {} };
      if (isPay) {
        D.card += V(r, '카드수납'); D.cash += V(r, '현금수납'); D.other += V(r, '기타(온라인)'); D.receipt += V(r, '현영발행액'); D.payCount++;
        if (S(r, '수납구분') === '환불') D.refund += V(r, '총수납액');
      } else {
        const fee = V(r, '총진료비');
        D.fee += fee; D.claim += V(r, '청구액'); D.copay += V(r, '본인부담금'); D.nonpay += V(r, '비급여'); D.discount += V(r, '할인액'); D.unpaid += V(r, '미수(+)선수(-)'); D.feePaid += V(r, '총수납액');
        const chart = S(r, '차트번호'); if (chart) D.charts.add(chart);
        const M = out.months[day.slice(0, 7)] ||= { charts: new Set(), newCharts: new Set(), routes: {} };
        if (chart) M.charts.add(chart);
        if (chart && dateOf(r[c('최초내원')]) === day && !M.newCharts.has(chart)) { M.newCharts.add(chart); const rt = S(r, '내원경로') || '(미입력)'; M.routes[rt] = (M.routes[rt] || 0) + 1; }
        // 핵심진료 세기
        const parts = splitTreat(S(r, '진료내역'));
        // 진료내역 항목별 합계(환자 정보 없음) — 핵심 진료 기준을 바꿔도 다시 올리지 않고 바로 다시 셀 수 있게
        D.txm ||= {};
        const seen = {};
        parts.forEach((x) => { const t = x.text.replace(/\.\.$/, '').trim(); if (!t) return; (seen[t] ||= new Set()); (x.teeth.length ? x.teeth : ['?']).forEach((th) => seen[t].add(th)); });
        Object.entries(seen).forEach(([t, set]) => { const e = D.txm[t] ||= { v: 0, n: 0 }; e.v += 1; e.n += set.size; });
        D.kpi ||= {};
        kpis.forEach((k) => { const re = new RegExp(k.kw); const hit = parts.filter((x) => re.test(x.text)); if (!hit.length) return;
          const n = k.by === 'teeth' ? new Set(hit.flatMap((x) => x.teeth.length ? x.teeth : ['?' + x.text])).size : 1; D.kpi[k.name] = (D.kpi[k.name] || 0) + n; });
        if (chart && dateOf(r[c('최초내원')]) === day) { D.newCharts.add(chart); const route = S(r, '내원경로') || '(미입력)'; D.routes[route] = (D.routes[route] || 0) + 1; }
        // 원장이 여러 명이면 진료비를 똑같이 나눠요 (덴트웹 파일에 항목별 원장이 없어서)
        const docs = S(r, '진료의사').split(',').map((x) => x.trim()).filter(Boolean);
        (docs.length ? docs : ['(미입력)']).forEach((d) => { D.byDoctor[d] = (D.byDoctor[d] || 0) + fee / (docs.length || 1); D.doctorPts[d] = (D.doctorPts[d] || 0) + 1 / (docs.length || 1); out.doctors.add(d); });
        const staffs = S(r, '담당직원').split(',').map((x) => x.trim()).filter(Boolean);
        const claim = V(r, '청구액');
        // 무수가 진료(진료비 0원: 세팅·실밥 제거·조정 등) 건수 — 차트번호 홀/짝별로만 셈 (환자 정보는 저장하지 않음)
        if (!fee) { const odd = Number((chart.match(/\d/g) || ['0']).pop()) % 2 === 1; D.zeroBy ||= {};
          (staffs.length ? staffs : ['(미입력)']).forEach((st) => { const z = D.zeroBy[st] ||= { o: 0, e: 0 }; z[odd ? 'o' : 'e'] += 1 / (staffs.length || 1); }); }
        (staffs.length ? staffs : ['(미입력)']).forEach((st) => { const k = staffs.length || 1; D.byStaff[st] = (D.byStaff[st] || 0) + fee / k; D.staffClaim[st] = (D.staffClaim[st] || 0) + claim / k; D.staffPts[st] = (D.staffPts[st] || 0) + 1 / k; out.names.add(st); });
      }
    }
    break;
  }
  // 조회 기간: 덴트웹 파일 이름에 들어 있는 날짜(예: 2026-12-01~2026-12-05)를 써요. 없으면 자료가 있는 첫날~마지막 날
  const nm = String(file.name || '').match(/(\d{4})-?(\d{2})-?(\d{2})\D{0,3}(\d{4})-?(\d{2})-?(\d{2})/);
  const ks = Object.keys(out.days).sort();
  if (nm) { out.from = `${nm[1]}-${nm[2]}-${nm[3]}`; out.to = `${nm[4]}-${nm[5]}-${nm[6]}`; }
  if (!out.from || out.from > ks[0] || out.to < ks[ks.length - 1] || out.from > out.to) { out.from = ks[0]; out.to = ks[ks.length - 1]; out.rangeGuess = true; }
  Object.values(out.days).forEach((D) => {
    if (D.txm) { D.tx = Object.entries(D.txm).map(([t, e]) => ({ t, v: e.v, n: e.n })); delete D.txm; }
    if (D.charts) { D.patients = D.charts.size; D.newPatients = D.newCharts.size; delete D.charts; delete D.newCharts;
      ['byDoctor', 'byStaff', 'staffClaim'].forEach((k) => Object.keys(D[k]).forEach((n) => { D[k][n] = Math.round(D[k][n]); }));
      ['staffPts', 'doctorPts'].forEach((k) => Object.keys(D[k]).forEach((n) => { D[k][n] = Math.round(D[k][n] * 10) / 10; }));
      Object.values(D.zeroBy || {}).forEach((z) => { z.o = Math.round(z.o * 10) / 10; z.e = Math.round(z.e * 10) / 10; }); }
  });
  return out;
}
// ---------- 추이 보드: 대시보드의 숫자를 누르면 그 항목의 흐름을 보여줌 ----------
let tbCache = null;
// 보통은 최근 13개월만 읽고, '전체'를 누를 때만 모든 기간을 읽음
async function loadTrendData(full = false) {
  if (tbCache && (tbCache.full || !full) && Date.now() - tbCache.at < 120000) return tbCache;
  const now = new Date(); const mos = Array.from({ length: 13 }, (_, i) => ymd(new Date(now.getFullYear(), now.getMonth() - i, 1)).slice(0, 7));
  const [ds, ms, rw] = await Promise.all([getDocs(full ? collection(db, 'daily') : query(collection(db, 'daily'), where('month', 'in', mos))), getDocs(collection(db, 'dwMonth')), getDocs(collection(db, 'meetWeek')).catch(() => ({ docs: [] }))]);
  const resv = {}; rw.docs.forEach((x) => { const v = x.data(); resv[x.id] = { s: v.resv, f: v.resvFinal, n: v.resvNoShow, c: v.resvCancel }; });
  const days = ds.docs.map((x) => ({ id: x.id, ...x.data() })).filter((x) => x.dw && /^\d{4}-\d{2}-\d{2}$/.test(x.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const months = {}; ms.docs.forEach((x) => { months[x.id] = x.data(); });
  tbCache = { at: Date.now(), days, months, full, resv };
  return tbCache;
}
const ROUTE_GROUPS = [['간판', /간판/, '#3b82f6'], ['검색', /검색|블로그|홈페이지|인터넷|SNS|인스타|카페|유튜브/, '#10b981'], ['소개', /소개/, '#f59e0b']];
function trendMetrics(kpiItems) {
  const sum = (k) => (b) => (b.days.length ? b.days.reduce((a, x) => a + num(x.dw?.[k]), 0) : null);
  const M = {
    fee: { label: '총 매출', unit: '원', money: true, color: '#3b82f6', get: sum('fee') },
    nonpay: { label: '비급여', unit: '원', money: true, color: '#10b981', get: sum('nonpay') },
    claim: { label: '공단 청구액', unit: '원', money: true, color: '#06b6d4', get: sum('claim') },
    copay: { label: '본인부담', unit: '원', money: true, color: '#6366f1', get: sum('copay') },
    uniq: { label: '총 환자 수 (실인원)', unit: '명', color: '#0ea5e9', monthOnly: true, get: (b, ctx) => (ctx.months[b.key]?.patients ?? null) },
    visits: { label: '내원 수 (연인원)', unit: '명', color: '#8b5cf6', get: sum('patients') },
    np: { label: '신환', unit: '명', color: '#f59e0b', get: sum('newPatients') },
    avg: { label: '일평균 내원', unit: '명', color: '#ec4899', dec: true, get: (b) => { const w = b.days.filter((x) => num(x.dw?.fee) || num(x.dw?.patients)); return w.length ? w.reduce((a, x) => a + num(x.dw?.patients), 0) / w.length : null; } },
    routes: { label: '신환 내원경로 (간판·검색·소개)', unit: '명', multi: ROUTE_GROUPS.map(([name, re, color]) => ({ name, color, get: (b) => (b.days.length ? b.days.reduce((a, x) => a + Object.entries(x.dw?.routes || {}).reduce((s, [k, v]) => s + (re.test(k) ? num(v) : 0), 0), 0) : null) })) },
  };
  // 주간 예약 수: 회의 자료에서 입력 (주 초 = 그 주 월요일 오전, 확정 = 다음 주 월요일 오전). 월별은 월요일이 속한 달로 합계
  const rv = (k) => (b, ctx) => { const R = ctx.resv || {}; const has = (v) => v !== undefined && v !== null && v !== '';
    if (b.key.length === 10) return has(R[b.key]?.[k]) ? num(R[b.key][k]) : null;
    const ws = Object.keys(R).filter((w) => w.slice(0, 7) === b.key && has(R[w][k])); return ws.length ? ws.reduce((a, w) => a + num(R[w][k]), 0) : null; };
  M.resv = { label: '주간 예약 수 (주 초 · 총 · 미이행 · 취소)', unit: '건', weekPref: true, multi: [{ name: '주 초', color: '#3b82f6', get: rv('s') }, { name: '총 예약(확정)', color: '#f59e0b', get: rv('f') }, { name: '미이행', color: '#ef4444', get: rv('n') }, { name: '취소', color: '#94a3b8', get: rv('c') }] };
  // 이행률 = (총 예약 − 취소 − 미이행) ÷ 총 예약. 월별은 그 달 주들의 합으로 계산 (세 숫자가 다 적힌 주만)
  const rr = (kind) => (b, ctx) => { const R = ctx.resv || {}; const has = (v) => v !== undefined && v !== null && v !== '';
    const ws = (b.key.length === 10 ? [b.key] : Object.keys(R).filter((w) => w.slice(0, 7) === b.key)).filter((w) => R[w] && has(R[w].f) && has(R[w].c) && has(R[w].n) && num(R[w].f) > 0);
    if (!ws.length) return null; const F = ws.reduce((a, w) => a + num(R[w].f), 0), C = ws.reduce((a, w) => a + num(R[w].c), 0), N = ws.reduce((a, w) => a + num(R[w].n), 0);
    return (kind === 'ok' ? F - C - N : kind === 'c' ? C : N) / F * 100; };
  M.resvRate = { label: '예약 이행률 · 미이행률 · 취소율', unit: '%', dec: true, weekPref: true, multi: [{ name: '이행률', color: '#10b981', get: rr('ok') }, { name: '미이행률', color: '#ef4444', get: rr('n') }, { name: '취소율', color: '#94a3b8', get: rr('c') }] };
  kpiItems.forEach((k) => { M['k:' + k.name] = { label: `${k.cat ? k.cat + ' · ' : ''}${k.name}`, unit: k.by === 'teeth' ? '개' : '건', color: '#8b5cf6', get: (b) => (b.days.length ? kpiCount(b.days, [k])[k.name] || 0 : null) }; });
  return M;
}
function trendBuckets(days, unit, range) {
  const now = new Date(); const wk = (d) => { const x = new Date(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
  const keyOf = unit === 'week' ? (id) => ymd(wk(new Date(id + 'T00:00:00'))) : (id) => id.slice(0, 7);
  const n = { '3m': unit === 'week' ? 13 : 3, '6m': unit === 'week' ? 26 : 6, '1y': unit === 'week' ? 52 : 12 }[range];
  let start;
  if (n) { start = unit === 'week' ? wk(now) : new Date(now.getFullYear(), now.getMonth(), 1); if (unit === 'week') start.setDate(start.getDate() - 7 * (n - 1)); else start.setMonth(start.getMonth() - (n - 1)); }
  else start = days.length ? (unit === 'week' ? wk(new Date(days[0].id + 'T00:00:00')) : new Date(+days[0].id.slice(0, 4), +days[0].id.slice(5, 7) - 1, 1)) : new Date(now.getFullYear(), now.getMonth(), 1);
  const out = []; const d = new Date(start); const endKey = keyOf(ymd(now)); let prevY = null;
  for (let guard = 0; guard < 600; guard++) {
    const key = unit === 'week' ? ymd(d) : ymd(d).slice(0, 7);
    const y = d.getFullYear();
    const label = unit === 'week' ? `${d.getMonth() + 1}/${d.getDate()}` : (prevY !== y && (out.length === 0 || d.getMonth() === 0) ? `${String(y).slice(2)}년 ${d.getMonth() + 1}월` : `${d.getMonth() + 1}월`);
    prevY = y;
    out.push({ key, label, full: unit === 'week' ? `${y}.${d.getMonth() + 1}.${d.getDate()} 주` : `${y}년 ${d.getMonth() + 1}월`, days: [], partial: key === endKey });
    if (key >= endKey) break;
    if (unit === 'week') d.setDate(d.getDate() + 7); else d.setMonth(d.getMonth() + 1);
  }
  const idx = {}; out.forEach((b, i) => { idx[b.key] = i; });
  days.forEach((x) => { const i = idx[keyOf(x.id)]; if (i !== undefined) out[i].days.push(x); });
  return out;
}
const fmtShort = (v, money) => { if (v === null || v === undefined || isNaN(v)) return '-'; if (money) { if (Math.abs(v) >= 1e8) return (v / 1e8).toFixed(2).replace(/\.?0+$/, '') + '억'; if (Math.abs(v) >= 1e4) return comma(Math.round(v / 1e4)) + '만'; } return Math.abs(v) < 100 && v % 1 ? v.toFixed(1) : comma(Math.round(v)); };
const fmtFull = (v, m) => (v === null || v === undefined ? '자료 없음' : (m.dec ? (Math.round(v * 10) / 10).toLocaleString() : comma(Math.round(v))) + m.unit);
function niceStep(raw) { const p = Math.pow(10, Math.floor(Math.log10(raw || 1))); const f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; }

// 보드 하나를 만들어 붙이고, select(metricKey)로 바꿈
function mountTrendBoard(root, kpiItems) {
  const st = { metric: 'fee', range: '6m', unit: 'month', i0: 0, i1: 0, data: null, hover: -1 };
  const METS = trendMetrics(kpiItems);
  root.innerHTML = `<div class="tb">
    <div class="tbHead"><div><p class="eyebrow">TREND</p><h3 class="tbTitle"></h3><p class="tbSub muted sm"></p></div>
      <div class="tbCtl"><div class="chips seg2 tbRange">${[['3m', '3개월'], ['6m', '6개월'], ['1y', '1년'], ['all', '전체']].map(([k, l]) => `<button data-r="${k}">${l}</button>`).join('')}</div>
        <div class="chips seg2 tbUnit"><button data-u="month">월별</button><button data-u="week">주별</button></div>
        <div class="tbZoom"><button data-z="in" title="확대">＋</button><button data-z="out" title="축소">－</button><button data-z="reset" title="전체 보기">⟲</button></div></div></div>
    <div class="tbStats"></div>
    <div class="tbPlot"><svg class="tbSvg"></svg><div class="tbTip"></div></div>
    <div class="tbNav"><i></i></div>
    <p class="tbHint muted sm">그래프에서 마우스 휠(또는 ＋／－)로 확대·축소, 끌어서 옆으로 이동, 두 번 눌러 전체 보기</p>
  </div>`;
  const $ = (q) => root.querySelector(q);
  const svg = $('.tbSvg'), tip = $('.tbTip'), plot = $('.tbPlot');
  const series = () => { const m = METS[st.metric] || METS.fee; return m.multi ? m.multi : [{ name: m.label, color: m.color, get: m.get }]; };
  const compute = () => {
    const m = METS[st.metric] || METS.fee;
    if (m.monthOnly && st.unit === 'week') st.unit = 'month';
    const B = trendBuckets(st.data.days, st.unit, st.range);
    st.B = B; st.S = series().map((s) => ({ ...s, vals: B.map((b) => { const v = s.get(b, st.data); return v === null || v === undefined ? null : num(v); }) }));
    const first = st.S[0].vals.findIndex((v) => v !== null);
    st.i0 = st.range === 'all' && first > 0 ? first : 0; st.i1 = B.length - 1;
  };
  const draw = (anim) => {
    const m = METS[st.metric] || METS.fee; const B = st.B, S = st.S;
    svg.classList.toggle('anim', !!anim);
    $('.tbTitle').innerHTML = `${esc(m.label)}`;
    $('.tbSub').textContent = `${st.unit === 'week' ? '주별' : '월별'} · ${B[st.i0]?.full || ''} ~ ${B[st.i1]?.full || ''}`;
    root.querySelectorAll('[data-r]').forEach((b) => b.classList.toggle('on', b.dataset.r === st.range));
    root.querySelectorAll('[data-u]').forEach((b) => { b.classList.toggle('on', b.dataset.u === st.unit); b.disabled = b.dataset.u === 'week' && !!m.monthOnly; });
    // 통계
    const vis = (s) => s.vals.slice(st.i0, st.i1 + 1);
    if (!m.multi) {
      const v = vis(S[0]); const idx = v.map((x, i) => [x, i + st.i0]).filter((x) => x[0] !== null);
      const done = idx.filter(([, i]) => !B[i].partial);
      const last = idx[idx.length - 1], prev = idx[idx.length - 2];
      const avg = done.length ? done.reduce((a, x) => a + x[0], 0) / done.length : null;
      const pool = done.length ? done : idx; const hi = pool.reduce((a, x) => (!a || x[0] > a[0] ? x : a), null), lo = pool.reduce((a, x) => (!a || x[0] < a[0] ? x : a), null);
      $('.tbStats').innerHTML = idx.length ? `
        <div><span>최근 (${esc(B[last[1]].label)}${B[last[1]].partial ? ' · 진행 중' : ''})</span><b style="color:${m.color}">${fmtFull(last[0], m)}</b>${prev ? chg(last[0], prev[0]) : ''}</div>
        <div><span>기간 평균${done.length < idx.length ? ' <small>(진행 중 제외)</small>' : ''}</span><b>${avg === null ? '-' : fmtFull(avg, m)}</b></div>
        <div><span>최고 · ${esc(B[hi[1]].label)}</span><b>${fmtFull(hi[0], m)}</b></div>
        <div><span>최저 · ${esc(B[lo[1]].label)}</span><b>${fmtFull(lo[0], m)}</b></div>` : '<div><span>이 기간에 올라온 자료가 없어요</span><b>-</b></div>';
    } else {
      $('.tbStats').innerHTML = S.map((s) => { const v = vis(s).filter((x) => x !== null); const tot = v.reduce((a, x) => a + x, 0);
        if (m.unit === '%') { const avg = v.length ? tot / v.length : null; const last = v.length ? v[v.length - 1] : null;   // 비율은 더하지 않고 평균으로
          return `<div><span><i class="dot" style="background:${s.color}"></i>${esc(s.name)} · 기간 평균</span><b style="color:${s.color}">${avg === null ? '-' : avg.toFixed(1) + '%'}</b><small class="muted">최근 ${last === null ? '-' : last.toFixed(1) + '%'}</small></div>`; }
        return `<div><span><i class="dot" style="background:${s.color}"></i>${esc(s.name)} · 기간 합계</span><b style="color:${s.color}">${comma(tot)}${m.unit}</b><small class="muted">평균 ${v.length ? (tot / v.length).toFixed(1) : '-'}${m.unit}</small></div>`; }).join('');
    }
    // 그래프
    const W = Math.max(320, plot.clientWidth), H = Math.max(240, Math.min(360, Math.round(W * 0.38)));
    const P = { l: 56, r: 18, t: 18, b: 30 }, iw = W - P.l - P.r, ih = H - P.t - P.b;
    const n = st.i1 - st.i0 + 1;
    const allV = S.flatMap((s) => vis(s)).filter((x) => x !== null);
    let lo = allV.length ? Math.min(...allV) : 0, hi = allV.length ? Math.max(...allV) : 1;
    if (lo > 0 && lo < hi * 0.35) lo = 0;
    if (hi === lo) { hi = hi ? hi * 1.1 : 1; lo = lo ? lo * 0.9 : 0; }
    const pad = (hi - lo) * 0.12; hi += pad; lo = lo === 0 ? 0 : Math.max(0, lo - pad);
    const step = niceStep((hi - lo) / 4); lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const X = (i) => P.l + (n <= 1 ? iw / 2 : ((i - st.i0) / (n - 1)) * iw), Y = (v) => P.t + ih - ((v - lo) / ((hi - lo) || 1)) * ih;
    let g = `<defs>${S.map((s, k) => `<linearGradient id="tbg${k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity="${m.multi ? 0.12 : 0.28}"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient>`).join('')}</defs>`;
    for (let t = lo; t <= hi + step / 2; t += step) g += `<line class="grid" x1="${P.l}" x2="${W - P.r}" y1="${Y(t)}" y2="${Y(t)}"/><text class="ax" x="${P.l - 8}" y="${Y(t) + 4}" text-anchor="end">${fmtShort(t, m.money)}</text>`;
    const every = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(iw / 58))));
    for (let i = st.i0; i <= st.i1; i++) if ((i - st.i0) % every === 0 || i === st.i1) g += `<text class="ax" x="${X(i)}" y="${H - 8}" text-anchor="middle">${esc(B[i].label)}</text>`;
    S.forEach((s, k) => {
      const pts = []; for (let i = st.i0; i <= st.i1; i++) if (s.vals[i] !== null) pts.push([X(i), Y(s.vals[i]), i]);
      if (!pts.length) return;
      const line = pts.map((p, j) => `${j ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
      if (pts.length > 1) g += `<path d="${line}L${pts[pts.length - 1][0].toFixed(1)},${(P.t + ih).toFixed(1)}L${pts[0][0].toFixed(1)},${(P.t + ih).toFixed(1)}Z" fill="url(#tbg${k})"/>`;
      g += `<path class="ln" d="${line}" stroke="${s.color}" pathLength="1"/>`;
      if (pts.length <= 70) pts.forEach((p) => { g += `<circle class="pt${B[p[2]].partial ? ' partial' : ''}" cx="${p[0]}" cy="${p[1]}" r="${n > 30 ? 2.5 : 4}" stroke="${s.color}" fill="${B[p[2]].partial ? '#fff' : s.color}"/>`; });
    });
    if (!m.multi && allV.length > 1) { const dn = vis(S[0]).filter((x, i) => x !== null && !B[i + st.i0].partial); if (dn.length > 1) { const av = dn.reduce((a, x) => a + x, 0) / dn.length; g += `<line class="avg" x1="${P.l}" x2="${W - P.r}" y1="${Y(av)}" y2="${Y(av)}"/><text class="avgT" x="${W - P.r}" y="${Y(av) - 5}" text-anchor="end">평균 ${fmtShort(av, m.money)}</text>`; } }
    g += `<line class="cross" x1="0" x2="0" y1="${P.t}" y2="${P.t + ih}" style="display:none"/>`;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', W); svg.setAttribute('height', H); svg.innerHTML = g;
    st.geo = { X, P, iw, n, W };
    const total = B.length; const nav = $('.tbNav i'); nav.style.left = `${(st.i0 / total) * 100}%`; nav.style.width = `${(n / total) * 100}%`;
    $('.tbNav').style.display = n < total ? '' : 'none';
  };
  const idxAt = (clientX) => { const r = svg.getBoundingClientRect(); const { P, iw, n, W } = st.geo; const x = ((clientX - r.left) / r.width) * W; return Math.max(st.i0, Math.min(st.i1, Math.round(st.i0 + ((x - P.l) / (iw || 1)) * (n - 1)))); };
  const showTip = (clientX) => {
    const i = idxAt(clientX); const m = METS[st.metric] || METS.fee; const x = st.geo.X(i);
    const cr = svg.querySelector('.cross'); cr.style.display = ''; cr.setAttribute('x1', x); cr.setAttribute('x2', x);
    tip.innerHTML = `<b>${esc(st.B[i].full)}${st.B[i].partial ? ' <small>(진행 중)</small>' : ''}</b>${st.S.map((s) => `<div><i class="dot" style="background:${s.color}"></i>${m.multi ? esc(s.name) + ' ' : ''}<b>${fmtFull(s.vals[i], m)}</b>${i > 0 && s.vals[i - 1] !== null && s.vals[i] !== null ? ' ' + chg(s.vals[i], s.vals[i - 1]) : ''}</div>`).join('')}`;
    const r = svg.getBoundingClientRect(); const px = (x / st.geo.W) * r.width;
    tip.style.display = 'block'; tip.style.left = `${Math.min(Math.max(px - tip.offsetWidth / 2, 0), r.width - tip.offsetWidth)}px`;
  };
  const zoom = (f, center) => {
    const n = st.i1 - st.i0 + 1, total = st.B.length; const c = center ?? (st.i0 + st.i1) / 2;
    let nn = Math.round(n * f); nn = Math.max(Math.min(3, total), Math.min(total, nn)); if (nn === n && f < 1) nn = Math.max(3, n - 1);
    let a = Math.round(c - (c - st.i0) * (nn / n)); a = Math.max(0, Math.min(total - nn, a)); st.i0 = a; st.i1 = a + nn - 1; draw();
  };
  svg.addEventListener('wheel', (e) => { e.preventDefault(); zoom(e.deltaY < 0 ? 0.8 : 1.25, idxAt(e.clientX)); }, { passive: false });
  let drag = null;
  svg.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, i0: st.i0, i1: st.i1 }; svg.setPointerCapture(e.pointerId); });
  svg.addEventListener('pointermove', (e) => {
    if (drag) { const r = svg.getBoundingClientRect(); const per = (st.geo.iw / st.geo.W) * r.width / Math.max(1, st.geo.n - 1); const d = Math.round((drag.x - e.clientX) / per);
      const span = drag.i1 - drag.i0; const a = Math.max(0, Math.min(st.B.length - 1 - span, drag.i0 + d)); if (a !== st.i0) { st.i0 = a; st.i1 = a + span; draw(); } }
    showTip(e.clientX);
  });
  svg.addEventListener('pointerup', () => { drag = null; });
  svg.addEventListener('pointerleave', () => { drag = null; tip.style.display = 'none'; const cr = svg.querySelector('.cross'); if (cr) cr.style.display = 'none'; });
  svg.addEventListener('dblclick', () => { compute(); draw(true); });
  root.querySelectorAll('[data-r]').forEach((b) => b.onclick = async () => { st.range = b.dataset.r; if (st.range === 'all' && !st.data.full) { b.textContent = '불러오는 중…'; st.data = await loadTrendData(true); b.textContent = '전체'; } compute(); draw(true); });
  root.querySelectorAll('[data-u]').forEach((b) => b.onclick = () => { st.unit = b.dataset.u; compute(); draw(true); });
  root.querySelectorAll('[data-z]').forEach((b) => b.onclick = () => { if (b.dataset.z === 'reset') { compute(); draw(true); } else zoom(b.dataset.z === 'in' ? 0.6 : 1.6); });
  let rt; const onR = () => { clearTimeout(rt); rt = setTimeout(() => { if (document.body.contains(root)) draw(); else window.removeEventListener('resize', onR); }, 150); };
  window.addEventListener('resize', onR);
  return {
    async init() { st.data = await loadTrendData(); compute(); draw(true); },
    select(key) { if (!METS[key]) return; st.metric = key; if (METS[key].weekPref) st.unit = 'week'; compute(); draw(true); root.closest('.tbCard')?.classList.remove('flash'); void root.offsetWidth; root.closest('.tbCard')?.classList.add('flash'); },
    get metric() { return st.metric; },
  };
}

// ---------- 면담 신청·날짜 조율 ----------
// meetReqs/{id}: {uid, name, from:'admin'|'staff', topic, options:['YYYY-MM-DDTHH:MM'], turn:'admin'|'staff'(답할 차례), status:'조율 중'|'확정'|'취소'|'완료', chosen, msgs:[{by, text, at}]}
let meetPending = 0;
// 면담 답이 필요한 건수를 몇 분마다 다시 세서 큰 메뉴 탭에 숫자로 보여요 (내용은 안 보이고, 열 때는 PIN)
function paintMeetBadge() {
  const cs = categories();
  document.querySelectorAll('nav [data-cat]').forEach((b) => {
    const c = cs.find((x) => x.key === b.dataset.cat); if (!c) return;
    const n = badgeSum(c); let x = b.querySelector('.catB');
    if (!n) { x?.remove(); return; }
    if (!x) { x = document.createElement('span'); x.className = 'badgeN catB'; b.appendChild(x); }
    x.textContent = n;
  });
}
async function refreshMeetBadge() { if (!me || isCommon()) return; await countMeetPending(); paintMeetBadge(); }
setInterval(() => { if (document.visibilityState === 'visible') refreshMeetBadge().catch(() => {}); }, 3 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshMeetBadge().catch(() => {}); });
async function countMeetPending() {
  try {
    // 관리자·총괄실장: 받는 사람이 없거나(예전 신청) 나에게 온·내가 보낸 신청만 — 팀장·다른 사람에게 간 신청은 그 사람이 답해요
    if (canMeet()) meetPending = (await getDocs(query(collection(db, 'meetReqs'), where('turn', '==', 'admin')))).docs.filter((d) => d.data().status === '조율 중' && (!d.data().toName || d.data().toName === me.name)).length;
    else {
      meetPending = (await getDocs(query(collection(db, 'meetReqs'), where('uid', '==', me.uid)))).docs.filter((d) => d.data().status === '조율 중' && d.data().turn === 'staff').length;
      meetPending += (await getDocs(query(collection(db, 'meetReqs'), where('toName', '==', me.name || '')))).docs.filter((d) => d.data().status === '조율 중' && d.data().turn === 'admin').length;
    }
  } catch (e) { meetPending = 0; }
}
const WD = '일월화수목금토';
const fmtSlot = (v) => { if (!v) return '-'; const d = new Date(v); return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const slotInputs = (n = 3) => `<div class="slotIns">${Array.from({ length: n }, (_, i) => `<input type="datetime-local" class="slotIn" step="600" ${i ? '' : 'required'}>`).join('')}</div>`;
const readSlots = (root) => [...root.querySelectorAll('.slotIn')].map((x) => x.value).filter(Boolean).sort();
async function loadMeetReqs(asLead = false) {
  const q = canMeet() ? collection(db, 'meetReqs') : asLead ? query(collection(db, 'meetReqs'), where('toName', '==', me.name || '-')) : query(collection(db, 'meetReqs'), where('uid', '==', me.uid));
  return (await getDocs(q)).docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.status === b.status ? ((a.chosen || a.options?.[0] || '') < (b.chosen || b.options?.[0] || '') ? -1 : 1) : a.status === '조율 중' ? -1 : 1));
}
// side: 'admin' | 'staff' — 이 화면을 보는 쪽
function reqCard(r, side) {
  const mine = r.turn === side && r.status === '조율 중';
  const selfWait = r.self && !r.selfDone && r.status === '조율 중'; // 셀프체크를 먼저 써야 하는 요청
  const toLbl = r.toName ? `${esc(r.toName)}님` : '';
  const who = side === 'admin' || side === 'view' ? `<b>${esc(r.name)}</b>${r.from === 'admin' ? ` <small class="muted">← ${esc(byLbl(r))} 요청</small>` : toLbl ? ` <small class="muted">→ ${toLbl}께 신청</small>` : ''}`
    : (r.from === 'admin' ? `<b>${esc(byLbl(r))}</b>이 요청한 면담` : `내가 ${toLbl ? `<b>${toLbl}</b>께 ` : ''}신청한 면담`);
  const head = `<div class="row between"><div>${who} <span class="tag ${r.status === '확정' ? 'st-ok' : 'st-ing'}">${r.status === '확정' ? '확정' : selfWait ? (side === 'staff' ? '셀프체크 먼저' : '셀프체크 기다리는 중') : side === 'view' ? (r.turn === 'admin' ? '면담하는 사람 답 필요' : '직원 답 기다리는 중') : mine ? '내 답 필요' : '답 기다리는 중'}</span>
    ${r.self ? `<small class="muted">📝 셀프체크 ${r.selfDone ? '받음' : '보냄'}</small>` : ''}
    <small class="muted">${r.from === 'admin' ? '요청 받음' : '직원 신청'}</small></div></div>`;
  const topic = r.topic ? `<p class="sm">📝 ${esc(r.topic)}</p>` : '';
  const msgs = (r.msgs || []).length ? `<div class="reqMsgs">${r.msgs.map((m) => `<div class="sm"><b>${esc(m.by)}</b> ${esc(m.text)}</div>`).join('')}</div>` : '';
  let body = '';
  if (side === 'view') body = r.status === '확정' ? `<p class="reqWhen">📅 ${fmtSlot(r.chosen)}</p>` : `<p class="sm muted">제안된 시간: ${(r.options || []).map(fmtSlot).join(' · ')}</p>`;
  else if (selfWait) body = side === 'staff'
    ? `<p class="sm">📝 ${esc(byLbl(r))}이 면담 전 셀프체크를 보냈어요. <b>아래 셀프체크를 먼저 써 주세요.</b> 저장하면 면담 시간을 정할 수 있어요.</p><div class="row"><button class="sm primary" onclick="document.getElementById('selfSec')?.scrollIntoView({behavior:'smooth'})">셀프체크 쓰러 가기</button></div>`
    : `<p class="sm muted">직원이 셀프체크를 쓰면 시간을 잡아요.${(r.options || []).length ? ` 제안한 시간: ${r.options.map(fmtSlot).join(' · ')}` : ' 시간은 직원이 셀프체크 후 제안해요.'}</p><div class="row"><button class="ghost sm" data-rq-cancel="${r.id}">취소</button></div>`;
  else if (r.status === '확정') body = `<p class="reqWhen">📅 ${fmtSlot(r.chosen)}</p>
    <div class="row">${side === 'admin' ? (canMeetAny() ? `<button class="sm primary" data-rq-rec="${r.id}">면담 기록하기</button>` : `<button class="sm primary" data-rq-done="${r.id}">면담 마쳤어요</button>`) : ''}<button class="ghost sm" data-rq-cancel="${r.id}">취소</button></div>`;
  else if (mine && !(r.options || []).length) body = `<p class="sm">면담 가능한 시간을 1~3개 보내 주세요.</p>
    <div class="reqOther" id="other_${r.id}">${slotInputs()}<input class="reqNote" placeholder="한마디 (선택)"><div class="row"><button class="sm primary" data-rq-send="${r.id}">시간 보내기</button><button class="ghost sm" data-rq-cancel="${r.id}">취소</button></div></div>`;
  else if (mine) body = `<p class="sm">가능한 시간을 하나 고르거나, 다른 시간을 제안해 주세요.</p>
    <div class="slotPick">${(r.options || []).map((o, i) => `<label class="chk"><input type="radio" name="pick_${r.id}" value="${esc(o)}" ${i ? '' : 'checked'}> ${fmtSlot(o)}</label>`).join('')}</div>
    <div class="row"><button class="sm primary" data-rq-ok="${r.id}">이 시간으로 확정</button><button class="ghost sm" data-rq-other="${r.id}">다른 시간 제안</button><button class="ghost sm" data-rq-cancel="${r.id}">취소</button></div>
    <div class="reqOther hide" id="other_${r.id}">${slotInputs()}<input class="reqNote" placeholder="한마디 (선택)"><button class="sm" data-rq-send="${r.id}">제안 보내기</button></div>`;
  else body = `<p class="sm muted">${(r.options || []).length ? '제안한 시간: ' + r.options.map(fmtSlot).join(' · ') : '직원이 면담 가능한 시간을 보낼 차례예요.'}</p><div class="row"><button class="ghost sm" data-rq-cancel="${r.id}">취소</button></div>`;
  return `<div class="card reqCard ${mine ? 'need' : ''}">${head}${topic}${msgs}${body}</div>`;
}
function bindReqCards(list, side, again) {
  const name = me.name || (side === 'admin' ? '원장님' : '');
  const find = (id) => list.find((x) => x.id === id);
  const upd = async (id, data, msg) => {
    const r = find(id); const msgs = [...(r.msgs || [])]; if (msg) msgs.push({ by: name, text: msg, at: new Date().toISOString() });
    await updateDoc(doc(db, 'meetReqs', id), { ...data, msgs, updatedAt: serverTimestamp() });
    if ((data.turn === 'admin' && r.uid === me.uid) || (r.uid !== me.uid && (data.turn === 'staff' || data.status === '확정'))) pushReq('meet', id);
    await countMeetPending(); again();
  };
  $app.querySelectorAll('[data-rq-ok]').forEach((b) => b.onclick = () => { const id = b.dataset.rqOk; const v = $app.querySelector(`input[name="pick_${id}"]:checked`)?.value; if (!v) return toast('시간을 골라 주세요'); upd(id, { status: '확정', chosen: v, turn: '' }, `${fmtSlot(v)}로 확정했어요`).then(() => toast('확정했어요')); });
  $app.querySelectorAll('[data-rq-other]').forEach((b) => b.onclick = () => document.getElementById('other_' + b.dataset.rqOther).classList.toggle('hide'));
  $app.querySelectorAll('[data-rq-send]').forEach((b) => b.onclick = () => { const id = b.dataset.rqSend; const box = document.getElementById('other_' + id); const sl = readSlots(box); if (!sl.length) return toast('시간을 하나 이상 넣어 주세요');
    const note = box.querySelector('.reqNote').value.trim(); upd(id, { options: sl, turn: side === 'admin' ? 'staff' : 'admin' }, `${(find(id).options || []).length ? '다른 시간을 제안했어요' : '면담 가능한 시간을 보냈어요'}: ${sl.map(fmtSlot).join(', ')}${note ? ' — ' + note : ''}`).then(() => toast('제안을 보냈어요')); });
  $app.querySelectorAll('[data-rq-cancel]').forEach((b) => b.onclick = () => { const why = prompt('면담을 취소할까요? 이유를 적어 주세요 (선택)', ''); if (why === null) return; upd(b.dataset.rqCancel, { status: '취소', turn: '' }, `취소했어요${why ? ': ' + why : ''}`).then(() => toast('취소했어요')); });
  $app.querySelectorAll('[data-rq-done]').forEach((b) => b.onclick = () => upd(b.dataset.rqDone, { status: '완료', turn: '' }, '면담을 마쳤어요').then(() => toast('면담 완료로 표시했어요')));
  $app.querySelectorAll('[data-rq-rec]').forEach((b) => b.onclick = () => { const r = find(b.dataset.rqRec); go('meet1', { write: r.uid, date: (r.chosen || '').slice(0, 10), req: r.id }); });
}
// 새 요청 만들기 (관리자: 직원 골라서 / 직원: 원장님께)
function reqFormHtml(targets, bosses = []) {
  return `<div class="card reqNew hide" id="reqNew"><h4>${targets ? '📨 면담 요청 보내기' : '📨 면담 신청하기'}</h4>
    ${targets ? '' : `<label>누구와 면담할까요?<select id="rqTo"><option value="">고르세요</option>${bosses.map((b) => `<option value="${esc(b.name)}">${esc(b.name)} · ${esc(b.title)}</option>`).join('')}</select></label>`}
    ${targets ? `<label>직원<select id="rqWho"><option value="">고르세요</option>${targets.filter((x) => x.status === 'active').map((x) => `<option value="${x.uid}">${esc(x.name)}</option>`).join('')}</select></label>` : ''}
    <label>${targets ? '이야기하고 싶은 것' : '면담을 신청하는 이유'} <small class="muted">(${targets ? '선택' : '받는 사람과 관리자·총괄실장만 봐요'})</small>${targets ? '<input id="rqTopic" placeholder="예: 1개월 면담, 요즘 근무 이야기">' : '<textarea id="rqTopic" rows="3" placeholder="예: 업무 고민이 있어요, 근무 시간 조정을 상의하고 싶어요"></textarea>'}</label>
    ${targets ? `<div id="rqSelfBox" class="hide soft card">
      <label class="chk"><input type="checkbox" id="rqSelfOn" checked> <b>📝 셀프체크 함께 보내기</b> <small class="muted">직원이 먼저 셀프체크를 쓰고 면담 시간을 정해요</small></label>
      <div id="rqSelfEd"><label>양식 <small class="muted">(직급·연차로 자동으로 골라져요)</small><select id="rqTpl">${Object.entries(MEET_TPL).map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('')}</select></label>
        <label>업무 체크 항목 <small class="muted">한 줄에 하나씩 · 고치거나 지우거나 더해도 돼요</small><textarea id="rqItems" rows="8"></textarea></label>
        <p class="muted sm">만족도(1~5)와 좋았던 점·힘든 점·바라는 점 질문은 항상 같이 가요.</p></div></div>` : ''}
    <label>가능한 시간 <small class="muted">(${targets ? '선택 · 비워 두면 직원이 셀프체크를 쓴 뒤 시간을 보내요' : '1~3개'})</small>${slotInputs()}</label>
    <div class="row"><button class="primary sm" id="rqSend">보내기</button><button class="ghost sm" id="rqClose">닫기</button></div></div>`;
}
function bindReqForm(targets, again) {
  document.getElementById('rqClose').onclick = () => document.getElementById('reqNew').classList.add('hide');
  if (targets) {
    const sel = document.getElementById('rqWho'), box = document.getElementById('rqSelfBox'), tplS = document.getElementById('rqTpl'), items = document.getElementById('rqItems');
    const fill = () => { items.value = tplSkills(tplS.value).map(([, l]) => l).join('\n'); };
    const pick = () => { const p = targets.find((x) => x.uid === sel.value); box.classList.toggle('hide', !p); if (p) { tplS.value = tplFor(p); fill(); } };
    sel.onchange = pick; tplS.onchange = fill; pick();
    document.getElementById('rqSelfOn').onchange = (e) => document.getElementById('rqSelfEd').classList.toggle('hide', !e.target.checked);
  }
  document.getElementById('rqSend').onclick = async () => {
    const box = document.getElementById('reqNew'); const sl = readSlots(box);
    const uid = targets ? document.getElementById('rqWho').value : me.uid;
    const selfOn = !!targets && document.getElementById('rqSelfOn').checked;
    const items = selfOn ? document.getElementById('rqItems').value.split('\n').map((x) => x.trim()).filter(Boolean) : [];
    if (!uid) return toast('직원을 골라 주세요'); if (!sl.length && !selfOn) return toast('가능한 시간을 하나 이상 넣어 주세요');
    const toName = targets ? me.name : document.getElementById('rqTo').value;
    if (!toName) return toast('누구와 면담할지 골라 주세요');
    if (!targets && !document.getElementById('rqTopic').value.trim()) return toast('면담을 신청하는 이유를 적어 주세요');
    const p = targets ? targets.find((x) => x.uid === uid) : me;
    try {
      const mref = await addDoc(collection(db, 'meetReqs'), { uid, name: p?.name || '', from: targets ? 'admin' : 'staff', topic: document.getElementById('rqTopic').value.trim(), options: sl, turn: targets ? 'staff' : 'admin', status: '조율 중', msgs: [], at: serverTimestamp(), by: me.name, byName: me.name, toName,
        ...(selfOn ? { self: { tpl: document.getElementById('rqTpl').value, items }, selfDone: false } : {}) });
      pushReq('meet', mref.id);
      toast(targets ? '면담 요청을 보냈어요' : '면담을 신청했어요'); await countMeetPending(); again();
    } catch (e) { console.error(e); alert('보내지 못했어요: ' + (e.code || e.message)); }
  };
}

// ---------- 면담 기록 ----------
// 지금은 관리자만. 나중에 총괄실장·팀장에게 열 때는 canMeet와 보안 규칙의 canMeet()만 바꾸면 됨
const canMeet = () => me?.role === 'admin' || me?.role === 'chief';
// 팀장: 자기 팀원 면담 요청·기록 (자기가 쓴 기록만 봐요. 팀장 기록은 총괄실장·관리자도 봐요)
const isMeetLead = () => me?.role === 'leader';
const canMeetAny = () => canMeet() || isMeetLead();
// 이번 분기 시작일 (1·4·7·10월 1일)
const quarterStart = (d = new Date()) => `${d.getFullYear()}-${pad(Math.floor(d.getMonth() / 3) * 3 + 1)}-01`;
const quarterLabel = (d = new Date()) => { const q = Math.floor(d.getMonth() / 3); return `${q * 3 + 1}~${q * 3 + 3}월`; };
const meetQuery = () => me.role === 'admin' ? collection(db, 'meetings') : me.role === 'chief' ? query(collection(db, 'meetings'), where('pid', '!=', me.uid)) : query(collection(db, 'meetings'), where('byUid', '==', me.uid));
// 면담 받는 사람 후보(조직도): 관리자(대표원장·경영실장), 총괄실장, 내 소속 위로 올라가며 팀장
function meetBosses(org, myName) {
  const groups = org?.groups || []; const byId = Object.fromEntries(groups.map((g) => [g.id, g]));
  const out = []; const add = (m, g) => { const n = (m.name || '').trim(); if (n && n !== myName && !out.some((x) => x.name === n)) out.push({ name: n, title: (m.title || '').trim() || g.name }); };
  groups.forEach((g) => (g.members || []).forEach((m) => { const t = m.title || ''; if (/대표/.test(t) || (/경영/.test(g.name) && /장$/.test(t)) || /총괄/.test(t)) add(m, g); }));
  let mine = groups.find((g) => (g.members || []).some((m) => (m.name || '').trim() === myName));
  for (let g = mine; g; g = byId[g.parent]) (g.members || []).forEach((m) => { if (/팀장$/.test((m.title || '').trim())) add(m, g); });
  return out;
}
// 면담한 사람 후보: 조직도에서 원장·실장·팀장
const meetHosts = (org) => (org?.groups || []).flatMap((g) => (g.members || []).filter((m) => /원장|실장|팀장/.test(m.title || '') || g.doctor).map((m) => ({ name: (m.name || '').trim(), title: (m.title || '').trim() }))).filter((x) => x.name);
const byLbl = (r) => (r.byName ? `${r.byName}님` : '원장님');
// 1년차 역량(진료팀 임상 지식 허브 '연차별 역량로드맵' 1년차 기준)
const MEET_SKILLS = [
  ['open', '오픈·마감 루틴'], ['place', '기구·재료 위치'], ['prep', '술식별 진료 준비'], ['suction', '석션·견인'],
  ['assist', '기본 어시스트 (재료 전달)'], ['steril', '소독·멸균 흐름'], ['xray', 'PA·구내사진 촬영'], ['chart', '차팅·인계·주의사항 안내'],
];
// 면담 양식: 입사 3개월까지는 공통(온보딩), 그 뒤로는 보직·총 경력에 따라
// 진료팀 양식은 진료팀 시트의 엔트리(1~2)·주니어(3~6)·시니어(7~)·진료팀장 역량 기준을 따름
const SK_ONB_CLIN = MEET_SKILLS;
const MEET_TPL = {
  onb_clin: { label: '입사 3개월 · 진료팀', guide: 'onb', skills: SK_ONB_CLIN },
  onb_desk: { label: '입사 3개월 · 고객지원팀', guide: 'onb', skills: [['phone', '전화·접수 응대'], ['resv', '예약 프로그램 사용 (잡기·변경)'], ['pay', '수납·보험 기본 구분'], ['consent', '동의서·주의사항 안내'], ['handoff', '진료실과 인계·소통'], ['privacy', '개인정보·차트 보안'], ['rule', '병원 규정·근무 루틴']] },
  onb_support: { label: '입사 3개월 · 진료지원팀', guide: 'onb', skills: [['ivprep', '정맥라인 준비물·확보 보조'], ['sedmon', '수면진료 모니터링 장비 사용'], ['emerg', '응급카트·약품 위치와 점검'], ['steril', '소독·감염 관리 흐름'], ['deskhelp', '데스크 업무 보조'], ['handoff', '진료실과 인계·소통'], ['rule', '병원 규정·근무 루틴']] },
  onb_chief: { label: '입사 3개월 · 총괄실장', guide: 'onb', skills: [['people', '직원별 업무·성향 파악'], ['system', '근무표·연차·운영 프로그램'], ['flow', '진료실·데스크 흐름 파악'], ['data', '매출·예약 등 경영 지표 이해'], ['rule', '병원 규정·원장 기대 업무']] },
  clin1: { label: '진료팀 · 엔트리 (1~2년차)', guide: ['요즘 혼자 할 수 있게 된 일, 아직 불안한 일은?', '스케일링·보존·근관·인상 중 가장 자신 있는 것과 연습이 필요한 것은?', '실수했을 때 바로 보고할 수 있는 분위기인가요?', '다음 단계(임플란트·외과·치주·진정 보조)를 위해 무엇을 먼저 해 볼까요?'],
    skills: [['scaling', '스케일링 독립 수행'], ['restoendo', '레진·근관 기본 어시스트'], ['imp', '알지네이트·실리콘 인상, 일반 스캔'], ['postop', '술후 주의사항 설명'], ['closing', '준비부터 정리·차팅·인계까지 마감'], ['infect', '기구 재처리·멸균 기록'], ['study', '주 1회 학습·피드백 반영']] },
  clin3: { label: '진료팀 · 주니어 (3~6년차)', guide: ['요즘 가장 보람 있었던 진료, 어려웠던 진료는?', '후배를 가르치면서 힘든 점은? 우리 매뉴얼로 충분한가요?', '상담 보조나 디지털(스캔·3D) 중 더 키우고 싶은 분야는?', '1~2년 뒤 어떤 역할을 하고 싶나요? (전문 분야 / 리더)'],
    skills: [['surgery', '임플란트·외과·치주·진정 준비와 보조'], ['digital', '구강스캐너·디지털 장비 활용'], ['consult', '치료 계획·비용 설명 보조'], ['mentor', '엔트리 연차 교육·멘토링'], ['stock', '재료 파악·발주 요청'], ['complain', '컴플레인 초기 응대']] },
  clin7: { label: '진료팀 · 시니어 (7년차 이상)', guide: ['요즘 일에서 가장 에너지를 얻는 것과 빼앗기는 것은?', '진료실 운영에서 바꾸고 싶은 한 가지는?', '후배 성장에 대해 원장님이 도와줬으면 하는 것은?', '앞으로의 방향: 팀장 트랙 / 전문가 트랙 중 어느 쪽인가요?'],
    skills: [['arrange', '복수 체어·돌발상황 조정 (어레인지)'], ['coach', '주니어 멘토링·코칭'], ['consult', '고관여 치료 상담·동의율'], ['complain', '컴플레인 해결·재발 방지'], ['sop', '프로토콜·매뉴얼 표준화'], ['revenue', '비급여·신환 유치 기여']] },
  leader: { label: '진료팀 팀장', guide: ['팀원 한 명씩 요즘 상태는 어떤가요? 걱정되는 사람은?', '팀 성과·인센티브에 대해 팀원들 반응은? 배분에서 어려운 점은?', '대기시간·예약 부도·재고 중 지금 가장 큰 문제는?', '팀장으로서 혼자 감당하기 버거운 일, 원장님께 바라는 지원은?'],
    skills: [['grow', '팀원 역량 강화·교육 이수 관리'], ['oneone', '팀원 1:1 면담·피드백'], ['backup', '백업 체계·매뉴얼화'], ['chair', '체어타임·대기시간 관리'], ['noshow', '예약 부도 관리'], ['stock', '재료 재고·로스 관리'], ['quality', '컴플레인·진료 프로토콜 준수']] },
  desk: { label: '고객지원팀 · 데스크', guide: ['요즘 환자 응대에서 가장 힘든 상황은? (전화·대기·수납)', '예약 부도·변경을 줄이려면 무엇이 필요할까요?', '진료실과 인계할 때 자주 생기는 문제는?', '데스크 업무에서 없애거나 바꾸고 싶은 일은?'],
    skills: [['phone', '전화·접수·대기 안내'], ['resv', '예약 관리 (부도·변경·리콜)'], ['pay', '수납·보험 청구 정확성'], ['complain', '컴플레인 초기 대응'], ['handoff', '진료실과 인계'], ['privacy', '개인정보·차트 보안']] },
  coord: { label: '고객지원팀 · 코디네이터', guide: ['최근 상담에서 잘된 것과 아쉬웠던 것은?', '환자가 망설일 때 주로 어떤 이유인가요? 우리가 바꿀 수 있는 건?', '원장님 진단과 상담 내용이 잘 이어지고 있나요?', '상담 자료·도구 중 있었으면 하는 것은?'],
    skills: [['knowledge', '진료 지식·시각 자료 활용'], ['comm', '환자 요구 파악과 눈높이 설명'], ['value', '우리 병원만의 가치 전달'], ['record', '상담 일지·환자 관리 기록'], ['team', '원장·진료실과 한 목소리로 인계'], ['follow', '미결정 환자 후속 연락']] },
  support: { label: '진료지원팀 (간호조무사)', guide: ['정맥라인·수면진료에서 불안하거나 위험하다고 느낀 순간은?', '응급 대비(약품·장비 점검)는 잘 되고 있나요?', '데스크 보조와 진료 지원 사이에서 업무가 겹치거나 빠지는 건?', '더 배우고 싶은 것은?'],
    skills: [['iv', '정맥라인 확보·관리'], ['sedation', '수면진료 준비·모니터링·회복'], ['emerg', '응급 대비 점검 (약품·장비)'], ['infect', '감염 관리'], ['deskhelp', '데스크 업무 보조'], ['handoff', '진료실·데스크와 소통']] },
  chief: { label: '총괄실장', guide: ['요즘 직원들 분위기는? 걱정되는 사람이나 관계는?', '근무표·연차·인력 배치에서 가장 어려운 점은?', '이번 분기 경영 지표(매출·예약·재고) 중 신경 쓰이는 것은?', '원장님께 더 위임받고 싶은 일, 반대로 넘기고 싶은 일은?', '본인의 컨디션과 성장 — 지치지 않았나요?'],
    skills: [['staff', '인력 배치·근무표·연차 운영'], ['edu', '교육·면담 체계 운영'], ['conflict', '팀 간 조율·갈등 관리'], ['patient', '환자 경험·컴플레인 관리'], ['kpi', '경영 지표 관리'], ['report', '원장 보고·소통']] },
};
const POST_GRP = { '진료팀 팀장': 'clin', '진료팀 팀원': 'clin', '고객지원팀 데스크': 'desk', '고객지원팀 코디네이터': 'desk', '진료지원팀': 'support', '총괄실장': 'chief' };
function tplFor(p, onDate = today()) {
  const post = postOf(p);
  if (p?.hireDate && onDate < addMon(p.hireDate, 3)) return 'onb_' + (POST_GRP[post] || 'clin');
  if (post === '진료팀 팀장') return 'leader';
  if (post === '고객지원팀 데스크') return 'desk';
  if (post === '고객지원팀 코디네이터') return 'coord';
  if (post === '진료지원팀') return 'support';
  if (post === '총괄실장') return 'chief';
  const cm = careerMonths(p);
  return cm < 24 ? 'clin1' : cm < 72 ? 'clin3' : 'clin7';   // 1~2년차 = 만 2년 전, 3~6년차 = 만 6년 전, 7년차부터 시니어
}
const tplSkills = (k) => MEET_TPL[k]?.skills || MEET_SKILLS;
// 셀프체크 업무 항목: 원장님이 요청 때 고쳐 보낸 항목(items: 글 목록)이 있으면 그것, 없으면 양식 기본
const skillsOf = (sf) => (sf?.items?.length ? sf.items.map((l, i) => ['q' + i, l]) : tplSkills(sf?.tpl));
const MEET_LV = [['ok', '혼자 할 수 있어요', '#16a34a'], ['help', '도움받으면 돼요', '#d97706'], ['hard', '아직 어려워요', '#dc2626']];
// 입사 3개월이 지난 직원(신입 양식이 아닌 경우)은 표현을 바꿔요. 저장 값(ok/help/hard)은 같아요
const MEET_LV2 = [['ok', '잘 되고 있어요', '#16a34a'], ['help', '보완이 필요해요', '#d97706'], ['hard', '어려움이 있어요', '#dc2626']];
const isOnbTpl = (k) => !k || String(k).startsWith('onb_');
const lvFor = (k) => (isOnbTpl(k) ? MEET_LV : MEET_LV2);
const adaptQ = (k) => (isOnbTpl(k) ? ['요즘 적응은 어때요?', '1 힘들어요 ~ 5 아주 잘 지내요', '적응도'] : ['요즘 일의 만족도는 어때요?', '1 많이 힘들어요 ~ 5 아주 만족해요', '만족도']);
const MEET_KINDS = ['1주', '1개월', '3개월(수습 종료)', '6개월', '정기', '수시'];
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return ymd(x); };
const addMon = (d, n) => { const x = new Date(d + 'T00:00:00'); x.setMonth(x.getMonth() + n); return ymd(x); };
const dday = (d) => { const n = Math.round((new Date(d + 'T00:00:00') - new Date(today() + 'T00:00:00')) / 864e5); return n === 0 ? '오늘' : n > 0 ? `D-${n}` : `${-n}일 지남`; };
// 다음 면담: 입사 6개월까지는 1주·1개월·3개월·6개월, 그 뒤로는 마지막 면담 + 주기
function nextMeet(p, list, cycle) {
  const mine = list.filter((m) => m.pid === p.uid).sort((a, b) => (a.date < b.date ? -1 : 1));
  const last = mine[mine.length - 1];
  const h = p.hireDate;
  if (h && h <= today() && addMon(h, 7) > today()) {
    const fixed = [['1주', addDays(h, 7)], ['1개월', addMon(h, 1)], ['3개월(수습 종료)', addMon(h, 3)], ['6개월', addMon(h, 6)]];
    const left = fixed.filter(([k, d]) => !mine.some((m) => m.kind === k) && (!last || d > last.date));
    // 놓친 단계는 건너뛰고, 이미 지났거나 2주 안인 것 중 가장 최근 단계를 다음 면담으로
    const due = left.filter(([, d]) => d <= addDays(today(), 14)).pop() || left[0];
    if (due) return { kind: due[0], date: due[1], last };
  }
  if (!last) return { kind: '정기', date: today(), last, none: true };
  return { kind: '정기', date: addMon(last.date, cycle), last };
}
async function loadMeetTargets() {
  const people = await loadPeople();
  return people.filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사' && !['admin', 'doctor'].includes(p.role) && p.uid !== me.uid);   // 총괄실장은 자기 면담 기록은 못 봐요
}
async function renderMeet1() {
  const [targets, ms, conf, reqs] = await Promise.all([loadMeetTargets(), getDocs(meetQuery()), getDoc(doc(db, 'settings', 'meetConf')), loadMeetReqs(isMeetLead())]);
  const list = ms.docs.map((d) => ({ id: d.id, ...d.data() }));
  const cycle = conf.exists() ? num(conf.data().cycle) || 6 : 6;
  if (sub?.write !== undefined) return renderMeetForm(targets, list, sub.write, sub.edit);
  if (sub?.pid) return renderMeetPerson(targets, list, sub.pid, cycle);
  const rows = targets.map((p) => ({ p, ...nextMeet(p, list, cycle), cnt: list.filter((m) => m.pid === p.uid).length })).sort((a, b) => (a.date < b.date ? -1 : 1));
  const soon = rows.filter((r) => !r.none && r.date <= addDays(today(), 30));
  const openReqs = reqs.filter((r) => ['조율 중', '확정'].includes(r.status));
  const firsts = rows.filter((r) => r.none);
  const q0 = quarterStart(); const doneQ = new Set(list.filter((m) => (m.date || '') >= q0).map((m) => m.pid));
  const leftQ = targets.filter((p) => p.status === 'active' && !doneQ.has(p.uid));
  shell(`
    <div class="row between"><div><p class="eyebrow">ONE-ON-ONE</p><h1>🗣️ 면담 기록${isMeetLead() ? ` <small class="muted">${esc(me.team || '')}</small>` : ''}</h1></div>
      <div class="row">${me.role === 'admin' ? `<label class="sm">정기 면담 주기 <select id="cyc">${[3, 6, 12].map((n) => `<option value="${n}" ${n === cycle ? 'selected' : ''}>${n}개월</option>`).join('')}</select></label>` : ''}
      <button class="primary" id="newM">+ 면담 기록하기</button></div></div>
    <section class="card ${leftQ.length ? 'need' : ''}"><h3>📌 이번 분기(${quarterLabel()}) 면담 <small class="muted">${targets.length - leftQ.length}/${targets.length}명 완료</small></h3>
      ${leftQ.length ? `<p class="sm">아직 이번 분기 면담 기록이 없는 ${isMeetLead() ? '팀원' : '직원'}: ${leftQ.map((p) => `<a href="#" data-w="${p.uid}" data-k="정기"><b>${esc(p.name)}</b></a>`).join(', ')}</p>
        <p class="muted sm">분기마다 한 번씩은 이야기 나눠 주세요. 이름을 누르면 바로 기록할 수 있어요.${isMeetLead() ? ' (내가 쓴 기록으로 세요)' : ''}</p>` : '<p class="sm">✅ 이번 분기 면담을 모두 했어요.</p>'}</section>
    <p class="muted sm">${isMeetLead() ? '내가 쓴 면담 기록은 <b>나와 총괄실장·관리자</b>가 봐요.' : me.role === 'chief' ? '면담 기록은 관리자와 총괄실장이 봐요. 팀장이 쓴 기록도 여기에 함께 보여요.' : '면담 기록은 관리자와 총괄실장이 봐요. 팀장이 쓴 기록도 여기에 함께 보여요.'} 직원에게는 <b>합의한 목표</b>만 '내 면담'에 보여요. 신입은 입사일 기준 1주·1개월·3개월(수습 종료)·6개월에, 그 뒤로는 ${cycle}개월마다 면담 알림이 떠요.</p>
    <section class="card"><div class="row between"><h3>📨 면담 신청·조율</h3><button class="sm" id="rqOpen">+ 면담 요청 보내기</button></div>
      ${reqFormHtml(targets)}
      ${openReqs.length ? openReqs.map((r) => reqCard(r, 'admin')).join('') : '<p class="muted sm">진행 중인 신청이 없어요. 직원이 \'내 면담\'에서 신청하면 여기에 떠요.</p>'}</section>
    <section class="card"><h3>📅 다가오는 면담 <small class="muted">(30일 안 · 지난 것 포함)</small></h3>
      ${firsts.length ? `<p class="sm">📝 <b>아직 앱에 면담 기록이 없는 직원 ${firsts.length}명</b>: ${firsts.map((r) => `<a href="#" data-w="${r.p.uid}" data-k="정기">${esc(r.p.name)}</a>`).join(', ')} — 가장 최근에 했던 면담을 날짜와 함께 기록해 두면 다음 면담 날짜가 자동으로 잡혀요.</p>` : ''}
      ${soon.length ? `<div class="tbl"><table class="mt"><tr><th>직원</th><th>면담</th><th>예정일</th><th></th><th>지난 면담</th><th></th></tr>
      ${soon.map((r) => `<tr><td><b>${esc(r.p.name)}</b> <small class="muted">${esc(r.p.team || r.p.dept || '')}</small></td><td>${esc(r.kind)}</td><td>${r.date}</td>
        <td>${r.none ? '<span class="muted">첫 기록 필요</span>' : `<span class="${r.date < today() ? 'bad' : r.date <= addDays(today(), 7) ? 'accent' : 'muted'}">${dday(r.date)}</span>`}</td><td>${r.last ? r.last.date : '<span class="muted">없음</span>'}</td>
        <td><button class="sm" data-w="${r.p.uid}" data-k="${esc(r.kind)}">기록하기</button></td></tr>`).join('')}</table></div>` : '<p class="muted">한 달 안에 예정된 면담이 없어요.</p>'}</section>
    <details class="card"><summary><b>📋 면담 양식 모아 보기</b> <small class="muted">(${Object.keys(MEET_TPL).length}개 · 셀프체크 항목과 질문 가이드)</small></summary>
      <p class="muted sm">양식은 직원 명부의 입사일·보직·총 경력으로 자동으로 골라지고, 면담 기록할 때 바꿀 수도 있어요.</p>
      ${Object.keys(MEET_TPL).map((k) => `<div class="tplBox"><h4>${esc(MEET_TPL[k].label)}</h4>${tplPreview(k, false)}${guideOnly(k).replace(' open>', '>')}</div>`).join('')}</details>
    <section class="card"><h3>👥 직원별 면담</h3>${targets.some((x) => !x.post) ? `<p class="sm bad">보직이 비어 있는 직원 ${targets.filter((x) => !x.post).length}명: ${targets.filter((x) => !x.post).map((x) => esc(x.name)).join(', ')} — 직원 명부에서 보직과 입사 전 경력을 넣으면 면담 양식이 맞게 골라져요.</p>` : ''}<div class="tbl"><table class="mt"><tr><th>직원</th><th>면담 양식</th><th>입사일</th><th>면담 횟수</th><th>지난 면담</th><th>다음 면담</th></tr>
      ${rows.map((r) => `<tr class="clickRow" data-p="${r.p.uid}"><td><b>${esc(r.p.name)}</b> <small class="muted">${esc(r.p.team || r.p.dept || '')}</small></td><td><small>${esc(MEET_TPL[tplFor(r.p)]?.label || '')}</small><br><small class="muted">총 경력 ${ymStr(careerMonths(r.p))}</small></td><td>${esc(r.p.hireDate || '-')} <small class="muted">${tenure(r.p.hireDate)}</small></td>
        <td>${r.cnt}회</td><td>${r.last ? `${r.last.date} <small class="muted">${esc(r.last.kind)}</small>` : '-'}</td><td>${r.none ? '<span class="muted">기록이 쌓이면 계산돼요</span>' : `${r.date} <small class="muted">${esc(r.kind)} · ${dday(r.date)}</small>`}</td></tr>`).join('')}</table></div>
      <p class="muted sm">이름을 누르면 그 직원의 면담 기록과 셀프체크를 볼 수 있어요. 예전에 했던 면담도 날짜를 넣어 기록해 두면 이어서 관리돼요.</p></section>`);
  document.getElementById('newM').onclick = () => go('meet1', { write: '' });
  document.getElementById('rqOpen').onclick = () => document.getElementById('reqNew').classList.toggle('hide');
  bindReqForm(targets, () => go('meet1')); bindReqCards(reqs, 'admin', () => go('meet1'));
  document.getElementById('cyc')?.addEventListener('change', async (e) => { await setDoc(doc(db, 'settings', 'meetConf'), { cycle: +e.target.value }); toast('주기를 바꿨어요'); go('meet1'); });
  $app.querySelectorAll('[data-w]').forEach((b) => b.onclick = (e) => { e.preventDefault(); go('meet1', { write: b.dataset.w, kind: b.dataset.k }); });
  $app.querySelectorAll('[data-p]').forEach((r) => r.onclick = () => go('meet1', { pid: r.dataset.p }));
}
const skillTable = (skills, list = MEET_SKILLS, lv = MEET_LV) => `<div class="meetSk">${list.map(([k, l]) => { const v = lv.find((x) => x[0] === skills?.[k]); return `<div><span>${l}</span><b style="color:${v ? v[2] : '#94a3b8'}">${v ? v[1] : '-'}</b></div>`; }).join('')}</div>`;
const selfBox = (sf) => (sf ? `<div class="card soft"><h4>📝 직원 셀프체크 <small class="muted">${sf.at ? dstr(sf.at) : ''}${sf.tpl ? ' · ' + esc(MEET_TPL[sf.tpl]?.label || '') : ''}</small></h4>
  <p><b>${adaptQ(sf.tpl)[2]}</b> ${'●'.repeat(num(sf.adapt))}${'○'.repeat(5 - num(sf.adapt))} (${num(sf.adapt)}/5)</p>
  ${[['good', '좋았던 점'], ['hard', '힘든 점'], ['want', '바라는 점·궁금한 점']].map(([k, l]) => (sf[k] ? `<p><b>${l}</b><br>${esc(sf[k]).replace(/\n/g, '<br>')}</p>` : '')).join('')}
  ${skillTable(sf.skills, skillsOf(sf), lvFor(sf.tpl))}</div>` : '<p class="muted sm">아직 셀프체크를 쓰지 않았어요. 면담 며칠 전에 \'인사관리 → 내 면담\'에서 써 달라고 알려 주세요.</p>');
async function renderMeetPerson(targets, list, pid, cycle) {
  const p = targets.find((x) => x.uid === pid) || { uid: pid, name: '(퇴사 또는 없는 직원)' };
  const mine = list.filter((m) => m.pid === pid).sort((a, b) => (a.date < b.date ? 1 : -1));
  const sf = await getDoc(doc(db, 'meetSelf', pid)).catch(() => null);
  const nx = nextMeet(p, list, cycle);
  shell(`
    <button class="ghost sm" id="back">← 면담 기록</button>
    <div class="row between"><h1>${esc(p.name)} <small class="muted">${esc(postOf(p))} · 입사 ${esc(p.hireDate || '-')} (${tenure(p.hireDate)}) · 총 경력 ${ymStr(careerMonths(p))}</small></h1>
      <div class="row">${p.status === 'active' ? '<button class="ghost" id="rqP">📨 면담 요청</button>' : ''}<button class="primary" id="newM">+ 면담 기록하기</button></div></div>
    <div id="rqPBox"></div>
    <p class="muted">다음 면담: ${nx.none ? '지난 면담을 하나 기록하면 계산돼요' : `<b>${esc(nx.kind)}</b> ${nx.date} (${dday(nx.date)})`}</p>
    ${selfBox(sf?.exists() ? sf.data() : null)}
    <h3>면담 기록 ${mine.length}회</h3>
    ${mine.map((m) => `<section class="card meetRec"><div class="row between"><h4>${m.date} · ${esc(m.kind)}${m.iv ? ` <small class="muted">· 면담: ${esc(m.iv)}</small>` : ''} <small class="muted">· 기록: ${esc(m.byName || m.by || '-')}${m.byRole ? ` (${esc(ROLES[m.byRole] || m.byRole)})` : ''}</small></h4><div class="row">${!m.byUid || m.byUid === me.uid || me.role === 'admin' || (me.role === 'chief' && m.byRole === 'leader') ? `<button class="ghost sm" data-e="${m.id}">고치기</button><button class="ghost sm danger" data-x="${m.id}">삭제</button>` : ''}</div></div>
      ${m.prev?.length ? `<p class="sm"><b>지난 목표</b> ${m.prev.map((g) => `<span class="pill ${g.done ? 'ok' : ''}">${g.done ? '✅' : '⬜'} ${esc(g.text)}</span>`).join(' ')}</p>` : ''}
      ${m.memo ? `<p>${esc(m.memo).replace(/\n/g, '<br>')}</p>` : ''}
      ${m.probation ? `<p><b>수습 평가</b> ${esc(m.probation)}${m.probNote ? ' — ' + esc(m.probNote) : ''}</p>` : ''}
      ${m.goals?.length ? `<p><b>🎯 합의한 목표</b></p><ul>${m.goals.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>` : ''}
      ${m.self ? `<details class="mtog"><summary>그때의 셀프체크</summary>${selfBox(m.self)}</details>` : ''}</section>`).join('') || '<p class="muted">아직 기록이 없어요.</p>'}`);
  document.getElementById('back').onclick = () => go('meet1');
  document.getElementById('newM').onclick = () => go('meet1', { write: pid, kind: nx.kind });
  document.getElementById('rqP')?.addEventListener('click', () => { const bx = document.getElementById('rqPBox'); bx.innerHTML = reqFormHtml([p]); bx.querySelector('#reqNew').classList.remove('hide'); bx.querySelector('#rqWho').value = pid; bindReqForm([p], () => go('meet1')); });
  $app.querySelectorAll('[data-e]').forEach((b) => b.onclick = () => go('meet1', { write: pid, edit: b.dataset.e }));
  $app.querySelectorAll('[data-x]').forEach((b) => b.onclick = async () => { if (!confirm('이 면담 기록을 지울까요? 되돌릴 수 없어요.')) return; await deleteDoc(doc(db, 'meetings', b.dataset.x)); toast('지웠어요'); go('meet1', { pid }); });
}
const MEET_GUIDE = `<details class="mtog"><summary>💬 면담 질문 가이드 (입사 1~3개월)</summary>
  <ol><li><b>마음 열기</b> — 한 달 지내 보니 어때요? 생각과 가장 달랐던 건? 가장 좋았던/힘들었던 순간은?</li>
  <li><b>업무 적응</b> — 셀프체크에서 "아직 어려워요"인 항목과, 원장님이 본 모습과 차이가 큰 항목을 이야기해요.</li>
  <li><b>사람과 관계</b> — 모르는 건 누구에게 물어보나요? 물어보기 편한가요? 말하기 어려웠던 불편함은?</li>
  <li><b>원장님 피드백</b> — 잘하고 있는 점 1~2개(구체적 장면으로), 다음에 집중할 것 1~2개만.</li>
  <li><b>목표 합의</b> — 다음 면담까지 할 것 2~3개. 수습 종료 때 무엇을 보고 판단하는지 미리 알려 줘요.</li>
  <li><b>신입의 눈</b> — 들어와 보니 이상하거나 비효율적인 것은? 근로조건(수습·연차·급여일)에 궁금한 점은?</li></ol>
  <p class="muted sm">원장님은 30%만 말하고 70%는 들어요. 마무리에 합의 내용을 한 줄로 정리하고 다음 면담 날짜를 잡아요.</p></details>`;
// 양식 미리보기: 셀프체크 항목 + 질문 가이드
const tplPreview = (k, open = true) => { const t = MEET_TPL[k]; if (!t) return '';
  const lv = (isOnbTpl(k) ? MEET_LV : MEET_LV2).map(([, l, c]) => `<span style="color:${c}">●</span> ${l}`).join(' · ');
  return `<details class="mtog" ${open ? 'open' : ''}><summary>📋 셀프체크 항목 · ${esc(t.label)} (${tplSkills(k).length}개)</summary>
    <ol>${tplSkills(k).map(([, l]) => `<li>${esc(l)}</li>`).join('')}</ol><p class="muted sm">직원과 원장님이 각각 체크해요: ${lv}</p></details>`; };
const guideHtml = (k) => tplPreview(k) + guideOnly(k);
const guideOnly = (k) => { const t = MEET_TPL[k]; if (!t || t.guide === 'onb') return MEET_GUIDE;
  return `<details class="mtog" open><summary>💬 면담 질문 가이드 · ${esc(t.label)}</summary><ol>${t.guide.map((q) => `<li>${esc(q)}</li>`).join('')}</ol>
  <p class="muted sm">셀프체크에서 "어려움이 있어요"·"보완이 필요해요"인 항목과, 지난 목표 달성 여부를 함께 이야기해요. 마무리에 다음 목표 2~3개와 다음 면담 날짜를 정해요.</p></details>`; };
async function renderMeetForm(targets, list, pid, editId) {
  const ed = editId ? list.find((m) => m.id === editId) : null;
  let who = ed?.pid || pid || '';
  const draw = async () => {
    const p = targets.find((x) => x.uid === who);
    const prevM = list.filter((m) => m.pid === who && m.id !== editId && (!ed || m.date <= ed.date)).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    const prev = ed?.prev || (prevM?.goals || []).map((t) => ({ text: t, done: false }));
    const sfd = who ? await getDoc(doc(db, 'meetSelf', who)).catch(() => null) : null;
    const sf = ed?.self || (sfd?.exists() ? sfd.data() : null);
    const kind = ed?.kind || sub?.kind || '정기';
    const tplK = ed?.tpl || (p ? tplFor(p, ed?.date || today()) : 'clin1');
    const goals = ed?.goals?.length ? ed.goals : ['', '', ''];
    const reqR = sub?.req ? (await getDoc(doc(db, 'meetReqs', sub.req)).catch(() => null))?.data() : null;
    const ivDef = ed?.iv || reqR?.toName || me.name || '';
    const hosts = meetHosts(await loadOrg().catch(() => ({})));
    shell(`
      <button class="ghost sm" id="back">← 돌아가기</button>
      <h1>🗣️ ${ed ? '면담 기록 고치기' : '면담 기록하기'}</h1>
      <section class="card"><div class="row wrap">
        <label>직원<select id="who"><option value="">고르세요</option>${targets.map((x) => `<option value="${x.uid}" ${x.uid === who ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
        <label>날짜<input type="date" id="date" value="${ed?.date || sub?.date || today()}"></label>
        <label>면담 종류<select id="kind">${MEET_KINDS.map((k) => `<option ${k === kind ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
        <label>면담한 사람<input id="iv" list="ivList" value="${esc(ivDef)}" placeholder="이름"><datalist id="ivList">${hosts.map((h) => `<option value="${esc(h.name)}">${esc(h.title)}</option>`).join('')}</datalist></label>
        <label>면담 양식<select id="tpl">${Object.entries(MEET_TPL).map(([k, t]) => `<option value="${k}" ${k === tplK ? 'selected' : ''}>${t.label}</option>`).join('')}</select></label></div>
        ${p ? `<p class="muted sm">${esc(postOf(p))}${p.post ? '' : ' <span class="bad">(보직 미입력 · 직원 명부에서 넣어 주세요)</span>'} · 입사 ${esc(p.hireDate || '-')} · ${tenure(p.hireDate)} · 총 경력 ${ymStr(careerMonths(p))}${p.status === 'roster' ? ' · 앱 계정이 없어서 직원에게 목표가 보이지 않아요' : ''}</p>` : ''}</section>
      ${who ? `<div id="guide">${tplPreview(tplK, false)}${guideOnly(tplK)}</div>${selfBox(sf)}
      ${prev.length ? `<section class="card"><h3>지난 면담 목표 <small class="muted">${prevM ? prevM.date : ''}</small></h3>${prev.map((g, i) => `<label class="chk"><input type="checkbox" data-pv="${i}" ${g.done ? 'checked' : ''}> ${esc(g.text)}</label>`).join('')}</section>` : ''}
      <section class="card"><h3>🔒 면담 내용 <small class="muted">(관리자·총괄실장만 봐요)</small></h3><textarea id="memo" rows="8" placeholder="이야기한 내용, 원장님이 본 모습, 피드백한 것">${esc(ed?.memo || '')}</textarea>
        <div id="probBox" class="${kind === '3개월(수습 종료)' ? '' : 'hide'}"><h4>수습 평가</h4><div class="row wrap"><select id="prob"><option value="">선택</option>${['통과', '연장', '보류'].map((x) => `<option ${ed?.probation === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
          <input id="probNote" placeholder="판단 이유" value="${esc(ed?.probNote || '')}" style="flex:1"></div></div></section>
      <section class="card"><h3>🎯 합의한 목표 <small class="muted">(직원 '내 면담'에 보여요)</small></h3><div id="goals">${goals.map((g) => `<input class="goal" value="${esc(g)}" placeholder="예: 석션·러버댐 실습 이수하기">`).join('')}</div>
        <button class="ghost sm" id="gAdd">+ 목표 추가</button>
        ${p?.status === 'active' ? `<label class="chk"><input type="checkbox" id="share" ${ed && ed.shared === false ? '' : 'checked'}> 직원에게 목표 공개</label>` : ''}</section>
      <div class="row"><button class="primary" id="save">저장</button><button class="ghost" id="print">🖨️ 면담지 인쇄</button><button class="ghost" id="meetAI">🤖 AI에게 전달</button></div>
      <p class="muted sm">🤖 AI에게 전달: 위에 적은 내용(입사 시기·보직·경력·셀프체크·면담 내용·목표)을 정리 요청문으로 묶어 복사해요. 직원 이름은 빼고 보내요.</p>` : `<p class="muted">직원을 먼저 골라 주세요. 아래는 지금 고른 양식의 미리보기예요.</p><div id="guide">${guideHtml(tplK)}</div>`}`);
    document.getElementById('back').onclick = () => (who ? go('meet1', { pid: who }) : go('meet1'));
    document.getElementById('who').onchange = (e) => { who = e.target.value; draw(); };
    if (!who) { document.getElementById('tpl').onchange = (e) => { document.getElementById('guide').innerHTML = guideHtml(e.target.value); }; return; }
    document.getElementById('kind').onchange = (e) => document.getElementById('probBox').classList.toggle('hide', e.target.value !== '3개월(수습 종료)');
    document.getElementById('tpl').onchange = (e) => { document.getElementById('guide').innerHTML = tplPreview(e.target.value, false) + guideOnly(e.target.value); };
    document.getElementById('gAdd').onclick = () => { const i = document.createElement('input'); i.className = 'goal'; i.placeholder = '목표'; document.getElementById('goals').append(i); i.focus(); };
    document.getElementById('print').onclick = () => { $app.querySelectorAll('details').forEach((d) => { d.open = true; }); window.print(); };
    document.getElementById('meetAI').onclick = () => meetAI({ p, sf, prev, list, who, editId,
      date: document.getElementById('date').value, kind: document.getElementById('kind').value, tpl: document.getElementById('tpl').value, iv: (() => { const v = document.getElementById('iv').value.trim(); const h = hosts.find((x) => x.name === v); return h?.title || (v ? '면담 담당자' : ''); })(),
      memo: document.getElementById('memo').value.trim(), goals: [...$app.querySelectorAll('.goal')].map((x) => x.value.trim()).filter(Boolean),
      done: prev.map((g, i) => !!$app.querySelector(`[data-pv="${i}"]`)?.checked),
      prob: document.getElementById('kind').value === '3개월(수습 종료)' ? [document.getElementById('prob').value, document.getElementById('probNote').value.trim()] : null });
    document.getElementById('save').onclick = async () => {
      const data = { tpl: document.getElementById('tpl').value, pid: who, name: p?.name || '', date: document.getElementById('date').value || today(), kind: document.getElementById('kind').value,
        memo: document.getElementById('memo').value.trim(), goals: [...$app.querySelectorAll('.goal')].map((x) => x.value.trim()).filter(Boolean),
        prev: prev.map((g, i) => ({ text: g.text, done: !!$app.querySelector(`[data-pv="${i}"]`)?.checked })),
        probation: document.getElementById('kind').value === '3개월(수습 종료)' ? document.getElementById('prob').value : '', probNote: document.getElementById('kind').value === '3개월(수습 종료)' ? document.getElementById('probNote').value.trim() : '',
        iv: document.getElementById('iv').value.trim(), shared: !!document.getElementById('share')?.checked, self: sf ? JSON.parse(JSON.stringify(tsOut(sf))) : null, by: me.name, updatedAt: serverTimestamp(),
        byUid: ed?.byUid || me.uid, byName: ed?.byName || ed?.by || me.name, byRole: ed?.byRole || me.role, editedBy: ed ? me.name : null };
      try {
        let id = editId;
        if (ed) await setDoc(doc(db, 'meetings', editId), data, { merge: true });
        else { data.createdAt = serverTimestamp(); id = (await addDoc(collection(db, 'meetings'), data)).id; }
        // 직원에게는 가장 최근 면담의 합의 목표만 보여 줌
        const latest = [...list.filter((m) => m.pid === who && m.id !== id), { ...data, id }].sort((a, b) => (a.date < b.date ? 1 : -1))[0];
        if (p?.status === 'active') {
          if (latest.id === id) { if (data.shared && data.goals.length) await setDoc(doc(db, 'meetGoals', who), { goals: data.goals, date: data.date, kind: data.kind, meetingId: id, ackAt: null }); else await deleteDoc(doc(db, 'meetGoals', who)).catch(() => {}); }
        }
        if (sub?.req) await updateDoc(doc(db, 'meetReqs', sub.req), { status: '완료', turn: '', meetingId: id }).catch(() => {});
        await countMeetPending();
        toast('저장했어요'); go('meet1', { pid: who });
      } catch (e) { console.error(e); alert('저장하지 못했어요: ' + (e.code || e.message)); }
    };
  };
  await draw();
}
// 🤖 AI에게 전달: 면담 내용을 정리·해석·관리 조언 요청문으로 묶어 복사 (직원 이름은 넣지 않음)
// 창에서 고친 글은 그 직원·그 날짜 면담에 대해 기억해 둬요 (창을 닫았다 다시 열어도 그대로, 새로고침하면 사라져요)
let meetAIDraft = null;
async function meetAI(o) {
  const { p } = o; const org = await loadOrg().catch(() => ({}));
  let dept = '', title = ''; (org.groups || []).forEach((g) => (g.members || []).forEach((m) => { if ((m.name || '').trim() === p.name) { dept = g.name; title = m.title || ''; } }));
  const t = MEET_TPL[o.tpl];
  const past = o.list.filter((m) => m.pid === o.who && m.id !== o.editId && m.date < (o.date || '9999')).sort((a, b) => (a.date < b.date ? 1 : -1));
  const sf = o.sf; const NL = '\n';
  const selfTxt = sf ? ['', '## 직원 셀프체크 (면담 전에 직원이 직접 씀)', `- ${adaptQ(sf.tpl)[2]}: ${num(sf.adapt)}/5`,
    ...[['good', '좋았던 점'], ['hard', '힘든 점'], ['want', '바라는 점·궁금한 점']].filter(([k]) => sf[k]).map(([k, l]) => `- ${l}: ${String(sf[k]).replace(/\n+/g, ' / ')}`),
    ...skillsOf(sf).map(([k, l]) => { const v = lvFor(sf.tpl).find((x) => x[0] === sf.skills?.[k]); return v ? `- ${l}: ${v[1]}` : ''; }).filter(Boolean)]
    : ['', '## 직원 셀프체크', '- 이번에는 쓰지 않았어요'];
  const L = [
    '치과 직원 면담 내용이에요. 정리하고 해석해서, 앞으로 이 직원을 어떻게 관리하고 무엇을 신경 써야 할지 조언해 줘.',
    '', '## 직원 정보',
    `- 소속: ${dept || '-'}${title ? ' · ' + title : ''} (보직: ${postOf(p)})`,
    `- 입사 후: ${p.hireDate ? tenure(p.hireDate) + ` (입사 ${p.hireDate})` : '입사일 미입력'}`,
    `- 총 경력: ${ymStr(careerMonths(p))}`,
    `- 지금까지 앱에 기록된 면담: ${past.length}회${past[0] ? ` (지난 면담 ${past[0].date} · ${past[0].kind || ''})` : ''}`,
    '', '## 이번 면담', `- 날짜: ${o.date || '-'} · 종류: ${o.kind} · 양식: ${t?.label || '-'}${o.iv ? ` · 면담한 사람: ${o.iv}` : ''}`,
    ...(o.prob ? [`- 수습 평가: ${o.prob[0] || '아직 안 정함'}${o.prob[1] ? ' — ' + o.prob[1] : ''}`] : []),
    ...(o.prev.length ? ['', '## 지난 면담 목표와 달성 여부', ...o.prev.map((g, i) => `- ${o.done[i] ? '✅ 달성' : '⬜ 아직'}: ${g.text}`)] : []),
    ...selfTxt,
    '', '## 면담 내용 (원장 메모)', o.memo || '(아직 비어 있어요)',
    ...(o.goals.length ? ['', '## 이번에 합의한 목표', ...o.goals.map((g) => `- ${g}`)] : []),
    '', '## 이렇게 정리해 줘 (한국어, 짧고 쉽게)',
    '1) 핵심 요약: 직원이 한 말을 주제별로 몇 줄로',
    '2) 해석: 만족하는 점, 불편해하는 점, 이직 고민 같은 신호가 있는지. 입사 시기와 경력에 비추어 흔히 생기는 고민인지도',
    '3) 관리 조언: 지금 바로 해 줄 것 / 팀장에게 맡길 것 / 원장이 직접 챙길 것',
    '4) 다음 면담 때 다시 확인할 질문 2~3개',
    '5) 면담 기록에 붙여 넣을 3~5줄 요약',
    '면담 내용만 보고 짐작한 것은 짐작이라고 표시해 줘.'
  ].join(NL);
  const key = (o.who || '') + '|' + (o.editId || o.date || '');
  const kept = meetAIDraft && meetAIDraft.key === key && meetAIDraft.text !== meetAIDraft.base;
  if (!kept) meetAIDraft = { key, base: L, text: L };
  const w = document.createElement('div'); w.className = 'modal';
  w.innerHTML = `<div class="card modalBox"><h3>🤖 AI에게 전달</h3>
    <p>아래 글을 복사해서 Claude 채팅에 <b>붙여 넣기(Ctrl+V)</b> 하면 정리해 줘요. 보내기 전에 이 칸에서 더 적거나 지워도 돼요.</p>
    <p class="muted sm">직원 이름은 넣지 않았어요. 특히 걱정되는 점이 있으면 맨 아래에 한 줄 덧붙여 주세요.</p>
    ${kept ? '<p class="sm accent" id="aiKept">✏️ 아까 고쳐 둔 글이에요. <button class="ghost sm" id="aiFresh">지금 화면 내용으로 새로 만들기</button></p>' : ''}
    <textarea id="aiTxt" rows="14" style="width:100%;font-size:.8rem">${esc(kept ? meetAIDraft.text : L)}</textarea>
    <div class="row"><button class="primary" id="aiCopy">📋 복사하고 Claude 열기</button><button class="ghost" id="aiClose">닫기 (고친 글은 남아 있어요)</button></div>
    <p class="muted sm">Claude 답변은 '면담 내용' 칸 아래에 붙여 넣고 저장해 두면 다음 면담 때 같이 볼 수 있어요.</p></div>`;
  document.body.appendChild(w);
  // 창 밖을 눌러도 닫히지 않아요 (닫기 버튼으로만)
  const close = () => w.remove(); w.querySelector('#aiClose').onclick = close;
  const ta = w.querySelector('#aiTxt'); ta.oninput = () => { meetAIDraft.text = ta.value; };
  w.querySelector('#aiFresh')?.addEventListener('click', () => { meetAIDraft = { key, base: L, text: L }; ta.value = L; w.querySelector('#aiKept').remove(); });
  w.querySelector('#aiCopy').onclick = async () => { const txt = w.querySelector('#aiTxt').value;
    try { await navigator.clipboard.writeText(txt); toast('복사했어요. Claude 채팅에 붙여 넣으세요'); window.open('https://claude.ai/new', '_blank', 'noopener'); close(); }
    catch (e) { w.querySelector('#aiTxt').select(); toast('자동 복사가 안 돼요. 선택된 글을 Ctrl+C로 복사해 주세요'); } };
}
// 직원: 내 면담 (셀프체크 + 합의 목표)
// 관리자: 직원을 골라 그 직원의 '내 면담' 화면을 그대로 확인 (읽기 전용)
async function renderMyMeetAdmin() {
  const targets = (await loadMeetTargets()).filter((x) => x.status === 'active');
  const who = sub?.uid && targets.some((x) => x.uid === sub.uid) ? sub.uid : targets[0]?.uid;
  const p = targets.find((x) => x.uid === who);
  if (!p) { shell('<h1>🎯 내 면담</h1><p class="muted">앱에 가입한 직원이 아직 없어요.</p>'); return; }
  const [g, sf, rq] = await Promise.all([getDoc(doc(db, 'meetGoals', who)).catch(() => null), getDoc(doc(db, 'meetSelf', who)).catch(() => null),
    getDocs(query(collection(db, 'meetReqs'), where('uid', '==', who))).catch(() => null)]);
  const goal = g?.exists() ? g.data() : null;
  const reqs = (rq?.docs || []).map((d) => ({ id: d.id, ...d.data() })).filter((r) => ['조율 중', '확정'].includes(r.status));
  const t = tplFor(p);
  shell(`
    <div class="row between"><div><p class="eyebrow">MY 1:1 · 관리자 보기</p><h1>🎯 내 면담</h1></div>
      <select id="mmWho" style="width:auto;flex:none" title="관리자: 직원 선택">${targets.map((x) => `<option value="${x.uid}" ${x.uid === who ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
    <p class="muted sm">👀 <b>${esc(p.name)}</b>님이 '내 면담'에서 보는 내용이에요. 여기서는 보기만 되고, 요청·기록은 <a href="#" id="toRec">면담 기록</a>에서 해요.</p>
    <p class="sm">지금 셀프체크 양식: <b>${esc(MEET_TPL[t]?.label || '')}</b> <small class="muted">(${esc(postOf(p))}${p.post ? '' : ' · 보직 미입력'} · 총 경력 ${ymStr(careerMonths(p))})</small></p>
    <section class="card"><h3>📨 면담 일정</h3>${reqs.length ? reqs.map((r) => reqCard(r, 'view')).join('') : '<p class="muted sm">잡힌 면담이 없어요.</p>'}</section>
    <section class="card"><h3>면담에서 함께 정한 목표</h3>
      ${goal ? `<p class="muted sm">${esc(goal.date)} · ${esc(goal.kind || '')} 면담</p><ol class="goalList">${goal.goals.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
        <p class="sm ${goal.ackAt ? 'accent' : 'muted'}">${goal.ackAt ? `✅ ${dstr(goal.ackAt)}에 직원이 확인했어요` : '아직 직원이 확인하지 않았어요'}</p>` : '<p class="muted">아직 정한 목표가 없어요.</p>'}</section>
    <section class="card"><h3>📝 면담 전 셀프체크</h3>${selfBox(sf?.exists() ? sf.data() : null)}</section>`);
  document.getElementById('mmWho').onchange = (e) => go('mymeet', { uid: e.target.value });
  document.getElementById('toRec').onclick = (e) => { e.preventDefault(); go('meet1', { pid: who }); };
}
async function renderMyMeet() {
  if (me.role === 'admin') return renderMyMeetAdmin();   // 총괄실장은 자기 '내 면담'을 봐요
  const [g, sf, reqs, org, inb] = await Promise.all([getDoc(doc(db, 'meetGoals', me.uid)).catch(() => null), getDoc(doc(db, 'meetSelf', me.uid)).catch(() => null), loadMeetReqs().catch(() => []), loadOrg().catch(() => ({})),
    getDocs(query(collection(db, 'meetReqs'), where('toName', '==', me.name || '-'))).then((x) => x.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => [])]);
  const bosses = meetBosses(org, me.name);
  const inbox = inb.filter((r) => r.uid !== me.uid && ['조율 중', '확정'].includes(r.status));
  reqs.splice(0, reqs.length, ...reqs.filter((r) => r.uid === me.uid));   // 총괄실장도 여기서는 내 신청만
  const openReqs = reqs.filter((r) => ['조율 중', '확정'].includes(r.status));
  const goal = g?.exists() ? g.data() : null; const s0raw = sf?.exists() ? sf.data() : {};
  // 원장님이 셀프체크를 보낸 요청이 있으면 그 양식·항목으로, 없으면 내 직급·연차 기본 양식으로
  const rqS = openReqs.find((r) => r.self && !r.selfDone && r.status === '조율 중');
  const myTpl = rqS?.self?.tpl || tplFor(me);
  const cur = rqS ? { tpl: myTpl, items: rqS.self.items || [] } : { tpl: myTpl };
  const myItems = skillsOf(cur);
  // 양식이나 항목이 바뀌었으면(예: 3개월이 지나서, 원장님이 새로 보냄) 업무 체크는 새로 시작
  const same = s0raw.tpl === myTpl && JSON.stringify(s0raw.items || []) === JSON.stringify(cur.items || []) && (!rqS || s0raw.reqId === rqS.id);
  const s0 = s0raw.tpl && !same ? { ...s0raw, skills: {} } : s0raw;
  const selfHtml = `<section class="card ${rqS ? 'need' : ''}" id="selfSec"><h3>📝 ${rqS ? esc(byLbl(rqS)) + '이 보낸 면담 전 셀프체크' : '면담 전 셀프체크'}</h3><p class="muted sm">${rqS ? '써서 저장하면 면담 시간을 정할 수 있어요. ' : '면담 며칠 전에 써 주세요. '}원장님만 봐요. 다시 쓰면 새 내용으로 바뀌어요.${s0.at ? ` (마지막 작성 ${dstr(s0.at)})` : ''}</p>
      <label>${adaptQ(myTpl)[0]} <span class="muted sm">(${adaptQ(myTpl)[1]})</span></label>
      <div class="chips seg2" id="adapt">${[1, 2, 3, 4, 5].map((n) => `<button data-a="${n}" class="${num(s0.adapt) === n ? 'on' : ''}">${n}</button>`).join('')}</div>
      <label>좋았던 점<textarea id="good" rows="2">${esc(s0.good || '')}</textarea></label>
      <label>힘든 점 · 어려운 점<textarea id="hard" rows="2">${esc(s0.hard || '')}</textarea></label>
      <label>바라는 점 · 궁금한 점<textarea id="want" rows="2">${esc(s0.want || '')}</textarea></label>
      <h4>업무 스스로 체크 <small class="muted">${esc(MEET_TPL[myTpl]?.label || '')}</small></h4>
      ${myItems.map(([k, l]) => `<div class="skRow"><span>${l}</span><div class="chips">${lvFor(myTpl).map(([v, t]) => `<button data-sk="${k}" data-v="${v}" class="${s0.skills?.[k] === v ? 'on' : ''}">${t}</button>`).join('')}</div></div>`).join('')}
      <div class="row"><button class="primary" id="selfSave">저장</button></div></section>`;
  shell(`
    <p class="eyebrow">MY 1:1</p><h1>🎯 내 면담</h1>
    <section class="card"><div class="row between"><h3>📨 면담 일정</h3><button class="sm" id="rqOpen">+ 면담 신청</button></div>
      ${reqFormHtml(null, bosses)}
      ${openReqs.length ? openReqs.map((r) => reqCard(r, 'staff')).join('') : '<p class="muted sm">잡힌 면담이 없어요. 이야기하고 싶은 게 있으면 언제든 신청해 주세요.</p>'}</section>
    ${inbox.length ? `<section class="card"><h3>📥 나에게 온 면담 신청</h3>${inbox.map((r) => reqCard(r, 'admin')).join('')}</section>` : ''}
    ${rqS ? selfHtml : ''}
    <section class="card"><h3>면담에서 함께 정한 목표</h3>
      ${goal ? `<p class="muted sm">${esc(goal.date)} · ${esc(goal.kind || '')} 면담</p><ol class="goalList">${goal.goals.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
        ${goal.ackAt ? `<p class="accent sm">✅ ${dstr(goal.ackAt)}에 확인했어요</p>` : '<button class="primary" id="ack">확인했어요</button>'}` : '<p class="muted">아직 정한 목표가 없어요.</p>'}</section>
${rqS ? '' : selfHtml}`);
  document.getElementById('rqOpen').onclick = () => document.getElementById('reqNew').classList.toggle('hide');
  bindReqForm(null, () => go('mymeet')); bindReqCards([...reqs, ...inbox], 'staff', () => go('mymeet'));
  document.getElementById('ack')?.addEventListener('click', async () => { await updateDoc(doc(db, 'meetGoals', me.uid), { ackAt: serverTimestamp() }); toast('확인했어요'); go('mymeet'); });
  let adapt = num(s0.adapt); const skills = { ...(s0.skills || {}) };
  $app.querySelectorAll('[data-a]').forEach((b) => b.onclick = () => { adapt = +b.dataset.a; $app.querySelectorAll('[data-a]').forEach((x) => x.classList.toggle('on', x === b)); });
  $app.querySelectorAll('[data-sk]').forEach((b) => b.onclick = () => { skills[b.dataset.sk] = b.dataset.v; $app.querySelectorAll(`[data-sk="${b.dataset.sk}"]`).forEach((x) => x.classList.toggle('on', x === b)); });
  document.getElementById('selfSave').onclick = async () => {
    try {
      await setDoc(doc(db, 'meetSelf', me.uid), { tpl: myTpl, items: cur.items || [], reqId: rqS?.id || '', adapt, good: document.getElementById('good').value.trim(), hard: document.getElementById('hard').value.trim(), want: document.getElementById('want').value.trim(), skills, at: serverTimestamp(), name: me.name });
      if (rqS) await updateDoc(doc(db, 'meetReqs', rqS.id), { selfDone: true, msgs: [...(rqS.msgs || []), { by: me.name, text: '셀프체크를 썼어요', at: new Date().toISOString() }], updatedAt: serverTimestamp() });
      toast(rqS ? '저장했어요. 이제 면담 시간을 정해 주세요' : '저장했어요. 관리자·총괄실장에게 전달돼요'); go('mymeet');
    }
    catch (e) { console.error(e); alert('저장하지 못했어요: ' + (e.code || e.message)); }
  };
}

// 공용 PC용 덴트웹 숫자 사본: dailyDw/{날짜} = { month, dw } — 일계표(daily)에는 환자 이름·차트번호가 있어서
// 공용 PC는 daily를 못 읽고, 숫자만 담은 이 사본으로 회의 자료를 봐요. 관리자·총괄실장이 저장·업로드·회의 자료를 열 때 맞춰져요
// 직원·원장별 매출(byStaff 등)은 빼고 회의 자료에 쓰는 전체 숫자만 담아요
const DW_PUB = ['fee', 'nonpay', 'claim', 'copay', 'patients', 'newPatients', 'routes', 'kpi', 'tx', 'card', 'cash', 'other', 'receipt'];
const dwPub = (dw) => JSON.parse(JSON.stringify(Object.fromEntries(DW_PUB.filter((k) => dw && k in dw).map((k) => [k, dw[k]]))));
const canonJ = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((kk) => [kk, x[kk]])) : x));
const dwMirror = (id, data) => setDoc(doc(db, 'dailyDw', id), { month: data.month || id.slice(0, 7), dw: dwPub(data.dw) }).catch((e) => console.warn('dailyDw', e));
// ---------- 회의 자료 (주간·월간) ----------
// 월간회의 기준: 환자 현황 · 예약 현황 · 매출 현황 · 진료 현황. 지난 기간과 비교
// 회의 메모 보기용: Claude 답변의 #, **, - 정도만 보기 좋게
function mdLite(t) {
  const inl = (x) => esc(x).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  let out = '', list = '';
  const close = () => { if (list) { out += `</${list}>`; list = ''; } };
  for (const raw of String(t || '').split('\n')) {
    const l = raw.trimEnd();
    let m;
    if ((m = l.match(/^#{1,2}\s+(.*)/))) { close(); out += `<h3>${inl(m[1])}</h3>`; }
    else if ((m = l.match(/^#{3,6}\s+(.*)/))) { close(); out += `<h4>${inl(m[1])}</h4>`; }
    else if ((m = l.match(/^\s*[-*•]\s+(.*)/))) { if (list !== 'ul') { close(); out += '<ul>'; list = 'ul'; } out += `<li>${inl(m[1])}</li>`; }
    else if ((m = l.match(/^\s*(\d+)[.)]\s+(.*)/))) { if (list !== 'ol') { close(); out += `<ol start="${m[1]}">`; list = 'ol'; } out += `<li value="${m[1]}">${inl(m[2])}</li>`; }
    else if (!l.trim()) { close(); }
    else { close(); out += `<p>${inl(l)}</p>`; }
  }
  close(); return out;
}
async function renderMeet() {
  const mode = sub?.mode || 'week';
  // 기본: 주간은 지난주(월요일 회의용), 월간은 이번 달
  const base = sub?.at ? new Date(sub.at + 'T00:00:00') : (() => { const d = new Date(); if (mode === 'week') d.setDate(d.getDate() - 7); return d; })();
  // 비교할 4개 기간: 왼쪽이 오래된 것, 오른쪽 끝이 보고 있는 기간
  const P = [];
  for (let k = 3; k >= 0; k--) {
    if (mode === 'week') { const s0 = new Date(base); s0.setDate(s0.getDate() - ((s0.getDay() + 6) % 7) - 7 * k); const e0 = new Date(s0); e0.setDate(e0.getDate() + 6);
      P.push({ s: ymd(s0), e: ymd(e0), sd: s0, ed: e0, lbl: `${s0.getMonth() + 1}/${s0.getDate()}~${e0.getMonth() + 1}/${e0.getDate()}` }); }
    else { const s0 = new Date(base.getFullYear(), base.getMonth() - k, 1), e0 = new Date(base.getFullYear(), base.getMonth() - k + 1, 0);
      P.push({ s: ymd(s0), e: ymd(e0), sd: s0, ed: e0, lbl: `${s0.getMonth() + 1}월` }); }
  }
  const C = P[3], st = C.sd, en = C.ed, S = C.s, E = C.e;
  const title = mode === 'week' ? `${st.getMonth() + 1}월 ${st.getDate()}일(월) ~ ${en.getMonth() + 1}월 ${en.getDate()}일(일)` : `${st.getFullYear()}년 ${st.getMonth() + 1}월`;
  const months = [...new Set(P.flatMap((x) => [x.s.slice(0, 7), x.e.slice(0, 7)]))];
  // 주간 예약 수(월요일 오전 9시 기준, 직접 입력): meetWeek/{그 주 월요일}
  const nextMon = new Date(st); nextMon.setDate(nextMon.getDate() + 7);
  const resvWeeks = mode === 'week' ? [...P.map((x) => x.s), ymd(nextMon)] : [];
  const [dsn, kpiSet, mDocs, rDocs] = await Promise.all([getDocs(query(collection(db, isBiz() ? 'daily' : 'dailyDw'), where('month', 'in', months))).catch((e) => { console.error('meet data', e); toast('매출 숫자를 못 불러왔어요: ' + (e.code || e.message)); return { docs: [] }; }), getDoc(doc(db, 'settings', 'kpi')),
    Promise.all(P.map((x) => getDoc(doc(db, 'dwMonth', x.s.slice(0, 7))))), Promise.all(resvWeeks.map((w) => getDoc(doc(db, 'meetWeek', w)).catch(() => null)))]);
  // resv = 주 초 예약 수(그 주 월요일 오전 입력), resvFin = 확정 예약 수(다음 주 월요일 오전 입력)
  const resv = {}, resvFin = {}, resvNo = {}, resvCan = {}; resvWeeks.forEach((w, i) => { const d = rDocs[i]?.exists() ? rDocs[i].data() : {}; resv[w] = d.resv ?? ''; resvFin[w] = d.resvFinal ?? ''; resvNo[w] = d.resvNoShow ?? ''; resvCan[w] = d.resvCancel ?? ''; });
  const RV = { start: [resv, 'resv', '주 초 예약 수'], fin: [resvFin, 'resvFinal', '총 예약 수'], no: [resvNo, 'resvNoShow', '미이행 수'], can: [resvCan, 'resvCancel', '취소 수'] };
  // 이행률 = (총 예약 − 미이행 − 취소) ÷ 총 예약
  const rateOf = (w) => { const e = (v) => v === '' || v == null; if (e(resvFin[w]) || e(resvNo[w]) || e(resvCan[w]) || !num(resvFin[w])) return null; const F = num(resvFin[w]); return { ok: (F - num(resvCan[w]) - num(resvNo[w])) / F * 100, c: num(resvCan[w]) / F * 100, n: num(resvNo[w]) / F * 100 }; };
  const pct1 = (v) => (Math.round(v * 10) / 10) + '%';
  const rateCell = (w) => { const r = rateOf(w); return r ? `<b>${pct1(r.ok)}</b><br><small class="muted">미이행 ${pct1(r.n)} · 취소 ${pct1(r.c)}</small>` : '<span class="muted">-</span>'; };
  // 회의 메모(분석 결과): 주간은 그 주 월요일 문서, 월간은 M-YYYY-MM 문서
  const noteId = (x) => (mode === 'week' ? x.s : 'M-' + x.s.slice(0, 7));
  const [nCur, nPrev] = await Promise.all([P[3], P[2]].map((x) => getDoc(doc(db, 'meetWeek', noteId(x))).then((d) => (d.exists() ? d.data() : {})).catch(() => ({}))));
  const noteEdit = !!sub?.noteEdit || !nCur.note;
  const all = dsn.docs.map((x) => ({ id: x.id, ...x.data() })).filter((x) => x.dw);
  if (!isBiz() && !all.length) setTimeout(() => toast('이 기간 매출 숫자가 아직 없어요. 원장님·총괄실장님 계정으로 포털을 한 번 열면 채워져요'), 300);
  // 관리자·총괄실장이 열면 공용 PC용 숫자 사본을 맞춰 둬요 (바뀐 날만)
  if (isBiz()) getDocs(query(collection(db, 'dailyDw'), where('month', 'in', months))).then((ms) => {
    const have = {}; ms.docs.forEach((x) => { have[x.id] = canonJ(x.data().dw || {}); });
    all.forEach((x) => { if (have[x.id] !== canonJ(dwPub(x.dw))) dwMirror(x.id, x); });
  }).catch(() => {});
  const kpiItems = kpiList(kpiSet.exists() ? kpiSet.data() : null);
  const agg = (days) => {
    const f = (k) => days.reduce((a, x) => a + num(x.dw?.[k]), 0);
    const work = days.filter((x) => num(x.dw?.fee) || num(x.dw?.patients)).length;
    const routes = {}; days.forEach((x) => Object.entries(x.dw?.routes || {}).forEach(([k, v]) => { routes[k] = (routes[k] || 0) + num(v); }));
    return { fee: f('fee'), nonpay: f('nonpay'), claim: f('claim'), copay: f('copay'), visits: f('patients'), np: f('newPatients'), work, avg: work ? f('patients') / work : 0, routes, kpi: kpiCount(days, kpiItems) };
  };
  const G = P.map((x) => agg(all.filter((d) => d.id >= x.s && d.id <= x.e)));
  const cur = all.filter((x) => x.id >= S && x.id <= E);
  const A = G[3], B = G[2];
  const MM = mDocs.map((x) => (x.exists() ? x.data() : {}));
  const won = (v) => comma(Math.round(v)) + '원', man = (v) => comma(Math.round(v / 1e4)) + '만', ppl = (u) => (v) => comma(Math.round(v)) + u, dec = (u) => (v) => (Math.round(v * 10) / 10).toLocaleString() + u;
  // 한 줄: 4개 기간 값 (오른쪽 끝이 보고 있는 기간) + 직전 대비 변화
  const tr = (label, vals, fmt, strong) => `<tr${strong ? ' class="strong"' : ''}><td>${label}</td>${vals.map((v, i) => `<td class="r ${i === 3 ? '' : 'muted'}">${i === 3 ? `<b>${fmt(v)}</b>` : fmt(v)}</td>`).join('')}<td class="r">${chg(vals[3], vals[2])}</td></tr>`;
  const head = `<tr><th>항목</th>${P.map((x, i) => `<th class="r ${i === 3 ? 'curCol' : ''}">${x.lbl}${i === 3 ? `<br><small>${mode === 'week' ? '보는 주' : '보는 달'}</small>` : ''}</th>`).join('')}<th class="r">변화</th></tr>`;
  const V = (k) => G.map((g) => g[k]);
  const lastDay = cur.filter((x) => num(x.dw?.fee)).map((x) => x.id).sort().pop() || '';
  const partial = lastDay && lastDay < E && E >= today() ? `<p class="fresh">📅 ${+lastDay.slice(5, 7)}월 ${+lastDay.slice(8)}일 진료분까지 반영된 중간 집계예요.</p>` : (!cur.length ? '<p class="fresh warn">⚠️ 이 기간의 덴트웹 자료가 아직 없어요. 일계표에 진료일 기준 파일을 올려 주세요.</p>' : '');
  const rt = Object.entries(A.routes).filter(([k]) => k !== '(미입력)').sort((a, b) => b[1] - a[1]);
  const rtMiss = num(A.routes['(미입력)']); const rtMax = Math.max(1, ...rt.map((r) => r[1]));
  // 세부 흐름: 주간 → 요일별, 월간 → 주차별
  let detail = '';
  if (mode === 'week') {
    const dl = Array.from({ length: 7 }, (_, i) => { const d = new Date(st); d.setDate(d.getDate() + i); const id = ymd(d); const x = cur.find((c) => c.id === id); return { id, d, fee: num(x?.dw?.fee), v: num(x?.dw?.patients), np: num(x?.dw?.newPatients) }; }).filter((x) => x.fee || x.v || x.d.getDay() !== 0);
    const wk = ['일', '월', '화', '수', '목', '금', '토'];
    detail = `<div class="dashGrid two"><div class="card"><h4>요일별 매출 <small class="muted">(${P[3].lbl}, 만원)</small></h4>${vbars(dl.map((x) => ({ label: wk[x.d.getDay()], v: x.fee })), { zero: true, color: 'var(--ch1)', fmt: (v) => comma(Math.round(v / 1e4)) })}</div>
      <div class="card"><h4>요일별 내원 수 <small class="muted">(${P[3].lbl}, 명)</small></h4>${vbars(dl.map((x) => ({ label: wk[x.d.getDay()], v: x.v })), { zero: true, color: 'var(--ch4)', fmt: (v) => comma(v) })}</div></div>`;
  } else {
    const weeks = []; const d = new Date(st);
    while (d <= en) { const ws = new Date(d); const we = new Date(d); we.setDate(we.getDate() + (6 - ((we.getDay() + 6) % 7))); if (we > en) we.setTime(en.getTime());
      const days = cur.filter((x) => x.id >= ymd(ws) && x.id <= ymd(we)); weeks.push({ lbl: `${ws.getDate()}~${we.getDate()}일`, ...agg(days) }); d.setTime(we.getTime()); d.setDate(d.getDate() + 1); }
    detail = `<div class="card"><h4>주차별 흐름 <small class="muted">(${P[3].lbl})</small></h4><div class="tbl"><table class="mt incT"><tr><th>기간</th><th class="r">총매출</th><th class="r">비급여</th><th class="r">내원 수</th><th class="r">신환</th></tr>
      ${weeks.map((w, i) => `<tr><td>${i + 1}주 <small class="muted">${w.lbl}</small></td><td class="r">${won(w.fee)}</td><td class="r">${won(w.nonpay)}</td><td class="r">${comma(w.visits)}</td><td class="r">${comma(w.np)}</td></tr>`).join('')}</table></div></div>`;
  }
  const emp = (v) => v === '' || v == null;
  // 주 초: 이번 주 vs 보는 주 / 확정: 보는 주 vs 그 전 주
  const resvChgHtml = (k) => { const m = RV[k][0], [i, j] = k === 'start' ? [4, 3] : [3, 2]; const a = m[resvWeeks[i]], b = m[resvWeeks[j]]; if (emp(a) || emp(b)) return '<span class="muted">-</span>'; const h = chg(num(a), num(b));
    return k === 'no' || k === 'can' ? h.replace(/chg up/, 'chg TMPd').replace(/chg down/, 'chg up').replace('TMPd', 'down') : h; };   // 취소·미이행은 늘면 빨강
  const rateChg = () => { const a = rateOf(resvWeeks[3]), b = rateOf(resvWeeks[2]); if (!a || !b) return '<span class="muted">-</span>'; const d = Math.round((a.ok - b.ok) * 10) / 10; return `<span class="chg ${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${d > 0 ? '▲' : d < 0 ? '▼' : ''} ${Math.abs(d)}%p</span>`; };
  const finRow = (k, label, help) => `<tr><td>${label}<br><small class="muted">${help}</small></td>${resvWeeks.map((w) => finOpen(w) ? `<td class="r"><input class="numBox resvIn" data-k="${k}" data-w="${w}" inputmode="numeric" value="${RV[k][0][w] ?? ''}" placeholder="-" style="width:5em">건</td>` : '<td class="r muted sm">토요일부터</td>').join('')}<td class="r" id="resvChg-${k}">${resvChgHtml(k)}</td></tr>`;
  // 확정 예약 수는 그 주 토요일부터 입력
  const finOpen = (w) => { const d = new Date(w + 'T00:00:00'); d.setDate(d.getDate() + 5); return ymd(d) <= today(); };   // 그 주 토요일부터 입력 가능
  const resvCard = mode === 'week' ? `<div class="card resvCard"><h4>📅 주간 예약 수 <small class="muted">덴트웹에서 월요일 오전 9시에 확인해 적어요</small></h4>
    <div class="tbl"><table class="mt incT meetT"><tr><th></th>${resvWeeks.map((w, i) => { const d0 = new Date(w + 'T00:00:00'), d1 = new Date(d0); d1.setDate(d1.getDate() + 6); return `<th class="r ${i === 3 ? 'curCol' : ''}">${d0.getMonth() + 1}/${d0.getDate()}~${d1.getMonth() + 1}/${d1.getDate()}${i === 4 ? '<br><small>이번 주</small>' : i === 3 ? '<br><small>보는 주</small>' : ''}</th>`; }).join('')}<th class="r">변화</th></tr>
      <tr><td>주 초 예약 수<br><small class="muted">그 주 월요일 오전</small></td>${resvWeeks.map((w) => `<td class="r"><input class="numBox resvIn" data-k="start" data-w="${w}" inputmode="numeric" value="${resv[w] ?? ''}" placeholder="-" style="width:5em">건</td>`).join('')}<td class="r" id="resvChg-start">${resvChgHtml('start')}</td></tr>
      ${finRow('fin', '총 예약 수', '주말 또는 다음 주 월요일 · 미이행·취소 포함')}
      ${finRow('no', '미이행 수', '주말 또는 다음 주 월요일 · 부도')}
      ${finRow('can', '취소 수', '주말 또는 다음 주 월요일')}
      <tr class="resvRateRow"><td>✅ 이행률<br><small class="muted">(총 − 미이행 − 취소) ÷ 총</small></td>${resvWeeks.map((w) => `<td class="r" data-rate="${w}">${rateCell(w)}</td>`).join('')}<td class="r" id="resvChg-rate">${rateChg()}</td></tr></table></div>
    <p class="muted sm">입력하면 바로 저장돼요. <b>주 초 예약 수</b>는 그 주 월요일 오전에 적어 이번 주가 어떻게 흘러갈지 봐요. <b>총 예약 수·미이행 수·취소 수</b>는 그 주 토요일부터(주말이나 다음 주 월요일 오전에) 덴트웹에서 그 주 예약을 세어 적어요. 이행률은 자동으로 계산돼요. '변화'는 주 초는 이번 주와 보는 주를, 나머지는 보는 주와 그 전 주를 비교해요.</p></div>` : '';
  const shiftAt = (n) => { const d = new Date(st); if (mode === 'week') d.setDate(d.getDate() + 7 * n); else d.setMonth(d.getMonth() + n); return ymd(d); };
  shell(`
    <div class="row between"><div><p class="eyebrow">MEETING</p><h1>회의 자료</h1></div>
      <div class="row noprint"><div class="chips seg2"><button class="${mode === 'week' ? 'on' : ''}" data-mode="week">주간</button><button class="${mode === 'month' ? 'on' : ''}" data-mode="month">월간</button></div>
        <button class="ghost" id="pPrev">◀</button><b class="monthLbl">${title}</b><button class="ghost" id="pNext">▶</button><button class="ghost" id="pPrint">🖨️ 인쇄</button><button class="primary" id="pAI">🤖 Claude 분석</button></div></div>
    <p class="onlyPrint"><b>${title} ${mode === 'week' ? '주간' : '월간'} 회의 자료</b></p>
    ${partial}
    <div class="kpis dashK">
      <div class="kpi"><span>총 매출</span><b>${comma(Math.round(A.fee / 1e4))}<small>만원</small></b>${chg(A.fee, B.fee)}</div>
      <div class="kpi"><span>비급여</span><b>${comma(Math.round(A.nonpay / 1e4))}<small>만원</small></b>${chg(A.nonpay, B.nonpay)}</div>
      <div class="kpi"><span>신환</span><b>${comma(A.np)}<small>명</small></b>${chg(A.np, B.np)}</div>
      <div class="kpi"><span>일평균 내원</span><b>${dec('')(A.avg)}<small>명</small></b>${chg(A.avg, B.avg)}</div></div>
    ${resvCard}
    <div class="meetCharts">
      ${[['💰 총 매출', 'fee', 'var(--ch1)', (v) => comma(Math.round(v / 1e4)), '만원'], ['💎 비급여', 'nonpay', 'var(--ch2)', (v) => comma(Math.round(v / 1e4)), '만원'],
        ['🙋 신환', 'np', 'var(--ch3)', (v) => comma(v), '명'], ['👥 일평균 내원', 'avg', 'var(--ch4)', (v) => (Math.round(v * 10) / 10).toLocaleString(), '명']]
        .map(([t, k, c, f, u]) => `<div class="card mc"><h4>${t} <small class="muted">${u}</small></h4>${vbars(P.map((x, i) => ({ label: x.lbl.replace(/~.*/, '~'), v: G[i][k] })), { color: c, fmt: f, sel: 3 })}</div>`).join('')}
      ${mode === 'week' ? `<div class="card mc"><h4>📅 주 초 예약 수 <small class="muted">건</small></h4>${vbars(resvWeeks.map((w) => { const d0 = new Date(w + 'T00:00:00'); return { label: `${d0.getMonth() + 1}/${d0.getDate()}~`, v: num(resv[w]) }; }), { color: 'var(--ch5, #8b5cf6)', fmt: (v) => comma(v), sel: 3 })}</div>
      <div class="card mc"><h4>✅ 예약 이행률 <small class="muted">%</small></h4>${vbars(P.map((x) => { const d0 = new Date(x.s + 'T00:00:00'); return { label: `${d0.getMonth() + 1}/${d0.getDate()}~`, v: rateOf(x.s)?.ok ?? 0 }; }), { color: '#10b981', fmt: (v) => (v ? pct1(v) : '-'), sel: 3 })}</div>
      <div class="card mc"><h4>↩️ 미이행 · 취소 <small class="muted">건</small></h4>${vbars(P.map((x) => { const d0 = new Date(x.s + 'T00:00:00'); return { label: `${d0.getMonth() + 1}/${d0.getDate()}~`, v: num(resvCan[x.s]) + num(resvNo[x.s]) }; }), { color: '#ef4444', fmt: (v) => comma(v), sel: 3 })}
        <p class="muted sm">${P.map((x) => { const d0 = new Date(x.s + 'T00:00:00'); return emp(resvCan[x.s]) && emp(resvNo[x.s]) ? '' : `${d0.getMonth() + 1}/${d0.getDate()}~ 미이행 ${comma(num(resvNo[x.s]))} · 취소 ${comma(num(resvCan[x.s]))}`; }).filter(Boolean).join('<br>')}</p></div>` : ''}
    </div>
    <div class="card"><h4>💰 매출 현황 <small class="muted">(만원)</small></h4><div class="tbl"><table class="mt incT meetT">${head}
      ${tr('총 매출 (총진료비)', V('fee'), man, true)}${tr('비급여', V('nonpay'), man)}${tr('공단 청구액', V('claim'), man)}${tr('본인부담', V('copay'), man)}</table></div></div>
    <div class="card"><h4>👥 환자 현황</h4><div class="tbl"><table class="mt incT meetT">${head}
      ${mode === 'month' ? tr('총 환자 수 (실인원)', MM.map((x) => num(x.patients)), ppl('명'), true) : ''}
      ${tr('내원 수 (연인원)', V('visits'), ppl('명'), mode === 'week')}${tr('신환', V('np'), ppl('명'))}${tr('진료일수', V('work'), ppl('일'))}${tr('일평균 내원', V('avg'), dec('명'))}</table></div></div>
    <div class="card"><h4>🦷 진료 현황</h4><div class="tbl"><table class="mt incT meetT">${head}
        ${kpiItems.map((k) => tr(`<small class="muted">${esc(k.cat || '')}</small> ${esc(k.name)}`, G.map((g) => num(g.kpi[k.name])), ppl(k.by === 'teeth' ? '개' : '건'))).join('')}</table></div></div>
    <div class="card"><h4>🧭 신환 내원경로 <small class="muted">(${P[3].lbl})</small></h4>${rt.map(([k, v]) => `<div class="hbar"><span>${esc(k)}</span><i style="width:${Math.round(v / rtMax * 100)}%"></i><b>${v}</b></div>`).join('') || '<p class="muted sm">입력된 내원경로가 없어요.</p>'}
        ${rtMiss ? `<p class="muted sm">미입력(가까워서 내원) ${rtMiss}명은 빼고 보여요.</p>` : ''}</div>
    ${detail}
    <div class="card meetNote"><div class="row between"><h4>📝 ${mode === 'week' ? '주간' : '월간'} 회의 메모 <small class="muted">${P[3].lbl} · Claude 분석 결과와 회의에서 정한 것</small></h4>
      ${!noteEdit ? '<button class="ghost sm noprint" id="mnEdit">수정</button>' : ''}</div>
      ${noteEdit ? `<textarea id="mnText" rows="12" placeholder="Claude 분석 답변을 그대로 붙여 넣고, 회의에서 정한 것을 덧붙여 적어 주세요.">${esc(nCur.note || '')}</textarea>
        <div class="row noprint"><button class="primary" id="mnSave">저장</button>${nCur.note ? '<button class="ghost" id="mnCancel">취소</button>' : ''}</div>`
        : `<div class="mdBody">${mdLite(nCur.note)}</div><p class="muted sm">${esc(nCur.noteBy || '')} · ${nCur.noteAt?.toDate ? nCur.noteAt.toDate().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''} 저장</p>`}
      ${nPrev.note ? `<details class="noprint"><summary>지난 ${mode === 'week' ? '주' : '달'} (${P[2].lbl}) 메모 보기 — 지난번에 정한 일 확인</summary><div class="mdBody">${mdLite(nPrev.note)}</div></details>` : ''}</div>`);
  document.getElementById('mnEdit')?.addEventListener('click', () => go('meet', { mode, at: sub?.at, noteEdit: 1 }));
  document.getElementById('mnCancel')?.addEventListener('click', () => go('meet', { mode, at: sub?.at }));
  document.getElementById('mnSave')?.addEventListener('click', async () => {
    const note = document.getElementById('mnText').value.trim();
    try { await setDoc(doc(db, 'meetWeek', noteId(P[3])), { note, noteBy: me.name, noteAt: serverTimestamp() }, { merge: true }); toast('회의 메모를 저장했어요'); go('meet', { mode, at: sub?.at }); }
    catch (e) { alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
  $app.querySelectorAll('.resvIn').forEach((el) => el.onchange = async () => {
    const v = el.value.trim() === '' ? null : num(el.value), k = el.dataset.k, [store, field, label] = RV[k];
    try { await setDoc(doc(db, 'meetWeek', el.dataset.w), { [field]: v, by: me.name, at: serverTimestamp() }, { merge: true }); store[el.dataset.w] = v ?? ''; const c = document.getElementById('resvChg-' + k); if (c) c.innerHTML = resvChgHtml(k);
      const rc = $app.querySelector(`[data-rate="${el.dataset.w}"]`); if (rc) rc.innerHTML = rateCell(el.dataset.w); const rg = document.getElementById('resvChg-rate'); if (rg) rg.innerHTML = rateChg();
      tbCache = null; toast(`${label}를 저장했어요`); } catch (e) { alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
  $app.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => go('meet', { mode: b.dataset.mode }));
  document.getElementById('pPrev').onclick = () => go('meet', { mode, at: shiftAt(-1) });
  document.getElementById('pNext').onclick = () => go('meet', { mode, at: shiftAt(1) });
  document.getElementById('pPrint').onclick = () => window.print();
  // Claude 분석: 이 화면의 숫자(합계만, 환자 정보 없음)와 요청문을 복사 → Claude 채팅에 붙여 넣기
  document.getElementById('pAI').onclick = async () => {
    const unit = mode === 'week' ? '주' : '달';
    const row = (name, vals, f = (v) => comma(Math.round(v))) => `| ${name} | ${vals.map(f).join(' | ')} |`;
    const m1 = (v) => comma(Math.round(v / 1e4)) + '만';
    const lines = [
      `플레르치과 ${mode === 'week' ? '주간' : '월간'} 회의 자료예요. 보는 ${unit}: ${title}`,
      partial ? `(보는 ${unit}는 ${lastDay}까지만 반영된 중간 집계예요)` : '',
      '', `| 항목 | ${P.map((x, i) => x.lbl + (i === 3 ? ' (보는 ' + unit + ')' : '')).join(' | ')} |`, `|---|${P.map(() => '---').join('|')}|`,
      row('총 매출', V('fee'), m1), row('비급여', V('nonpay'), m1), row('공단 청구액', V('claim'), m1), row('본인부담', V('copay'), m1),
      mode === 'month' ? row('총 환자 수(실인원)', MM.map((x) => num(x.patients))) : '',
      row('내원 수(연인원)', V('visits')), row('신환', V('np')), row('진료일수', V('work')), row('일평균 내원', V('avg'), (v) => (Math.round(v * 10) / 10).toString()),
      ...kpiItems.map((k) => row(`${k.name}${k.by === 'teeth' ? '(개)' : '(건)'}`, G.map((g) => num(g.kpi[k.name])))),
      mode === 'week' ? `| 주 초 예약 수(그 주 월 9시) | ${P.map((x) => (emp(resv[x.s]) ? '미입력' : comma(num(resv[x.s])))).join(' | ')} |` : '',
      mode === 'week' ? `| 총 예약 수(다음 주 월 9시, 미이행·취소 포함) | ${P.map((x) => (emp(resvFin[x.s]) ? '미입력' : comma(num(resvFin[x.s])))).join(' | ')} |` : '',
      mode === 'week' ? `| 미이행 수 | ${P.map((x) => (emp(resvNo[x.s]) ? '미입력' : comma(num(resvNo[x.s])))).join(' | ')} |` : '',
      mode === 'week' ? `| 취소 수 | ${P.map((x) => (emp(resvCan[x.s]) ? '미입력' : comma(num(resvCan[x.s])))).join(' | ')} |` : '',
      mode === 'week' ? `| 이행률 | ${P.map((x) => { const r = rateOf(x.s); return r ? pct1(r.ok) : '미입력'; }).join(' | ')} |` : '',
      mode === 'week' && !emp(resv[resvWeeks[4]]) ? `다음 주(이번 주) 주 초 예약 수: ${resv[resvWeeks[4]]}건` : '',
      rt.length ? `\n보는 ${unit} 신환 내원경로: ${rt.map(([k, v]) => `${k} ${v}명`).join(', ')}${rtMiss ? ` (미입력 ${rtMiss}명)` : ''}` : '',
      '', `위 숫자로 원장·실장·팀장 ${mode === 'week' ? '주간' : '월간'} 회의용 분석을 해 줘. 한국어로, 짧고 쉽게.`,
      `1) 이번 ${unit} 핵심 변화 3가지 (지난 3${unit === '주' ? '주' : '개월'} 흐름과 비교)`,
      '2) 좋아진 점과 걱정되는 점, 그 이유로 짐작되는 것',
      `3) 다음 ${unit}에 해 볼 행동 3가지 (데스크·진료팀이 바로 할 수 있는 것)`,
      '4) 회의 때 팀에 물어볼 질문 2가지',
      '숫자가 0이거나 비어 있으면 자료가 없는 것일 수 있으니 그렇게 보고 판단해 줘.'
    ].filter((x) => x !== '').join('\n');
    let ok = false;
    try { await navigator.clipboard.writeText(lines); ok = true; } catch (e) { /* 아래에서 직접 복사 */ }
    const w = document.createElement('div'); w.className = 'modal';
    w.innerHTML = `<div class="card modalBox"><h3>🤖 Claude 분석</h3>
      <p>${ok ? '✅ 분석 요청문을 복사했어요.' : '아래 글을 모두 선택해서 복사해 주세요.'} Claude 채팅에 <b>붙여 넣기(Ctrl+V)</b> 하면 분석해 줘요.</p>
      <p class="muted sm">환자 이름 같은 개인정보는 없고, 합계 숫자만 들어 있어요.</p>
      <textarea readonly rows="10" style="width:100%;font-size:.8rem">${esc(lines)}</textarea>
      <div class="row"><a class="btn primary" href="https://claude.ai/new" target="_blank" rel="noopener">Claude 열기</a><button class="ghost" id="aiClose">닫기</button></div></div>`;
    document.body.appendChild(w);
    w.querySelector('#aiClose').onclick = () => w.remove(); w.onclick = (e) => { if (e.target === w) w.remove(); };
    if (!ok) w.querySelector('textarea').select();
  };
}
// 저장된 진료내역 합계(tx)로 지금 기준에 맞춰 셈. tx가 없는 예전 자료는 올릴 때 센 값(kpi) 사용
function kpiCount(days, items) {
  const out = {};
  days.forEach((x) => {
    const tx = x.dw?.tx;
    items.forEach((k) => {
      let n = 0;
      if (tx) { let re; try { re = new RegExp(k.kw); } catch (e) { return; } tx.forEach((e) => { if (re.test(e.t)) n += k.by === 'teeth' ? e.n : e.v; }); }
      else n = num(x.dw?.kpi?.[k.name]);
      out[k.name] = (out[k.name] || 0) + n;
    });
  });
  return out;
}
// 덴트웹 자료 올리기: 같은 기간을 다시 올리면 그 기간의 덴트웹 숫자를 새 파일 기준으로 통째로 바꿔요
// (결제 취소·재결제로 날짜가 바뀐 경우, 예전 날짜에 남아 있던 금액도 지워져요. 직접 입력한 일계표 내용은 그대로)
const DW_FIELDS = {
  pay: ['card', 'cash', 'other', 'receipt', 'refund', 'payCount', 'payAt'],
  fee: ['fee', 'claim', 'copay', 'nonpay', 'discount', 'unpaid', 'feePaid', 'routes', 'byDoctor', 'byStaff', 'staffClaim', 'staffPts', 'doctorPts', 'patients', 'newPatients', 'kpi', 'tx', 'zeroBy', 'feeAt']
};
const isClosedDay = (ds) => { const d = new Date(ds + 'T00:00:00'); return d.getDay() === 0 || !!HOLIDAYS[ds]; };
function dayRange(a, b) { const out = []; const d = new Date(a + 'T00:00:00'); while (ymd(d) <= b) { out.push(ymd(d)); d.setDate(d.getDate() + 1); } return out; }
async function applyDentweb(parsed) {
  tbCache = null;
  const keys = Object.keys(parsed.days).sort();
  const from = parsed.from || keys[0], to = parsed.to || keys[keys.length - 1];
  const fields = DW_FIELDS[parsed.kind === 'pay' ? 'pay' : 'fee'];
  // 마감한 달은 덴트웹 자료를 바꾸지 않아요
  const mos = [...new Set(dayRange(from, to).map((d) => d.slice(0, 7)))];
  const lockedMos = [];
  for (const mo of mos) { const x = await getDoc(doc(db, 'incentive', mo)).catch(() => null); if (x?.exists() && x.data().lock) lockedMos.push(mo); }
  if (lockedMos.length) return { keys, cleared: 0, skipped: [], locked: lockedMos };
  let cleared = 0;
  for (const day of dayRange(from, to)) {
    const ref = doc(db, 'daily', day); const snap = await getDoc(ref);
    const cur = snap.exists() ? snap.data() : null; const nw = parsed.days[day];
    if (!nw && !(cur?.dw && fields.some((k) => k in cur.dw))) continue;   // 새 자료도 예전 자료도 없는 날
    const dw = { ...(cur?.dw || {}) }; fields.forEach((k) => delete dw[k]);
    if (nw) Object.assign(dw, nw, { [parsed.kind === 'pay' ? 'payAt' : 'feeAt']: today() }); else cleared++;
    await setDoc(ref, { ...(cur || {}), month: day.slice(0, 7), dw, updatedAt: serverTimestamp(), updatedBy: me.name });
    dwMirror(day, { month: day.slice(0, 7), dw });
  }
  // 월 실인원·신환·내원경로: 파일이 그 달 1일(휴진일 제외)부터 들어 있을 때만 바꿔요 (일부 기간만 올리면 실인원이 틀어지기 때문)
  const skipped = [];
  for (const [mo, M] of Object.entries(parsed.months || {})) {
    const start = mo + '-01';
    const coversStart = start >= from || dayRange(start, from).slice(0, -1).every(isClosedDay);
    if (!coversStart) { skipped.push(mo); continue; }
    const ref = doc(db, 'dwMonth', mo); const snap = await getDoc(ref); const cur = snap.exists() ? snap.data() : {};
    await setDoc(ref, { ...cur, patients: M.charts.size, newPatients: M.newCharts.size, routes: M.routes, feeAt: today(), lastDay: keys.filter((d) => d.startsWith(mo)).pop() || '' });
  }
  return { keys, cleared, skipped };
}

// ---------- 대시보드 ----------
// 막대그래프: 값이 비슷해도 차이가 보이게 세로축을 자동으로 맞춤 (0이 아닌 곳부터 시작하면 아래에 표시)
function vbars(pts, { fmt = (v) => comma(Math.round(v)), color = 'var(--ch1)', zero = false, sel = -1 } = {}) {
  const vals = pts.map((p) => num(p.v)), pos = vals.filter((v) => v > 0);
  const M = Math.max(0, ...vals), m = pos.length ? Math.min(...pos) : 0;
  let base = 0;
  if (!zero && pos.length > 1 && M > 0) base = M === m ? M * 0.5 : Math.max(0, m - (M - m) * 0.6);
  const h = (v) => (v <= 0 ? 0 : Math.round(14 + ((v - base) / ((M - base) || 1)) * 86));
  return `<div class="vbars${sel >= 0 ? ' hasSel' : ''}" style="--bc:${color}">${pts.map((p, i) => `<div class="${i === sel ? 'sel' : ''}"><b>${p.v ? fmt(p.v) : '-'}</b><i style="height:${h(num(p.v))}%" title="${esc(p.label)} ${fmt(num(p.v))}"></i><small>${esc(p.label)}</small></div>`).join('')}</div>${base > 0 ? `<p class="axisNote">세로축은 ${fmt(base)}부터 시작해요</p>` : ''}`;
}
const chg = (cur, prev) => { if (!prev) return '<span class="chg">-</span>'; const r = (cur - prev) / prev * 100; return `<span class="chg ${r > 0.05 ? 'up' : r < -0.05 ? 'down' : ''}">${r > 0.05 ? '▲ ' + r.toFixed(1) + '%' : r < -0.05 ? '▼ ' + Math.abs(r).toFixed(1) + '%' : '변화 없음'}</span>`; };
async function dashData(month) {
  const [y, m] = month.split('-').map(Number);
  const isA = me.role === 'admin', none = { exists: () => false, data: () => null, docs: [] };
  const [ds, incDoc, incAll, people, salSnap, org, products] = await Promise.all([getDocs(query(collection(db, 'daily'), where('month', '==', month))), isA ? getDoc(doc(db, 'incentive', month)) : none,
    isA ? getDocs(collection(db, 'incentive')) : none, loadPeople(), isA ? getDocs(collection(db, 'salaries')) : none, loadOrg(), loadProducts(true)]);
  const schDoc = isA ? await getDoc(doc(db, 'schedules', month)).catch(() => null) : null;
  let inc = incDoc.exists() ? incDoc.data() : null;
  if (!inc) { const prev = incAll.docs.map((x) => x.id).filter((k) => k < month).sort().pop(); if (prev) inc = incAll.docs.find((x) => x.id === prev).data(); }
  const sal = {}; salSnap.docs.forEach((x) => { sal[x.id] = x.data(); });
  const { people: mPeople, teamOf, monthly, tmap } = await monthPeople(month, people, org, sal);   // 지난 달은 그때 명단·월급여로
  const cands = payCandidates(mPeople);
  const staff = cands.filter((p) => inPay(p, inc?.payIn, tmap)), doctors = cands.filter((p) => p.role === 'doctor' && !noPay(p, tmap));
  const ratio = num(inc?.ratio) || 20;
  // 근무 비율(장기 휴가 등): 그 달에 저장한 설정에만 적용
  const workPct = incDoc.exists() ? (inc?.workPct || {}) : {};
  const effPay = (uid) => monthly(uid) * num(workPct[uid] ?? 100) / 100;
  // 목표용 인건비: 세전 월급여 + 퇴직금 + 4대보험 회사분 (renderIncentive와 같은 계산)
  const supMap = isA ? await loadSupportMap(month) : {};
  const costPay = (uid) => laborOf(monthly(uid), supMap[uid]) * num(workPct[uid] ?? 100) / 100;
  const totalPay = staff.reduce((s, p) => s + costPay(p.uid), 0);
  const target = totalPay / (ratio / 100);
  const clinicTeams = inc ? clinicTeamsNow(inc.clinicTeams, [...new Set(staff.map(teamOf))]) : [];
  const payOfTeam = (t) => staff.filter((p) => teamOf(p) === t).reduce((s, p) => s + costPay(p.uid), 0);
  const clinicPay = clinicTeams.reduce((s, t) => s + payOfTeam(t), 0);
  const tWeights = teamWeights(clinicTeams, payOfTeam, inc, inc?.splitBy === 'doctor' && isA ? await doctorRevShare(month) : null).w;
  // 매출 합계
  const days = ds.docs.map((x) => ({ id: x.id, ...x.data() })).sort((a, b) => a.id.localeCompare(b.id));
  // 매출(성과) = 덴트웹 진료일 기준 총진료비
  const dmap = {}; days.forEach((x) => { dmap[x.id] = num(x.dw?.fee); });
  const paid = days.reduce((s2, x) => s2 + num(x.dw?.card) + num(x.dw?.cash) + num(x.dw?.other), 0);
  const patients = days.reduce((s2, x) => s2 + num(x.dw?.patients), 0), newPts = days.reduce((s2, x) => s2 + num(x.dw?.newPatients), 0);
  const byDoctor = {}; days.forEach((x) => Object.entries(x.dw?.byDoctor || {}).forEach(([n, v]) => { byDoctor[n] = (byDoctor[n] || 0) + num(v); }));
  const byDay = Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => { const k = `${month}-${pad(i + 1)}`; return { d: k, v: dmap[k] || 0 }; });
  const total = byDay.reduce((s, x) => s + x.v, 0);
  const byStaff = {}; days.forEach((x) => Object.entries(x.dw?.byStaff || {}).forEach(([n, v]) => { byStaff[n] = (byStaff[n] || 0) + num(v); }));
  const adj = JSON.parse(JSON.stringify(inc?.adjust || {}));
  const ADJ = [['ins', '보험 조정'], ['prev', '전월 미달성']];   // 타팀 지원은 '실제 진료한 사람' 기준이라 차감하지 않아요
  const adjSum = (t) => ADJ.reduce((s, [k]) => s + num(adj[t]?.[k]), 0);
  const byDocMode = inc?.splitBy === 'doctor';
  // 원장별 팀이면 팀 매출 = 연결한 원장의 진료비, 아니면 담당직원 기준 팀원 매출 합
  const teamRev = (t) => byDocMode && inc?.teamDoctor?.[t] ? num(byDoctor[inc.teamDoctor[t]]) : staff.filter((p) => teamOf(p) === t).reduce((s, p) => s + (byStaff[p.name] || 0), 0);
  const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
  const ring = (p) => `<div class="ring" style="--p:${Math.min(100, p)}"><span>${p}%</span></div>`;
  const totalAdj = clinicTeams.reduce((s, t) => s + adjSum(t), 0);
  const totalOver = total - totalAdj - target;
  // 팀 안 분배: 근무 반영 월급여 비율 × (팀장 가중치) · 1인 상한(월급의 %) · 병원 전체 목표 미달이면 진료팀 지급 없음(설정)
  const mode = inc?.mode || 'mock', lw = num(inc?.leaderWeight) || 1.5, cap = num(inc?.capPct);
  const gated = false;   // 병원 전체 미달 차단 대신 '부족분은 함께' 규칙을 써요
  // 팀 상여금 = (그 팀 초과 매출 − 다른 팀 부족분 합) × 진료팀 비율. 팀 안에서는 근무 비율대로 나누고 팀장은 가중치만큼 더
  const ts = 1, rate0 = num(inc?.clinicRate);
  const tInfo = clinicTeams.map((t) => { const tg = target * (tWeights[t] || 0), rev = teamRev(t), a = adjSum(t); return { t, tg, rev, a, over: rev - a - tg }; });
  const shortAll = tInfo.reduce((s, x) => s + Math.min(0, x.over), 0);
  const poolAmt = 0;
  const wdays = byDocMode ? teamWorkDays(month, schDoc?.exists?.() ? schDoc.data() : null, staff, teamOf, clinicTeams, inc) : {};
  const teamCards = clinicTeams.map((t, i) => {
    const { tg, rev, a, over } = tInfo[i];
    const others = shortAll - Math.min(0, over), base = over > 0 ? Math.max(0, over + others) : 0;
    const raw = base * rate0 / 100, own = raw, pool = 0;
    // 원장별 팀: 이 팀 원장과 일한 날수 비율로 (팀장은 자기 팀에서만 가중치) · 그 밖: 팀원 근무 비율대로
    const mem = (byDocMode ? staff.filter((p) => num(wdays[p.uid]?.[t]) > 0) : staff.filter((p) => teamOf(p) === t))
      .sort((x, z) => (teamOf(x) === t && x.role === 'leader' ? -1 : 0) - (teamOf(z) === t && z.role === 'leader' ? -1 : 0));
    const lead = (p) => p.role === 'leader' && teamOf(p) === t;
    const wOf = (p) => (byDocMode ? num(wdays[p.uid]?.[t]) : num(workPct[p.uid] ?? 100) / 100) * (lead(p) ? lw : 1); const wsum = mem.reduce((s, p) => s + wOf(p), 0);
    const people = mem.map((p) => { const share = wsum ? raw * wOf(p) / wsum : 0, lim = cap ? monthly(p.uid) * cap / 100 : Infinity;
      return { name: p.name, leader: lead(p), days: byDocMode ? Math.round(num(wdays[p.uid]?.[t]) * 10) / 10 : null, amt: Math.round(Math.min(share, lim)), capped: share > lim }; });
    return { t, i, tg, rev, a, over, others, base, raw, own, pool, amt: people.reduce((s, x) => s + x.amt, 0), people };
  });
  // 무수가 진료 건수: 팀별 합계 (담당직원의 팀 기준, 참고용)
  const zeroBy = {}; days.forEach((x) => Object.entries(x.dw?.zeroBy || {}).forEach(([n, z]) => { const o = zeroBy[n] ||= { o: 0, e: 0 }; o.o += num(z.o); o.e += num(z.e); }));
  const parity = { odd: inc?.parity?.odd || clinicTeams[0] || '', even: inc?.parity?.even || clinicTeams[1] || clinicTeams[0] || '' };
  const zeroTeams = clinicTeams.map((t) => { let tot = 0, other = 0;
    staff.filter((p) => teamOf(p) === t).forEach((p) => { const z = zeroBy[p.name]; if (!z) return; tot += z.o + z.e; if (parity.odd !== t) other += z.o; if (parity.even !== t) other += z.e; });
    return { t, tot: Math.round(tot), other: Math.round(other) }; });
  const zeroHas = days.some((x) => x.dw?.zeroBy);
  // 무수가 점검: 진료비 자료는 있는데 무수가 집계가 없는 날(기능이 생기기 전 올린 자료) · 진료팀 밖·담당직원 없음 건수
  const feeDaysList = days.filter((x) => num(x.dw?.fee)).map((x) => x.id).sort();
  const zeroMissing = feeDaysList.filter((id) => !days.find((x) => x.id === id)?.dw?.zeroBy);
  const clinicNames = new Set(staff.filter((p) => clinicTeams.includes(teamOf(p))).map((p) => p.name));
  let zeroNone = 0, zeroOut = 0; Object.entries(zeroBy).forEach(([n, z]) => { const v = z.o + z.e; if (n === '(미입력)') zeroNone += v; else if (!clinicNames.has(n)) zeroOut += v; });
  const zeroInfo = { feeDays: feeDaysList.length, missing: zeroMissing, none: Math.round(zeroNone), out: Math.round(zeroOut) };
  const unitRes = (inc?.units || []).filter((u) => num(u.rate) > 0).map((u) => ({ name: u.name, amt: Math.max(0, totalOver) * num(u.rate) / 100, rate: u.rate }));
  // 비진료부 항목 → 사람별: 항목 이름이 그 사람의 팀(조직도 부서)이나 직함과 같으면 대상, 근무 비율대로 나눠요
  { const titleOf = tmap;
    const wOf = (p) => num(inc?.workPct?.[p.uid] ?? 100);
    unitRes.forEach((u) => { const mem = staff.filter((p) => teamOf(p) === u.name || titleOf[p.name] === u.name || (p.team || '').trim() === u.name);
      const ws = mem.reduce((a2, p) => a2 + wOf(p), 0); u.people = mem.map((p) => ({ uid: p.uid, name: p.name, amt: ws ? Math.round(u.amt * wOf(p) / ws) : 0 })); }); }
  const docRes = !inc?.useDoctors ? [] : doctors.map((p) => { const r = num(inc?.doctorRatios?.[p.uid]) || ratio, tg = monthly(p.uid) / (r / 100), rev = byDoctor[p.name] || 0;
    return { p, tg, rev, amt: Math.max(0, rev - tg) * num(inc?.doctorRates?.[p.uid]) / 100 }; });
  // 구강용품: 판매 마진 × 비율 → 판매한 어시스트에게
  const goodsBy = {};
  days.forEach((x) => (x.goods || []).forEach((g) => { if (!g.product && !g.productId) return; const pr = findProduct(products, g); const mg = goodsFinal(g) - (pr ? num(pr.cost) * num(g.qty) : 0);
    const k = g.assist || '(어시스트 없음)'; goodsBy[k] ||= { mg: 0, n: 0 }; goodsBy[k].mg += mg; goodsBy[k].n += num(g.qty); }));
  const goodsRate = num(inc?.goodsRate);
  const goodsTotal = Object.values(goodsBy).reduce((s, v) => s + Math.max(0, v.mg) * goodsRate / 100, 0);
  const incTotal = teamCards.reduce((s, c) => s + c.amt, 0) + unitRes.reduce((s, u) => s + u.amt, 0) + docRes.reduce((s, d) => s + d.amt, 0) + goodsTotal;
  const sumMap = (key) => { const o = {}; days.forEach((x) => Object.entries(x.dw?.[key] || {}).forEach(([n, v]) => { o[n] = (o[n] || 0) + num(v); })); return o; };
  const staffClaim = sumMap('staffClaim'), staffPts = sumMap('staffPts'), doctorPts = sumMap('doctorPts');
  const claimTotal = days.reduce((s2, x) => s2 + num(x.dw?.claim), 0);
  const claimByDay = {}; days.forEach((x) => { claimByDay[x.id] = num(x.dw?.claim); });
  // 담당직원 미입력 매출 (어느 팀에도 안 잡혀요)
  const unassigned = num(byStaff['(미입력)']), unassignedPts = num(staffPts['(미입력)']);
  const unassignedDays = days.map((x) => ({ d: x.id, v: num(x.dw?.byStaff?.['(미입력)']) })).filter((x) => x.v > 0);
  const out = { staffClaim, staffPts, doctorPts, claimTotal, claimByDay, ds, incDoc, inc, staff, doctors, teamOf, target, clinicTeams, days, paid, patients, newPts, byDoctor, byDay, total, byStaff, adj, ADJ, adjSum, pct, ring, totalAdj, totalOver, teamCards, unitRes, docRes, goodsBy, goodsRate, goodsTotal, incTotal, ratio,
    mode, lw, cap, gated, ts, poolAmt, zeroTeams, zeroHas, zeroInfo, parity, unassigned, unassignedPts, unassignedDays, lock: incDoc.exists() ? incDoc.data().lock || null : null };
  // 마감한 달은 마감 때 숫자로 고정
  if (out.lock?.snap) Object.assign(out, out.lock.snap);
  return out;
}

async function renderDash() {
  const now = new Date();
  const month = sub?.month || `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const [y, m] = month.split('-').map(Number);
  const shift = (k) => { const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const D = await dashData(month);
  // 주간 예약 수(회의 자료에서 입력): 이 달까지 가장 최근에 적은 주 초·확정 숫자 — 누르면 위 보드에 두 줄로
  const resvK = await (async () => {
    const mw = {}; (await getDocs(collection(db, 'meetWeek')).catch(() => ({ docs: [] }))).docs.forEach((d) => { mw[d.id] = d.data(); });
    const has = (v) => v !== undefined && v !== null && v !== '';
    const endW = ymd(new Date(y, m, 0));
    const lastOf = (k) => Object.keys(mw).filter((w) => w <= endW && has(mw[w][k])).sort().pop();
    const wl = (w) => w ? `${+w.slice(5, 7)}/${+w.slice(8)}주` : '';
    const s0 = lastOf('resv'), f0 = lastOf('resvFinal');
    const r0 = Object.keys(mw).filter((w) => w <= endW && has(mw[w].resvFinal) && has(mw[w].resvCancel) && has(mw[w].resvNoShow) && num(mw[w].resvFinal)).sort().pop();
    const okR = r0 ? Math.round((num(mw[r0].resvFinal) - num(mw[r0].resvCancel) - num(mw[r0].resvNoShow)) / num(mw[r0].resvFinal) * 1000) / 10 : null;
    return `<button class="kpi tm" data-tm="resv"><span>예약 · 주 초 <small class="muted">${wl(s0)}</small></span><b>${s0 ? comma(num(mw[s0].resv)) + '건' : '-'}</b></button>
        <button class="kpi tm" data-tm="resv"><span>예약 · 총(확정) <small class="muted">${wl(f0)}</small></span><b>${f0 ? comma(num(mw[f0].resvFinal)) + '건' : '-'}</b></button>
        <button class="kpi tm" data-tm="resvRate"><span>예약 이행률 <small class="muted">${wl(r0)}</small></span><b>${okR !== null ? okR + '%' : '-'}</b></button>`;
  })();
  const { ds, incDoc, inc, staff, doctors, teamOf, target, clinicTeams, days, paid, patients, newPts, byDoctor, byDay, total, byStaff, adj, ADJ, adjSum, pct, ring, totalAdj, totalOver, teamCards, unitRes, docRes, goodsBy, goodsRate, goodsTotal, incTotal, ratio } = D;
  if (me.role === 'admin') publishPerf(month, D).catch((e) => console.error('성과 공개 실패', e));
  const maxDay = Math.max(1, ...byDay.map((x) => x.v));
  const W = (n) => comma(Math.round(n));
  // 경영 지표: 매출 구성, 환자, 핵심진료, 6개월 흐름
  const months6 = Array.from({ length: 6 }, (_, i) => shift(i - 5));
  const [mDocs, tDocs, kpiSet] = await Promise.all([Promise.all(months6.map((mo) => getDoc(doc(db, 'dwMonth', mo)))), getDocs(query(collection(db, 'daily'), where('month', 'in', months6))), getDoc(doc(db, 'settings', 'kpi'))]);
  const mInfo = {}; months6.forEach((mo, i) => { mInfo[mo] = mDocs[i].exists() ? mDocs[i].data() : null; });
  const trend = months6.map((mo) => { const dd = tDocs.docs.filter((x) => x.data().month === mo).map((x) => x.data().dw || {});
    return { mo, fee: dd.reduce((a2, x) => a2 + num(x.fee), 0), nonpay: dd.reduce((a2, x) => a2 + num(x.nonpay), 0), claim: dd.reduce((a2, x) => a2 + num(x.claim), 0), np: num(mInfo[mo]?.newPatients) }; });
  const sumF = (k) => days.reduce((a2, x) => a2 + num(x.dw?.[k]), 0);
  const kpiItems = kpiList(kpiSet.exists() ? kpiSet.data() : null);
  const kpiCats = [...new Set([...KPI_CATS, ...kpiItems.map((k2) => k2.cat || '기타')])].filter((c) => kpiItems.some((k2) => (k2.cat || '기타') === c));
  const kpiSum = kpiCount(days, kpiItems);
  const mi = mInfo[month] || {};
  const routes = Object.entries(mi.routes || {}).sort((a2, b2) => b2[1] - a2[1]);
  const maxR = Math.max(1, ...routes.map((r2) => r2[1]));
  const mx = (k) => Math.max(1, ...trend.map((t2) => t2[k]));
  const trendBars = (k, color) => vbars(trend.map((t2) => ({ label: +t2.mo.slice(5) + '월', v: t2[k] })), { color, sel: 5, fmt: k === 'np' ? (v) => comma(v) : (v) => (v / 1e8).toFixed(2) });
  void mx;
  // 핵심 진료 6개월 추이 (항목 이름을 누르면 바뀜)
  const kpiTrend = {}; kpiItems.forEach((k2) => { kpiTrend[k2.name] = months6.map((mo) => kpiCount(tDocs.docs.filter((x) => x.data().month === mo).map((x) => x.data()), [k2])[k2.name] || 0); });
  const kBoard = (name) => { const k2 = kpiItems.find((x) => x.name === name) || kpiItems[0]; if (!k2) return ''; const t = kpiTrend[k2.name]; const u = k2.by === 'teeth' ? '개' : '건';
    const avg = t.slice(0, 5).filter((v) => v > 0); const av = avg.length ? avg.reduce((a2, b2) => a2 + b2, 0) / avg.length : 0;
    return `<div class="row between"><h4>📈 ${esc(k2.cat || '')} · ${esc(k2.name)} <small class="muted">최근 6개월</small></h4><div class="sm">이번 달 <b>${comma(t[5])}${u}</b> · 지난달 대비 ${chg(t[5], t[4])} · 이전 평균 ${av ? av.toFixed(1) + u : '-'}</div></div>
      ${vbars(months6.map((mo, i) => ({ label: +mo.slice(5) + '월', v: t[i] })), { color: 'var(--ch3)', sel: 5, fmt: (v) => comma(v) })}`; };
  const lastDay = days.filter((x) => num(x.dw?.fee)).map((x) => x.id).sort().pop() || '';
  const feeAt = days.map((x) => x.dw?.feeAt || '').sort().pop() || '';
  // ⏱ 지난달 같은 시점 비교: 이 달 자료가 들어온 마지막 날(예: 10일)까지를 지난달 1~10일과 견줘요 (달이 아직 안 끝났을 때)
  const pace = (() => {
    if (!lastDay) return '';
    const cut = Number(lastDay.slice(8)); const mLast = new Date(y, m, 0).getDate();
    if (cut >= mLast) return '';
    const pm = shift(-1); const pmLast = new Date(y, m - 1, 0).getDate(); const pcut = Math.min(cut, pmLast);
    const curD = days.filter((x) => Number(x.id.slice(8)) <= cut);
    const prvD = tDocs.docs.filter((x) => x.data().month === pm && Number(x.id.slice(8)) <= pcut).map((x) => ({ id: x.id, ...x.data() }));
    if (!prvD.length) return '';
    const S = (arr, k) => arr.reduce((a2, x) => a2 + num(x.dw?.[k]), 0);
    const work = (arr) => arr.filter((x) => num(x.dw?.fee) || num(x.dw?.patients)).length;
    const wc = work(curD), wp = work(prvD);
    const rows = [['총 매출 (총진료비)', S(curD, 'fee'), S(prvD, 'fee'), '원'], ['비급여', S(curD, 'nonpay'), S(prvD, 'nonpay'), '원'], ['공단 청구액', S(curD, 'claim'), S(prvD, 'claim'), '원'],
      ['내원 수 (연인원)', S(curD, 'patients'), S(prvD, 'patients'), '회'], ['신환', S(curD, 'newPatients'), S(prvD, 'newPatients'), '명'],
      ['진료일 하루 평균 매출', wc ? S(curD, 'fee') / wc : 0, wp ? S(prvD, 'fee') / wp : 0, '원'], ['진료일 하루 평균 내원', wc ? S(curD, 'patients') / wc : 0, wp ? S(prvD, 'patients') / wp : 0, '회']];
    const kc = kpiCount(curD, kpiItems), kp = kpiCount(prvD, kpiItems);
    const f = (v, u) => u === '원' ? W(v) + '원' : (Number.isInteger(v) ? comma(v) : v.toFixed(1)) + u;
    const pmN = +pm.slice(5);
    return `<section class="card paceCard"><h3>⏱ 지난달 같은 시점과 비교 <small class="muted">${m}월 1~${cut}일 vs ${pmN}월 1~${pcut}일 · 진료일 ${wc}일 vs ${wp}일</small></h3>
      <div class="tbl"><table class="mt"><tr><th>항목</th><th class="r">이번 달 (${m}/1~${cut})</th><th class="r">지난달 (${pmN}/1~${pcut})</th><th class="r">변화</th></tr>
      ${rows.map(([l, a2, b2, u]) => `<tr><td>${l}</td><td class="r"><b>${f(a2, u)}</b></td><td class="r">${f(b2, u)}</td><td class="r">${chg(a2, b2)}</td></tr>`).join('')}</table></div>
      ${kpiItems.length ? `<details><summary class="sm">🦷 핵심 진료도 비교해 보기</summary><div class="tbl"><table class="mt"><tr><th>항목</th><th class="r">이번 달</th><th class="r">지난달</th><th class="r">변화</th></tr>
        ${kpiItems.map((k2) => { const u = k2.by === 'teeth' ? '개' : '건'; return `<tr><td>${esc(k2.cat || '')} · ${esc(k2.name)}</td><td class="r"><b>${comma(kc[k2.name] || 0)}${u}</b></td><td class="r">${comma(kp[k2.name] || 0)}${u}</td><td class="r">${chg(kc[k2.name] || 0, kp[k2.name] || 0)}</td></tr>`; }).join('')}</table></div></details>` : ''}
      <p class="muted sm">날짜(1~${cut}일)를 같게 맞춰 비교해요. 요일·공휴일 구성이 달라 진료일 수가 다를 수 있으니 '하루 평균' 줄도 같이 보세요.</p></section>`;
  })();

  shell(`
    <div class="row between"><div><p class="eyebrow">DASHBOARD</p><h1>대시보드</h1></div>
      <div class="row"><button class="ghost" id="mPrev">◀</button><b class="monthLbl">${y}년 ${m}월</b><button class="ghost" id="mNext">▶</button></div></div>
    ${freshH(lastDay, feeAt, month)}
    ${pace}
    <section class="card tbCard"><div id="tbRoot"><p class="muted">추이 보드를 불러오는 중…</p></div></section>
    <p class="muted sm tbGuide">👇 아래 숫자나 항목 이름을 누르면 위 보드가 그 항목의 흐름으로 바뀌어요.</p>
    <h3 class="dashH">💰 매출</h3>
    <div class="kpis dashK"><button class="kpi tm" data-tm="fee"><span>총 매출 (총진료비)</span><b>${W(total)}</b></button><button class="kpi tm" data-tm="nonpay"><span>비급여</span><b>${W(sumF('nonpay'))}</b></button>
      <button class="kpi tm" data-tm="claim"><span>공단 청구액</span><b>${W(sumF('claim'))}</b></button><button class="kpi tm" data-tm="copay"><span>본인부담</span><b>${W(sumF('copay'))}</b></button></div>
    <h3 class="dashH">👥 환자</h3>
    <div class="dashGrid two"><div class="card"><div class="kpis"><button class="kpi tm" data-tm="uniq"><span>총 환자 수 (실인원)</span><b>${mi.patients !== undefined ? comma(mi.patients) + '명' : '-'}</b></button>
        <button class="kpi tm" data-tm="visits"><span>내원 수 (연인원)</span><b>${comma(patients)}회</b></button><button class="kpi tm" data-tm="np"><span>신환</span><b class="accent">${mi.newPatients !== undefined ? comma(mi.newPatients) : comma(newPts)}명</b></button>
        <button class="kpi tm" data-tm="avg"><span>일평균 내원</span><b>${days.filter((x) => num(x.dw?.fee) || num(x.dw?.patients)).length ? (patients / days.filter((x) => num(x.dw?.fee) || num(x.dw?.patients)).length).toFixed(1) : '-'}명</b></button>
        ${resvK}</div></div>
      <div class="card tm routesCard" data-tm="routes"><h4>신환 내원경로 <small class="muted">누르면 간판·검색·소개 추이</small></h4>${routes.map(([k2, v]) => `<div class="hbar"><span>${esc(k2)}</span><i style="width:${Math.round(v / maxR * 100)}%"></i><b>${v}</b></div>`).join('') || '<p class="muted sm">자료가 없어요.</p>'}</div></div>
    <h3 class="dashH">🦷 핵심 진료 <small class="muted">진료내역에서 자동으로 세요</small></h3>
    <div class="kcatGrid">${kpiCats.map((c) => `<div class="card kcat"><h4>${esc(c)}</h4>${kpiItems.filter((k2) => (k2.cat || '기타') === c).map((k2) => `<button class="kline tm" data-tm="k:${esc(k2.name)}"><span>${esc(k2.name)}</span><b>${comma(kpiSum[k2.name] || 0)}<small>${k2.by === 'teeth' ? '개' : '건'}</small></b></button>`).join('')}</div>`).join('')}</div>

    ${me.role === 'admin' ? `    <details class="card"><summary class="sm"><b>⚙️ 핵심 진료 항목 고치기</b></summary>
      <p class="muted sm">덴트웹 진료내역에 들어가는 글자로 셉니다. 여러 글자는 | 로 이어요 (예: 인레이 셋팅|온레이 셋팅). 분류는 수면진료·임플란트·보철·보존·치주 중에 고르거나 새로 적어도 돼요. 저장하면 이미 올린 자료도 새 기준으로 바로 다시 세요.</p>
      <div id="kpiRows">${kpiItems.map((k2) => `<div class="row kpiRow"><input class="kC" list="kcatL" value="${esc(k2.cat || '')}" placeholder="분류"><input class="kN" value="${esc(k2.name)}" placeholder="이름"><input class="kK" value="${esc(k2.kw)}" placeholder="진료내역 글자"><select class="kB"><option value="teeth" ${k2.by === 'teeth' ? 'selected' : ''}>치아 수</option><option value="visit" ${k2.by !== 'teeth' ? 'selected' : ''}>진료 건수</option></select><button class="ghost sm kX">✕</button></div>`).join('')}</div>
      <datalist id="kcatL">${KPI_CATS.map((c) => `<option value="${c}">`).join('')}</datalist>
      <div class="row"><button class="sm" id="kAdd">+ 항목</button><button class="primary sm" id="kSave">저장</button></div></details>` : ''}

    <p class="muted sm">🎯 목표 대비 성과·인센티브·개인 성과는 위쪽 <b>🏅 성과</b> 탭에서 봐요.</p>`);
  const kRow = () => '<div class="row kpiRow"><input class="kC" list="kcatL" placeholder="분류"><input class="kN" placeholder="이름"><input class="kK" placeholder="진료내역 글자"><select class="kB"><option value="teeth">치아 수</option><option value="visit">진료 건수</option></select><button class="ghost sm kX">✕</button></div>';
  const bindKX = () => $app.querySelectorAll('.kX').forEach((b2) => b2.onclick = () => b2.closest('.kpiRow').remove());
  bindKX();
  const tb = mountTrendBoard(document.getElementById('tbRoot'), kpiItems);
  const pick = (key) => { $app.querySelectorAll('.tm').forEach((b2) => b2.classList.toggle('on', b2.dataset.tm === key)); tb.select(key);
    const r = document.querySelector('.tbCard').getBoundingClientRect(); if (r.top < 0 || r.top > innerHeight * 0.5) document.querySelector('.tbCard').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  $app.querySelectorAll('.tm').forEach((b2) => b2.onclick = () => pick(b2.dataset.tm));
  tb.init().then(() => $app.querySelectorAll('.tm').forEach((b2) => b2.classList.toggle('on', b2.dataset.tm === 'fee'))).catch((e) => { console.error(e); document.getElementById('tbRoot').innerHTML = '<p class="muted">추이 자료를 불러오지 못했어요.</p>'; });
  if (document.getElementById('kAdd')) document.getElementById('kAdd').onclick = () => { document.getElementById('kpiRows').insertAdjacentHTML('beforeend', kRow()); bindKX(); };
  if (document.getElementById('kSave')) document.getElementById('kSave').onclick = async () => {
    const items = [...$app.querySelectorAll('.kpiRow')].map((r2) => ({ cat: r2.querySelector('.kC').value.trim() || '기타', name: r2.querySelector('.kN').value.trim(), kw: r2.querySelector('.kK').value.trim(), by: r2.querySelector('.kB').value })).filter((x) => x.name && x.kw);
    await setDoc(doc(db, 'settings', 'kpi'), { items }); toast('저장했어요. 새 기준으로 다시 셌어요'); go('dash', sub);
  };
  document.getElementById('mPrev').onclick = () => go('dash', { month: shift(-1) });
  document.getElementById('mNext').onclick = () => go('dash', { month: shift(1) });
}

// ---------- 구강용품 (품목·재고·매입·판매) — 관리자 ----------
// products/{id}: {vendor, code, name, cost, price, staffPrice, memo}
// purchases/{id}: {date, productId, name, qty, cost, vendor, memo}
let productCache = null;
async function loadProducts(force = false) {
  if (productCache && !force) return productCache;
  const s = await getDocs(collection(db, 'products'));
  productCache = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
  return productCache;
}
const findProduct = (list, g) => list.find((p) => (g.productId && p.id === g.productId) || (g.product && p.name === g.product.trim()));
const marginOf = (p) => num(p.price) - num(p.cost);

async function renderGoods() {
  const tab = sub?.tab || 'list';
  const now = new Date();
  const month = sub?.month || `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const [products, purSnap, daySnap] = await Promise.all([loadProducts(true), getDocs(collection(db, 'purchases')), getDocs(collection(db, 'daily'))]);
  const purchases = purSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  // 판매: 일계표의 구강용품 판매내역
  const sales = [];
  daySnap.docs.forEach((d) => (d.data().goods || []).forEach((g) => { if (g.product || g.productId) sales.push({ ...g, date: d.id }); }));
  const inQty = {}, outQty = {};
  purchases.forEach((x) => { inQty[x.productId] = (inQty[x.productId] || 0) + num(x.qty); });
  sales.forEach((g) => { const p = findProduct(products, g); if (p) outQty[p.id] = (outQty[p.id] || 0) + num(g.qty); });
  const stock = (p) => (inQty[p.id] || 0) - (outQty[p.id] || 0) + num(p.baseStock);
  const W = (n) => comma(Math.round(n));
  const tabs = [['list', '📦 품목·재고'], ['buy', '🧾 매입 내역'], ['sell', '🛒 판매 현황']];
  let body = '';
  if (tab === 'list') {
    body = `<div class="row between"><p class="muted sm">재고 = 처음 재고 + 매입 수량 − 일계표 판매 수량</p><button class="primary" id="pNew">+ 새 제품</button></div>
      <div class="tbl"><table class="mt incT"><tr><th>거래처</th><th>제품코드</th><th>제품명</th><th class="r">구매단가</th><th class="r">판매단가</th><th class="r">직원단가</th><th class="r">마진</th><th class="r">마진율</th><th class="r">재고</th><th></th></tr>
      ${products.map((p) => `<tr><td>${esc(p.vendor)}</td><td>${esc(p.code)}</td><td><b>${esc(p.name)}</b>${p.memo ? `<br><small class="muted">${esc(p.memo)}</small>` : ''}</td>
        <td class="r">${W(p.cost)}</td><td class="r">${W(p.price)}</td><td class="r">${W(p.staffPrice)}</td><td class="r accent">${W(marginOf(p))}</td><td class="r">${num(p.price) ? Math.round(marginOf(p) / num(p.price) * 100) : 0}%</td>
        <td class="r"><b class="${stock(p) <= 0 ? 'neg' : ''}">${stock(p)}</b></td><td class="nowrap"><button class="ghost sm" data-pe="${p.id}">✏️</button></td></tr>`).join('') || '<tr><td colspan="10" class="muted">아직 등록한 제품이 없어요.</td></tr>'}</table></div>`;
  } else if (tab === 'buy') {
    body = `<section class="card form inline"><h3>매입 등록</h3><div class="row wrapRow">
        <label>날짜<input type="date" id="bDate" value="${today()}"></label>
        <label>제품<select id="bProd">${products.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
        <label>수량<input id="bQty" inputmode="numeric" value="1"></label>
        <label>구매단가<input id="bCost" inputmode="numeric" value="${products[0] ? num(products[0].cost) : ''}"></label>
        <label>메모<input id="bMemo"></label><button class="primary" id="bAdd">등록</button></div></section>
      <div class="tbl"><table class="mt incT"><tr><th>날짜</th><th>거래처</th><th>제품명</th><th class="r">수량</th><th class="r">구매단가</th><th class="r">금액</th><th>메모</th><th></th></tr>
      ${purchases.map((x) => `<tr><td>${esc(x.date)}</td><td>${esc(x.vendor)}</td><td>${esc(x.name)}</td><td class="r">${num(x.qty)}</td><td class="r">${W(x.cost)}</td><td class="r">${W(num(x.qty) * num(x.cost))}</td><td>${esc(x.memo)}</td><td><button class="ghost sm" data-bdel="${x.id}">🗑️</button></td></tr>`).join('') || '<tr><td colspan="8" class="muted">매입 내역이 없어요.</td></tr>'}</table></div>`;
  } else {
    const [y, m] = month.split('-').map(Number);
    const ms = sales.filter((g) => g.date.startsWith(month)).sort((a, b) => a.date.localeCompare(b.date));
    const rows = ms.map((g) => { const p = findProduct(products, g); const fin = goodsFinal(g); const mg = fin - (p ? num(p.cost) * num(g.qty) : 0); return { g, p, fin, mg }; });
    const by = {}; rows.forEach((r) => { const k = r.g.assist || '(어시스트 없음)'; by[k] ||= { fin: 0, mg: 0, n: 0 }; by[k].fin += r.fin; by[k].mg += r.mg; by[k].n += num(r.g.qty); });
    body = `<div class="row"><button class="ghost" id="sPrev">◀</button><b class="monthLbl">${y}년 ${m}월</b><button class="ghost" id="sNext">▶</button></div>
      <div class="kpis"><div class="kpi"><span>판매 금액</span><b>${W(rows.reduce((s, r) => s + r.fin, 0))}원</b></div><div class="kpi"><span>판매 마진</span><b class="accent">${W(rows.reduce((s, r) => s + r.mg, 0))}원</b></div><div class="kpi"><span>판매 수량</span><b>${rows.reduce((s, r) => s + num(r.g.qty), 0)}개</b></div></div>
      <h3>어시스트별</h3><div class="tbl"><table class="mt incT"><tr><th>어시스트</th><th class="r">수량</th><th class="r">판매 금액</th><th class="r">마진</th></tr>
      ${Object.entries(by).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="r">${v.n}</td><td class="r">${W(v.fin)}</td><td class="r accent">${W(v.mg)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">이 달 판매가 없어요.</td></tr>'}</table></div>
      <h3>판매 내역 <small class="muted">일계표에서 입력한 내용이에요</small></h3><div class="tbl"><table class="mt incT"><tr><th>날짜</th><th>제품</th><th>어시스트</th><th>직원</th><th class="r">수량</th><th class="r">최종금액</th><th class="r">마진</th><th>결제</th></tr>
      ${rows.map((r) => `<tr><td>${r.g.date}</td><td>${esc(r.g.product)}${r.p ? '' : ' <small class="warnTxt">(품목에 없음)</small>'}</td><td>${esc(r.g.assist)}</td><td>${r.g.staff ? '✓' : ''}</td><td class="r">${num(r.g.qty)}</td><td class="r">${W(r.fin)}</td><td class="r">${W(r.mg)}</td><td>${esc(r.g.pay)}</td></tr>`).join('')}</table></div>`;
  }
  shell(`<div class="row between"><div><p class="eyebrow">ORAL CARE</p><h1>구강용품</h1></div></div>
    <div class="chips">${tabs.map(([k, l]) => `<button data-gt="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <section class="card">${body}</section>`);
  $app.querySelectorAll('[data-gt]').forEach((b) => b.onclick = () => go('goods', { tab: b.dataset.gt, month }));
  const shiftM = (k) => { const [yy, mm] = month.split('-').map(Number); const d = new Date(yy, mm - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  document.getElementById('sPrev')?.addEventListener('click', () => go('goods', { tab, month: shiftM(-1) }));
  document.getElementById('sNext')?.addEventListener('click', () => go('goods', { tab, month: shiftM(1) }));
  document.getElementById('pNew')?.addEventListener('click', () => productModal(null));
  $app.querySelectorAll('[data-pe]').forEach((b) => b.onclick = () => productModal(products.find((p) => p.id === b.dataset.pe)));
  document.getElementById('bProd')?.addEventListener('change', (e) => { const p = products.find((x) => x.id === e.target.value); document.getElementById('bCost').value = p ? num(p.cost) : ''; });
  document.getElementById('bAdd')?.addEventListener('click', async () => {
    const p = products.find((x) => x.id === val('bProd')); if (!p) return toast('먼저 품목을 등록해 주세요');
    const qty = num(val('bQty')); if (!qty) return toast('수량을 넣어 주세요');
    await addDoc(collection(db, 'purchases'), { date: val('bDate'), productId: p.id, name: p.name, vendor: p.vendor || '', qty, cost: num(val('bCost')), memo: val('bMemo'), at: serverTimestamp() });
    toast('매입을 등록했어요'); go('goods', { tab: 'buy' });
  });
  $app.querySelectorAll('[data-bdel]').forEach((b) => b.onclick = async () => { if (!confirm('이 매입 기록을 지울까요?')) return; await deleteDoc(doc(db, 'purchases', b.dataset.bdel)); go('goods', { tab: 'buy' }); });
}

function productModal(p) {
  const v = p || { vendor: '', code: '', name: '', cost: '', price: '', staffPrice: '', memo: '', baseStock: '' };
  const w = document.createElement('div'); w.className = 'modal';
  const f = (k, l, n) => `<label>${l}<input id="pm_${k}" value="${esc(n ? (num(v[k]) ? comma(num(v[k])) : '') : v[k] ?? '')}" ${n ? 'inputmode="numeric"' : ''}></label>`;
  w.innerHTML = `<div class="modalBox form"><h2>${p ? '제품 수정' : '새 제품 추가'}</h2>
    ${f('vendor', '거래처')}<div class="two">${f('code', '제품코드')}${f('name', '제품명 *')}</div>
    <div class="three">${f('cost', '구매단가 (원)', 1)}${f('price', '판매단가 (원)', 1)}${f('staffPrice', '직원단가 (원)', 1)}</div>
    <div class="incFormula sm"><div><span>판매마진</span><b id="pm_m"></b></div><div><span>마진율</span><b id="pm_r"></b></div></div>
    ${f('baseStock', '처음 재고 (지금 가지고 있는 수량)', 1)}${f('memo', '메모')}
    <div class="row"><button class="primary" id="pm_save">${p ? '저장' : '제품 추가'}</button><button class="ghost" id="pm_x">취소</button>${p ? '<button class="ghost danger" id="pm_del">삭제</button>' : ''}</div></div>`;
  document.body.appendChild(w);
  const g = (k) => document.getElementById('pm_' + k);
  const calc = () => { const mg = num(g('price').value) - num(g('cost').value); g('m').textContent = comma(mg) + '원'; g('r').textContent = num(g('price').value) ? Math.round(mg / num(g('price').value) * 100) + '%' : '0%'; };
  ['cost', 'price'].forEach((k) => g(k).oninput = calc); calc();
  g('x').onclick = () => w.remove();
  g('save').onclick = async () => {
    const data = { vendor: g('vendor').value.trim(), code: g('code').value.trim(), name: g('name').value.trim(), cost: num(g('cost').value), price: num(g('price').value), staffPrice: num(g('staffPrice').value), baseStock: num(g('baseStock').value), memo: g('memo').value.trim(), updatedAt: serverTimestamp() };
    if (!data.name) return toast('제품명을 넣어 주세요');
    if (p) await setDoc(doc(db, 'products', p.id), data); else await addDoc(collection(db, 'products'), data);
    w.remove(); productCache = null; toast('저장했어요'); go('goods', { tab: 'list' });
  };
  g('del')?.addEventListener('click', async () => { if (!confirm(`${p.name}을(를) 삭제할까요?`)) return; await deleteDoc(doc(db, 'products', p.id)); w.remove(); productCache = null; go('goods', { tab: 'list' }); });
}

// 팀은 조직도 기준: 조직도에서 그 사람이 들어 있는 부서 이름 (조직도에 없으면 직원 명부의 팀)
const orgGroupMap = (org) => { const m = {}; (org?.groups || []).forEach((g) => (g.members || []).forEach((x) => { if (x.name) m[x.name.trim()] = g.name; })); return m; };
const isClinicTeam = (t) => /^진료\s*\d*\s*팀$|^진료\s*\d+$/.test((t || '').trim());
// 저장된 진료팀 목록 중 지금 조직도에 있는 팀만. 하나도 없으면(진료팀을 나누거나 합친 경우) 조직도의 진료팀을 자동으로
const clinicTeamsNow = (saved, teams) => { const keep = (saved || []).filter((t) => teams.includes(t)); return keep.length ? keep : teams.filter(isClinicTeam); };

// 조직도 자리 → 직원 명부의 부서·팀. 팀 위에 묶는 팀이 있으면 그 이름이 부서예요 (진료팀 › 진료팀1 → 부서 진료팀 / 팀 진료팀1)
// 권한은 '팀'으로 나누니 팀 이름은 조직도 이름 그대로 둬요
function orgPlace(groups, name) {
  const g = (groups || []).find((x) => x.name === name); if (!g) return { dept: name || '', team: /팀/.test(name || '') ? name : '' };
  const up = (groups || []).find((x) => x.id === g.parent), isT = /팀/.test(g.name);
  return { dept: isT && up && /팀/.test(up.name) ? up.name : g.name, team: isT ? g.name : '' };
}

// 인건비에 넣을 사람: 저장된 선택(payIn)이 있으면 그대로, 없으면 원장·급여 관리 대상 아님은 빼고 모두
const payCandidates = (people) => people.filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사' && p.role !== 'common');
const inPay = (p, payIn, tmap) => (payIn && p.uid in payIn ? !!payIn[p.uid] : p.role !== 'doctor' && !noPay(p, tmap));

// ---------- 달마다의 명단 (성과 계산용) ----------
// 지난 달은 그때의 명단·세전 월급여·팀을 incentive/basis__{월}에 고정해 두고 써요 → 입사·퇴사·연봉 인상·팀 이동이 지난 숫자를 바꾸지 않아요
// 이번 달부터는 지금 명부로 계산하되, 입사일이 그 달 뒤인 사람은 빼고 그 달에 퇴사한 사람(퇴사일 입력)은 넣어요
const monthNow = () => ymd(new Date()).slice(0, 7);
const inMonth = (p, month) => (!p.hireDate || p.hireDate.slice(0, 7) <= month) && ((p.work || '재직') !== '퇴사' || (!!p.leaveDate && p.leaveDate.slice(0, 7) >= month));
function basisRows(month, people, org, sal) {
  const gmap = orgGroupMap(org), title = {}; (org.groups || []).forEach((g) => (g.members || []).forEach((m) => { title[(m.name || '').trim()] = (m.title || '').trim(); }));
  const rows = {};
  people.filter((p) => ['active', 'roster'].includes(p.status) && p.role !== 'common' && inMonth(p, month)).forEach((p) => { const n = (p.name || '').trim();
    rows[p.uid] = { name: p.name || '', role: p.role || 'staff', job: p.job || '', team: gmap[n] || (p.team || '').trim(), title: title[n] || '', monthly: sal[p.uid]?.annual ? Math.round(sal[p.uid].annual / 12) : num(sal[p.uid]?.monthly) };
    if (p.noPay !== undefined) rows[p.uid].noPay = p.noPay; });
  return rows;
}
// 그 달 계산에 쓸 사람들: { people, teamOf, monthly, tmap, frozen }
async function monthPeople(month, people, org, sal) {
  let bs = null;
  if (month < monthNow() && me.role === 'admin') { const ref = doc(db, 'incentive', 'basis__' + month), d = await getDoc(ref); bs = d.exists() ? d.data() : null;
    if (!bs) { bs = { rows: basisRows(month, people, org, sal), at: today(), by: '자동' }; await setDoc(ref, bs); } }
  const rows = bs ? bs.rows : basisRows(month, people, org, sal);
  const list = Object.entries(rows).map(([uid, r]) => ({ uid, ...r, status: 'active', work: '재직' })).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  return { people: list, teamOf: (p) => rows[p.uid]?.team || '', monthly: (uid) => num(rows[uid]?.monthly), tmap: Object.fromEntries(list.map((p) => [p.name, p.title])), frozen: bs ? { at: bs.at, by: bs.by } : null };
}
// 새 달이 되면 명부·연봉·조직도를 고치기 전에 지난 세 달을 먼저 고정 (이미 고정된 달은 그대로). 관리자만
let basisDone = '';
async function keepBasis() {
  const now = monthNow(); if (me?.role !== 'admin' || basisDone === now) return;
  const [y, m] = now.split('-').map(Number), ms = [1, 2, 3].map((k) => { const d = new Date(y, m - 1 - k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; });
  const miss = []; for (const mo of ms) if (!(await getDoc(doc(db, 'incentive', 'basis__' + mo))).exists()) miss.push(mo);
  if (miss.length) { const [people, ss, org] = await Promise.all([loadPeople(), getDocs(collection(db, 'salaries')), loadOrg()]); const sal = Object.fromEntries(ss.docs.map((d) => [d.id, d.data()]));
    for (const mo of miss) await monthPeople(mo, people, org, sal); }
  basisDone = now;
}

// 성과 목표용 인건비 = 세전 월급여 + 퇴직금(세전 월급여÷12) + 4대보험 회사분
// 회사분은 급여 관리에 저장된 그 달 값(없으면 그 전 가장 최근 달), 급여 기록이 없는 사람은 세전 월급여 × 10.6%로 어림
const INS_EST = 0.106;
async function loadSupportMap(month) {
  const snap = await getDocs(collection(db, 'payroll')).catch(() => ({ docs: [] }));
  const map = {};
  snap.docs.filter((d) => d.id <= month).sort((a, b) => a.id.localeCompare(b.id)).forEach((d) => {
    Object.entries(d.data().rows || {}).forEach(([u, r]) => { if (r && r.support !== undefined && r.support !== null && r.support !== '') map[u] = { v: num(r.support), m: d.id }; });
  });
  return map;
}
// 원장별 매출 비중: 이 달 전 6개월의 일계표(daily) 원장별 진료비 합
async function doctorRevShare(month, n = 6) {
  const [y, m] = month.split('-').map(Number);
  const months = Array.from({ length: n }, (_, i) => { const d = new Date(y, m - 2 - i, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; });
  const snap = await getDocs(query(collection(db, 'daily'), where('month', 'in', months))).catch(() => ({ docs: [] }));
  const by = {}, seen = new Set();
  snap.docs.forEach((d) => { const x = d.data(); Object.entries(x.dw?.byDoctor || {}).forEach(([k, v]) => { if (k === '(미입력)' || !num(v)) return; by[k] = (by[k] || 0) + num(v); seen.add(x.month); }); });
  return { by, months: [...seen].sort() };
}
// 진료팀 목표 비중: splitBy가 'doctor'면 팀에 연결한 원장의 최근 매출 비중(직접 입력한 %가 있으면 그것), 아니면 인건비 비중
function teamWeights(teams, payOfTeam, inc, ds) {
  if (inc?.splitBy === 'doctor') {
    const man = inc.teamPct || {}, useMan = teams.some((t) => num(man[t]) > 0);
    const raw = teams.map((t) => useMan ? num(man[t]) : num(ds?.by?.[inc.teamDoctor?.[t]]));
    const sum = raw.reduce((a, b) => a + b, 0);
    if (sum > 0) return { w: Object.fromEntries(teams.map((t, i) => [t, raw[i] / sum])), by: useMan ? 'manual' : 'doctor' };
  }
  const tot = teams.reduce((a, t) => a + payOfTeam(t), 0);
  return { w: Object.fromEntries(teams.map((t) => [t, tot ? payOfTeam(t) / tot : 0])), by: 'pay' };
}
// 원장별 팀: 근무표로 '어느 원장 팀에서 일한 날'을 셈 (일요일·공휴일 제외, 반차·반비번은 반나절만)
// 자기 팀 원장이 쉬는 요일·휴진일에 출근하면 다른 팀 근무일로, crossDays(조커 등)는 그만큼 다른 팀으로 옮겨요
const WORK_FRAC = { '': 1, '야간빠짐': 1, '오전반차': 0.6, '오후반차': 0.4, '반차': 0.5, '오전비번': 0.5, '오후비번': 0.5 };
function teamWorkDays(month, sch, members, teamOf, teams, inc) {
  const [y, m] = month.split('-').map(Number), last = new Date(y, m, 0).getDate(), out = {};
  const closed = (t) => new Set(String(inc?.closedDays?.[t] || '').split(/[^\d]+/).filter(Boolean).map(Number));
  members.forEach((p) => {
    const own = teamOf(p), other = teams.find((t) => t !== own), r = out[p.uid] = {};
    if (!teams.includes(own)) return;
    const offDow = inc?.teamOffDow?.[own], cl = closed(own);
    for (let d = 1; d <= last; d++) {
      const dt = new Date(y, m - 1, d);
      if (dt.getDay() === 0 || HOLIDAYS[`${month}-${pad(d)}`]) continue;
      const c = codeOf(sch?.cells?.[p.uid]?.[d]), f = c in WORK_FRAC ? WORK_FRAC[c] : 0;
      if (!f) continue;
      const t = other && ((offDow !== undefined && offDow !== '' && dt.getDay() === Number(offDow)) || cl.has(d)) ? other : own;
      r[t] = (r[t] || 0) + f;
    }
    const mv = Math.min(num(inc?.crossDays?.[p.uid]), r[own] || 0);
    if (mv && other) { r[own] -= mv; r[other] = (r[other] || 0) + mv; }
  });
  return out;
}
const laborOf = (base, sup) => base ? base + Math.round(base / 12) + (sup ? sup.v : Math.round(base * INS_EST)) : 0;

// ---------- 목표매출·인센티브 (관리자) ----------
// incentive/{YYYY-MM}: { ratio, clinicTeams:[팀], clinicRate, leaderMax, units:[{name, rate}], doctorRates:{uid:%} }
const INC_UNITS = ['경영실장', '총괄실장', '진료지원팀', '고객지원팀'];
// mode: 'mock'(모의 운영, 지급 안 함) / 'live' · leaderWeight: 팀장 가중치 · gateTotal: 병원 전체 목표 달성 시에만 진료팀 지급 · capPct: 1인 상한(월급의 %, 0=없음) · workPct: 이 달 근무 비율
const INC_DEFAULT = { ratio: 20, clinicRate: 15, clinicTeams: null, units: null, doctorRates: {}, goodsRate: 0, mode: 'mock', leaderWeight: 1.5, gateTotal: false, capPct: 0, workPct: {}, teamShare: 70, parity: {}, splitBy: 'pay', teamDoctor: {}, teamPct: {}, teamOffDow: {}, closedDays: {}, crossDays: {} };
async function renderIncentive() {
  const now = new Date();
  const month = sub?.month || `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const [y, m] = month.split('-').map(Number);
  const shift = (k) => { const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const [people, salSnap, org, incSnap] = await Promise.all([loadPeople(), getDocs(collection(db, 'salaries')), loadOrg(), getDocs(collection(db, 'incentive'))]);
  const sal = {}; salSnap.docs.forEach((d) => { sal[d.id] = d.data(); });
  const saved = {}; incSnap.docs.forEach((d) => { saved[d.id] = d.data(); });
  const prevKey = Object.keys(saved).filter((k) => k < month).sort().pop();
  const st = { ...INC_DEFAULT, ...JSON.parse(JSON.stringify(sub?.draft || saved[month] || (prevKey ? saved[prevKey] : {}))) };
  const fromPrev = !saved[month] && prevKey && !sub?.draft;
  st.payIn ||= {}; if (fromPrev) st.workPct = {};   // 근무 비율은 달마다 새로
  st.workPct ||= {}; delete st.lock;
  const locked = saved[month]?.lock;
  if (!st.units) st.units = INC_UNITS.map((name) => ({ name, rate: st.teamRates?.[name] ?? 0 }));
  st.doctorRates ||= {}; st.doctorRatios ||= {};
  const { people: mPeople, teamOf: team0, monthly: monthly0, tmap, frozen } = await monthPeople(month, people, org, sal);
  const monthly = (uid) => monthly0(uid) * num(st.workPct[uid] ?? 100) / 100;   // 근무 비율(장기 휴가 등) 반영
  const [supMap, dShare, D] = await Promise.all([loadSupportMap(month), doctorRevShare(month), dashData(month).catch((e) => { console.error(e); return null; })]);
  st.teamDoctor ||= {}; st.teamPct ||= {}; st.teamOffDow ||= {}; st.closedDays ||= {}; if (fromPrev) st.crossDays = {}; st.crossDays ||= {};
  const cost0 = (uid) => laborOf(monthly0(uid), supMap[uid]);
  const cost = (uid) => cost0(uid) * num(st.workPct[uid] ?? 100) / 100;   // 목표용 인건비 (퇴직금·4대보험 회사분 포함)
  const cands = payCandidates(mPeople);
  // 인건비 = 체크한 사람의 (세전 월급여 + 퇴직금 + 4대보험 회사분) 합 (처음엔 원장·급여 관리 대상 아님을 뺀 재직 직원)
  const staff = cands.filter((p) => inPay(p, st.payIn, tmap));
  const doctors = cands.filter((p) => p.role === 'doctor');
  const working = staff;
  const teamOf = (p) => team0(p) || '(팀 없음)';
  const teams = [...new Set(staff.map(teamOf))].sort((a, b) => a.localeCompare(b, 'ko'));
  const savedCT = st.clinicTeams; st.clinicTeams = clinicTeamsNow(savedCT, teams);
  const ctChanged = savedCT && JSON.stringify(savedCT) !== JSON.stringify(st.clinicTeams);
  const payByTeam = {}; staff.forEach((p) => { payByTeam[teamOf(p)] = (payByTeam[teamOf(p)] || 0) + cost(p.uid); });
  const noSal = working.filter((p) => !monthly(p.uid));
  const totalPay = staff.reduce((s, p) => s + cost(p.uid), 0);
  const supMonths = [...new Set(staff.map((p) => supMap[p.uid]?.m).filter(Boolean))].sort();
  const fmtW = (n) => comma(Math.round(n)) + '원';
  const slider = (key, v, max, step, min = 0) => `<div class="sliderRow tight"><input type="range" class="rateR" data-k="${esc(key)}" min="${min}" max="${max}" step="${step}" value="${v}"><input class="numBox rateN" data-k="${esc(key)}" value="${v}" inputmode="decimal"><span>%</span></div>`;
  // 가로 한 줄: 이름 | 슬라이더 | 숫자 | 설명 | (삭제)
  const rateRow = (key, label, v, max, desc, del = '', cls = '') => `<div class="rateRow ${cls}"><b>${esc(label)}</b>
    <input type="range" class="rateR" data-k="${esc(key)}" min="0" max="${max}" step="0.5" value="${v}">
    <span class="nb"><input class="numBox rateN" data-k="${esc(key)}" value="${v}" inputmode="decimal">%</span>
    <span class="muted sm">${desc}</span>${del || '<span></span>'}</div>`;

  shell(`
    <div class="row between"><div><p class="eyebrow">TARGET &amp; INCENTIVE</p><h1>목표매출·인센티브</h1></div>
      <div class="row"><button class="ghost" id="mPrev">◀</button><b class="monthLbl">${y}년 ${m}월</b><button class="ghost" id="mNext">▶</button><button class="primary" id="incSave">저장</button></div></div>
    <div class="card modeCard"><b>운영 방식</b> <span class="chips">${[['mock', '🧪 모의 운영 (지급 안 함)'], ['live', '💰 실제 지급']].map(([k, l]) => `<button data-mode="${k}" class="${(st.mode || 'mock') === k ? 'on' : ''}">${l}</button>`).join('')}</span>
      <span class="muted sm">모의 운영은 숫자만 계산해서 보여 줘요. 몇 달 돌려 보고 규칙의 빈틈을 찾은 뒤 실제 지급으로 바꾸세요.</span></div>
    ${locked ? '<p class="reqNow">🔒 이 달은 마감됐어요. 설정을 바꿔 저장해도 대시보드 숫자는 마감 때 그대로예요. (대시보드에서 마감 풀기)</p>' : ''}
    ${fromPrev ? `<p class="reqNow">이 달은 아직 저장 전이에요. ${prevKey.replace('-', '년 ')}월 설정을 불러왔어요. 확인 후 <b>저장</b>해 주세요.</p>` : ''}

    ${frozen ? `<p class="reqNow">📌 지난 달이라 그때의 <b>명단·월급여·팀</b>으로 고정돼 있어요 (${esc(frozen.at || '')}). 직원 명부나 연봉을 바꿔도 이 달 숫자는 그대로예요. <button class="ghost sm" id="reBasis">지금 명부로 다시 맞추기</button></p>` : ''}
    <section class="card">
      <h3>① 인건비 → 목표 매출</h3>
      <div class="incFormula"><div><span>전체 인건비</span><b>${fmtW(totalPay)}</b></div><i>÷</i><div><span>인건비 비율</span><b id="rView"></b></div><i>=</i><div><span>목표 매출</span><b class="accent" id="tView"></b></div></div>
      <div class="sliderRow"><input type="range" id="ratio" min="5" max="50" step="0.5" value="${st.ratio}"><input id="ratioN" class="numBox" inputmode="decimal" value="${st.ratio}"><span>%</span></div>
      <p class="muted sm">인건비 비율을 낮출수록 목표 매출은 높아져요. 인건비 = 아래에서 체크한 사람의 <b>세전 월급여(연봉÷12) + 퇴직금(세전 월급여÷12) + 4대보험 회사분</b> 합계예요. 4대보험 회사분은 ${supMonths.length ? `급여 관리 ${supMonths.map((k) => k.replace('-', '년 ') + '월').join('·')} 기록` : '급여 기록이 없어 세전 월급여의 10.6%로 어림한 값'}이에요.</p>
      <details class="payPick" open><summary class="sm"><b>인건비에 넣을 사람 고르기</b> · ${staff.length}명 포함 / ${cands.length - staff.length}명 제외</summary>
        <p class="muted sm">체크한 사람만 인건비에 들어가요. 바꾼 뒤 위의 <b>저장</b>을 눌러야 이 달에 적용돼요.</p>
        <table class="mt"><tr><th></th><th>이름</th><th>팀</th><th class="r">세전 월급여</th><th class="r">인건비<br><small>(퇴직·4대보험 포함)</small></th><th class="r">이 달 근무 비율</th></tr>
        ${cands.map((p) => { const on = inPay(p, st.payIn, tmap); return `<tr class="${on ? '' : 'off'}"><td><input type="checkbox" data-pay="${p.uid}" ${on ? 'checked' : ''}></td><td>${esc(p.name)}${p.role === 'doctor' ? ' <small class="muted">원장</small>' : ''}</td><td>${esc(teamOf(p))}</td><td class="r">${monthly0(p.uid) ? comma(monthly(p.uid)) + (num(st.workPct[p.uid] ?? 100) !== 100 ? ` <small class="muted">(원래 ${comma(monthly0(p.uid))})</small>` : '') : '<span class="warnTxt">연봉 없음</span>'}</td>
          <td class="r">${cost0(p.uid) ? comma(cost(p.uid)) + (supMap[p.uid] ? '' : ' <small class="muted" title="급여 관리 기록이 없어 4대보험 회사분을 세전 월급여의 10.6%로 어림했어요">어림</small>') : ''}</td>
          <td class="r">${on ? `<input class="numBox wp" data-wp="${p.uid}" value="${num(st.workPct[p.uid] ?? 100)}" inputmode="numeric" style="width:4.5em">%` : ''}</td></tr>`; }).join('')}</table>
        <p class="muted sm">근무 비율: 장기 휴가·휴직·중간 입사처럼 이 달에 일부만 일한 사람은 줄여 주세요 (예: 반만 근무 → 50). 그만큼 인건비와 그 팀 목표가 줄어요. 보통 연차는 100 그대로예요. 다음 달에는 다시 100으로 시작해요.</p></details>
      ${sub?.draft ? '<p class="reqNow">인건비에 넣을 사람을 바꿨어요. <b>저장</b>을 눌러야 적용돼요.</p>' : ''}
      ${noSal.length ? `<p class="warnTxt">⚠️ 연봉이 비어 있어 0원으로 계산된 사람: ${noSal.map((p) => esc(p.name)).join(', ')}</p>` : ''}
    </section>

    <section class="card">
      <h3>② 진료팀 목표 매출</h3>
      <p class="muted sm">팀은 <b>조직도</b> 기준이에요. 조직도에서 사람을 옮기거나 진료팀을 나누면 여기도 같이 바뀌어요. 팀별 목표는 아래 기준 비중대로 총 목표 매출을 나눠요.</p>
      <div class="row wrap sm"><b>팀 목표 나누는 기준</b> <span class="chips">${[['pay', '팀 인건비 비중'], ['doctor', '원장별 매출 비중 (최근 6개월)']].map(([k, l]) => `<button data-split="${k}" class="${(st.splitBy || 'pay') === k ? 'on' : ''}">${l}</button>`).join('')}</span></div>
      <p class="muted sm" id="splitNote"></p>
      ${ctChanged ? `<p class="reqNow">조직도가 바뀌어서 진료팀을 <b>${st.clinicTeams.map(esc).join(', ') || '없음'}</b>(으)로 다시 잡았어요. 확인 후 <b>저장</b>해 주세요.</p>` : ''}
      <div class="chips" id="ctChips">${teams.map((t) => `<button data-ct="${esc(t)}" class="${st.clinicTeams.includes(t) ? 'on' : ''}">${esc(t)}</button>`).join('')}</div>
      <div class="tbl"><table class="mt incT" id="clinicT"></table></div>
      <div id="wdBox"></div>
    </section>

    <section class="card" ${st.useDoctors ? '' : 'hidden'}>
      <h3>원장 목표 매출</h3>
      <p class="muted sm">원장 목표 매출 = 본인 세전 월급여 ÷ 원장 인건비 비율. 원장마다 인건비 비율과 초과 매출 인센티브 비율을 따로 정해요.</p>
      <div class="tbl"><table class="mt incT" id="docT"></table></div>
    </section>

    <section class="card">
      <h3>③ 인센티브 비율</h3>
      <div class="rateList" id="clinicRate">
        ${rateRow('__clinic', '진료팀', st.clinicRate, 50, `각 진료팀 <b>초과 매출</b>의 <b class="rv" data-k="__clinic">${st.clinicRate}</b>%를 그 팀 인센티브로`, '', 'main')}
        <p class="muted sm">한 팀이 목표에 못 미치면, 그 부족분만큼 다른 팀 초과 매출에서 빼고 계산해요 (부족분은 함께).</p>
        <div class="rateRow main"><b>└ 팀장 가중치</b><input type="range" id="lw" min="1" max="3" step="0.1" value="${st.leaderWeight}"><span class="nb"><b id="lwV">×${st.leaderWeight}</b></span>
          <span class="muted sm">팀 인센티브를 팀원 수(이 달 근무 비율 반영)대로 나누고, 팀장은 이만큼 더 받아요</span><span></span></div>
        <div class="rateRow main"><b>└ 1인 상한</b><input type="range" id="cap" min="0" max="100" step="5" value="${st.capPct}"><span class="nb"><b id="capV">${st.capPct ? '월급의 ' + st.capPct + '%' : '없음'}</b></span>
          <span class="muted sm">한 사람이 받는 인센티브가 월급의 이 비율을 넘지 않게 해요 (0 = 상한 없음)</span><span></span></div>
        
      </div>
      <h4 class="subH">구강용품 판매</h4>
      <div class="rateList" id="goodsRate">${rateRow('__goods', '구강용품', st.goodsRate, 100, `판매 마진(판매가 − 구매가)의 <b class="rv" data-k="__goods">${st.goodsRate}</b>%를 판매한 어시스트에게`)}</div>
      <h4 class="subH">비진료부 (간접 지원) — 전체 초과 매출 기준</h4>
      <div class="rateList" id="unitGrid"></div>
      <div class="row"><input id="unitNew" placeholder="항목 이름 (예: 데스크)" style="max-width:220px"><button class="sm" id="unitAdd">+ 항목 추가</button></div>
      <p class="muted sm">항목 이름이 조직도의 <b>부서 이름</b>(예: 고객지원팀)이나 <b>직함</b>(예: 총괄실장)과 같으면, 그 사람들이 근무 비율대로 나눠 받아요. 각자 성과 탭에서 자기 몫을 봐요.</p>
    </section>
    ${D ? `<section class="card"><div class="row between"><h3>④ 차감매출 · 이 달 마감</h3>
      ${saved[month] ? (D.lock ? '<button class="ghost sm" id="unlockM">🔓 마감 풀기</button>' : '<button class="ghost sm" id="lockM">🔒 이 달 마감 (숫자 고정)</button>') : ''}</div>
      ${D.lock ? `<p class="reqNow">🔒 ${esc(D.lock.at || '')} 마감됨 · ${esc(D.lock.by || '')} — 인센티브 숫자는 마감 때 그대로예요. 덴트웹 자료도 이 달은 올릴 수 없어요.</p>` : ''}
      ${D.unassigned ? `<details class="warnBox"><summary>⚠️ <b>담당직원 미입력 매출 ${comma(Math.round(D.unassigned))}원</b> (약 ${Math.round(D.unassignedPts)}명) — 어느 팀에도 안 잡혀요. 덴트웹에서 담당직원을 넣고 다시 올려 주세요.</summary>
        <p class="sm">${D.unassignedDays.map((x) => `${+x.d.slice(5, 7)}/${+x.d.slice(8)} ${comma(Math.round(x.v))}원`).join(' · ')}</p></details>` : ''}
      <p class="muted sm">팀별 차감매출(보험 조정·전월 미달성)을 넣으면 바로 저장되고 성과 탭 숫자에 반영돼요.${saved[month] ? '' : ' 먼저 위에서 이 달 설정을 저장해 주세요.'}</p>
      <div class="dashGrid">${D.clinicTeams.map((t, i) => `<div class="card dCard"><h4><span class="tnum">${i + 1}</span>${esc(t)}</h4><dl>
        ${D.ADJ.map(([k, l]) => `<dt>${l}</dt><dd><input class="adjIn" data-t="${esc(t)}" data-k="${k}" inputmode="numeric" value="${num(D.adj[t]?.[k]) ? comma(num(D.adj[t][k])) : ''}" placeholder="0"></dd>`).join('')}
        <dt><b>합계</b></dt><dd class="neg">${comma(Math.round(D.adjSum(t)))}</dd></dl></div>`).join('') || '<p class="muted">진료팀이 정해지지 않았어요.</p>'}</div></section>` : ''}`);

  const target = () => totalPay && st.ratio ? totalPay / (st.ratio / 100) : 0;
  const clinicPay = () => st.clinicTeams.reduce((s, t) => s + (payByTeam[t] || 0), 0);
  const drawUnits = () => {
    document.getElementById('unitGrid').innerHTML = st.units.map((u, i) => rateRow('u:' + i, u.name, u.rate, 20, `전체 초과 매출의 <b class="rv" data-k="u:${i}">${u.rate}</b>%를 인센티브로`, `<button class="ghost sm danger" data-udel="${i}" title="빼기">✕</button>`)).join('') || '<p class="muted sm">항목이 없어요.</p>';
    document.querySelectorAll('[data-udel]').forEach((b) => b.onclick = () => { st.units.splice(+b.dataset.udel, 1); drawUnits(); });
    bindRates(document.getElementById('unitGrid'));
  };
  const setRate = (k, v) => {
    v = Math.max(0, Number(v) || 0);
    if (k === '__clinic') st.clinicRate = v;
    else if (k === '__goods') st.goodsRate = v;
    else if (k.startsWith('u:')) st.units[+k.slice(2)].rate = v;
    else if (k.startsWith('d:')) st.doctorRates[k.slice(2)] = v;
    else if (k.startsWith('dr:')) { st.doctorRatios[k.slice(3)] = Math.max(1, v); drawDoc(); }
    $app.querySelectorAll(`[data-k="${CSS.escape(k)}"]`).forEach((e) => { if (e.classList.contains('rv')) e.textContent = v; else if (document.activeElement !== e) e.value = v; });
  };
  const bindRates = (root) => {
    root.querySelectorAll('.rateR').forEach((e) => e.oninput = () => setRate(e.dataset.k, e.value));
    root.querySelectorAll('.rateN').forEach((e) => e.onchange = () => setRate(e.dataset.k, e.value));
  };
  const draw = () => {
    document.getElementById('rView').textContent = st.ratio + '%';
    document.getElementById('tView').textContent = fmtW(target());
    const tw = teamWeights(st.clinicTeams, (t) => payByTeam[t] || 0, st, dShare);
    const docNames = [...new Set([...doctors.map((p) => p.name), ...Object.keys(dShare.by)])];
    const byDoc = st.splitBy === 'doctor';
    const rows = st.clinicTeams.map((t) => ({ t, pay: payByTeam[t] || 0, share: tw.w[t] || 0, rev: num(dShare.by[st.teamDoctor[t]]) }));
    document.getElementById('splitNote').innerHTML = byDoc
      ? (dShare.months.length ? `일계표 원장별 진료비 ${dShare.months.map((k) => k.replace('-', '년 ') + '월').join('·')} 기준이에요. 팀마다 원장을 골라 주세요. 비중을 직접 정하려면 '직접 입력' 칸에 %를 넣으세요(넣으면 그 값이 우선).`
        : '<span class="warnTxt">최근 6개월 일계표에 원장별 진료비가 없어요. \'직접 입력\' 칸에 비중(%)을 넣어 주세요.</span>')
      + (tw.by === 'pay' ? ' <span class="warnTxt">원장 매출 비중을 계산할 수 없어 지금은 인건비 비중으로 나눴어요.</span>' : '')
      : '각 진료팀 목표 = 총 목표 매출 × (그 팀 인건비 ÷ 진료팀 전체 인건비)';
    document.getElementById('clinicT').innerHTML = `<tr><th>팀</th>${byDoc ? '<th>원장</th><th class="r">최근 6개월 진료비</th><th class="r">직접 입력</th>' : ''}<th class="r">인건비 합</th><th class="r">비중</th><th class="r">목표 매출</th></tr>
      ${rows.map((r) => `<tr><td><b>${esc(r.t)}</b></td>${byDoc ? `<td><select data-tdoc="${esc(r.t)}"><option value="">선택</option>${docNames.map((n) => `<option ${st.teamDoctor[r.t] === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></td><td class="r">${r.rev ? comma(r.rev) : '-'}</td><td class="r"><input class="numBox" data-tpct="${esc(r.t)}" value="${st.teamPct[r.t] || ''}" placeholder="자동" inputmode="decimal" style="width:4.5em">%</td>` : ''}<td class="r">${comma(r.pay)}</td><td class="r">${(r.share * 100).toFixed(1)}%</td><td class="r accent"><b>${comma(target() * r.share)}</b></td></tr>`).join('') || `<tr><td colspan="${byDoc ? 7 : 4}" class="muted">위에서 진료팀을 골라 주세요.</td></tr>`}
      ${rows.length ? `<tr class="sum"><th>합계</th>${byDoc ? '<th></th><th></th><th></th>' : ''}<th class="r">${comma(clinicPay())}</th><th class="r">100%</th><th class="r">${comma(target())}</th></tr>` : ''}`;
    const DOW = ['일', '월', '화', '수', '목', '금', '토'];
    const cm = staff.filter((p) => st.clinicTeams.includes(teamOf(p)));
    document.getElementById('wdBox').innerHTML = !byDoc ? '' : `<details class="payPick" open><summary class="sm"><b>근무일 기준 배분</b> · 팀 상여금은 그 달 그 원장과 일한 날수 비율로 나눠요 (근무표 자동 계산)</summary>
      <table class="mt"><tr><th>팀</th><th>원장 쉬는 요일</th><th>이 달 원장 휴진일</th></tr>
      ${st.clinicTeams.map((t) => `<tr><td><b>${esc(t)}</b></td><td><select data-tdow="${esc(t)}"><option value="">없음</option>${DOW.map((l, i) => i ? `<option value="${i}" ${String(st.teamOffDow[t] ?? '') === String(i) ? 'selected' : ''}>${l}요일</option>` : '').join('')}</select></td>
        <td><input data-tcl="${esc(t)}" value="${esc(st.closedDays[t] || '')}" placeholder="예: 3, 17" style="width:8em"> 일</td></tr>`).join('')}</table>
      <p class="muted sm">원장이 쉬는 날 그 팀 사람이 출근하면 다른 원장 팀 근무일로 세요.</p>
      <table class="mt"><tr><th>이름</th><th>팀</th><th class="r">다른 원장 팀 지원 날수 (조커 등)</th></tr>
      ${cm.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(teamOf(p))}</td><td class="r"><input class="numBox" data-xd="${p.uid}" value="${st.crossDays[p.uid] || ''}" placeholder="0" inputmode="decimal" style="width:4.5em">일</td></tr>`).join('')}</table></details>`;
    document.querySelectorAll('[data-tdow]').forEach((e) => e.onchange = () => { if (e.value === '') delete st.teamOffDow[e.dataset.tdow]; else st.teamOffDow[e.dataset.tdow] = Number(e.value); });
    document.querySelectorAll('[data-tcl]').forEach((e) => e.onchange = () => { st.closedDays[e.dataset.tcl] = e.value.trim(); });
    document.querySelectorAll('[data-xd]').forEach((e) => e.onchange = () => { const v = num(e.value); if (v > 0) st.crossDays[e.dataset.xd] = v; else delete st.crossDays[e.dataset.xd]; });
    document.querySelectorAll('[data-tdoc]').forEach((e) => e.onchange = () => { st.teamDoctor[e.dataset.tdoc] = e.value; draw(); });
    document.querySelectorAll('[data-tpct]').forEach((e) => e.onchange = () => { const v = num(e.value); if (v > 0) st.teamPct[e.dataset.tpct] = v; else delete st.teamPct[e.dataset.tpct]; draw(); });
    const dt = document.getElementById('docT');
    if (st.useDoctors && !dt.dataset.built) {
      dt.innerHTML = `<tr><th>원장</th><th class="r">세전 월급여</th><th style="width:26%">인건비 비율</th><th class="r">목표 매출</th><th style="width:26%">초과 매출 인센티브 비율</th></tr>
        ${doctors.map((p) => `<tr><td><b>${esc(p.name)}</b></td><td class="r">${monthly(p.uid) ? comma(monthly(p.uid)) : '<span class="warnTxt">연봉 없음</span>'}</td>
          <td>${slider('dr:' + p.uid, st.doctorRatios[p.uid] ?? st.ratio, 50, 0.5, 5)}</td><td class="r accent"><b data-dt="${p.uid}"></b></td>
          <td>${slider('d:' + p.uid, st.doctorRates[p.uid] ?? 0, 50, 0.5)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">역할이 "원장"인 직원이 없어요.</td></tr>'}`;
      dt.dataset.built = '1'; bindRates(dt);
    }
    drawDoc();
  };
  function drawDoc() {
    doctors.forEach((p) => { const e = document.querySelector(`[data-dt="${p.uid}"]`); const r = st.doctorRatios[p.uid] ?? st.ratio; if (e) e.textContent = r ? comma(monthly(p.uid) / (r / 100)) : '-'; });
  }
  draw(); drawUnits();
  bindRates(document.getElementById('clinicRate')); bindRates(document.getElementById('goodsRate'));
  const rr = document.getElementById('ratio'), rn = document.getElementById('ratioN');
  rr.oninput = () => { st.ratio = Number(rr.value); rn.value = st.ratio; draw(); };
  rn.onchange = () => { st.ratio = Math.min(80, Math.max(1, Number(rn.value) || 20)); rr.value = st.ratio; rn.value = st.ratio; draw(); };
  document.getElementById('lw').oninput = (e) => { st.leaderWeight = Number(e.target.value); document.getElementById('lwV').textContent = '×' + st.leaderWeight; };
  document.getElementById('cap').oninput = (e) => { st.capPct = Number(e.target.value); document.getElementById('capV').textContent = st.capPct ? '월급의 ' + st.capPct + '%' : '없음'; };
  $app.querySelectorAll('[data-wp]').forEach((c) => c.onchange = () => { const v = Math.max(0, Math.min(100, Number(c.value) || 0)); if (v === 100) delete st.workPct[c.dataset.wp]; else st.workPct[c.dataset.wp] = v; go('incentive', { month, draft: JSON.parse(JSON.stringify(st)) }); });
  $app.querySelectorAll('[data-split]').forEach((b) => b.onclick = () => { st.splitBy = b.dataset.split; $app.querySelectorAll('[data-split]').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
  $app.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => { st.mode = b.dataset.mode; $app.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('on', x === b)); });
  $app.querySelectorAll('[data-ct]').forEach((b) => b.onclick = () => {
    const t = b.dataset.ct; st.clinicTeams = st.clinicTeams.includes(t) ? st.clinicTeams.filter((x) => x !== t) : [...st.clinicTeams, t];
    b.classList.toggle('on'); draw();
  });
  $app.querySelectorAll('[data-pay]').forEach((c) => c.onchange = () => { st.payIn[c.dataset.pay] = c.checked; go('incentive', { month, draft: JSON.parse(JSON.stringify(st)) }); });
  document.getElementById('unitAdd').onclick = () => { const n = val('unitNew'); if (!n) return; st.units.push({ name: n, rate: 0 }); document.getElementById('unitNew').value = ''; drawUnits(); };
  document.getElementById('reBasis')?.addEventListener('click', async () => {
    if (!confirm(`${y}년 ${m}월 명단을 지금 직원 명부·연봉·조직도로 다시 맞출까요?\n그 달 뒤에 입사한 사람은 빠져요. 이 달 목표와 인센티브 숫자가 바뀔 수 있어요.`)) return;
    await setDoc(doc(db, 'incentive', 'basis__' + month), { rows: basisRows(month, people, org, sal), at: today(), by: me.name });
    toast('다시 맞췄어요'); go('incentive', { month });
  });
  document.getElementById('mPrev').onclick = () => go('incentive', { month: shift(-1) });
  document.getElementById('mNext').onclick = () => go('incentive', { month: shift(1) });
  if (D) {
    const { target, total, totalAdj, totalOver, teamCards, unitRes, goodsBy, goodsTotal, incTotal, adj } = D; const incDoc = { exists: () => !!saved[month] };
  $app.querySelectorAll('.adjIn').forEach((el) => {
    el.onfocus = () => { el.value = el.value ? String(num(el.value)) : ''; el.select(); };
    el.onchange = async () => {
      const { t, k } = el.dataset; adj[t] ||= {}; adj[t][k] = Number(String(el.value).replace(/[^\d.-]/g, '')) || 0;
      if (!incDoc.exists()) { alert('먼저 목표매출·인센티브에서 이 달 설정을 저장해 주세요.'); return; }
      if (D.lock) { alert('마감한 달이에요. 먼저 마감을 풀어 주세요.'); return; }
      await setDoc(doc(db, 'incentive', month), { adjust: adj }, { merge: true });
      toast('저장했어요'); go('incentive', { month });
    };
  });
  document.getElementById('lockM')?.addEventListener('click', async () => {
    if (!confirm(`${y}년 ${m}월을 마감할까요?\n지금 숫자(목표·매출·인센티브)가 고정되고, 이 달 덴트웹 자료는 다시 올릴 수 없어요.\n(필요하면 마감 풀기로 되돌릴 수 있어요)`)) return;
    const snap = JSON.parse(JSON.stringify({ target, total, totalAdj, totalOver, gated: D.gated, teamCards: teamCards.map(({ t, i, tg, rev, a, over, others, base, raw, own, pool, amt, people }) => ({ t, i, tg, rev, a, over, others, base, raw, own, pool, amt, people })), unitRes, goodsBy, goodsTotal, incTotal, unassigned: D.unassigned, unassignedPts: D.unassignedPts, unassignedDays: D.unassignedDays }));
    await setDoc(doc(db, 'incentive', month), { lock: { at: today(), by: me.name, snap } }, { merge: true });
    toast('마감했어요'); go('incentive', { month });
  });
  document.getElementById('unlockM')?.addEventListener('click', async () => {
    if (!confirm('마감을 풀까요? 숫자가 다시 지금 자료 기준으로 계산돼요.')) return;
    await setDoc(doc(db, 'incentive', month), { lock: null }, { merge: true });
    toast('마감을 풀었어요'); go('incentive', { month });
  });
  }
  document.getElementById('incSave').onclick = async () => {
    const { teamRates, actual, ...rest } = st;
    await setDoc(doc(db, 'incentive', month), { ...rest, lock: saved[month]?.lock || null, totalPay, target: Math.round(target()), updatedAt: serverTimestamp(), updatedBy: me.name });
    toast('저장했어요'); go('incentive', { month });
  };
}

// ---------- 서류 발급 (근로계약서·재직증명서) — 관리자만 ----------
// 사업장 정보: settings/company · 직원 개인정보(주민등록번호·주소·계약기간·연봉): salaries/{uid} (본인과 관리자만)
const COMPANY_FIELDS = [['name', '사업체명', '예: ○○치과'], ['ceo', '대표자', '예: 홍길동'], ['bizNo', '사업자등록번호', '000-00-00000'],
  ['addr', '소재지', '사업장 주소'], ['bizType', '업태 / 종목', '보건업 / 치과의원'], ['tel', 'TEL', ''], ['fax', 'FAX', '']];
const won2 = (n) => n || n === 0 ? comma(n) + '원' : '';
const krDate = (s) => { const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[1]}년 ${m[2]}월 ${m[3]}일` : ''; };
// 월급에서 식대를 빼고 80%는 기본급(천 원 단위 반올림), 나머지는 고정연장수당 (기존 명부 계산 방식)
function paySplit(annual, meal = 200000) {
  const month = annual ? Math.round(annual / 12) : 0;
  if (!month) return { month: 0, base: 0, ot: 0, meal };
  const base = Math.round(((month - meal) * 0.8) / 1000) * 1000;
  return { month, base, ot: month - meal - base, meal };
}

const telFmt = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 11 ? d.replace(/(\d{3})(\d{4})(\d{4})/, '$1-$2-$3') : d.length === 10 ? d.replace(/(\d{2,3})(\d{3,4})(\d{4})/, '$1-$2-$3') : p; };
function contractHtml(v, co) {
  const t = (s) => esc(s || '');
  const period = `${krDate(v.start) || '&nbsp;'} ~ ${v.end ? krDate(v.end) : '기간의 정함 없음'}`;
  return `<div class="paper contract">
  <h2>표준 근로계약서</h2>
  <p>${t(co.name)} 대표원장 ${t(co.ceo)} (이하 '사업주'라 함)과 근로자 (이하 '근로자'라 함)는 상호 신의성실의 원칙에 입각하여 다음과 같이 근로계약을 체결하고 이를 성실히 이행할 것을 확약한다.</p>
  <table class="dt info4"><colgroup><col style="width:12%"><col style="width:21%"><col style="width:15%"><col style="width:52%"></colgroup><tr><th>성명</th><td>${t(v.name)}</td><th>주민등록번호</th><td>${t(v.rrn)}</td></tr>
    <tr><th>연락처</th><td>${t(telFmt(v.phone))}</td><th>주소</th><td>${t(v.addr)}</td></tr>
    <tr><th>소속부서</th><td>${t(v.dept)}</td><th>근무장소</th><td>${t(co.name)} 사업장 소재지 및 업무상 필요한 일체의 장소</td></tr></table>
  <h3>제1조 [ 근로계약기간 ]</h3>
  <table class="dt"><tr><th>근로계약기간</th><td>${period}</td></tr></table>
  <p>① 기간의 정함이 있는 근로계약이 체결된 경우, 사용자가 근로자에게 계약기간 내에 서면 또는 구두로 계약의 종료를 통보한 때에는 제1항의 계약 만료일에 근로계약은 자동으로 종료한다.</p>
  <p>② 제2항에도 불구하고 근로자가 신규 입사자인 경우, 제1항의 계약 만료일이 경과되었음에도 불구하고 사용자의 이의 없이 근로자가 계속 근로한 때에는 제1항의 입사일로부터 1년이 되는 날까지 근로계약이 자동으로 연장된 것으로 본다.</p>
  <h3>제2조 [ 담당업무 및 근무장소 ]</h3>
  <table class="dt"><tr><th>담당업무</th><td>${t(v.job)} 및 관련된 일체의 부수업무</td></tr><tr><th>근무장소</th><td>사업장의 소재지 및 업무상 필요한 일체의 장소</td></tr></table>
  <h3>제3조 [ 소정근로일 및 근로시간과 휴게시간 ]</h3>
  <p>① 근로자의 소정근로일은 월요일부터 토요일 중 근무편성에 따라 1일을 휴무하는 주5일제 근무를 원칙으로 한다. 단, 근로자는 주중 공휴일이 있는 경우 그 날을 휴무일로 편성하고 나머지 날을 소정근로일로 편성할 수 있음에 동의한다.</p>
  <p>② 근로자의 근로일별 소정근로시간(업무준비시간을 포함한다) 및 휴게시간은 다음과 같다. 단, 근로자는 업무사정으로 토요일 휴게시간에 휴게하지 못한 경우에는 조기퇴근하는 방법으로 휴게시간을 갈음하는 것에 동의한다.<br>&nbsp;&nbsp;1. 평 일 : 09:00 ~ 18:30 (휴게시간 12:30 ~ 14:00)<br>&nbsp;&nbsp;2. 토요일 : 09:00 ~ 14:00 (휴게시간 13:00 ~ 13:30)</p>
  <p>③ 근로자의 월 단위 소정근로시간은 다음의 방식으로 계산한다.<br>&nbsp;&nbsp;1. 1주 소정 근로시간 : 8시간 * 5일 = 1주 40시간 (가장 장시간인 경우를 기준으로 산정한다)<br>&nbsp;&nbsp;2. 1월 소정 근로시간 : (주 40시간 + 주휴 8시간) * 4.345주 = 1월 약 209시간</p>
  <h3>제4조 [ 시간외근로 ]</h3>
  <p>① 근로자는 월요일 근무 시 20:30까지 2시간의 연장근로를 실시하는 것에 동의한다.</p>
  <p>② 사용자는 근로자에게 다음 각 호의 연장근로시간에 해당하는 제수당을 월 급여와 함께 지급한다.<br>&nbsp;&nbsp;1. 제1항에 따른 1주 2시간의 연장근로시간<br>&nbsp;&nbsp;2. 그 외 산정하기 곤란한 연장근로의 발생에 대비한 1주 평균 2.5시간의 연장근로시간<br>&nbsp;&nbsp;3. 1월 연장 근로시간 : 1주 4.5시간 * 4.345주 = 1월 약 19시간</p>
  <p>③ 근로자는 사용자의 업무상 필요가 있는 경우 노동관계법령이 허용하는 범위 내에서 제1항 및 제2항 외의 시간외근로(연장근로 및 휴일근로)를 실시하는 것에 동의하며, 이 경우 사용자는 근로자에게 별도의 시간외수당을 지급한다.</p>
  <p>④ 근로자는 사용자의 승인 또는 지시 없이 시간외근로를 실시하여서는 아니되며, 이를 위반하여 실시하는 경우 별도의 임금을 지급하지 아니한다.</p>
  <h3>제5조 [ 임금의 구성항목 및 지급방법 ]</h3>
  <table class="dt pay5"><colgroup><col style="width:20%"><col style="width:16%"><col style="width:64%"></colgroup><tr><th>항목</th><th>금액</th><th>산출 내역 및 지급 기준</th></tr>
    <tr><th>연봉총액</th><td class="r">${won2(v.annual)}</td><td>세전 연간 총 지급액 (퇴직금 별도)</td></tr>
    <tr><th>세전 월 급여액</th><td class="r">${won2(v.month)}</td><td>기본급 + 고정연장수당 + 식대 합계액</td></tr>
    <tr><th>기본급</th><td class="r">${won2(v.base)}</td><td>월 소정근로시간(209시간)에 대한 통상임금 기준 기본 대가</td></tr>
    <tr><th>고정연장수당</th><td class="r">${won2(v.ot)}</td><td></td></tr>
    <tr><th>식대</th><td class="r">${won2(v.meal)}</td><td>비과세 실비변상적 식사보조비 (월 200,000원 한도 비과세)</td></tr>
    <tr><th>지급일 및 방법</th><td colspan="2">매월 5일 (공휴일인 경우 그 전일 또는 익일 지급), 근로자 명의의 급여통장으로 계좌이체 직접 지급</td></tr></table>
  <p>① 근로자가 부담하는 제세공과금에 대한 연말정산금액은 환급 또는 징수여부와 관계없이 모두 근로자에게 귀속한다.</p>
  <p>② 근로자가 월 급여의 산정기간 도중 입퇴사한 경우 위의 세전 월 급여액을 해당 월의 총 일수로 나눈 후 재직일수를 곱하여 일할계산한다.</p>
  <p>③ 근로자가 월 급여의 산정기간 도중 지각, 조퇴한 경우에는 해당 시간분의 통상시급을 공제하며, 결근이 발생한 경우에는 해당 일의 임금 및 해당 주의 주휴수당을 공제한다.</p>
  <p>④ 근로자는 중도퇴사한 경우 임금 및 4대보험 정산 등 금품청산을 위하여 퇴사 월의 임금지급기일을 정기 급여일까지 연장하는 것에 동의한다.</p>
  <h3>제6조 [ 퇴직급여 및 기타수당 ]</h3>
  <p>① 사용자는 근로자가 1년 이상 계속근로한 후 퇴직하는 경우 근로자퇴직급여보장법에 따른 퇴직금 또는 퇴직급여를 지급한다.</p>
  <p>② 사용자는 근로자에게 그 재량에 따라 제5조의 임금 및 법정 제수당 외 인센티브 등 기타수당을 지급할 수 있다. 단, 기타수당을 지급하는 경우라 하더라도 사용자는 기타수당의 지급여부, 지급기준 등 일체의 사항에 대한 상시적인 개폐권을 보유하며, 근로자에 대한 지급의무를 부담하지 아니한다.</p>
  <h3>제7조 [ 휴일 및 휴가 ]</h3>
  <p>① 주휴일: 매주 일요일을 유급 주휴일로 정하며, 병원이 정한 주중 1일을 무급휴무일로 한다.</p>
  <p>② 법정휴일: 근로자의 날(5월 1일) 및 관공서 공휴일에 관한 규정에서 정한 공휴일(대체공휴일 포함)은 유급휴일로 처리한다.</p>
  <p>③ 연차유급휴가: 근로기준법 제60조가 정하는 바에 따라 산정 및 부여하며, 사전 서면 신청 후 진료에 지장이 없도록 사용한다.</p>
  <h3>제8조 [ 비밀유지 및 보안 의무 ]</h3>
  <p>① 근로자는 재직 중은 물론 퇴직 후에도 환자의 의료정보, 개인정보, 병원의 전산자료 및 영업비밀을 제3자에게 누설하지 아니한다.</p>
  <p>② 근로자는 본인의 임금(연봉, 기본급, 수당 등 일체) 내역을 타 직원 및 외부에 절대 누설하지 않으며, 위반 시 징계 조치를 감수한다.</p>
  <h3>제9조 [ 계약 해지 및 퇴직 절차 ]</h3>
  <p>① 근로자가 자진 퇴직하고자 하는 경우, 퇴직일 또는 계약기간 만료일로부터 적어도 30일 이전에 서면으로 사직서를 제출하여야 하며, 퇴직일 전까지 업무에 대한 자료와 정보를 후임자에게 성실히 인계하여야 한다.</p>
  <p>② 사용자는 근로자에게 다음 각 호의 사유가 발생한 경우 근로계약을 해지할 수 있다.<br>&nbsp;&nbsp;1. 음주 후 출근하거나 근무 중 음주하였을 경우<br>&nbsp;&nbsp;2. 정당한 이유 없이 3일 이상 무단결근을 하거나 경위서를 1개월간 3회 이상 제출할 경우<br>&nbsp;&nbsp;3. 업무를 게을리하거나 업무수행 능력이 부족한 경우<br>&nbsp;&nbsp;4. 상사의 정당한 지시에 따르지 아니한 경우<br>&nbsp;&nbsp;5. 근로자의 귀책 사유로 사용자에게 사업상 중대한 지장을 초래하거나 재산상 손실이 발생한 경우<br>&nbsp;&nbsp;6. 지각을 반복하여 업무에 지장을 준 경우 (1개월간 5회 이상)<br>&nbsp;&nbsp;7. 풍기문란으로 직장규율을 위반하였을 경우<br>&nbsp;&nbsp;8. 불친절로 제기된 고객의 항의가 1개월간 3회 이상일 경우<br>&nbsp;&nbsp;9. 기타 전 각 호에 준하는 사유가 발생한 경우</p>
  <p>③ 근로자가 개인사정으로 입사일로부터 3개월 이내에 퇴사하는 경우 의복비를 반환하여야 한다.</p>
  <p>④ 본 계약서에 명시되지 않은 사항은 근로기준법, 노동관계법령 및 병원의 취업규칙(사규)에서 정하는 바에 따른다.</p>
  <h3>제10조 [ 기타사항 ]</h3>
  <p>① 근로자는 고의 또는 중대한 과실로 인하여 사용자에게 손해를 입힌 경우에는 책임있는 범위 내에서 그 실손해에 대한 책임을 진다.</p>
  <p>② 근로자는 본 근로계약 및 사용자의 취업규칙에 따라 성실히 근무하여야 하며, 사용자는 근로자의 근무태도, 업무능력, 질서문란 등에 대하여 취업규칙에 따라 적절한 조치를 취할 수 있다.</p>
  <p>③ 본 근로계약에 명시되지 아니한 사항은 취업규칙, 노동관계법령에 따른다.</p>
  <p class="center gap">본 계약 체결을 증명하기 위하여 계약서 2부를 작성하고, 사업주와 근로자가 서명 또는 날인 후 각 1부씩 보관한다.</p>
  <p class="center date">${krDate(v.date).replace(/ /g, '  ')}</p>
  <div class="signs">
    <table class="dt"><tr><th colspan="2" class="center">[ 사 업 주 (사용자) ]</th></tr>
      <tr><th>사업체명</th><td>${t(co.name)}</td></tr><tr><th>사업자번호</th><td>${t(co.bizNo)}</td></tr>
      <tr><th>소재지</th><td>${t(co.addr)}</td></tr><tr><th>대표자</th><td>${t(co.ceo)}&nbsp;&nbsp;(직인/서명)</td></tr></table>
    <table class="dt"><tr><th colspan="2" class="center">[ 근 로 자 ]</th></tr>
      <tr><th>주소</th><td>${t(v.addr)}</td></tr><tr><th>주민등록번호</th><td>${t(v.rrn)}</td></tr>
      <tr><th>연락처</th><td>${t(telFmt(v.phone))}</td></tr><tr><th>성명</th><td>${t(v.name)}&nbsp;&nbsp;(서명 또는 인)</td></tr></table>
  </div></div>`;
}

function certHtml(v, co) {
  const t = (s) => esc(s || '');
  const quit = v.status === '퇴사';
  return `<div class="paper cert">
  <h2>재&nbsp;&nbsp;직&nbsp;&nbsp;증&nbsp;&nbsp;명&nbsp;&nbsp;서</h2>
  <h3>[ 1. 인적사항 ]</h3>
  <table class="dt fx"><colgroup><col style="width:18%"><col style="width:32%"><col style="width:18%"><col style="width:32%"></colgroup><tr><th>성명</th><td>${t(v.name)}</td><th>주민등록번호</th><td>${t(v.rrn)}</td></tr>
    <tr><th>주소</th><td colspan="3">${t(v.addr)}</td></tr></table>
  <h3>[ 2. 재직사항 ]</h3>
  <table class="dt fx"><colgroup><col style="width:18%"><col style="width:32%"><col style="width:18%"><col style="width:32%"></colgroup><tr><th>회사명</th><td>${t(co.name)}</td><th>대표자</th><td>대표원장 ${t(co.ceo)}</td></tr>
    <tr><th>사업자등록번호</th><td>${t(co.bizNo)}</td><th>업태 / 종목</th><td>${t(co.bizType)}</td></tr>
    <tr><th>소재지</th><td colspan="3">${t(co.addr)}</td></tr>
    <tr><th>직위 및 담당업무</th><td>${t(v.job)}</td><th>소속부서</th><td>${t(v.dept)}</td></tr>
    <tr><th>입사일자</th><td>${krDate(v.start)}</td><th>재직구분</th><td>${quit ? '퇴사' : '재직중'}</td></tr>
    <tr><th>재직기간</th><td colspan="3">${krDate(v.start)} ~ ${quit ? krDate(v.end) : '현재 (재직중)'}</td></tr></table>
  <h3>[ 3. 증명서 용도 ]</h3>
  <table class="dt fx"><colgroup><col style="width:18%"><col style="width:82%"></colgroup><tr><th>용도</th><td>${t(v.purpose)}</td></tr></table>
  <p class="center stmt">상기인은 위와 같이 ${quit ? '재직하였음' : '현재 재직 중임'}을 증명합니다.</p>
  <p class="center date">${krDate(v.date).replace(/ /g, '   ')}</p>
  <p class="center seal">${t(co.name).split('').join(' ')}&nbsp;&nbsp;&nbsp;대 표 원 장&nbsp;&nbsp;&nbsp;&nbsp;${t(co.ceo).split('').join('&nbsp;&nbsp;&nbsp;')}&nbsp;&nbsp;&nbsp;(인)</p>
  ${co.tel || co.fax ? `<p class="center tel">${co.tel ? 'TEL : ' + t(co.tel) : ''}&nbsp;&nbsp;&nbsp;&nbsp;${co.fax ? 'FAX : ' + t(co.fax) : ''}</p>` : ''}
  </div>`;
}

async function renderDocs() {
  const kind = sub?.kind || 'contract';
  const [people, coSnap, org, reqs] = await Promise.all([loadPeople(), getDoc(doc(db, 'settings', 'company')), loadOrg(), docReqPanel()]);
  const req = sub?.req ? reqs.find((r) => r.id === sub.req) : null;
  const co = coSnap.exists() ? coSnap.data() : {};
  const order = orgOrder(org);
  const rankOf = (n) => { const i = order.findIndex((o) => o.name === n); return i < 0 ? 999 : i; };
  const list = people.filter((p) => ['active', 'roster'].includes(p.status))
    .sort((a, b) => ((a.work === '퇴사') - (b.work === '퇴사')) || rankOf(a.name) - rankOf(b.name) || a.name.localeCompare(b.name, 'ko'));
  const uid = sub?.uid || list[0]?.uid;
  const p = list.find((x) => x.uid === uid) || {};
  let sal = {};
  if (p.uid) { const s = await getDoc(doc(db, 'salaries', p.uid)); sal = { ...(s.exists() ? s.data() : {}), ...(await loadPriv(p.uid)) }; }
  const sp = paySplit(num(sal.annual));
  const v = kind === 'contract'
    ? { name: p.name, rrn: sal.rrn, phone: p.phone, addr: sal.address, dept: p.dept || p.team, job: p.job, start: sal.contractStart || p.hireDate, end: sal.contractEnd,
      annual: num(sal.annual) || '', month: sp.month || '', base: sp.base || '', ot: sp.ot || '', meal: sp.meal, date: today() }
    : { name: p.name, rrn: sal.rrn, addr: sal.address, dept: p.dept || p.team, job: p.job, start: p.hireDate, status: p.work === '퇴사' ? '퇴사' : '재직중', end: p.leaveDate || '', purpose: req?.purpose || '재직 확인용', date: today() };
  const F = kind === 'contract'
    ? [['name', '성명'], ['rrn', '주민등록번호'], ['phone', '연락처'], ['addr', '주소'], ['dept', '소속부서'], ['job', '담당업무'], ['start', '계약 시작일', 'date'], ['end', '계약 만료일 (없으면 비워 두기)', 'date'],
      ['annual', '연봉총액', 'money'], ['month', '세전 월 급여액', 'money'], ['base', '기본급', 'money'], ['ot', '고정연장수당', 'money'], ['meal', '식대', 'money'], ['date', '작성일', 'date']]
    : [['name', '성명'], ['rrn', '주민등록번호'], ['addr', '주소'], ['job', '직위 및 담당업무'], ['dept', '소속부서'], ['start', '입사일자', 'date'], ['status', '재직구분', 'status'], ['end', '퇴사일 (퇴사자만)', 'date'], ['purpose', '용도'], ['date', '발급일', 'date']];
  const missing = F.filter(([k]) => ['name', 'rrn', 'addr', 'job', 'start'].includes(k) && !v[k]).map(([, l]) => l);
  const coMissing = !co.name || !co.ceo || !co.bizNo || !co.addr;
  shell(`
    <div class="row between"><div><p class="eyebrow">DOCUMENTS</p><h1>서류 발급</h1></div>
      <button class="primary" id="print">🖨️ 인쇄 / PDF 저장</button></div>
    ${reqs.length ? `<section class="card reqBox"><h3>📨 직원 서류 신청 ${reqs.length}건</h3>
      ${reqs.map((r) => `<div class="reqRow ${req?.id === r.id ? 'cur' : ''}"><div><b>${esc(r.name)}</b> · ${esc(r.type)} <span class="sm">· 용도: ${esc(r.purpose)}${r.copies > 1 ? ` · ${r.copies}부` : ''}${r.needDate ? ` · 필요일 ${esc(r.needDate)}` : ''}</span>${r.note ? `<br><span class="sm cite2">요청: ${esc(r.note)}</span>` : ''}<br><span class="muted sm">${esc(r.date)} 신청</span></div>
        <div class="row"><button class="primary sm" data-open="${r.id}">🖨️ 서류 열기</button><button class="sm" data-done="${r.id}">✅ 발급 완료</button><button class="ghost sm" data-rej="${r.id}">반려</button></div></div>`).join('')}
    </section>` : ''}
    ${req ? `<p class="reqNow">📨 <b>${esc(req.name)}</b>님이 신청한 재직증명서예요. 인쇄한 뒤 위의 <b>✅ 발급 완료</b>를 눌러 주세요.</p>` : ''}
    <div class="chips"><button data-kind="contract" class="${kind === 'contract' ? 'on' : ''}">📄 근로계약서</button><button data-kind="cert" class="${kind === 'cert' ? 'on' : ''}">📃 재직증명서</button></div>
    <div class="docGrid">
      <div>
        <section class="card form">
          <label>직원 선택<select id="who">${list.map((x) => `<option value="${x.uid}" ${x.uid === uid ? 'selected' : ''}>${esc(x.name)}${x.job ? ' · ' + esc(x.job) : ''}${x.work === '퇴사' ? ' (퇴사)' : ''}</option>`).join('')}</select></label>
          ${missing.length ? `<p class="warnTxt">⚠️ 직원 명부에 비어 있는 항목: ${missing.join(', ')}. 아래 칸에 직접 쓰거나 <a href="#" id="toPerson">직원 명부</a>에서 채워 주세요.</p>` : '<p class="muted sm">직원 명부 내용이 자동으로 채워졌어요. 이 서류에만 바꿀 내용은 아래 칸에서 고치세요.</p>'}
          ${F.map(([k, l, ty]) => ty === 'status'
            ? `<label>${l}<select data-f="${k}"><option ${v[k] !== '퇴사' ? 'selected' : ''}>재직중</option><option ${v[k] === '퇴사' ? 'selected' : ''}>퇴사</option></select></label>`
            : `<label>${l}<input data-f="${k}" ${ty === 'date' ? 'type="date"' : ty === 'money' ? 'inputmode="numeric"' : ''} value="${esc(ty === 'money' ? (v[k] === '' ? '' : comma(v[k])) : v[k] ?? '')}"></label>`).join('')}
          ${kind === 'contract' ? '<p class="muted sm">연봉을 바꾸면 월 급여·기본급·고정연장수당이 다시 계산돼요. (월급에서 식대를 뺀 금액의 80%가 기본급)</p>' : ''}
        </section>
        <details class="card" ${coMissing ? 'open' : ''}><summary><b>🏥 사업장 정보</b> ${coMissing ? '<span class="warnTxt">— 먼저 채워 주세요</span>' : '<span class="muted sm">(모든 서류에 공통)</span>'}</summary>
          <div class="form">${COMPANY_FIELDS.map(([k, l, ph]) => `<label>${l}<input data-co="${k}" value="${esc(co[k] || '')}" placeholder="${ph}"></label>`).join('')}
          <button class="primary sm" id="coSave">사업장 정보 저장</button></div></details>
      </div>
      <div class="paperWrap" id="paper"></div>
    </div>`);
  const cur = { ...v }, coCur = { ...co };
  const draw = () => { document.getElementById('paper').innerHTML = kind === 'contract' ? contractHtml(cur, coCur) : certHtml(cur, coCur); };
  draw();
  $app.querySelectorAll('[data-kind]').forEach((b) => b.onclick = () => go('docs', { kind: b.dataset.kind, uid }));
  document.getElementById('who').onchange = (e) => go('docs', { kind, uid: e.target.value });
  $app.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => { const r = reqs.find((x) => x.id === b.dataset.open); go('docs', { kind: 'cert', uid: r.uid, req: r.id }); });
  $app.querySelectorAll('[data-done]').forEach((b) => b.onclick = async () => {
    await updateDoc(doc(db, 'docReqs', b.dataset.done), { status: '발급완료', doneBy: me.name, doneDate: today() });
    toast('발급 완료로 표시했어요. 직원 화면에도 보여요'); go('docs', { kind, uid });
  });
  $app.querySelectorAll('[data-rej]').forEach((b) => b.onclick = async () => {
    const why = prompt('반려 이유를 적어 주세요 (직원에게 보여요)', ''); if (why === null) return;
    await updateDoc(doc(db, 'docReqs', b.dataset.rej), { status: '반려', reply: why, doneBy: me.name, doneDate: today() });
    toast('반려했어요'); go('docs', { kind, uid });
  });
  document.getElementById('toPerson')?.addEventListener('click', (e) => { e.preventDefault(); go('hr', { uid }); });
  $app.querySelectorAll('[data-f]').forEach((el) => el.oninput = el.onchange = () => {
    const k = el.dataset.f;
    const money = ['annual', 'month', 'base', 'ot', 'meal'].includes(k);
    cur[k] = money ? (el.value.trim() === '' ? '' : num(el.value)) : el.value;
    if (k === 'annual' || k === 'meal') {
      const s = paySplit(num(cur.annual), num(cur.meal));
      Object.assign(cur, { month: s.month || '', base: s.base || '', ot: s.ot || '' });
      ['month', 'base', 'ot'].forEach((x) => { const i = $app.querySelector(`[data-f="${x}"]`); if (i) i.value = cur[x] === '' ? '' : comma(cur[x]); });
    }
    draw();
  });
  $app.querySelectorAll('[data-f]').forEach((el) => { if (['annual', 'month', 'base', 'ot', 'meal'].includes(el.dataset.f)) el.onblur = () => { el.value = el.value.trim() === '' ? '' : comma(num(el.value)); }; });
  $app.querySelectorAll('[data-co]').forEach((el) => el.oninput = () => { coCur[el.dataset.co] = el.value; draw(); });
  document.getElementById('coSave').onclick = async () => {
    await setDoc(doc(db, 'settings', 'company'), coCur); toast('사업장 정보를 저장했어요');
  };
  document.getElementById('print').onclick = () => {
    const w = document.createElement('div'); w.className = 'modal printable docPrint';
    w.innerHTML = `<div class="modalBox">${document.getElementById('paper').innerHTML}</div>`;
    document.body.appendChild(w);
    const prevTitle = document.title;
    document.title = `${kind === 'contract' ? '근로계약서' : '재직증명서'}_${cur.name || ''}_${today()}`;
    document.body.classList.add('printModal'); window.print(); document.body.classList.remove('printModal');
    document.title = prevTitle; w.remove();
  };
}


// ---------- 서류 신청 (직원 → 관리자 확인 후 출력) ----------
// docReqs/{id}: {uid, name, type, purpose, needDate, note, status:'신청'|'발급완료'|'반려', date, at, doneBy, doneDate, reply}
let docPending = 0;
async function countDocPending() {
  if (me?.role !== 'admin') { docPending = 0; return; }
  try { docPending = (await getDocs(query(collection(db, 'docReqs'), where('status', '==', '신청')))).size; } catch (e) { docPending = 0; }
}
const DOC_TYPES = ['재직증명서'];
const reqStCls = { '신청': 'st-ing', '발급완료': 'st-ok', '반려': 'st-hold' };

async function renderDocReq() {
  const s = await getDocs(query(collection(db, 'docReqs'), where('uid', '==', me.uid)));
  const mine = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  shell(`
    <h1>📨 서류 신청</h1>
    <p class="muted">신청하면 관리자가 확인한 뒤 발급해 드려요.</p>
    <section class="card form">
      <label>서류 종류<select id="dt">${DOC_TYPES.map((t) => `<option>${t}</option>`).join('')}</select></label>
      <label>용도 <small class="muted">(예: 대출 심사 제출용, 어린이집 제출용)</small><input id="dp" placeholder="어디에 낼 서류인지 적어 주세요"></label>
      <div class="two"><label>필요한 날짜 (선택)<input id="dd" type="date"></label><label>부수<select id="dc">${[1, 2, 3].map((n) => `<option>${n}</option>`).join('')}</select></label></div>
      <label>요청 사항 (선택)<input id="dn" placeholder="예: 주민등록번호 뒷자리 가려 주세요"></label>
      <button class="primary" id="dsend">신청하기</button>
    </section>
    <section class="card"><h3>내 신청 내역</h3>
      ${mine.map((r) => `<div class="reqRow">
        <div><b>${esc(r.type)}</b> <span class="stTag ${reqStCls[r.status] || ''}">${esc(r.status)}</span><br>
          <span class="sm">용도: ${esc(r.purpose)}${r.copies > 1 ? ` · ${r.copies}부` : ''}${r.needDate ? ` · 필요일 ${esc(r.needDate)}` : ''}</span>
          ${r.reply ? `<br><span class="sm cite2">답변: ${esc(r.reply)}</span>` : ''}</div>
        <div class="right sm muted">${esc(r.date)} 신청${r.doneDate ? `<br>${esc(r.doneDate)} ${r.status === '반려' ? '반려' : '발급'}` : ''}
          ${r.status === '신청' ? `<br><button class="ghost sm" data-cancel="${r.id}">신청 취소</button>` : ''}</div></div>`).join('') || '<p class="muted">아직 신청한 서류가 없어요.</p>'}
    </section>`);
  document.getElementById('dsend').onclick = async () => {
    const purpose = val('dp'); if (!purpose) return toast('용도를 적어 주세요');
    const dref = await addDoc(collection(db, 'docReqs'), { uid: me.uid, name: me.name, type: val('dt'), purpose, needDate: val('dd'), copies: Number(val('dc')) || 1, note: val('dn'), status: '신청', date: today(), at: serverTimestamp() });
    pushReq('doc', dref.id);
    toast('신청했어요. 관리자가 확인 후 발급해 드려요'); renderDocReq();
  };
  $app.querySelectorAll('[data-cancel]').forEach((b) => b.onclick = async () => {
    if (!confirm('신청을 취소할까요?')) return;
    await deleteDoc(doc(db, 'docReqs', b.dataset.cancel)); toast('취소했어요'); renderDocReq();
  });
}
async function docReqPanel() {
  const s = await getDocs(query(collection(db, 'docReqs'), where('status', '==', '신청')));
  const list = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  docPending = list.length;
  return list;
}

// 기존 직원명부(구글 시트 → 엑셀로 내려받기)에서 주민등록번호·주소·계약기간·연봉 등 채우기
async function importRosterExcel(file, people) {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer());
  const norm = (s) => String(s ?? '').replace(/\s+/g, '');
  let rows = null, h = -1;
  for (const n of wb.SheetNames) {
    const r = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '' });
    const i = r.findIndex((row) => row.some((c) => norm(c) === '성명') && row.some((c) => norm(c) === '주민등록번호'));
    if (i >= 0) { rows = r; h = i; break; }
  }
  if (!rows) throw new Error('"성명"과 "주민등록번호" 머리글이 있는 시트를 찾지 못했어요.');
  const head = rows[h].map(norm);
  const col = (...names) => head.findIndex((c) => names.some((n) => c === n || c.startsWith(n)));
  const C = { name: col('성명'), rrn: col('주민등록번호'), phone: col('연락처'), addr: col('주소'), dept: col('소속부서', '부서'), job: col('직위/담당업무', '직위', '담당업무'),
    hire: col('입사일자', '입사일'), cs: col('계약시작일'), ce: col('계약만료일'), annual: col('연봉총액', '연봉') };
  const dateOf = (s) => { const m = String(s || '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/); return m && m[1] > '1900' ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : ''; };
  const get = (r, k) => (C[k] >= 0 ? String(r[C[k]] ?? '').trim() : '');
  const out = [];
  for (const r of rows.slice(h + 1)) {
    const name = get(r, 'name'); if (!name) continue;
    const email = r.map((c) => String(c)).find((c) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(c.trim())) || '';
    const p = people.find((x) => x.name === name && x.status !== 'rejected');
    out.push({ name, p, rrn: get(r, 'rrn'), phone: get(r, 'phone'), addr: get(r, 'addr'), dept: get(r, 'dept'), job: get(r, 'job'),
      hire: dateOf(get(r, 'hire')), cs: dateOf(get(r, 'cs')), ce: dateOf(get(r, 'ce')), annual: num(get(r, 'annual')), email: email.trim() });
  }
  return out;
}
async function applyRosterRows(rows) {
  let n = 0;
  for (const x of rows.filter((y) => y.p)) {
    const p = x.p;
    const s = await getDoc(doc(db, 'salaries', p.uid)); const sal = s.exists() ? s.data() : {};
    const next = { ...sal, updatedAt: serverTimestamp() }; PRIV_KEYS.forEach((k) => delete next[k]);
    const pvOld = await loadPriv(p.uid); const pvNew = {};
    if (x.rrn) pvNew.rrn = x.rrn;
    if (x.addr) pvNew.address = x.addr;
    if (x.cs) pvNew.contractStart = x.cs;
    pvNew.contractEnd = x.ce || pvOld.contractEnd || '';
    await savePriv(p.uid, pvNew);
    if (x.annual && !num(sal.annual)) {
      Object.assign(next, { annual: x.annual, monthly: Math.round(x.annual / 12), annualDate: today(), annualBy: me.name + ' (명부 가져오기)' });
      next.history = [...(sal.history || []), { annual: x.annual, date: today(), by: me.name }];
    }
    await setDoc(doc(db, 'salaries', p.uid), next);
    const u = {};
    if (x.phone && !p.phone) u.phone = x.phone;
    if (x.dept && !p.dept) u.dept = x.dept;
    if (x.job && !p.job) u.job = x.job;
    if (x.hire && !p.hireDate) u.hireDate = x.hire;
    if (x.email && !p.email && p.status === 'roster') u.email = x.email;
    if (Object.keys(u).length) await updateDoc(doc(db, 'users', p.uid), u);
    n++;
  }
  return n;
}

// ---------- 원내매뉴얼 ----------
// manuals/{id}: 페이지 {title, group, sub, code, order, body(HTML), updatedAt, updatedBy}  (_home, _check 은 특별 페이지)
// manualMeta/tree: {groups:[{name}]} · manualImages/{id}: {data} · manualLog: 업데이트 기록/AI 제안
// notes · manualReqs: 현장노트
let mcache = null;            // { pages:{id:page}, tree, pending }
const mimg = {};              // 이미지 캐시 id → dataURL
const MTABS = { check: '진료 준비 체크리스트', notes: '현장노트', log: '매뉴얼 업데이트', ask: '원장님 확인 목록', admin: '목차·가져오기' };
const REQ_ST = ['접수', '검토 중', '반영', '보류'];
const today = () => ymd(new Date());
const dstr = (t) => (t?.toDate ? ymd(t.toDate()) : t?.__ts ? ymd(new Date(t.__ts)) : typeof t === 'string' ? t : '');

// 기기 저장소(IndexedDB): 매뉴얼이 바뀌지 않았으면 서버에서 전체를 다시 읽지 않음
const idb = (() => {
  let p;
  const open = () => p ||= new Promise((res, rej) => { const r = indexedDB.open('plaire-portal', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const run = async (mode, fn) => { const d = await open(); return new Promise((res, rej) => { const t = d.transaction('kv', mode); const q = fn(t.objectStore('kv')); t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); }); };
  return { get: (k) => run('readonly', (st) => st.get(k)).catch(() => null), set: (k, v) => run('readwrite', (st) => st.put(v, k)).catch(() => null), del: (k) => run('readwrite', (st) => st.delete(k)).catch(() => null), clear: () => run('readwrite', (st) => st.clear()).catch(() => null) };
})();
// Firestore 시각 값은 기기에 저장할 수 있게 숫자로 바꿨다가 되돌림
const tsOut = (o) => JSON.parse(JSON.stringify(o, function (k, v) { const raw = this[k]; return raw && typeof raw.toMillis === 'function' ? { __ts: raw.toMillis() } : v; }));
const tsIn = (o) => JSON.parse(JSON.stringify(o), (k, v) => (v && typeof v === 'object' && '__ts' in v ? { toDate: () => new Date(v.__ts), toMillis: () => v.__ts, seconds: Math.floor(v.__ts / 1000) } : v));
// 기기에 저장해 둔 매뉴얼이 누구에게 보이는 것인지 표시 (공용 PC에서 관리자가 본 내용이 직원에게 남지 않게)
const hTag = () => isBiz() || !(mHide.g.length || mHide.p.length) ? '' : JSON.stringify([mHide.g, mHide.p]);
async function loadManual(force = false) {
  if (mcache && !force) return mcache;
  // 편집한 직후(force)에는 '마지막 수정' 표시를 새로 남겨서 다른 기기가 새 내용을 받아 가게 함
  let stampV = 0;
  if (force && can.editManual()) { stampV = Date.now(); await setDoc(doc(db, 'manualMeta', 'stamp'), { v: stampV, updatedAt: serverTimestamp(), by: me.name }); }
  const [st, tr, gl] = await Promise.all([stampV ? null : getDoc(doc(db, 'manualMeta', 'stamp')), getDoc(doc(db, 'manualMeta', 'tree')), getDoc(doc(db, 'manualMeta', 'glossary')).catch(() => null)]);
  glossItems = gl?.exists() ? (gl.data().items || []) : GLOSS_DEFAULT;
  if (!stampV) stampV = st?.exists() ? num(st.data().v) : 0;
  let rows = null;
  if (stampV && !force) { const c = await idb.get('manual'); if (c && c.v === stampV && (c.h || '') === hTag() && Array.isArray(c.rows)) rows = tsIn(c.rows); }
  if (!rows) {
    if (!hTag()) rows = (await getDocs(collection(db, 'manuals'))).docs.map((d) => ({ id: d.id, ...d.data() }));
    else {   // 직원: 검토 중인 묶음은 아예 내려받지 않아요
      const gs = (tr.exists() ? tr.data().groups || [] : []).map((g) => g.name).filter((n) => !mHide.g.includes(n)), qs = [];
      for (let i = 0; i < gs.length; i += 30) qs.push(getDocs(query(collection(db, 'manuals'), where('group', 'in', gs.slice(i, i + 30)))));
      const [sp, ...ps] = await Promise.all([Promise.all(['_home', '_check'].map((i) => getDoc(doc(db, 'manuals', i)))), ...qs]);
      rows = [...sp.filter((d) => d.exists()), ...ps.flatMap((s) => s.docs)].map((d) => ({ id: d.id, ...d.data() }));
    }
    if (!stampV && can.editManual()) { stampV = Date.now(); await setDoc(doc(db, 'manualMeta', 'stamp'), { v: stampV, updatedAt: serverTimestamp(), by: me.name }).catch(() => {}); }
    if (stampV) idb.set('manual', { v: stampV, h: hTag(), rows: tsOut(rows) });
  }
  const pages = {};
  rows.forEach((r) => {
    const p = { ...r };
    if (p.body === undefined) p.body = '';
    if (!p.html && !/<[a-z][\s\S]*>/i.test(p.body)) p.body = `<p>${esc(p.body).replace(/\n/g, '<br>')}</p>`;   // 예전 글
    if (!p.group && !p.id.startsWith('_')) p.group = '기타';
    if (isBiz() || !isHid(p)) pages[p.id] = p;
  });
  let pending = 0;
  if (can.editManual()) {
    try { pending = (await getDocs(query(collection(db, 'manualLog'), where('status', '==', 'pending')))).size; } catch (e) { /* 없음 */ }
  }
  const tree = tr.exists() ? tr.data() : { groups: [] };
  // 트리에 없는 그룹도 보이게
  const names = tree.groups.map((g) => g.name);
  Object.values(pages).forEach((p) => { if (p.group && !names.includes(p.group)) { names.push(p.group); tree.groups.push({ name: p.group }); } });
  mcache = { pages, tree, pending, v: stampV };
  return mcache;
}
// 한 페이지만 바꿨을 때: 전체를 다시 읽지 않고 이 기기의 매뉴얼만 고친 뒤 '마지막 수정' 표시를 새로 남김
async function manualLocal(id, data) {
  if (!mcache) return loadManual(true);
  // 그사이 다른 사람이 고친 게 있으면(표시가 다르면) 내 기기에 남은 예전 매뉴얼을 쓰지 않고 전체를 새로 받아요
  const st = await getDoc(doc(db, 'manualMeta', 'stamp')).catch(() => null);
  if (!st?.exists() || num(st.data().v) !== num(mcache.v)) return loadManual(true);
  if (data === null) delete mcache.pages[id];
  else { const p = { ...(mcache.pages[id] || { id }), ...data, id }; if (p.updatedAt && typeof p.updatedAt.toMillis !== 'function') { const t = Date.now(); p.updatedAt = { toDate: () => new Date(t), toMillis: () => t, seconds: Math.floor(t / 1000) }; } mcache.pages[id] = p; }
  const v = Date.now();
  await setDoc(doc(db, 'manualMeta', 'stamp'), { v, updatedAt: serverTimestamp(), by: me.name });
  mcache.v = v;
  idb.set('manual', { v, h: hTag(), rows: tsOut(Object.values(mcache.pages)) });
  return mcache;
}
const mPages = () => Object.values(mcache?.pages || {}).filter((p) => !p.id.startsWith('_'));
const mSort = (a, b) => (a.order ?? 9999) - (b.order ?? 9999) || a.title.localeCompare(b.title);
const plainText = (html) => { const d = document.createElement('div'); d.innerHTML = html || ''; return d.textContent.replace(/\s+/g, ' ').trim(); };

// 좌측 목차 (그룹은 열고 닫기)
// 진료 준비 체크리스트가 들어갈 그룹: 목차·가져오기에서 고른 그룹 → 없으면 '공통' → 첫 그룹
function manualSide(key) {
  if (!mcache) return '';
  // 목차는 처음 열 때 모두 닫힌 상태로 시작해요 (지금 보는 페이지의 묶음만 열림). 연 상태는 이번 방문 동안만 기억해요
  if (key === 'manual') mOpenMem = {};
  return `<div class="mtree"><details class="mtreeWrap" open><summary class="mtreeHead">📚 매뉴얼 목차</summary>
    <input class="msearch" id="msearch" placeholder="🔍 매뉴얼 검색">
    <div id="mresult"></div><div id="mgroups">${manualGroups(key)}</div></details></div>`;
}
function manualGroups(key) {
  const c = mcache, open = mOpenMem;
  const curId = key.startsWith('mp:') ? key.slice(3) : null;
  const curG = curId && c.pages[curId]?.group;
  const groups = c.tree.groups.map((g) => {
    const ps = mPages().filter((p) => p.group === g.name && p.id !== COURSE).sort(mSort);
    if (!ps.length && !can.editManual()) return '';
    // 작은 제목(sub)별로 한 번 더 열고 닫기
    const runs = [];
    ps.forEach((p) => { const sname = p.sub || ''; const last = runs[runs.length - 1]; if (last && last.sub === sname) last.ps.push(p); else runs.push({ sub: sname, ps: [p] }); });
    const pbtn = (p, cls = '') => `<button data-k="mp:${p.id}" class="mi ${cls} ${curId === p.id ? 'on' : ''}"><span>${esc(p.title)}${can.editManual() && (p.body || '').includes('class="fnew"') ? ' <em class="nDot" title="확인하지 않은 바뀐 곳">🆕</em>' : ''}</span></button>`;
    const items = runs.map((r) => {
      if (!r.sub) return r.ps.map((p) => pbtn(p)).join('');
      const k = g.name + '/' + r.sub;
      const sOpen = open[k] || r.ps.some((p) => p.id === curId);
      return `<details class="msubg" data-g="${esc(k)}" ${sOpen ? 'open' : ''}><summary>${esc(r.sub)} <small>${r.ps.length}</small></summary>${r.ps.map((p) => pbtn(p, 'deep')).join('')}</details>`;
    }).join('');
    const isOpen = open[g.name] || curG === g.name;
    return `<details class="mgrp" data-g="${esc(g.name)}" ${isOpen ? 'open' : ''}><summary>${esc(g.name)}${isBiz() && mHide.g.includes(g.name) ? ' <span class="hidT" title="검토 중 · 직원에게는 안 보여요">🔒</span>' : ''} <small>${ps.length}</small></summary>${items || '<p class="muted sm">페이지 없음</p>'}</details>`;
  }).join('');
  return groups;
}
let mOpenMem = {};
try { localStorage.removeItem('mOpen'); } catch (e) { /* 무시 */ }
function bindManualSide(root = document, x = '', nav = goKey) {
  root.querySelectorAll('details.mgrp, details.msubg').forEach((d) => d.addEventListener('toggle', () => {
    mOpenMem[d.dataset.g] = d.open;
  }));
  const s = document.getElementById('msearch' + x);
  if (!s) return;
  s.oninput = () => {
    const q = s.value.trim().toLowerCase();
    const box = document.getElementById('mresult' + x), gs = document.getElementById('mgroups' + x);
    if (!q) { box.innerHTML = ''; gs.style.display = ''; return; }
    gs.style.display = 'none';
    const hits = mPages().filter((p) => (p.title + ' ' + (p._text ??= plainText(p.body))).toLowerCase().includes(q)).sort(mSort);
    box.innerHTML = hits.map((p) => {
      const t = p._text, i = t.toLowerCase().indexOf(q);
      const snip = i >= 0 ? '…' + esc(t.slice(Math.max(0, i - 15), i + 30)) + '…' : '';
      return `<button data-k="mp:${p.id}" class="mi"><b>${esc(p.title)}</b><small class="muted">${snip}</small></button>`;
    }).join('') || '<p class="muted sm">검색 결과가 없어요.</p>';
    box.querySelectorAll('[data-k]').forEach((b) => b.onclick = () => nav(b.dataset.k));
  };
}

// ---------- 이전·다음, 휴대폰 아래 막대, 올라오는 목차 ----------
const mOrder = () => { const g = mcache.tree.groups.map((x) => x.name); return mPages().filter((p) => g.includes(p.group)).sort((a, b) => g.indexOf(a.group) - g.indexOf(b.group) || mSort(a, b)).map((p) => p.id); };
// 교육 과정표의 표마다 매뉴얼 순서 (접어 둔 이전 내용은 빼요)
function courseTracks() {
  const b = mcache.pages[COURSE]?.body; if (!b) return [];
  return [...new DOMParser().parseFromString(b, 'text/html').querySelectorAll('table')].filter((t) => !t.closest('details'))
    .map((t) => [...new Set([...t.querySelectorAll('a.mlink[data-pg]')].map((a) => a.dataset.pg))].filter((i) => mcache.pages[i])).filter((x) => x.length);
}
// 지금 페이지의 앞뒤. 교육 과정표에서 들어왔으면 과정표 순서로
function mNeighbors(id) {
  let ids = mOrder(), course = false;
  if (sub?.back === '교육 과정') { const ts = courseTracks(), t = ts[sub.c]?.includes(id) ? ts[sub.c] : ts.find((x) => x.includes(id)); if (t) { ids = t; course = true; } }
  const i = ids.indexOf(id), to = (x) => x ? { id: x, ...(course ? { back: sub.back, c: sub.c } : {}) } : null;
  return { course, prev: i > 0 ? to(ids[i - 1]) : null, next: i >= 0 ? to(ids[i + 1]) : null };
}
const mRecKey = () => 'mRecent:' + me.uid;
const mRecent = () => { try { return JSON.parse(localStorage.getItem(mRecKey()) || '[]').filter((i) => mcache.pages[i]); } catch (e) { return []; } };
function addRecent(id) { try { localStorage.setItem(mRecKey(), JSON.stringify([id, ...mRecent().filter((x) => x !== id)].slice(0, 10))); } catch (e) { /* 무시 */ } }
function pagerHtml(id, nb) {
  const cell = (x, cls, label) => { if (!x) return '<span></span>'; const p = mcache.pages[x.id], here = mcache.pages[id];
    return `<button class="pg ${cls}" data-pgo="${cls}"><small>${label}${p.group !== here.group ? ` · ${esc(p.group)}` : ''}</small><b>${esc(p.title)}</b></button>`; };
  return `<nav class="mpager" aria-label="이전·다음 매뉴얼">${cell(nb.prev, 'prev', '‹ 이전')}${cell(nb.next, 'next', '다음 ›')}</nav>${nb.course ? '<p class="muted sm mpNote">교육 과정표 순서로 넘어가요</p>' : ''}`;
}
const mBar = (nb) => `<div class="mbar" role="navigation" aria-label="매뉴얼 이동"><button data-pgo="prev" ${nb.prev ? '' : 'disabled'}>‹ 이전</button><button id="mSheetBtn">☰ 목차</button><button data-pgo="next" ${nb.next ? '' : 'disabled'}>다음 ›</button></div>`;
function bindPager(id, nb) {
  $app.querySelectorAll('[data-pgo]').forEach((b) => b.onclick = () => { const x = nb[b.dataset.pgo]; if (x) go('manual', x); });
  document.getElementById('mSheetBtn')?.addEventListener('click', () => openSheet(id));
}
// 아래로 읽을 땐 막대를 숨기고, 위로 살짝 올리거나 글 끝에 닿으면 다시 보여요
let mLastY = 0;
window.addEventListener('scroll', () => {
  const b = document.querySelector('.mbar'); const y = window.scrollY; if (!b) { mLastY = y; return; }
  const end = window.innerHeight + y >= document.documentElement.scrollHeight - 60;
  if (y < 80 || end) b.classList.remove('hide'); else if (Math.abs(y - mLastY) > 8) b.classList.toggle('hide', y > mLastY); else return;
  mLastY = y;
}, { passive: true });
function openSheet(id) {
  if (document.querySelector('.msheet')) return;
  const heads = [...document.querySelectorAll('#mdoc h2')].filter((h) => !h.closest('details') && h.textContent.trim());
  const rec = mRecent().filter((x) => x !== id);
  const key = curKey(), w = document.createElement('div'); w.className = 'msheet';
  const tabs = [['all', '전체 목차'], ...(heads.length > 1 ? [['here', '이 페이지']] : []), ...(rec.length ? [['rec', '최근 본 것']] : [])];
  w.innerHTML = `<div class="msBox" role="dialog" aria-modal="true" aria-label="매뉴얼 목차"><div class="msHead"><div class="msTabs">${tabs.map(([k, t], i) => `<button data-st="${k}" class="${i ? '' : 'on'}">${t}</button>`).join('')}</div><button class="msX" aria-label="닫기">✕</button></div>
    <div class="msPane" data-p="all"><input class="msearch" id="msearch2" placeholder="🔍 매뉴얼 검색"><div class="msList"><button data-k="manual" class="mi">🏠 매뉴얼 홈</button><div id="mresult2"></div><div id="mgroups2">${manualGroups(key)}</div></div></div>
    <div class="msPane" data-p="here" hidden><div class="msList">${heads.map((h, i) => `<button class="mi" data-h="${i}">${esc(h.textContent.trim())}</button>`).join('')}</div></div>
    <div class="msPane" data-p="rec" hidden><div class="msList">${rec.map((i) => `<button class="mi" data-k="mp:${esc(i)}">${esc(mcache.pages[i].title)}<small class="muted">${esc(mcache.pages[i].group)}</small></button>`).join('')}</div></div></div>`;
  const esc1 = (e) => { if (e.key === 'Escape') close(); };
  const shut = () => { w.remove(); document.body.style.overflow = ''; document.removeEventListener('keydown', esc1); };
  history.pushState({ ...(history.state || {}), lb: 1 }, ''); popOverlay = shut;   // 휴대폰 뒤로 가기로 목차만 닫히게
  const close = () => { if (popOverlay === shut) history.back(); else shut(); };
  const nav = (k) => { popOverlay = null; shut(); const s = k === 'manual' ? null : k.startsWith('mp:') ? { id: k.slice(3) } : { tab: k.slice(2) };
    history.replaceState(navState('manual', s), ''); navDepth++; go('manual', s); };
  document.body.appendChild(w); document.body.style.overflow = 'hidden'; document.addEventListener('keydown', esc1);
  w.onclick = (e) => { if (e.target === w) close(); }; w.querySelector('.msX').onclick = close;
  w.querySelectorAll('[data-k]').forEach((b) => b.onclick = () => nav(b.dataset.k)); bindManualSide(w, '2', nav);
  w.querySelectorAll('[data-st]').forEach((b) => b.onclick = () => { w.querySelectorAll('[data-st]').forEach((x) => x.classList.toggle('on', x === b)); w.querySelectorAll('.msPane').forEach((x) => { x.hidden = x.dataset.p !== b.dataset.st; }); });
  w.querySelectorAll('[data-h]').forEach((b) => b.onclick = () => { const h = heads[b.dataset.h]; close(); setTimeout(() => { const top = document.querySelector('header.top')?.getBoundingClientRect(); window.scrollTo({ top: h.getBoundingClientRect().top + window.scrollY - Math.max(0, top?.bottom || 0) - 12 }); }, 120); });
  const on = w.querySelector('#mgroups2 .mi.on'), l = on?.closest('.msList'); if (on) l.scrollTop += on.getBoundingClientRect().top - l.getBoundingClientRect().top - l.clientHeight / 3;
}

// 본문 안전하게 + 사진 불러오기 + 체크리스트
// 보기 화면: 사진을 누르면 크게 — 사진 밖(어두운 곳)을 누르거나 Esc를 누르면 닫혀요
function bindLightbox(root) {
  root.addEventListener('click', (e) => {
    const img = e.target.closest('img'); if (!img || !root.contains(img) || !img.src) return;
    e.preventDefault(); e.stopPropagation();
    const ov = document.createElement('div'); ov.className = 'lbox';
    ov.innerHTML = `<img src="${img.src}" alt=""><button class="lbX" aria-label="닫기">✕</button>${img.closest('figure')?.querySelector('figcaption')?.textContent ? `<div class="lbCap">${esc(img.closest('figure').querySelector('figcaption').textContent)}</div>` : ''}`;
    const big = ov.querySelector('img');
    const shut = () => { ov.remove(); document.removeEventListener('keydown', key); document.body.style.overflow = ''; };
    // 뒤로 가기를 누르면 본문이 아니라 사진 창만 닫히게: 열 때 기록을 하나 쌓아 두고, 닫을 땐 그 기록을 되돌려요
    history.pushState({ ...(history.state || {}), lb: 1 }, ''); popOverlay = shut;
    const close = () => { if (popOverlay === shut) history.back(); else shut(); };
    const key = (ev) => { if (ev.key === 'Escape') close(); };
    ov.addEventListener('click', (ev) => { if (ev.target === big) { big.classList.toggle('z'); return; } close(); });
    document.addEventListener('keydown', key);
    document.body.style.overflow = 'hidden'; document.body.appendChild(ov);
  });
}
// 보기 화면: 표를 가로로 밀어 볼 수 있는 틀로 감싸요 (휴대폰에서 칸이 세로로 찌그러지지 않게)
function wrapTables(root) {
  root.querySelectorAll('table').forEach((t) => {
    if (t.parentElement?.classList.contains('tscroll')) return;
    const w = document.createElement('div'); w.className = 'tscroll'; t.replaceWith(w); w.appendChild(t);
    const cols = Math.max(...[...t.rows].map((r) => r.cells.length), 1); w.style.setProperty('--cols', cols);
    const hint = document.createElement('div'); hint.className = 'tHint'; hint.textContent = '표를 옆으로 밀어서 보세요 →'; w.before(hint);
    requestAnimationFrame(() => hint.classList.toggle('on', w.scrollWidth > w.clientWidth + 4));
  });
}
function cleanHtml(html) {
  const d = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
  d.querySelectorAll('script,style,iframe,object,embed,link,meta').forEach((x) => x.remove());
  d.querySelectorAll('*').forEach((el) => [...el.attributes].forEach((a) => {
    if (/^on/i.test(a.name) || (/^(href|src)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
  }));
  normSteps(d.body.firstChild); normTags(d.body.firstChild);
  return d.body.firstChild.innerHTML;
}
// 복사해서 붙여넣으면 ★ 포인트 · 덴트웹 버튼 같은 표시가 색만 남고 모양이 풀려요 → 원래 모양으로 되돌려요
const TAGBG = { 'rgb(124, 92, 196)': 'mtag only', 'rgb(238, 240, 240)': 'mtag cm', 'rgb(31, 111, 209)': 'dwb' };
function normTags(root) {
  const bare = (n) => n.textContent.replace(/[\s\u00a0]+/g, '');
  for (const sp of [...root.querySelectorAll('span[style]')]) {
    const cls = TAGBG[sp.style.backgroundColor]; const t = sp.textContent.replace(/\u00a0/g, ' ').trim();
    if (!cls || !root.contains(sp) || !t || t.length > 40 || sp.querySelector('img') || (cls === 'mtag cm' && t !== '공통')) continue;
    let top = sp;
    while (top.parentNode !== root && /^(SPAN|B|STRONG|FONT)$/.test(top.parentNode.tagName) && !top.parentNode.className && bare(top.parentNode) === bare(sp)) top = top.parentNode;
    const n = root.ownerDocument.createElement('span'); n.className = cls; n.textContent = t;
    top.replaceWith(n); const nx = n.nextSibling;
    if (nx?.nodeType === 3) nx.textContent = nx.textContent.replace(/^[\s\u00a0]{2,}/, ' ');
    if (cls !== 'dwb' && nx && !/^[\s\u00a0]/.test(nx.textContent)) n.after(' ');
  }
}
// 예전 '번호 단계'(<div class="step"><span class="sn">01</span><div>내용</div></div>)를
// 번호 목록(<ol class="steps"><li>내용</li></ol>)으로 바꿔요. 이어 붙은 단계는 한 목록으로 묶고, 번호는 저절로 매겨져요
function normSteps(root) {
  const isStep = (n) => n && n.nodeType === 1 && n.tagName === 'DIV' && n.classList.contains('step');
  const blank = (n) => n && n.nodeType === 3 && !n.textContent.trim();
  const numOf = (st) => parseInt(st.querySelector(':scope > .sn')?.textContent, 10) || 0;
  const made = [];   // 만든 목록: { ol, last }
  for (const st of [...root.querySelectorAll('div.step')]) {
    if (!st.isConnected || !st.parentNode) continue;
    let prev = st.previousSibling; while (blank(prev)) prev = prev.previousSibling;
    if (isStep(prev)) continue;   // 묶음의 첫 단계에서만 처리
    const group = [st]; let n = st.nextSibling;
    while (n) { if (blank(n)) { n = n.nextSibling; continue; } if (isStep(n)) { group.push(n); n = n.nextSibling; continue; } break; }
    const first = numOf(st);
    // 사진·설명을 사이에 두고 번호가 이어지던 단계(예: 03 다음 그림, 그다음 04)는 앞 목록에 이어 붙여요
    // 사이에 있던 사진·설명은 앞 단계 안으로 들어가요. 제목(h2·h3)이 끼어 있으면 새 목록으로 시작해요
    const m = made.find((x) => x.ol.parentNode === st.parentNode && x.last + 1 === first && first > 1);
    let ol, between = [];
    if (m) {
      let k = m.ol.nextSibling; let ok = true;
      while (k && k !== st) { if (k.nodeType === 1 && /^H[1-4]$/.test(k.tagName)) { ok = false; break; } between.push(k); k = k.nextSibling; }
      if (ok && k === st) { ol = m.ol; ol.lastElementChild.append(...between); } else between = [];
    }
    if (!ol) { ol = root.ownerDocument.createElement('ol'); ol.className = 'steps'; st.before(ol); made.push({ ol, last: 0 }); }
    const rec = made.find((x) => x.ol === ol);
    for (const g of group) {
      const li = root.ownerDocument.createElement('li');
      rec.last = numOf(g) || rec.last + 1;
      g.querySelector(':scope > .sn')?.remove();
      const kids = [...g.childNodes].filter((x) => !blank(x));
      if (kids.length === 1 && kids[0].nodeType === 1 && kids[0].tagName === 'DIV' && !kids[0].className) li.append(...kids[0].childNodes);
      else li.append(...kids);
      if (!li.textContent.trim() && !li.querySelector('img')) li.innerHTML = '<br>';
      ol.appendChild(li); g.remove();
    }
  }
}
async function hydrateImages(root) {
  for (const img of root.querySelectorAll('img[data-img]')) {
    const id = img.dataset.img;
    if (!mimg[id]) { const c = await idb.get('img:' + id); if (c) mimg[id] = c; }
    if (!mimg[id]) {
      try { const d = await getDoc(doc(db, id.startsWith('eimg-') ? 'eduImages' : id.startsWith('pimg-') ? 'practiceImages' : 'manualImages', id)); if (d.exists()) { mimg[id] = d.data().data; idb.set('img:' + id, mimg[id]); } } catch (e) { /* 무시 */ }
    }
    if (mimg[id]) img.src = mimg[id];
  }
}
// 본문 영상: <img data-img="표지" data-vid="영상번호" data-vn="조각 수">. 영상은 조각으로 나눠 manualImages에 있고, 재생을 눌렀을 때만 받아요
async function loadVideo(id, n, onStep) {
  const c = await idb.get('vid:' + id); if (c) return c;
  let done = 0;
  const parts = await Promise.all(Array.from({ length: n }, async (_, i) => {
    const d = await getDoc(doc(db, 'manualImages', `${id}-${i}`)); if (!d.exists()) throw new Error('영상 조각이 없어요');
    const b = atob(d.data().data.split(',').pop()); const u = new Uint8Array(b.length); for (let k = 0; k < b.length; k++) u[k] = b.charCodeAt(k);
    onStep(Math.round(++done / n * 100)); return u;
  }));
  const blob = new Blob(parts, { type: 'video/mp4' }); idb.set('vid:' + id, blob); return blob;
}
function bindVideos(root) {
  root.querySelectorAll('img[data-vid]').forEach((img) => {
    const w = document.createElement('span'); w.className = 'vwrap'; if (img.style.width) w.style.width = img.style.width; img.style.width = '100%';
    img.replaceWith(w); w.innerHTML = '<button type="button" class="vplay" aria-label="영상 재생">▶</button>'; w.prepend(img);
    const btn = w.querySelector('.vplay'); let busy = false;
    w.addEventListener('click', async (e) => {
      e.preventDefault(); e.stopPropagation(); if (busy) return; busy = true; btn.classList.add('load'); btn.textContent = '0%';
      try {
        const blob = await loadVideo(img.dataset.vid, Number(img.dataset.vn) || 1, (x) => { btn.textContent = x + '%'; });
        const v = document.createElement('video'); v.controls = true; v.playsInline = true; v.poster = img.src; v.src = URL.createObjectURL(blob);
        w.replaceWith(v); v.style.width = w.style.width || '100%'; v.play().catch(() => null);
      } catch (err) { console.warn(err); busy = false; btn.classList.remove('load'); btn.textContent = '▶'; toast('영상을 불러오지 못했어요. 다시 눌러 주세요'); }
    });
  });
}
// 교육 과정 페이지(COURSE): 매뉴얼 링크 옆에 내 이수 표시, 매뉴얼 아래에 '배웠어요' 버튼
const COURSE = 'd-15';
// 배운 기록(인계용): eduStatus/{'L_'+매뉴얼}__{uid}__{시각} = {learn:true, progId:'L_'+매뉴얼, page, uid, name, title, date, teacher, stage, next, by}
// status는 보안 규칙 때문에 '신청'으로 두지만, 신청 목록·할 일 숫자에서는 learn 기록을 빼요
// 매뉴얼은 '이해한 정도'를 남겨요. 손으로 해 보는 단계(보기·도움받아·혼자)는 실습에서 남겨요
const L_HELP = ['혼자 읽었어요. 궁금한 점은 아래에 적어 두면 다음에 물어보기 쉬워요.', '선배에게 설명을 듣고 이해했어요. 다음에는 안 보고 말해 볼 차례예요.', '안 보고도 후배에게 설명할 수 있어요. 저장하면 팀장님께 이수 확인을 요청해요.'];
const L_STAGES = ['읽었어요', '설명을 들었어요', '설명할 수 있어요'];
let eduWho = null;   // 멘토가 보고 있는 직원 {uid, name}. 없으면 나
const eduMe = () => (isMentor() && eduWho?.by === me.uid && eduWho) || { uid: me.uid, name: me.name };
function eduSplit(all, prac) {
  const st = {}; all.filter((x) => !x.learn).forEach((x) => { st[x.progId] = x; });
  const logs = all.filter((x) => x.learn && !x.cfg).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.ms || 0) - (a.ms || 0));
  return { st, logs, cfg: all.find((x) => x.cfg && x.track !== undefined), hw: all.filter((x) => x.hw), recs: prac.filter((x) => x.progId), self: prac.find((x) => x.skillSelf), checks: Object.fromEntries(prac.filter((x) => x.check).map((x) => [x.page, x.on || []])) };
}
async function eduData(uid) {
  const [a, b] = await Promise.all(['eduStatus', 'practice'].map((c) => getDocs(query(collection(db, c), where('uid', '==', uid)))));
  return eduSplit(a.docs.map((d) => ({ id: d.id, ...d.data() })), b.docs.map((d) => ({ id: d.id, ...d.data() })));
}
const lState = (d, page) => { const s = d.st['m_' + page]; if (s?.status === '수강 완료') return 'done'; if (s?.status === '확인 요청') return 'ask'; const l = d.logs.filter((x) => x.page === page); return l.some((x) => x.stage === L_STAGES[2]) ? 'ask' : l.length ? 'ing' : ''; };
// 꼭 볼 매뉴얼은 설명할 수 있어야 이수, '이어서 볼 것'은 읽으면 끝이에요 (과정을 안 골랐으면 어느 과정에서든 꼭이면 꼭)
const mustPage = (id, cfg) => { const cs = courseRows(); return (cfg ? [cs[cfg.track] || []] : cs).some((t) => t.some((r) => r.must.includes(id))); };
const restState = (d, id) => { const x = lState(d, id); return x === 'ing' ? 'read' : x; };
const lLine = (l) => `${esc((l.date || '').slice(5).replace('-', '/'))}${l.teacher ? ` · <b>${esc(l.teacher)}</b>에게` : ''}${num(l.min) ? ` · ${num(l.min)}분` : ''} · ${esc(l.stage || '')}${l.next ? `<br><span class="muted">↳ 다음에 이어서: ${esc(l.next)}</span>` : ''}`;
// 매뉴얼 아래: 누구에게 어디까지 배웠는지 기록
async function eduFoot(id, title) {
  const el = document.getElementById('eduFoot'); if (!el) return;
  const w = eduMe(), other = w.uid !== me.uid, pid = 'm_' + id;
  let d, staff, progs; try { [d, staff, progs] = await Promise.all([eduData(w.uid), loadStaffList().catch(() => []), loadProgs().catch(() => []), loadTeach()]); } catch (e) { console.warn(e); return; }
  if (!el.isConnected) return;
  const s = d.st[pid], mine = d.logs.filter((l) => l.page === id), x = lState(d, id);
  let last = ''; try { last = localStorage.getItem('eduTeacher') || ''; } catch (e) { /* 무시 */ }
  // 가르쳐 준 사람: 직원 목록에서 골라요. 지난번에 고른 사람이 목록에 있으면 미리 골라 둬요
  const tNames = [...new Set([...staff.map((p) => p.name), ...(other ? [me.name] : [])].filter((n) => n && n !== w.name))], tc = tchName(tchPage(id)), tDef = other ? me.name : tNames.includes(tc) ? tc : last;
  // 과제로 받은 쪽이면 몇 쪽 남았는지, 다음은 무엇인지
  const hw = d.hw.map((h) => ({ h, s: hwSt(d, h) })).find((y) => (y.h.pages || []).includes(id) && y.s.left.length), nx = hw?.s.left.find((y) => y !== id), lv = pLv(d, id);
  el.innerHTML = `<section class="card"><h3>🎓 ${other ? esc(w.name) + '님' : '내'} 교육 기록 ${x === 'done' ? `<small>✅ 이수 ${esc(s.doneDate || '')} ${esc(s.doneBy || '')}</small>` : x === 'ask' ? '<small>⏳ 이수 확인 기다리는 중</small>' : x === 'ing' && !mustPage(id, d.cfg) ? '<small>✅ 읽었어요</small>' : ''}</h3>
    ${other ? `<div class="box warn eduOther"><span><b>${esc(w.name)}</b>님의 교육을 확인하는 중이에요. 여기서 남기면 ${esc(w.name)}님 기록에 들어가요.</span><button class="sm" id="lMine">내 기록으로 보기</button></div>` : ''}
    ${tc ? `<p class="sm">👩‍🏫 교육 담당 · <b>${esc(tc)}</b>님</p>` : ''}
    ${other ? '' : `<div class="row eduQ">${lv ? '' : '<button class="primary" id="lQuick">📖 다 읽었어요</button>'}${hw && lv ? (nx ? `<button class="primary" id="lNx">과제 다음 쪽 읽기 →</button>` : '') : ''}${hw ? `<span class="sm muted">과제 ${hw.s.ok} / ${hw.s.n}쪽 · ${md2(hw.h.due)}까지 · 목표: ${GOALS[num(hw.h.goal)]}${nx ? ` · 다음은 ${esc(mcache.pages[nx].title)}` : ''}</span>` : lv ? '' : '<span class="sm muted">읽기만 했다면 이 버튼 하나면 돼요.</span>'}</div>`}
    ${mine.length ? `<ul>${mine.map((l) => `<li>${lLine(l)} <button class="ghost sm" data-lx="${esc(l.id)}" title="이 기록 지우기">✕</button></li>`).join('')}</ul>` : ''}
    <details class="eduForm"><summary class="primaryLink">✍️ 설명을 들었거나, 설명할 수 있으면 기록하기</summary><div class="form">
      <div class="row wrapRow"><label>어디까지<select id="lStage">${L_STAGES.map((g) => `<option>${g}</option>`).join('')}</select></label><label id="lTBox">가르쳐 준 사람<select id="lTeacher"><option value="">골라 주세요</option>${tNames.map((n) => `<option ${n === tDef ? 'selected' : ''}>${esc(n)}</option>`).join('')}<option value="*">목록에 없는 사람</option></select><input id="lTeacherX" maxlength="20" placeholder="이름을 적어 주세요" hidden></label>
        <label>날짜<input type="date" id="lDate" value="${today()}" max="${today()}"></label>
        <label>걸린 시간<select id="lMin"><option value="">선택</option>${[10, 20, 30, 40, 60, 90, 120, 180].map((m) => `<option value="${m}">${m}분</option>`).join('')}</select></label></div>
      <label>다음에 이어서 볼 것, 궁금한 점 (선택)<input id="lNext" maxlength="200" placeholder="예: 대합치와 틀니 인상의 차이가 헷갈려요"></label>
      <p class="sm muted" id="lHelp"></p>
      <button class="primary" id="lSave">저장</button></div></details>
    ${other && x !== 'done' ? '<button class="sm" id="lCert">✅ 이수 인정</button>' : ''}</section>`;
  const must = mustPage(id, d.cfg);
  const tSel = el.querySelector('#lTeacher'), tX = el.querySelector('#lTeacherX');
  const lS = el.querySelector('#lStage'), help = () => { const i = lS.selectedIndex; const heard = mine.some((l) => l.stage === L_STAGES[1] && l.date === today());
    el.querySelector('#lHelp').textContent = !must && i === 0 ? '이 매뉴얼은 읽으면 끝나요. 이수 확인을 받지 않아도 돼요.' : i === 2 && heard && d.cfg?.track !== 1 ? '오늘 설명을 들었네요. 하루 이틀 뒤에 안 보고 말해 보면 더 오래 기억나요. 저장하면 팀장님께 이수 확인을 요청해요.' : L_HELP[i]; el.querySelector('#lTBox').hidden = i === 0; }; lS.onchange = help; help();
  tSel.onchange = () => { tX.hidden = tSel.value !== '*'; if (!tX.hidden) tX.focus(); };
  const again = () => eduFoot(id, title);
  el.querySelector('#lMine')?.addEventListener('click', () => { eduWho = null; again(); });
  el.querySelector('#lNx')?.addEventListener('click', () => go('manual', { id: nx, back: '교육 과정' }));
  el.querySelector('#lQuick')?.addEventListener('click', async (e) => { e.target.disabled = true; const ms = Date.now();
    try { await setDoc(doc(db, 'eduStatus', `L_${id}__${me.uid}__${ms}`), { learn: true, progId: 'L_' + id, page: id, uid: me.uid, name: me.name, title, status: '신청', date: today(), teacher: '', teacherUid: '', stage: L_STAGES[0], min: 0, next: '', by: me.name, ms }); hcache = null; toast('읽은 것으로 기록했어요'); again(); } catch (x) { console.warn(x); e.target.disabled = false; toast('저장하지 못했어요. 다시 눌러 주세요'); } });
  const prs = progs.filter((p) => p.manualId === id);
  if (prs.length) { el.querySelector('section h3').insertAdjacentHTML('afterend', `<div class="tFoot"><b>이 매뉴얼의 실습</b>${prs.map((p) => `<button class="sm" data-pr="${p.id}">🧤 ${esc(p.title)} <small>${P_TXT[pState(d, p).lv]}</small></button>`).join('')}</div>`); bindTrainLinks(el); }
  // 실습 확인 칸 저장·불러오기
  const kl = [...document.querySelectorAll('#mdoc ul.check > li.keep')], tx = (li) => li.textContent.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (kl.length) {
    const on = new Set(d.checks[id] || []); kl.forEach((li) => { li.classList.toggle('on', on.has(tx(li)));
      li.onclick = async (e) => { if (e.target.closest('a')) return; if (other) return toast(`${w.name}님의 기록을 보는 중이에요. 본인만 체크할 수 있어요`);
        li.classList.toggle('on'); const now = kl.filter((x) => x.classList.contains('on')).map(tx);
        try { await setDoc(doc(db, 'practice', `C_${id}__${me.uid}`), { check: true, page: id, title, uid: me.uid, name: me.name, on: now, total: kl.length, date: today() }); } catch (err) { console.warn(err); li.classList.toggle('on'); return toast('저장하지 못했어요. 다시 눌러 주세요'); }
        if (now.length === kl.length && x !== 'done' && x !== 'ask') { const f = el.querySelector('.eduForm'); f.open = true; lS.value = L_STAGES[2]; help(); toast('모두 체크했어요. 아래에서 ‘설명할 수 있어요’로 저장하면 이수 확인을 요청해요'); } }; });
  }
  el.querySelector('#lSave').onclick = async (e) => {
    const teacher = lS.selectedIndex === 0 ? '' : tSel.value === '*' ? val('lTeacherX') : tSel.value, stage = val('lStage'), date = val('lDate') || today(); if (!teacher && stage === L_STAGES[1]) return toast('가르쳐 준 사람을 골라 주세요');
    if (teacher === w.name) return toast('배운 사람과 가르친 사람이 같아요. 이름을 확인해 주세요');
    const min = num(val('lMin')); if (!min && teacher) return toast('걸린 시간을 골라 주세요');
    e.target.disabled = true; const ms = Date.now();
    try {
      await setDoc(doc(db, 'eduStatus', `L_${id}__${w.uid}__${ms}`), { learn: true, progId: 'L_' + id, page: id, uid: w.uid, name: w.name, title, status: '신청', date, teacher, teacherUid: staff.find((p) => p.name === teacher)?.uid || '', stage, min, next: val('lNext'), by: me.name, ms });
    } catch (err) { console.warn(err); e.target.disabled = false; return toast('저장하지 못했어요. 다시 눌러 주세요'); }
    if (!other && teacher) { try { localStorage.setItem('eduTeacher', teacher); } catch (err) { /* 무시 */ } }
    if (stage === L_STAGES[2] && (!s || s.status === '신청')) {
      try { if (s) await deleteDoc(doc(db, 'eduStatus', s.id)); await setDoc(doc(db, 'eduStatus', `${pid}__${w.uid}`), { progId: pid, uid: w.uid, name: w.name, title, status: '확인 요청', reqDate: today(), teacher }); } catch (err) { console.warn(err); toast('기록은 됐는데 이수 확인 요청을 못 보냈어요'); return again(); }
    }
    toast('기록했어요'); again();
  };
  el.querySelectorAll('[data-lx]').forEach((b) => b.onclick = async () => { if (!confirm('이 교육 기록을 지울까요?')) return; try { await deleteDoc(doc(db, 'eduStatus', b.dataset.lx)); again(); } catch (e) { console.warn(e); toast('지우지 못했어요'); } });
  el.querySelector('#lCert')?.addEventListener('click', async () => { if (!confirm(`${w.name}님의 "${title}"을(를) 이수 인정할까요?`)) return;
    try { await setDoc(doc(db, 'eduStatus', `${pid}__${w.uid}`), { progId: pid, uid: w.uid, name: w.name, title, status: '수강 완료', doneDate: today(), doneBy: me.name, ...(mine[0] ? { teacher: mine[0].teacher } : {}) }, { merge: true }); toast('이수 인정했어요'); again(); } catch (e) { console.warn(e); toast('저장하지 못했어요'); } });
}
// 누른 링크가 몇 번째 과정표인지 (인계 칸에서 누르면 지금 고른 과정)
function trackOf(a) {
  const on = a.closest('.eduCard')?.querySelector('[data-tr].on'); if (on) return Number(on.dataset.tr);
  const t = a.closest('table'); return t ? [...document.querySelectorAll('#mdoc table')].filter((x) => !x.closest('details') && x.querySelector('a.mlink[data-pg]')).indexOf(t) : 0;
}
function bindMlinks(root, from) {
  root.querySelectorAll('a.mlink[data-pg]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); if (mcache.pages[a.dataset.pg]) go('manual', { id: a.dataset.pg, ...(from === COURSE ? { back: '교육 과정', c: trackOf(a) } : {}) }); else toast(isBiz() ? '아직 없는 페이지예요' : '아직 준비 중인 매뉴얼이에요'); }));
}
function bindChecks(root, pid) {
  const key = `chk:${pid}:${today()}`;
  let on = []; try { on = JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) { /* 무시 */ }
  const lis = [...root.querySelectorAll('ul.check > li')];
  const headOf = (ul) => { let e = ul; while (e && e !== root) { let h = e.previousElementSibling; while (h) { if (/^H[1-4]$/.test(h.tagName)) return h.textContent; h = h.previousElementSibling; } e = e.parentElement; } return ''; };
  // '실습 확인' 칸은 직원별로 계속 저장해요 (아침·마감 같은 매일 체크는 하루만)
  const keep = isCommon() ? [] : lis.filter((li) => !li.closest('details') && /(실습|이해) 확인/.test(headOf(li.parentElement)));
  keep.forEach((li) => li.classList.add('keep'));
  lis.forEach((li, i) => {
    if (keep.includes(li)) return;
    if (on.includes(i)) li.classList.add('on');
    li.onclick = (e) => {
      if (e.target.closest('a')) return;
      li.classList.toggle('on');
      const now = lis.map((x, j) => x.classList.contains('on') ? j : -1).filter((j) => j >= 0);
      localStorage.setItem(key, JSON.stringify(now));
      const p = root.querySelector('.chkProg'); if (p) p.textContent = `${now.length} / ${lis.length} 완료`;
    };
  });
  return lis.length;
}

// ---------- 배움 3단계 (기본 업무 · 진료의 이해 · 숙련자) ----------
// 본문의 <details class="mtog lv2|lv3"> 를 단계 버튼으로 한꺼번에 펴고 접어요
const LVS = [['1', '🟢 기본 업무', '무엇을 해야 하나요? — 처음 배우거나, 진료 직전에 빨리 볼 때'], ['2', '🔵 진료의 이해', '왜 그렇게 하나요? — 혼자 해낼 수 있게 되고 싶을 때'], ['3', '🟣 숙련자', '어떻게 더 잘할까요? — 더 잘하고 싶을 때, 가르칠 때']];
function levelBar(root) {
  const ds = [...root.querySelectorAll('details.lv2, details.lv3')];
  if (!ds.length) return;
  let cur = '1';
  try { cur = localStorage.getItem('mLv') || '1'; } catch (e) { /* 저장 안 됨 */ }
  const bar = document.createElement('div'); bar.className = 'lvBar';
  bar.innerHTML = `<div class="lvBtns">${LVS.map((l) => `<button type="button" data-lv="${l[0]}">${l[1]}</button>`).join('')}</div><p class="muted sm"></p>`;
  const show = (v) => {
    bar.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.lv === v));
    bar.querySelector('p').textContent = LVS.find((l) => l[0] === v)[2];
    ds.forEach((d) => { d.open = d.classList.contains('lv2') ? v >= '2' : v >= '3'; });
  };
  bar.querySelectorAll('button').forEach((b) => b.onclick = () => { show(b.dataset.lv); try { localStorage.setItem('mLv', b.dataset.lv); } catch (e) { /* 저장 안 됨 */ } });
  root.prepend(bar); show(LVS.some((l) => l[0] === cur) ? cur : '1');
}

// ---------- 원장님 확인 목록: 본문에서 떼어 낸 '확인 필요' 모음 (manualMeta/askList, 답은 manualMeta/askAns) ----------
async function renderAsk() {
  const [l, a] = await Promise.all([getDoc(doc(db, 'manualMeta', 'askList')), getDoc(doc(db, 'manualMeta', 'askAns'))]);
  const d = l.exists() ? l.data() : {}, ans = a.exists() ? a.data().a || {} : {}, top = d.top || [];
  const rows = (d.items || []).flatMap((x) => x.items.map((q, i) => ({ k: x.id + '_' + i, id: x.id, title: x.title, group: x.group, q })));
  const done = () => rows.filter((r) => ans[r.k]?.t).length;
  const row = (r) => `<div class="askRow"><div class="askQ">${esc(r.q)} <a href="#" class="sm" data-pg="${esc(r.id)}">${esc(mcache.pages[r.id]?.title || r.title)}</a></div>
    <textarea rows="1" data-a="${esc(r.k)}" placeholder="여기에 답을 적으면 저절로 저장돼요">${esc(ans[r.k]?.t || '')}</textarea></div>`;
  const sec = (t, rs, open) => rs.length ? `<details class="mtog" ${open ? 'open' : ''}><summary>${esc(t)} <small class="muted">${rs.length}개</small></summary>${rs.map(row).join('')}</details>` : '';
  const gs = [...new Set(rows.map((r) => r.group))];
  const tops = top.map((k) => rows.find((r) => r.k === k)).filter(Boolean);
  shell(`<div class="crumb">원내매뉴얼</div><h1>❓ 원장님 확인 목록</h1>
    <p class="muted">본문에 있던 “확인 필요”를 여기로 모았어요. 직원 화면에는 보이지 않아요. <b id="askN"></b></p>
    <section class="card">${sec('🔴 먼저 정하면 좋은 것 — 안전 · 청구', tops, true)}${gs.map((g) => sec(g, rows.filter((r) => r.group === g && !top.includes(r.k)), false)).join('')}</section>`);
  const cnt = () => { document.getElementById('askN').textContent = `${rows.length}개 중 ${done()}개 적음`; };
  cnt();
  $app.querySelectorAll('[data-pg]').forEach((x) => x.onclick = (e) => { e.preventDefault(); go('manual', { id: x.dataset.pg }); });
  $app.querySelectorAll('[data-a]').forEach((t) => t.onchange = async () => {
    const v = { t: t.value.trim(), at: today(), by: me.name };
    await setDoc(doc(db, 'manualMeta', 'askAns'), { a: { [t.dataset.a]: v } }, { merge: true });
    ans[t.dataset.a] = v; cnt(); toast('저장했어요');
  });
}

async function renderManual() {
  await loadManual();
  if (sub?.edit !== undefined) return renderManualEdit(sub.edit);
  if (sub?.id) return renderManualPage(sub.id);
  const t = sub?.tab;
  if (t === 'notes') return renderNotes();
  if (t === 'log') return can.editManual() ? renderMLog() : go('manual');
  if (t === 'req') return renderNotes();   // 예전 주소
  if (t === 'ask' && can.editManual()) return renderAsk();
  if (t === 'admin' && can.editManual()) return renderMAdmin();
  if (t === 'gloss' && can.editManual()) return renderGloss();
  return renderManualPage('_home');
}

async function renderManualPage(id) {
  const p = mcache.pages[id];
  if (id === COURSE && !sub?.raw && canTrain()) { view = 'train'; sub = { tab: 'course' }; return renderTrain(); }
  const special = id.startsWith('_');
  if (!p && !special && !can.editManual()) return shell('<h1>아직 준비 중인 매뉴얼이에요</h1><section class="card"><p>원장님이 내용을 확인하고 있어요. 확인이 끝나면 여기에서 볼 수 있어요.</p></section>');
  if (!p) {
    shell(`<h1>${id === '_home' ? '원내매뉴얼' : MTABS.check}</h1>
      <section class="card"><p>아직 내용이 없어요.</p>
      ${can.editManual() ? `<p class="muted sm">관리자 메뉴의 <b>목차·가져오기</b>에서 매뉴얼 파일을 가져오거나, 아래 버튼으로 직접 쓸 수 있어요.</p><button class="primary" id="mk">✏️ 직접 쓰기</button>` : ''}</section>`);
    document.getElementById('mk')?.addEventListener('click', () => go('manual', { edit: id }));
    return;
  }
  if (!special) addRecent(id);
  const nb = special ? { prev: null, next: null } : mNeighbors(id);
  const rec = id === '_home' ? mRecent().slice(0, 6) : [];
  const crumb = special ? '원내매뉴얼' : `원내매뉴얼 / ${esc(p.group)}${p.sub ? ' / ' + esc(p.sub) : ''}`;
  shell(`
    ${sub?.back ? `<button id="backBtn" class="ghost sm backBtn">← ${esc(sub.back)}(으)로 돌아가기</button>` : ''}
    <div class="crumb">${crumb}</div>
    <div class="row between mhead"><h1>${esc(p.title)}${p.code ? ` <small class="code">${esc(p.code)}</small>` : ''}</h1>
      ${can.editManual() ? '<button id="edit">✏️ 편집</button>' : ''}</div>
    ${!special && isBiz() && isHid(p) && mOpen !== 'boss' ? '<p class="box warn sm">🔒 검토 중이라 직원에게는 안 보여요. 교육 담당에서 열 수 있어요.</p>' : ''}<p class="muted sm">${p.updatedAt ? '최종 수정 ' + dstr(p.updatedAt) : ''}${p.updatedBy ? ' · ' + esc(p.updatedBy) : ''}<span class="chkProg"></span></p>
    ${rec.length ? `<div class="recRow"><span class="muted sm">🕘 최근 본 것</span>${rec.map((i) => `<button class="sm" data-rec="${esc(i)}">${esc(mcache.pages[i].title)}</button>`).join('')}</div>` : ''}
    <article class="mdoc" id="mdoc">${cleanHtml(p.body)}</article>
    ${special || isCommon() || id === COURSE ? '' : '<div class="eduFoot" id="eduFoot"></div>'}
    ${special ? '' : pagerHtml(id, nb)}
    ${special ? '' : `<div id="fnFoot"></div>
    ${can.editManual() ? '<section class="card"><h3>🔄 이 페이지 업데이트 기록 <small class="muted">(관리자만 보여요)</small></h3><div id="plog" class="muted sm">불러오는 중…</div></section>' : ''}`}
    ${mBar(nb)}`);
  bindPager(id, nb);
  $app.querySelectorAll('[data-rec]').forEach((b) => b.onclick = () => go('manual', { id: b.dataset.rec }));
  document.getElementById('backBtn')?.addEventListener('click', () => sub?.back === '교육 과정' ? go('train', { tab: 'me' }) : navDepth > 0 ? history.back() : go('train', { tab: 'prac' }));
  const root = document.getElementById('mdoc');
  bindNew(root, id);
  const n = bindChecks(root, id);
  if (n) { const pr = document.querySelector('.chkProg'); pr.textContent = ` · 체크 ${root.querySelectorAll('ul.check > li.on').length} / ${n} 완료`; root.classList.add('hasChk'); }
  levelBar(root);
  wrapTables(root); bindLightbox(root); bindVideos(root);
  hydrateImages(root);
  glossify(root);
  // 본문 속 다른 매뉴얼 페이지 링크 (예: 레진 수복 공통 기준)
  bindMlinks(root, id);
  bindSpots(root);
  if (id !== COURSE && !special && !isCommon()) eduFoot(id, p.title);
  document.getElementById('edit')?.addEventListener('click', () => go('manual', { edit: id }));
  fnFoot(id).catch((e) => console.warn(e));
  if (!special && document.getElementById('plog')) {
    const logs = await getMLogs();
    const mine = logs.filter((l) => l.pageId === id && l.status === 'applied');
    document.getElementById('plog').innerHTML = mine.map((l) => `<div class="logRow"><b>${dstr(l.at)}</b> ${esc(l.summary)}${l.basis ? ` <span class="cite2">(근거: ${esc(l.basis)})</span>` : ''} <span class="muted">· ${esc(l.by || '')}</span></div>`).join('') || '아직 기록이 없어요.';
    // 이전 내용(개정 이력) — 관리자만. 누를 때만 불러와요
    const ob = document.createElement('button'); ob.className = 'ghost sm'; ob.textContent = '📁 이전 내용 보기';
    document.getElementById('plog').after(ob);
    ob.onclick = async () => {
      ob.disabled = true;
      const o = await getDoc(doc(db, 'manualMeta', 'old-' + id)).catch(() => null);
      const box = document.createElement('div');
      box.innerHTML = (o?.exists() ? o.data().items || [] : []).slice().reverse().map((x) => `<details class="mtog"><summary>${esc(x.at || '')} · ${esc(x.note || '')}</summary><div class="mdoc">${cleanHtml(x.html || '')}</div></details>`).join('') || '<p class="muted sm">보관된 이전 내용이 없어요.</p>';
      ob.replaceWith(box); hydrateImages(box);
    };
  }
}

// 지도 번호 누르기: <figure data-spots="1:73.9,19.2;2:…"> 의 번호를 누르면 표에서 첫 칸이 같은 줄로 이동해요 (표를 고쳐도 번호만 같으면 계속 연결돼요)
function bindSpots(root) {
  root.querySelectorAll('figure[data-spots]').forEach((fig) => {
    const img = fig.querySelector('img'); if (!img) return;
    const rows = {};
    root.querySelectorAll('table tr').forEach((tr) => { const k = tr.querySelector('td')?.textContent.trim(); if (k && !rows[k]) rows[k] = tr; });
    const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    const flash = (el) => { root.querySelectorAll('.spOn').forEach((x) => x.classList.remove('spOn')); void el.offsetWidth; el.classList.add('spOn'); };
    const wrap = document.createElement('div'), box = document.createElement('div');
    wrap.className = 'spWrap'; box.className = 'spBox'; img.before(wrap); wrap.append(box); box.append(img);
    const back = document.createElement('button');
    back.type = 'button'; back.className = 'spBack'; back.textContent = '↑ 지도로'; back.hidden = true; root.append(back);
    let last = null;
    const toMap = (sp) => { fig.scrollIntoView({ block: 'center', behavior: smooth }); if (sp) { wrap.scrollLeft = sp.offsetLeft - wrap.clientWidth / 2; flash(sp); } back.hidden = true; };
    back.onclick = () => toMap(last);
    fig.dataset.spots.split(';').forEach((t) => {
      const [k, pos] = t.split(':'); const [x, y] = (pos || '').split(',').map(Number); const tr = rows[(k || '').trim()];
      if (!tr || !(x >= 0) || !(y >= 0)) return;
      const sp = document.createElement('button');
      sp.type = 'button'; sp.className = 'spot'; sp.style.left = x + '%'; sp.style.top = y + '%';
      sp.setAttribute('aria-label', `${k} 자리에 있는 것 보기`); sp.title = `${k} → 표에서 보기`;
      sp.onclick = (e) => { e.stopPropagation(); last = sp; tr.scrollIntoView({ block: 'center', behavior: smooth }); flash(tr); back.hidden = false; };
      box.append(sp);
      const td = tr.querySelector('td'); td.classList.add('spNo'); td.title = '지도에서 자리 보기';
      td.onclick = () => { last = sp; toMap(sp); };
    });
  });
}

// ---------- 편집기 ----------
// 매뉴얼에서 쓰는 모양들. h: 넣을 내용(첫 번째 <i data-ph>를 골라 둬서 바로 고쳐 쓸 수 있어요)
const ph = (t) => `<span data-ph>${t}</span>`;
const SHAPES = [
  ['글자 앞 표시', 'tag', [
    ['point', '★ 포인트', '<span class="mtag only">★ 포인트</span>'],
    ['common', '공통', '<span class="mtag cm">공통</span>'],
    ['dwb', '덴트웹 버튼', '<span class="dwb">덴트웹 버튼</span>'],
  ]],
  ['상자', 'block', [
    ['learn', '이 페이지에서 익힐 것', `<div class="box info"><p><b>이 페이지에서 익힐 것</b></p><p>${ph('내용을 쓰세요')}</p></div>`],
    ['must', '🎯 꼭 챙길 것', `<div class="box diff"><p><b>🎯 이 진료에서 꼭 챙길 것</b></p><ol><li>${ph('챙길 것')}<br><span class="why">왜? 이유를 쓰세요</span></li></ol></div>`],
    ['say', '💬 이렇게 말해요', `<div class="box tip"><p><b>💬 이렇게 말해요</b></p><p>“${ph('환자분께 드릴 말')}”</p></div>`],
    ['stop', '🚨 바로 말씀드려요', `<div class="box alert"><p><b>🚨 멈추고 바로 말씀드려요</b></p><p>${ph('이런 일이 있을 때')}</p></div>`],
    ['dont', '🚫 이렇게 하지 않아요', `<div class="box warn"><p><b>🚫 이렇게 하지 않아요</b></p><ul><li>${ph('내용을 쓰세요')}</li></ul></div>`],
    ['chart', '🗂 덴트웹 차팅', `<div class="box chart"><p><b>🗂 덴트웹 차팅</b></p><ol class="dw"><li><span class="dwb">${ph('버튼 이름')}</span></li><li><b>진료메모</b> — 버튼에 없는 것만: <span class="cx">적을 내용</span></li></ol></div>`],
  ]],
  ['접는 글', 'block', [
    ['lv2', '🔵 진료의 이해', `<details class="mtog lv2" open><summary>🔵 진료의 이해 — 왜 그렇게 하나요?</summary><ul><li>${ph('내용을 쓰세요')}</li></ul></details>`],
    ['lv3', '🟣 숙련자', `<details class="mtog lv3" open><summary>🟣 숙련자 — 어떻게 더 잘할까요?</summary><ul><li>${ph('내용을 쓰세요')}</li></ul></details>`],
  ]],
  ['사진 칸', 'block', [
    ['okno', '✅ ❌ 비교', `<div class="pcs n2 fit"><div class="pcd ok"><p>${ph('여기에 사진')}</p><b>✅ 이렇게 해요</b><p>설명</p></div><div class="pcd no"><p>여기에 사진</p><b>❌ 이러면 안 돼요</b><p>설명</p></div></div>`],
    ['pic3', '사진 3칸 순서', `<div class="pcs n3 fit">${['①', '②', '③'].map((n, i) => `<div class="pcd"><p>${i ? '여기에 사진' : ph('여기에 사진')}</p><b>${n} 제목</b><p>설명</p></div>`).join('')}</div>`],
  ]],
];
const SHAPE = Object.fromEntries(SHAPES.flatMap(([, kind, a]) => a.map(([k, , h]) => [k, { kind, h }])));
function shapePanel() {
  return `<div class="shp" id="shp" hidden>${SHAPES.map(([t, kind, a]) => `<div class="shpG"><span class="shpT">${t}</span><div class="shpL mdoc">${a.map(([k, l, h]) => kind === 'tag' ? `<button type="button" data-x="sh:${k}">${h}</button>` : `<button type="button" data-x="sh:${k}" class="sh-${k}">${l}</button>`).join('')}</div></div>`).join('')}
    <p class="sm muted">상자 · 접는 글 · 사진 칸은 커서가 있는 글 <b>바로 아래</b>에 들어가요. ★ 포인트와 공통은 <b>그 줄 맨 앞</b>에 붙고, 한 번 더 누르면 없어져요. 덴트웹 버튼은 글자를 <b>고른 뒤</b> 누르세요.</p>
    <button type="button" class="ghost sm" data-x="shdel">🗑️ 커서가 있는 모양 지우기</button></div>`;
}
const EFONTS = [['', '글꼴'], ...Object.values(FONTS).map((f) => [f.family, f.label]), ['"Nanum Myeongjo", serif', '명조']];
function editorToolbar() {
  return `<div class="etb" id="etb">
    <button data-x="sh:point" class="shPt" title="커서가 있는 줄 맨 앞에 ★ 포인트 붙이기 · 한 번 더 누르면 없어져요"><span class="mtag only">★ 포인트</span></button><button data-x="shapes" id="shpB" class="bx" title="매뉴얼에서 쓰는 상자 · 표시 · 접는 글 · 사진 칸 넣기" aria-expanded="false">✨ 모양 넣기</button>
    <span class="sep"></span>
    <select data-cmd="formatBlock" title="문단"><option value="">문단</option><option value="p">본문</option><option value="h2">큰 제목</option><option value="h3">작은 제목</option></select>
    <select data-cmd="fontName" title="글꼴">${EFONTS.map(([v, l]) => `<option value='${v}'>${l}</option>`).join('')}</select>
    <select data-cmd="fontSize" title="글자 크기"><option value="">크기</option><option value="2">작게</option><option value="3">보통</option><option value="4">크게</option><option value="5">아주 크게</option></select>
    <span class="sep"></span>
    <button data-cmd="bold" title="굵게"><b>B</b></button><button data-cmd="italic" title="기울임"><i>I</i></button><button data-cmd="underline" title="밑줄"><u>U</u></button><button data-cmd="strikeThrough" title="취소선"><s>S</s></button>
    <label class="cpick" title="글자색">가<input type="color" data-cmd="foreColor" value="#c0392b"></label>
    <label class="cpick bg" title="배경색">배경<input type="color" data-cmd="hiliteColor" value="#fff3a3"></label>
    <span class="sep"></span>
    <button data-x="align:left" title="왼쪽 정렬"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1" y="2" width="14" height="1.8" rx=".9" fill="currentColor"/><rect x="1" y="6" width="9" height="1.8" rx=".9" fill="currentColor"/><rect x="1" y="10" width="14" height="1.8" rx=".9" fill="currentColor"/><rect x="1" y="14" width="9" height="1.8" rx=".9" fill="currentColor"/></svg></button><button data-x="align:center" title="가운데 정렬"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1" y="2" width="14" height="1.8" rx=".9" fill="currentColor"/><rect x="3.5" y="6" width="9" height="1.8" rx=".9" fill="currentColor"/><rect x="1" y="10" width="14" height="1.8" rx=".9" fill="currentColor"/><rect x="3.5" y="14" width="9" height="1.8" rx=".9" fill="currentColor"/></svg></button><button data-x="align:right" title="오른쪽 정렬"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1" y="2" width="14" height="1.8" rx=".9" fill="currentColor"/><rect x="6" y="6" width="9" height="1.8" rx=".9" fill="currentColor"/><rect x="1" y="10" width="14" height="1.8" rx=".9" fill="currentColor"/><rect x="6" y="14" width="9" height="1.8" rx=".9" fill="currentColor"/></svg></button>
    <span class="sep"></span>
    <button data-cmd="insertUnorderedList" title="글머리 목록">• 목록</button><button data-cmd="insertOrderedList" title="번호 목록">1. 목록</button>
    <button data-x="check" title="체크리스트">☑ 체크</button><button data-x="step" title="번호 단계">① 단계</button>
    <span class="sep"></span>
    <button data-x="box:info" class="bx info" title="파란 상자: 핵심">파란 상자</button><button data-x="box:tip" class="bx tip" title="초록 상자: 실습">초록 상자</button><button data-x="box:warn" class="bx warn" title="노란 상자: 원장님 확인 전">⚠️ 확인 필요</button><button data-x="unbox" title="상자 없애기">상자 빼기</button>
    <button data-x="cite" title="괄호로 근거·날짜 표시">(근거)</button>
    <button data-x="tog" class="bx tog" title="눌러야 펼쳐지는 접는 글 (심화 내용용). 접는 글 안에서 한 번 더 누르면 풀려요">▸ 접는 글</button>
    <span class="sep"></span>
    <label class="upload sm" title="사진 넣기">🖼️ 사진<input type="file" accept="image/*" id="eimg" hidden></label>
    <button data-x="cap" title="선택한 사진 아래에 설명 달기 (사진을 먼저 눌러 주세요)">💬 사진 설명</button>
    <select data-x="imgsize" title="선택한 사진 크기"><option value="">사진 크기</option><option value="30%">작게</option><option value="55%">중간</option><option value="100%">크게</option></select>
    <button data-x="table" title="표 넣기">표</button><button data-x="hr" title="구분선">구분선</button>
    <span class="sep"></span>
    <button data-cmd="removeFormat" title="서식 지우기">서식 지우기</button><button data-cmd="undo" title="되돌리기">↶</button><button data-cmd="redo" title="다시">↷</button>
    ${shapePanel()}
  </div>`;
}
function compressImage(file) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let max = 1400, q = 0.82, out = '';
      do {
        const s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        out = c.toDataURL('image/jpeg', q); max *= 0.8; q -= 0.06;
      } while (out.length > 700000 && max > 300);
      resolve(out);
    };
    img.src = URL.createObjectURL(file);
  });
}
function bindEditor(ed, newImgs, imgPrefix = 'img-') {
  document.execCommand('styleWithCSS', false, true);
  document.execCommand('defaultParagraphSeparator', false, 'p');
  let lastImg = null, range = null;
  const keep = () => { const s = getSelection(); if (s.rangeCount && ed.contains(s.anchorNode)) range = s.getRangeAt(0).cloneRange(); };
  const restore = () => { ed.focus(); if (range) { const s = getSelection(); s.removeAllRanges(); s.addRange(range); } };
  ed.addEventListener('keyup', keep); ed.addEventListener('mouseup', keep);
  // 편집 중에는 접는 글을 모두 펼쳐 두고, 제목줄을 눌러도 접히지 않게 (제목 글자를 고칠 수 있게)
  // 제목 앞 ▸ 표시를 누르면 접고 펴요(편집 중에도). 제목 글자를 누르면 글자를 고쳐요. 저장할 때는 늘 접힌 상태로 저장돼요
  ed.querySelectorAll('details').forEach((d) => { d.open = true; });
  let togWant = null;
  ed.addEventListener('mousedown', (e) => {
    const sm = e.target.closest?.('summary'); if (!sm || !ed.contains(sm)) { togWant = null; return; }
    const r = sm.getBoundingClientRect(); const pl = parseFloat(getComputedStyle(sm).paddingLeft) || 0;
    const d = sm.parentNode; const onMark = e.clientX < r.left + pl - 4;
    togWant = { d, open: onMark ? !d.open : d.open };
    if (onMark) e.preventDefault();   // ▸를 누를 땐 커서를 옮기지 않고 접기·펴기만
  });
  ed.addEventListener('click', (e) => {
    const sm = e.target.closest('summary'); if (!sm || !ed.contains(sm)) return;
    e.preventDefault();
    const w = togWant; togWant = null; if (!w) return;
    w.d.open = w.open; requestAnimationFrame(() => { w.d.open = w.open; });   // 브라우저가 스스로 접었다 펴도 원하는 상태로
  });
  ed.addEventListener('keydown', (e) => {   // 사진 설명에서 Enter: 사진 다음 줄로
    if (e.key !== 'Enter' || e.isComposing) return;
    const a = getSelection().anchorNode; const cap = a && (a.nodeType === 1 ? a : a.parentNode).closest?.('figcaption');
    if (!cap || !ed.contains(cap)) return;
    e.preventDefault(); const fig = cap.closest('figure') || cap;
    let nx = fig.nextElementSibling; if (!nx || !/^(P|DIV|H2|H3)$/.test(nx.tagName)) { nx = document.createElement('p'); nx.innerHTML = '<br>'; fig.after(nx); }
    putCaret(nx);
  }, true);
  ed.addEventListener('keydown', (e) => {
    const a = getSelection().anchorNode; const sm = a && (a.nodeType === 1 ? a : a.parentNode).closest?.('summary');
    if (!sm || !ed.contains(sm)) return;
    if (e.key === ' ') { e.preventDefault(); document.execCommand('insertText', false, ' '); }   // 띄어쓰기가 접기·펴기로 바뀌지 않게
    else if (e.key === 'Enter' && !e.isComposing) {   // 제목에서 Enter: 펼치고 안쪽 첫 줄로
      e.preventDefault(); const d = sm.parentNode; d.open = true;
      let first = sm.nextElementSibling; if (!first) { first = document.createElement('p'); first.innerHTML = '<br>'; d.appendChild(first); }
      const r2 = document.createRange(); r2.selectNodeContents(first); r2.collapse(true); const s2 = getSelection(); s2.removeAllRanges(); s2.addRange(r2);
    }
  }, true);
  // ---------- 표 고치기: 표 칸에 커서가 있으면 표 위에 작은 도구줄이 떠요 ----------
  const cellAt = () => { const n = getSelection().anchorNode; const el = n && (n.nodeType === 1 ? n : n.parentNode); const c = el?.closest?.('td,th'); return c && ed.contains(c) ? c : null; };
  const changed = () => ed.dispatchEvent(new Event('input', { bubbles: true }));
  const putCaret = (c) => { if (!c) return; const r = document.createRange(); r.selectNodeContents(c); r.collapse(true); const s2 = getSelection(); s2.removeAllRanges(); s2.addRange(r); keep(); };
  const newCell = (tag) => { const c = document.createElement(tag); c.innerHTML = '<br>'; return c; };
  const resetW = (tb) => { tb.style.tableLayout = ''; tb.querySelectorAll('td,th').forEach((x) => { x.style.width = ''; }); };   // 칸 수가 바뀌면 너비는 다시 고르게
  const T = {
    rowAdd(c, after) { const tr = c.parentNode, tb = c.closest('table'); const inHead = tr.parentNode.tagName === 'THEAD';
      const nr = document.createElement('tr'); for (let i = 0; i < tr.cells.length; i++) nr.appendChild(newCell(inHead && !after ? 'th' : 'td'));
      if (inHead && after) { let body = tb.tBodies[0]; if (!body) { body = document.createElement('tbody'); tb.appendChild(body); } body.insertBefore(nr, body.firstChild); }
      else tr.parentNode.insertBefore(nr, after ? tr.nextSibling : tr);
      return nr.cells[Math.min(c.cellIndex, nr.cells.length - 1)]; },
    colAdd(c, after) { const tb = c.closest('table'), i = c.cellIndex; resetW(tb); [...tb.rows].forEach((r) => { const ref = r.cells[i]; const nc = newCell(ref?.tagName === 'TH' ? 'th' : 'td'); r.insertBefore(nc, ref ? (after ? ref.nextSibling : ref) : null); });
      return c.parentNode.cells[after ? i + 1 : i]; },
    rowDel(c) { const tb = c.closest('table'); if (tb.rows.length <= 1) { tb.remove(); return null; } const tr = c.parentNode, i = c.cellIndex; const nx = tr.nextElementSibling || tr.previousElementSibling || tb.rows[0]; tr.remove(); if (tr.parentNode === null && !tb.tHead?.rows.length) tb.tHead?.remove(); return nx?.cells?.[Math.min(i, (nx.cells.length || 1) - 1)] || tb.rows[0]?.cells[0]; },
    colDel(c) { const tb = c.closest('table'), i = c.cellIndex; resetW(tb); if (c.parentNode.cells.length <= 1) { tb.remove(); return null; } [...tb.rows].forEach((r) => r.cells[i]?.remove()); return c.parentNode?.cells[Math.max(0, i - 1)] || tb.rows[0]?.cells[0]; },
    head(c) { const tb = c.closest('table'); const first = tb.rows[0]; if (!first) return c;
      const isHead = [...first.cells].every((x) => x.tagName === 'TH');
      const conv = (r, tag) => [...r.cells].forEach((x) => { const n = document.createElement(tag); n.innerHTML = x.innerHTML; x.replaceWith(n); });
      if (isHead) { conv(first, 'td'); let body = tb.tBodies[0]; if (!body) { body = document.createElement('tbody'); tb.appendChild(body); } body.insertBefore(first, body.firstChild); tb.tHead?.remove(); }
      else { conv(first, 'th'); let th = tb.tHead; if (!th) { th = document.createElement('thead'); tb.insertBefore(th, tb.firstChild); } th.appendChild(first); }
      return tb.rows[0].cells[0]; },
    del(c) { const tb = c.closest('table'); const p2 = document.createElement('p'); p2.innerHTML = '<br>'; tb.replaceWith(p2); return null; },
  };
  const tbar = document.createElement('div'); tbar.className = 'tblBar'; tbar.style.display = 'none';
  tbar.innerHTML = [['rowAbove', '⬆ 위에 줄'], ['rowBelow', '⬇ 아래에 줄'], ['colLeft', '⬅ 왼쪽에 칸'], ['colRight', '➡ 오른쪽에 칸'], ['rowDel', '줄 삭제'], ['colDel', '칸 삭제'], ['head', '제목 줄 켜기/끄기'], ['del', '표 삭제']]
    .map(([k, l]) => `<button type="button" data-tb="${k}" class="${/Del|del/.test(k) ? 'danger' : ''}">${l}</button>`).join('');
  document.body.appendChild(tbar);
  let tCell = null;
  const placeBar = () => {
    if (!document.body.contains(ed)) { tbar.remove(); document.removeEventListener('selectionchange', placeBar); return; }
    const c = cellAt(); if (c) tCell = c;
    if (!c) { tbar.style.display = 'none'; return; }
    const r = c.closest('table').getBoundingClientRect();
    tbar.style.display = 'flex'; tbar.style.left = `${Math.max(8, r.left + scrollX)}px`; tbar.style.top = `${r.top + scrollY - tbar.offsetHeight - 6}px`;
  };
  document.addEventListener('selectionchange', placeBar);
  window.addEventListener('scroll', () => { if (tbar.style.display !== 'none') placeBar(); }, { passive: true });
  tbar.addEventListener('mousedown', (e) => e.preventDefault());
  tbar.addEventListener('click', (e) => { const b = e.target.closest('[data-tb]'); if (!b || !tCell || !ed.contains(tCell)) return;
    const k = b.dataset.tb; const c = tCell;
    if (k === 'del' && !window.confirm('이 표를 통째로 지울까요?')) return;
    const next = k === 'rowAbove' ? T.rowAdd(c, false) : k === 'rowBelow' ? T.rowAdd(c, true) : k === 'colLeft' ? T.colAdd(c, false) : k === 'colRight' ? T.colAdd(c, true)
      : k === 'rowDel' ? T.rowDel(c) : k === 'colDel' ? T.colDel(c) : k === 'head' ? T.head(c) : T.del(c);
    changed(); ed.focus(); if (next) putCaret(next); else tbar.style.display = 'none'; placeBar(); });
  // 표 칸 경계선을 끌어서 열 너비 · 줄 높이 바꾸기
  let rz = null;
  const edgeOf = (e) => { const c = e.target.closest?.('td,th'); if (!c || !ed.contains(c)) return null; const r = c.getBoundingClientRect(); const tb = c.closest('table');
    if (r.right - e.clientX <= 6 && c.cellIndex < c.parentNode.cells.length - 1) return { kind: 'col', c, tb };
    if (e.clientX - r.left <= 6 && c.cellIndex > 0) return { kind: 'col', c: c.parentNode.cells[c.cellIndex - 1], tb };
    if (r.bottom - e.clientY <= 6) return { kind: 'row', c, tb };
    return null; };
  ed.addEventListener('pointermove', (e) => { if (rz) return; const h = edgeOf(e); ed.style.cursor = h ? (h.kind === 'col' ? 'col-resize' : 'row-resize') : ''; });
  ed.addEventListener('pointerdown', (e) => {
    const h = edgeOf(e); if (!h) return; e.preventDefault();
    const { tb, c } = h; const first = tb.rows[0]; const tw = tb.getBoundingClientRect().width;
    if (h.kind === 'col') {   // 지금 너비를 %로 고정해 두고, 끄는 경계선 양옆 두 칸만 바꿔요
      const ws = [...first.cells].map((x) => x.getBoundingClientRect().width / tw * 100);
      rz = { ...h, i: c.cellIndex, ws, x0: e.clientX, tw };
    } else rz = { ...h, tr: c.parentNode, h0: c.parentNode.getBoundingClientRect().height, y0: e.clientY };
    const move = (ev) => {
      if (rz.kind === 'col') {
        const d = (ev.clientX - rz.x0) / rz.tw * 100, i = rz.i, ws = [...rz.ws]; const sum = ws[i] + ws[i + 1];
        ws[i] = Math.min(sum - 4, Math.max(4, ws[i] + d)); ws[i + 1] = sum - ws[i];
        rz.tb.style.tableLayout = 'fixed';
        [...rz.tb.rows].forEach((r) => [...r.cells].forEach((x, k) => { if (ws[k] != null) x.style.width = ws[k].toFixed(1) + '%'; }));
      } else {
        const hh = Math.max(24, Math.round(rz.h0 + ev.clientY - rz.y0));
        [...rz.tr.cells].forEach((x) => { x.style.height = hh + 'px'; });
      }
    };
    const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); rz = null; ed.style.cursor = ''; changed(); };
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
  });
  ed.addEventListener('keydown', (e) => {
    // 표 칸 안에서 Tab: 다음 칸 · Shift+Tab: 앞 칸 · 마지막 칸에서 Tab: 아래에 새 줄
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey && cellAt()) {
      e.preventDefault(); const c = cellAt(); const cells = [...c.closest('table').querySelectorAll('th,td')]; const i = cells.indexOf(c);
      if (e.shiftKey) { if (i > 0) putCaret(cells[i - 1]); }
      else if (i < cells.length - 1) putCaret(cells[i + 1]);
      else { const n2 = T.rowAdd(c, true); putCaret(n2.parentNode.cells[0]); changed(); }
      return;
    }
    // Tab: 들여쓰기 · Shift+Tab: 내어쓰기 (목록이면 한 단계 안쪽/바깥쪽 목록으로)
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); document.execCommand(e.shiftKey ? 'outdent' : 'indent'); return; }
    const sm = getSelection().anchorNode?.parentElement?.closest?.('summary') || (getSelection().anchorNode?.nodeName === 'SUMMARY' ? getSelection().anchorNode : null);
    if (sm && (e.key === 'Enter' || e.key === ' ')) {
      if (e.key === 'Enter') { e.preventDefault(); const d = sm.parentNode; let first = sm.nextElementSibling; if (!first) { first = document.createElement('p'); first.innerHTML = '<br>'; d.appendChild(first); } const r = document.createRange(); r.setStart(first, 0); r.collapse(true); const sl = getSelection(); sl.removeAllRanges(); sl.addRange(r); }
      else { e.preventDefault(); document.execCommand('insertText', false, ' '); }
    }
  });
  ed.addEventListener('click', (e) => {
    ed.querySelectorAll('img.sel').forEach((x) => x.classList.remove('sel'));
    if (e.target.tagName === 'IMG') { lastImg = e.target; lastImg.classList.add('sel'); }
  });
  const blockOf = (n) => { while (n && n !== ed && !(n.nodeType === 1 && /^(P|H2|H3|H4|UL|OL|DIV|TABLE|FIGURE|BLOCKQUOTE)$/.test(n.tagName) && n.parentNode === ed || (n.parentNode?.classList?.contains('box') && n.nodeType === 1))) n = n.parentNode; return n === ed ? null : n; };
  const topBlock = (n) => { while (n && n.parentNode !== ed) n = n.parentNode; return n; };
  const insertHTML = (h) => { restore(); document.execCommand('insertHTML', false, h); keep(); };
  const elAt = () => { const n = getSelection().anchorNode; const e = n && (n.nodeType === 1 ? n : n.parentNode); return e && ed.contains(e) ? e : null; };
  const pick = (el) => { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); keep(); };
  const tagLine = (cls, html) => {   // 줄 맨 앞에 표시 붙이기 · 다시 누르면 떼기
    const at = elAt(); let ln = at?.closest('li,p,h2,h3,h4,td,th,summary,figcaption'); if (ln && !ed.contains(ln)) ln = null;
    if (!ln) { insertHTML(`<p>${html}&nbsp;</p>`); return; }
    const first = ln.querySelector(':scope > .mtag, :scope > b:first-child > .mtag, :scope > p:first-child > .mtag');
    if (first && first.className === cls) { const nx = first.nextSibling; if (nx?.nodeType === 3) nx.textContent = nx.textContent.replace(/^[\s\u00a0]+/, ''); first.remove(); return; }
    if (first) first.remove();
    const host = ln.firstElementChild?.tagName === 'P' && ln.firstChild === ln.firstElementChild ? ln.firstElementChild : ln;
    if (host.childNodes.length === 1 && host.firstChild.nodeName === 'BR') host.firstChild.remove();
    const empty = !host.textContent.trim();
    host.insertAdjacentHTML('afterbegin', html + (empty ? '&nbsp;' : ' '));
    if (empty) { const r = document.createRange(); r.setStart(host.childNodes[1], 1); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    keep();
  };
  const putShape = (k) => {
    const { kind, h } = SHAPE[k];
    if (k === 'dwb') {
      const at = elAt(); const d = at?.closest('.dwb'); if (d) { d.replaceWith(...d.childNodes); return changed(); }
      const t = getSelection().toString().trim(); if (!t || t.length > 40 || /\n/.test(t)) { alert('버튼 모양으로 바꿀 글자를 먼저 끌어서 골라 주세요. (한 줄, 40자까지)'); return; }
      insertHTML(`<span class="dwb">${esc(t)}</span>&nbsp;`); return changed();
    }
    if (kind === 'tag') { tagLine(k === 'point' ? 'mtag only' : 'mtag cm', h); return changed(); }
    // 커서가 있는 덩어리 바로 아래에. 상자·사진 칸·표·목록 안에서 눌러도 그 바깥 아래에 들어가요
    let b = elAt(); while (b && b !== ed && b.parentNode !== ed && !b.parentNode.matches('section.fnew, details')) b = b.parentNode;
    const box = document.createElement('div'); box.innerHTML = h; const n = box.firstElementChild;
    if (!b || b === ed) ed.append(n); else if (b.tagName === 'P' && !b.textContent.trim() && !b.querySelector('img')) b.replaceWith(n); else b.after(n);
    if (!n.nextElementSibling) n.after(Object.assign(document.createElement('p'), { innerHTML: '<br>' }));
    const t = n.querySelector('[data-ph]'); const host = t.parentNode; const txt = document.createTextNode(t.textContent); t.replaceWith(txt);
    ed.focus({ preventScroll: true }); const r = document.createRange(); r.selectNode(txt); const s = getSelection(); s.removeAllRanges(); s.addRange(r); keep();
    host.scrollIntoView({ block: 'center', behavior: 'smooth' }); changed();
  };
  const fixCards = () => ed.querySelectorAll('.pcd img').forEach((i) => {   // 사진 칸에 넣은 사진은 칸에 꽉 차게, 맨 위로
    i.style.width = ''; if (!i.getAttribute('style')) i.removeAttribute('style');
    const c = i.closest('.pcd'); if (i.parentNode !== c) c.prepend(i);
    for (const x of [...c.children]) { if (x.tagName === 'B') break; if (x !== i && !x.querySelector('img') && /^(여기에 사진)?$/.test(x.textContent.replace(/\u00a0/g, ' ').trim())) x.remove(); }
  });
  ed._fixCards = fixCards;
  const shpB = document.getElementById('shpB'), shp = document.getElementById('shp');
  const shpOpen = (on) => { shp.hidden = !on; shpB.setAttribute('aria-expanded', String(on)); if (on && innerWidth < 640) shp.scrollIntoView({ block: 'center' }); };
  document.querySelectorAll('#etb [data-cmd]').forEach((el) => {
    const run = () => {
      restore();
      const v = el.tagName === 'BUTTON' ? null : el.value;
      if (el.tagName === 'SELECT' && !v) return;
      document.execCommand(el.dataset.cmd, false, el.dataset.cmd === 'formatBlock' ? `<${v}>` : v);
      if (el.tagName === 'SELECT') el.value = '';
      keep();
    };
    if (el.tagName === 'BUTTON') { el.onmousedown = (e) => e.preventDefault(); el.onclick = run; } else el.onchange = run;
  });
  document.querySelectorAll('#etb [data-x]').forEach((el) => {
    const x = el.dataset.x;
    const run = () => {
      if (x === 'shapes') { shpOpen(shp.hidden); return; }
      if (x === 'imgsize') { if (lastImg && el.value) lastImg.style.width = el.value; el.value = ''; return; }
      restore();
      const sel = getSelection();
      const node = sel.anchorNode;
      if (x.startsWith('sh:')) { putShape(x.slice(3)); if (el.closest('#shp')) shpOpen(false); }
      else if (x === 'shdel') {
        const b = elAt()?.closest('.box, details.mtog, .pcs, section.fnew .box');
        if (!b || !ed.contains(b)) { alert('지울 상자나 사진 칸 안을 먼저 한 번 눌러 주세요.'); return; }
        if (!window.confirm(`이 모양을 안의 내용까지 모두 지울까요?\n\n“${b.textContent.trim().slice(0, 40)}…”`)) return;
        const p2 = Object.assign(document.createElement('p'), { innerHTML: '<br>' }); b.replaceWith(p2); putCaret(p2); changed(); shpOpen(false);
      } else if (x === 'check') {
        const ul = node && (node.nodeType === 1 ? node : node.parentNode).closest?.('ul');
        if (ul && ed.contains(ul)) ul.classList.toggle('check');
        else insertHTML('<ul class="check"><li>할 일</li></ul><p><br></p>');
      } else if (x === 'step') {
        // 번호 단계 = 동그라미 번호가 붙는 번호 목록. Enter: 다음 번호 · 빈 줄에서 Enter: 목록 끝내기 · Tab: 안쪽 단계
        const el0 = node && (node.nodeType === 1 ? node : node.parentNode);
        const ol = el0?.closest?.('ol');
        if (ol && ed.contains(ol)) { ol.classList.toggle('steps'); changed(); return; }   // 다시 누르면 보통 번호 목록으로
        document.execCommand('insertOrderedList');
        const a = getSelection().anchorNode; const o2 = a && (a.nodeType === 1 ? a : a.parentNode).closest?.('ol');
        if (o2 && ed.contains(o2)) o2.classList.add('steps');
        changed(); keep();
      } else if (x.startsWith('box:')) {
        const kind = x.slice(4);
        const tb = node && topBlock(node);
        if (tb && tb.classList?.contains('box')) { tb.className = 'box ' + kind; return; }
        const text = sel.toString();
        const head = kind === 'warn' ? '<p><b>⚠️ 원장님 확인 전이에요. 확정된 기준으로 쓰지 마세요.</b></p>' : '';
        if (tb && !text) { const box = document.createElement('div'); box.className = 'box ' + kind; box.innerHTML = head; tb.replaceWith(box); box.appendChild(tb); }
        else insertHTML(`<div class="box ${kind}">${head}<p>${text ? esc(text) : '내용을 쓰세요'}</p></div><p><br></p>`);
      } else if (x === 'cap') {
        // 사진 설명: 고른 사진 아래 설명 칸으로 커서를 옮겨요. 설명 칸이 없던 사진(붙여넣은 사진 등)은 설명 칸을 만들어요
        const img = lastImg && ed.contains(lastImg) ? lastImg : null;
        if (!img) { alert('설명을 달 사진을 먼저 한 번 눌러 주세요.'); return; }
        let fig = img.closest('figure');
        if (!fig || !ed.contains(fig)) {
          fig = document.createElement('figure');
          const blk = img.parentNode; const alone = blk !== ed && /^(P|DIV)$/.test(blk.tagName) && !blk.textContent.trim() && blk.querySelectorAll('img').length === 1;
          if (alone) { blk.replaceWith(fig); fig.style.textAlign = blk.style.textAlign || ''; }
          else if (blk !== ed && blk.parentNode) { blk.after(fig); }
          else img.before(fig);
          fig.appendChild(img);
        }
        let cap = fig.querySelector('figcaption'); if (!cap) { cap = document.createElement('figcaption'); fig.appendChild(cap); }
        if (!fig.nextSibling) fig.after(Object.assign(document.createElement('p'), { innerHTML: '<br>' }));
        img.classList.remove('sel'); putCaret(cap); changed();
      } else if (x.startsWith('align:')) {
        // 정렬: 사진을 골라 둔 상태면 그 사진이 있는 줄을, 아니면 커서가 있는 문단(여러 줄 선택 시 모두)을 정렬
        const v = x.slice(6);
        if (lastImg && ed.contains(lastImg) && lastImg.classList.contains('sel')) {
          const b = lastImg.closest('figure,p,li,td,th,div') || lastImg.parentNode;
          if (b && b !== ed) b.style.textAlign = v === 'left' ? '' : v;
          if (lastImg.style.float) lastImg.style.float = '';
        } else {
          document.execCommand({ left: 'justifyLeft', center: 'justifyCenter', right: 'justifyRight' }[v]);
          if (v === 'left') ed.querySelectorAll('[style*="text-align: left"]').forEach((n) => { n.style.textAlign = ''; if (!n.getAttribute('style')) n.removeAttribute('style'); });
        }
        changed(); keep();
      } else if (x === 'tog') {
        const det = node && (node.nodeType === 1 ? node : node.parentNode).closest?.('details');
        if (det && ed.contains(det)) {   // 접는 글 풀기: 제목은 굵은 문단으로 남김
          const sm = det.querySelector(':scope > summary'); const p = document.createElement('p'); p.innerHTML = `<b>${sm?.innerHTML || ''}</b>`; sm?.remove();
          det.replaceWith(p, ...det.childNodes); return;
        }
        const t = prompt('접는 글의 제목 (예: 더 알아보기 · 왜 이렇게 하나요?)', '더 알아보기');
        if (t === null) return;
        const tb = node && topBlock(node);
        const text = sel.toString();
        if (tb && !text && tb.textContent.trim()) { const d = document.createElement('details'); d.className = 'mtog'; d.open = true; d.innerHTML = `<summary>${esc(t || '더 알아보기')}</summary>`; tb.replaceWith(d); d.appendChild(tb); d.after(Object.assign(document.createElement('p'), { innerHTML: '<br>' })); }
        else insertHTML(`<details class="mtog" open><summary>${esc(t || '더 알아보기')}</summary><p>${text ? esc(text) : '펼치면 보이는 자세한 내용을 쓰세요'}</p></details><p><br></p>`);
      } else if (x === 'unbox') {
        const tb = node && topBlock(node);
        if (tb?.classList?.contains('box')) tb.replaceWith(...tb.childNodes);
      } else if (x === 'cite') {
        const b = prompt('근거를 적어 주세요 (예: 현장노트 11/20, 원장님 지시, 제품 설명서)', '');
        if (b === null) return;
        insertHTML(` <span class="cite2">(${today()} 추가${b ? ' · 근거: ' + esc(b) : ''})</span>&nbsp;`);
      } else if (x === 'table') {
        const ans = prompt('표 크기를 적어 주세요 (줄 × 칸, 제목 줄 포함)\n예: 4x3 → 4줄 3칸', '3x3'); if (ans === null) return;
        const mm = ans.match(/(\d+)\s*[x×X*,\s]\s*(\d+)/); const R = Math.min(30, Math.max(1, +(mm?.[1] || 3))), C = Math.min(10, Math.max(1, +(mm?.[2] || 3)));
        const row = (tag) => `<tr>${Array.from({ length: C }, () => `<${tag}><br></${tag}>`).join('')}</tr>`;
        insertHTML(`<table class="mt"><thead>${row('th')}</thead><tbody>${Array.from({ length: R - 1 }, () => row('td')).join('')}</tbody></table><p><br></p>`);
      } else if (x === 'hr') insertHTML('<hr><p><br></p>');
    };
    if (el.tagName === 'BUTTON') { el.onmousedown = (e) => e.preventDefault(); el.onclick = run; } else el.onchange = run;
  });
  // 복사한 사진을 붙여넣기(Ctrl+V)·끌어다 놓기 해도 사진 올리기와 똑같이 저장되게
  const addImg = async (blob) => {
    const data = await compressImage(blob);
    const id = imgPrefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    newImgs[id] = data; mimg[id] = data; return { id, data };
  };
  const adoptPasted = async () => {   // 붙여넣은 글 속에 섞여 들어온 data: 사진도 저장용으로 바꿔요
    const list = [...ed.querySelectorAll('img:not([data-img])')].filter((i) => (i.getAttribute('src') || '').startsWith('data:') || (i.getAttribute('src') || '').startsWith('blob:'));
    for (const i of list) {
      try { const blob = await (await fetch(i.src)).blob(); const { id, data } = await addImg(blob); i.dataset.img = id; i.src = data; if (!i.style.width) i.style.width = '40%'; changed(); } catch (e) { console.warn(e); }
    }
  };
  const imgFiles = (dt) => [...(dt?.files || [])].filter((f) => f.type.startsWith('image/'));
  ed.addEventListener('paste', async (e) => {
    const fs = imgFiles(e.clipboardData);
    const hasHtmlImg = /<img/i.test(e.clipboardData?.getData('text/html') || '');
    if (fs.length && !hasHtmlImg) {
      e.preventDefault(); keep(); toast('사진을 줄이는 중…');
      for (const f of fs) { const { id, data } = await addImg(f); insertHTML(`<img data-img="${id}" src="${data}" alt="" style="width:40%">&nbsp;`); }
      fixCards(); changed(); return;
    }
    setTimeout(() => { normTags(ed); adoptPasted(); }, 50);
  });
  ed.addEventListener('drop', async (e) => {
    const fs = imgFiles(e.dataTransfer); if (!fs.length) { setTimeout(adoptPasted, 50); return; }
    e.preventDefault();
    const pos = document.caretRangeFromPoint?.(e.clientX, e.clientY); if (pos) { const s2 = getSelection(); s2.removeAllRanges(); s2.addRange(pos); keep(); }
    toast('사진을 줄이는 중…');
    for (const f of fs) { const { id, data } = await addImg(f); insertHTML(`<img data-img="${id}" src="${data}" alt="" style="width:40%">&nbsp;`); }
    fixCards(); changed();
  });
  // 사진을 누르면 오른쪽 아래 모서리에 손잡이가 생겨요 — 끌어서 크기 조절
  const ih = document.createElement('div'); ih.className = 'imgH'; ih.title = '끌어서 크기 조절'; ih.style.display = 'none'; document.body.appendChild(ih);
  const ihTip = document.createElement('div'); ihTip.className = 'imgHTip'; ihTip.style.display = 'none'; document.body.appendChild(ihTip);
  const placeIH = () => {
    if (!document.body.contains(ed)) { ih.remove(); ihTip.remove(); return; }
    if (!lastImg || !ed.contains(lastImg) || !lastImg.classList.contains('sel')) { ih.style.display = 'none'; return; }
    const r = lastImg.getBoundingClientRect(); ih.style.display = 'block';
    ih.style.left = `${r.right + scrollX - 9}px`; ih.style.top = `${r.bottom + scrollY - 9}px`;
  };
  ed.addEventListener('click', () => setTimeout(placeIH, 0));
  ed.addEventListener('input', () => setTimeout(placeIH, 0));
  ed.addEventListener('keyup', () => setTimeout(placeIH, 0));
  window.addEventListener('scroll', placeIH, { passive: true }); window.addEventListener('resize', placeIH);
  ih.addEventListener('pointerdown', (e) => {
    if (!lastImg) return; e.preventDefault(); ih.setPointerCapture(e.pointerId);
    const img = lastImg, w0 = img.getBoundingClientRect().width, x0 = e.clientX;
    const box = (img.closest('figure') || img.parentElement || ed); const cw = Math.max(50, (box === ed ? ed : box).getBoundingClientRect().width);
    const move = (ev) => {
      const w = Math.max(24, Math.min(cw, w0 + ev.clientX - x0)); const pct = Math.round(w / cw * 100);
      img.style.width = pct + '%'; img.style.height = ''; placeIH();
      ihTip.style.display = 'block'; ihTip.textContent = pct + '%'; ihTip.style.left = `${ev.clientX + scrollX + 12}px`; ihTip.style.top = `${ev.clientY + scrollY + 12}px`;
    };
    const up = () => { ih.removeEventListener('pointermove', move); ih.removeEventListener('pointerup', up); ihTip.style.display = 'none'; changed(); };
    ih.addEventListener('pointermove', move); ih.addEventListener('pointerup', up);
  });
  document.addEventListener('mousedown', (e) => { if (e.target === ih) return; if (!ed.contains(e.target) || e.target.tagName !== 'IMG') { setTimeout(() => { if (!lastImg?.classList.contains('sel')) ih.style.display = 'none'; }, 0); } });
  ed._adoptImgs = adoptPasted;
  document.getElementById('eimg').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    toast('사진을 줄이는 중…');
    const data = await compressImage(f);
    const id = imgPrefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    newImgs[id] = data; mimg[id] = data;
    insertHTML(`<figure><img data-img="${id}" src="${data}" alt="" style="width:55%"><figcaption></figcaption></figure><p><br></p>`);
    fixCards(); e.target.value = '';
  };
  void blockOf;
}
function bodyForSave(ed) {
  const c = ed.cloneNode(true);
  c.querySelectorAll('img[data-img]').forEach((i) => { i.removeAttribute('src'); i.classList.remove('sel'); });
  c.querySelectorAll('details').forEach((d) => d.removeAttribute('open'));
  c.querySelectorAll('img:not([data-img])').forEach((i) => { if ((i.getAttribute('src') || '').startsWith('data:') && i.src.length > 200000) i.remove(); });
  return cleanHtml(c.innerHTML);
}
async function saveImages(newImgs, body) {
  for (const [id, data] of Object.entries(newImgs)) if (body.includes(id)) await setDoc(doc(db, id.startsWith('eimg-') ? 'eduImages' : 'manualImages', id), { data, uid: me.uid, at: serverTimestamp() });
}
async function addMLog(e) {
  await addDoc(collection(db, 'manualLog'), { status: 'applied', by: me.name, at: serverTimestamp(), date: today(), ...e });
  mlogs = null;
}

async function renderManualEdit(id) {
  const isNew = id === null;
  const p = isNew ? { title: '', group: sub?.group || mcache.tree.groups[0]?.name || '공통', sub: '', body: '<p></p>' } : (mcache.pages[id] || { title: id === '_home' ? '홈' : MTABS.check, body: '<p></p>' });
  const special = id?.startsWith('_');
  const groups = mcache.tree.groups.map((g) => g.name);
  const subs = [...new Set(mPages().map((x) => x.sub).filter(Boolean))];
  shell(`
    <div class="crumb">원내매뉴얼 / ${isNew ? '새 페이지' : '편집'}</div>
    <h1>${isNew ? '새 매뉴얼 페이지' : '✏️ ' + esc(p.title) + ' 편집'}</h1>
    <section class="card form mform">
      <label>제목<input id="mt" value="${esc(p.title)}"></label>
      ${special ? '' : `<div class="row">
        <label>큰 제목(그룹)<select id="mg">${groups.map((g) => `<option ${g === p.group ? 'selected' : ''}>${esc(g)}</option>`).join('')}<option value="__new">+ 새 그룹…</option></select></label>
        <label>작은 제목 (선택)<input id="ms" list="msubs" value="${esc(p.sub || '')}" placeholder="예: 근관치료"><datalist id="msubs">${subs.map((s) => `<option value="${esc(s)}">`).join('')}</datalist></label>
        <label>번호 (선택)<input id="mc" value="${esc(p.code || '')}" placeholder="예: 04.01"></label></div>`}
    </section>
    ${editorToolbar()}
    <div class="mdoc editor" id="ed" contenteditable="true">${cleanHtml(p.body)}</div>
    <section class="card form">
      <label>무엇이 바뀌었나요? <small class="muted">(매뉴얼 업데이트에 기록돼요)</small><input id="msum" placeholder="${isNew ? '새 페이지 추가' : '예: 러버댐 클램프 선택 기준 추가'}"></label>
      <label>근거 (선택)<input id="mbasis" placeholder="예: 현장노트 11/20, 원장님 지시, 제품 설명서"></label>
    </section>
    <div class="row"><button class="primary" id="save">저장</button><button class="ghost" id="cancel">취소</button>${!isNew && !special ? '<button class="ghost danger" id="del">🗑️ 페이지 삭제</button>' : ''}</div>`);
  const ed = document.getElementById('ed');
  const newImgs = {};
  hydrateImages(ed);
  bindEditor(ed, newImgs);
  document.getElementById('mg')?.addEventListener('change', (e) => {
    if (e.target.value !== '__new') return;
    const n = prompt('새 그룹 이름');
    if (!n) { e.target.value = groups[0]; return; }
    const o = document.createElement('option'); o.textContent = n; o.selected = true; e.target.insertBefore(o, e.target.lastChild);
  });
  document.getElementById('cancel').onclick = () => go('manual', isNew ? null : id.startsWith('_') ? (id === '_home' ? null : { tab: 'check' }) : { id });
  document.getElementById('del')?.addEventListener('click', async () => {
    if (!confirm(`"${p.title}" 페이지를 삭제할까요? 되돌릴 수 없어요.`)) return;
    await deleteDoc(doc(db, 'manuals', id));
    await addMLog({ pageId: id, title: p.title, summary: '페이지 삭제' });
    toast('삭제했어요'); await manualLocal(id, null); leaveGuard = null; go('manual');
  });
  // 고친 게 있으면 다른 화면으로 갈 때 저장할지 물어봐요
  let mDirty = false;
  $app.querySelector('main')?.addEventListener('input', () => { mDirty = true; });
  $app.querySelector('main')?.addEventListener('change', () => { mDirty = true; });
  leaveGuard = { dirty: () => mDirty, save: () => doSave(false) };
  const doSave = async (thenGo = true) => {
    const btn = document.getElementById('save'); btn.disabled = true;
    try {
      await ed._adoptImgs?.();
      const body = bodyForSave(ed);
      if (body.length > 900000) { alert('페이지가 너무 커요. 내용을 두 페이지로 나눠 주세요.'); btn.disabled = false; return; }
      const title = val('mt') || '제목 없음';
      const data = { title, body, updatedAt: serverTimestamp(), updatedBy: me.name };
      if (!special) {
        const g = document.getElementById('mg').value;
        Object.assign(data, { group: g, sub: val('ms'), code: val('mc') });
        if (!mcache.tree.groups.some((x) => x.name === g)) { mcache.tree.groups.push({ name: g }); await setDoc(doc(db, 'manualMeta', 'tree'), { groups: mcache.tree.groups }, { merge: true }); }
        if (isNew) data.order = Math.max(0, ...mPages().map((x) => x.order ?? 0)) + 1;
      }
      await saveImages(newImgs, body);
      let pid = id;
      if (isNew) pid = (await addDoc(collection(db, 'manuals'), data)).id;
      else await setDoc(doc(db, 'manuals', id), data, { merge: true });
      await addMLog({ pageId: pid, title, summary: val('msum') || (isNew ? '새 페이지 추가' : '내용 수정'), basis: val('mbasis') });
      toast('저장했어요'); await manualLocal(pid, data); mDirty = false;
      if (thenGo) go('manual', pid === '_home' ? null : pid === '_check' ? { tab: 'check' } : { id: pid });
      return true;
    } catch (e) { console.error(e); alert('저장하지 못했어요: ' + (e.code || e.message)); btn.disabled = false; return false; }
  };
  document.getElementById('save').onclick = () => doSave(true);
}

// ---------- 업데이트 기록 ----------
let mlogs = null;
async function getMLogs() {
  if (mlogs) return mlogs;
  const s = await getDocs(query(collection(db, 'manualLog'), orderBy('at', 'desc')));
  mlogs = s.docs.map((d) => ({ id: d.id, ...d.data() }));
  return mlogs;
}
// 제목(afterHeading) 아래 단락 끝에 내용 넣기
function insertAfterHeading(body, after, html) {
  const d = document.createElement('div'); d.innerHTML = body;
  const hs = [...d.querySelectorAll('h2,h3')];
  const norm = (s) => s.replace(/\s+/g, '').replace(/^part\d+\./i, '').toLowerCase();
  const h = after ? hs.find((x) => norm(x.textContent) === norm(after)) || hs.find((x) => norm(x.textContent).includes(norm(after))) : null;
  const frag = document.createElement('div'); frag.innerHTML = html;
  if (!h) { d.append(...frag.childNodes); return d.innerHTML; }
  const lvl = Number(h.tagName[1]);
  let n = h;
  while (n.nextElementSibling && !(/^H[23]$/.test(n.nextElementSibling.tagName) && Number(n.nextElementSibling.tagName[1]) <= lvl) && !n.nextElementSibling.matches('.refs')) n = n.nextElementSibling;
  n.after(...frag.childNodes);
  return d.innerHTML;
}
function proposalHtml(c) {
  const tag = ` <span class="cite2">(${today()} 추가${c.basis ? ' · 근거: ' + esc(c.basis) : ''})</span>`;
  let h = cleanHtml(c.html || '');
  if (!/<[a-z]/i.test(h)) h = `<p>${esc(c.html || '')}</p>`;
  h = h.replace(/(<\/(p|li|div)>)(?![\s\S]*<\/(p|li|div)>)/, tag + '$1');
  if (!h.includes('cite2')) h += `<p>${tag}</p>`;
  if (c.needsCheck) h = `<div class="box warn"><p><b>⚠️ 원장님 확인 전이에요. 확정된 기준으로 쓰지 마세요.</b></p>${h}</div>`;
  return `<section class="fnew" data-k="${'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)}" data-at="${today()}" data-t="${esc(c.summary || '내용 추가')}">${h}</section>`;
}

// ---------- 새로 넣은 곳 표시 ----------
// 본문의 <section class="fnew" data-k="열쇠" data-at="날짜" data-t="제목" data-n="현장노트 글쓴이">…</section> 를 노란 줄로 보여 줘요
// 관리자·총괄실장이 [확인했어요]를 누르면 표시만 없어지고, [빼기]를 누르면 그 내용이 빠져요
const NEW_RE = (k) => new RegExp(`<section class="fnew"[^>]*data-k="${k}"[^>]*>([\\s\\S]*?)</section>`);
const newsOf = (p) => [...(p?.body || '').matchAll(/<section class="fnew"([^>]*)>/g)].map((m) => { const a = (n) => (m[1].match(new RegExp(`data-${n}="([^"]*)"`)) || [])[1] || ''; return { k: a('k'), at: a('at'), t: a('t'), n: a('n') }; });
async function newDone(id, k, drop) {
  const ref = doc(db, 'manuals', id), s = await getDoc(ref), b = s.data()?.body || '', re = NEW_RE(k), m = b.match(re); if (!m) return;
  await updateDoc(ref, { body: b.replace(re, () => (drop ? '' : m[1])) });
  if (drop) await addMLog({ pageId: id, title: mcache.pages[id]?.title || '', summary: '새로 넣은 내용 빼기', basis: '원장님 · 총괄실장님 확인' });
  await loadManual(true);
}
function bindNew(root, id) {
  const l = [...root.querySelectorAll('section.fnew')]; if (!l.length) return; const boss = can.editManual(); let i = -1;
  const bar = document.createElement('div'); bar.className = 'fnewBar'; bar.innerHTML = `<span>🆕 이 쪽에 새로 넣은 곳이 <b>${l.length}군데</b> 있어요. 노란 줄로 표시했어요.</span><button class="sm">바뀐 곳으로 ↓</button>`; root.before(bar);
  const jump = (x) => { x.scrollIntoView({ block: 'center', behavior: 'smooth' }); x.classList.add('flash'); setTimeout(() => x.classList.remove('flash'), 1600); };
  bar.querySelector('button').onclick = () => { i = (i + 1) % l.length; jump(l[i]); bar.querySelector('button').textContent = l.length > 1 ? `다음 바뀐 곳 ↓ (${i + 1}/${l.length})` : '바뀐 곳으로 ↓'; };
  l.forEach((x) => { const h = document.createElement('div'); h.className = 'fnewH'; h.innerHTML = `<span>🆕 ${esc(md2(x.dataset.at))} 새로 넣음${x.dataset.n ? ` · ${esc(x.dataset.n)}님 글` : ''}</span>${boss ? '<span class="row"><button class="sm" data-nk="ok">확인했어요</button><button class="ghost sm danger" data-nk="no">빼기</button></span>' : ''}`; x.prepend(h);
    h.querySelectorAll('[data-nk]').forEach((b) => b.onclick = async () => { const no = b.dataset.nk === 'no'; if (no && !confirm('이 내용을 매뉴얼에서 뺄까요?')) return; h.querySelectorAll('button').forEach((y) => { y.disabled = true; });
      try { await newDone(id, x.dataset.k, no); toast(no ? '뺐어요' : '확인했어요. 표시를 지웠어요'); const y = window.scrollY; await renderManualPage(id); window.scrollTo(0, y); } catch (e) { console.warn(e); toast('저장하지 못했어요'); h.querySelectorAll('button').forEach((z) => { z.disabled = false; }); } }); });
  if (sub?.at) { const x = l.find((y) => y.dataset.k === sub.at); if (x) setTimeout(() => jump(x), 400); }
}
const newList = () => { const l = mPages().sort(mSort).map((p) => ({ p, n: newsOf(p) })).filter((x) => x.n.length), c = l.reduce((a, x) => a + x.n.length, 0);
  return c ? `<section class="card fnewL"><h3>🆕 아직 확인하지 않은 바뀐 곳 ${c}군데</h3><p class="muted sm">누르면 그 자리로 가요. 거기서 <b>확인했어요</b>를 누르면 여기서 사라져요.</p>${l.map(({ p, n }) => `<div class="fnewP"><b>${esc(p.title)}</b><small class="muted">${esc(p.group || '')}</small>${n.map((x) => `<button class="tRow" data-np="${esc(p.id)}" data-nk="${esc(x.k)}"><span>${esc(x.t || '새로 넣은 내용')}</span><small>${md2(x.at)}</small></button>`).join('')}</div>`).join('')}</section>` : ''; };
const bindNewList = (root) => root.querySelectorAll('[data-np]').forEach((b) => b.onclick = () => go('manual', { id: b.dataset.np, at: b.dataset.nk }));

async function renderMLog() {
  const logs = await getMLogs();
  const admin = can.editManual();
  const pend = logs.filter((l) => l.status === 'pending');
  const done = logs.filter((l) => l.status === 'applied');
  const pageLink = (l) => mcache.pages[l.pageId] ? `<a href="#" data-pg="${l.pageId}">${esc(l.title || mcache.pages[l.pageId].title)}</a>` : esc(l.title || '');
  shell(`
    <div class="crumb">원내매뉴얼</div>
    <div class="row between"><div><h1>🔄 매뉴얼 업데이트</h1>
      <p class="muted">언제, 어떤 내용이, 왜 바뀌었는지 기록돼요.${admin ? ' AI가 제안한 내용은 승인해야 매뉴얼에 반영돼요.' : ''}</p></div>
      ${admin ? '<button class="primary" id="ai">🤖 AI로 내용 추가</button>' : ''}</div>
    ${admin ? newList() : ''}
    ${admin ? `<section class="card"><div class="row between"><h3>승인 대기 ${pend.length}건</h3>${pend.length > 1 ? '<button class="primary sm" id="allOk">전체 승인</button>' : ''}</div>
      ${pend.length ? pend.map((l) => `
        <div class="prop" data-id="${l.id}">
          <div class="row between"><div><b>${esc(l.title)}</b> <span class="muted sm">· ${esc(l.date || '')} · ${esc(l.by || '')}</span></div>
            <div class="row"><button class="primary sm" data-ok="${l.id}">✅ 승인</button><button class="ghost sm" data-no="${l.id}">✕ 거절</button></div></div>
          <div class="box info"><p><b>변경 요약:</b> ${esc(l.summary)}${l.basis ? ` <span class="cite2">(근거: ${esc(l.basis)})</span>` : ''}</p></div>
          <div class="tabs"><button class="on" data-v="new">새 버전 (AI 제안)</button><button data-v="cur">현재 버전</button></div>
          <div class="mdoc propView" data-new></div><div class="mdoc propView" data-cur hidden></div>
        </div>`).join('') : '<div class="empty">✅ 승인 대기 중인 업데이트가 없어요.</div>'}</section>` : ''}
    <section class="card"><h3>업데이트 기록</h3>
      <table class="mt logT"><thead><tr><th>날짜</th><th>매뉴얼</th><th>바뀐 내용</th><th>근거</th><th>작성</th></tr></thead><tbody>
      ${done.map((l) => `<tr><td class="nowrap">${dstr(l.at) || esc(l.date || '')}</td><td>${pageLink(l)}</td><td>${esc(l.summary)}</td><td>${esc(l.basis || '')}</td><td class="nowrap">${esc(l.by || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">아직 기록이 없어요.</td></tr>'}
      </tbody></table></section>`);
  $app.querySelectorAll('[data-pg]').forEach((a) => a.onclick = (e) => { e.preventDefault(); go('manual', { id: a.dataset.pg }); });
  if (!admin) return;
  bindNewList($app);
  document.getElementById('ai').onclick = () => aiBridge();
  const newBody = (l) => { const p = mcache.pages[l.pageId]; return insertAfterHeading(p?.body || '', l.after, l.html); };
  for (const l of pend) {
    const box = $app.querySelector(`.prop[data-id="${l.id}"]`);
    const nv = box.querySelector('[data-new]'), cv = box.querySelector('[data-cur]');
    const nb = newBody(l);
    nv.innerHTML = cleanHtml(nb); cv.innerHTML = cleanHtml(mcache.pages[l.pageId]?.body || '<p class="muted">새 페이지</p>');
    [...nv.querySelectorAll('span.cite2')].filter((s) => s.textContent.includes(today() + ' 추가')).forEach((s) => s.closest('p,li,div')?.classList.add('newHi'));
    const hi = nv.querySelector('.newHi');
    if (hi) setTimeout(() => { nv.scrollTop += hi.getBoundingClientRect().top - nv.getBoundingClientRect().top - 60; }, 50);
    hydrateImages(nv); hydrateImages(cv);
    box.querySelectorAll('.tabs button').forEach((b) => b.onclick = () => {
      box.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
      nv.hidden = b.dataset.v !== 'new'; cv.hidden = b.dataset.v === 'new';
    });
  }
  const approve = async (l) => {
    const p = mcache.pages[l.pageId];
    if (!p) { alert(`"${l.title}" 페이지를 찾을 수 없어요.`); return false; }
    const body = insertAfterHeading(p.body, l.after, l.html);
    await setDoc(doc(db, 'manuals', l.pageId), { body, updatedAt: serverTimestamp(), updatedBy: me.name + ' (AI 제안 승인)' }, { merge: true });
    p.body = body;
    await updateDoc(doc(db, 'manualLog', l.id), { status: 'applied', at: serverTimestamp(), approvedBy: me.name });
    for (const s of l.sources || []) { try { await updateDoc(doc(db, s.col, s.id), s.col === 'notes' ? { reflected: true, status: '반영', ansAt: Date.now() } : { status: '반영', ansAt: Date.now() }); } catch (e) { /* 무시 */ } }
    return true;
  };
  $app.querySelectorAll('[data-ok]').forEach((b) => b.onclick = async () => {
    b.disabled = true;
    if (await approve(pend.find((l) => l.id === b.dataset.ok))) { toast('매뉴얼에 반영했어요'); mlogs = null; await loadManual(true); renderMLog(); }
  });
  $app.querySelectorAll('[data-no]').forEach((b) => b.onclick = async () => {
    if (!confirm('이 제안을 거절할까요?')) return;
    await deleteDoc(doc(db, 'manualLog', b.dataset.no)); mlogs = null; toast('거절했어요'); await loadManual(true); renderMLog();
  });
  document.getElementById('allOk')?.addEventListener('click', async () => {
    if (!confirm(`${pend.length}건을 모두 승인할까요?`)) return;
    for (const l of pend) await approve(l);
    toast('모두 반영했어요'); mlogs = null; await loadManual(true); renderMLog();
  });
}

// AI로 내용 추가: 현장노트 → Claude에게 보낼 글 복사 → 답 붙여넣기 → 승인 대기
async function aiBridge() {
  const [ns, rs] = await Promise.all([getDocs(collection(db, 'notes')), getDocs(collection(db, 'manualReqs'))]);
  const notes = ns.docs.map((d) => ({ id: d.id, ...d.data() })).filter((n) => !n.reflected && n.kind !== 'me2' && n.status !== '보류');
  const reqs = rs.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => !['반영', '보류'].includes(r.status));
  const w = document.createElement('div'); w.className = 'modal';
  const item = (col, x, label) => `<label class="aiItem"><input type="checkbox" data-col="${col}" data-id="${x.id}" checked> <span><b>${label}</b> ${esc(x.name || '')} · ${esc(x.date || '')}${x.pageTitle ? ' · ' + esc(x.pageTitle) : ''}<br><small>${esc(((x.mistake || x.text || '') + (x.plan ? ' / 개선: ' + x.plan : '') + (x.feedback ? ' / 피드백: ' + x.feedback : '')).slice(0, 140))}</small></span></label>`;
  w.innerHTML = `<div class="modalBox">
    <h2>🤖 AI로 내용 추가</h2>
    <p class="muted sm">선택한 현장노트를 바탕으로 AI가 매뉴얼의 알맞은 위치에 넣을 내용을 제안해요. 제안은 <b>승인해야</b> 반영돼요.</p>
    <h3>1. 반영할 내용 고르기</h3>
    <div class="aiList">${notes.map((n) => item('notes', n, n.kind === 'tip' ? '💡 꿀팁' : '🤔 어려웠어요')).join('')}${reqs.map((r) => item('manualReqs', r, '🔧 고쳐 주세요')).join('') || ''}
      ${!notes.length && !reqs.length ? '<p class="muted">아직 반영하지 않은 현장노트가 없어요.</p>' : ''}</div>
    <label>원장님 추가 지시 (선택)<textarea id="aiMore" rows="3" placeholder="예: 러버댐 페이지에 클램프 보관 위치는 2번 서랍이라고 추가해 줘"></textarea></label>
    <h3>2. 복사해서 Claude에게 보내기</h3>
    <p class="muted sm">아래 버튼을 누르면 내용이 복사돼요. Claude 대화창에 붙여넣고 보내세요.</p>
    <button class="primary" id="aiCopy">📋 Claude에게 보낼 내용 복사</button>
    <h3>3. Claude의 답 붙여넣기</h3>
    <textarea id="aiAns" rows="6" placeholder="Claude가 준 답(코드 블록 포함)을 그대로 붙여넣으세요"></textarea>
    <div class="row"><button class="primary" id="aiMake">제안 만들기</button><button class="ghost" id="aiClose">닫기</button></div>
  </div>`;
  document.body.appendChild(w);
  document.getElementById('aiClose').onclick = () => w.remove();
  const chosen = () => [...w.querySelectorAll('.aiList input:checked')].map((c) => {
    const src = c.dataset.col === 'notes' ? notes : reqs;
    return { col: c.dataset.col, ...src.find((x) => x.id === c.dataset.id) };
  });
  document.getElementById('aiCopy').onclick = async () => {
    const items = chosen(); const more = document.getElementById('aiMore').value.trim();
    if (!items.length && !more) { alert('반영할 내용을 고르거나 추가 지시를 써 주세요.'); return; }
    const outline = mPages().sort(mSort).map((p) => {
      const d = document.createElement('div'); d.innerHTML = p.body;
      return `- id=${p.id} | ${p.group}${p.sub ? ' > ' + p.sub : ''} > ${p.title} | 소제목: ${[...d.querySelectorAll('h2,h3')].map((h) => h.textContent.trim()).join(' / ')}`;
    }).join('\n');
    const related = [...new Set(items.map((i) => i.pageId).filter(Boolean))].map((id) => mcache.pages[id]).filter(Boolean)
      .map((p) => `### ${p.title} (id=${p.id})\n${plainText(p.body).slice(0, 3500)}`).join('\n\n');
    const fb = items.map((i, k) => `[${k + 1}] ${i.col === 'notes' ? (i.kind === 'tip' ? '꿀팁' : '어려웠던 점') : '고쳐 주세요'} · ${i.name || ''} · ${i.date || ''}${i.pageTitle ? ' · 관련: ' + i.pageTitle : ''}\n${i.mistake ? '내용: ' + i.mistake + '\n' : ''}${i.plan ? '개선 계획: ' + i.plan + '\n' : ''}${i.text ? '내용: ' + i.text + '\n' : ''}${i.feedback ? '원장님 피드백: ' + i.feedback + '\n' : ''}`).join('\n');
    const prompt = `너는 치과 원내 매뉴얼 편집자야. 아래 직원 피드백을 매뉴얼의 알맞은 페이지·소제목 아래에 넣을 내용으로 정리해 줘.

규칙
- 이미 매뉴얼에 있는 내용과 겹치면 넣지 마.
- 직원 실명은 본문에 쓰지 말고, basis(근거)에만 "현장노트 11/20"처럼 짧게 써.
- 문장은 짧고 쉽게, "~해요"체. 필요하면 <p>, <ul><li>, <ul class="check"><li> (체크리스트), <b> 만 써.
- 원장님 확인이 필요한 임상 판단·수치는 needsCheck: true 로 표시해.
- afterHeading 에는 아래 목차의 소제목 글자를 그대로 써. 맞는 소제목이 없으면 null(페이지 끝).

답은 아래 형식의 JSON 코드 블록 하나로만 줘.
\`\`\`json
{"changes":[{"pageId":"03-00","afterHeading":"Part 3. 진료 흐름과 어시스트","html":"<p>…</p>","summary":"무엇을 추가했는지 한 줄","basis":"현장노트 11/20","needsCheck":false,"items":[1]}]}
\`\`\`
(items 는 아래 피드백 번호)

## 피드백
${fb || '(없음)'}
${more ? '\n## 원장님 추가 지시\n' + more + '\n' : ''}
## 매뉴얼 목차
${outline}
${related ? '\n## 관련 페이지 본문\n' + related : ''}`;
    try { await navigator.clipboard.writeText(prompt); toast('복사했어요. Claude 대화창에 붙여넣으세요'); }
    catch (e) { const t = document.getElementById('aiAns'); t.value = prompt; t.select(); alert('자동 복사가 안 돼서 아래 칸에 넣었어요. 전체 선택 후 복사(Ctrl+C)해 주세요.'); }
    w.dataset.items = JSON.stringify(items.map((i) => ({ col: i.col, id: i.id })));
  };
  document.getElementById('aiMake').onclick = async () => {
    const raw = document.getElementById('aiAns').value;
    const m = raw.match(/```(?:json)?\s*([\s\S]*?)```/) || raw.match(/(\{[\s\S]*\})/);
    let data;
    try { data = JSON.parse(m ? m[1] : raw); } catch (e) { alert('답을 읽지 못했어요. Claude 답의 코드 블록을 그대로 붙여넣어 주세요.'); return; }
    const items = JSON.parse(w.dataset.items || '[]');
    let n = 0;
    for (const c of data.changes || []) {
      const p = mcache.pages[c.pageId];
      if (!p) continue;
      const sources = (c.items || []).map((k) => items[k - 1]).filter(Boolean);
      await addDoc(collection(db, 'manualLog'), {
        status: 'pending', pageId: c.pageId, title: p.title, after: c.afterHeading || null, html: proposalHtml(c),
        summary: c.summary || '내용 추가', basis: c.basis || '', sources, by: 'AI 제안', date: today(), at: serverTimestamp()
      });
      n++;
    }
    w.remove(); mlogs = null;
    toast(n ? `${n}건의 제안을 만들었어요. 확인 후 승인해 주세요` : '만들 제안이 없어요');
    await loadManual(true); renderMLog();
  };
}

// ---------- 현장노트 (예전 성찰노트 + 개선 요청) ----------
// 어려웠어요·꿀팁: notes/{id} = {kind:'hard'|'tip', mistake:내용, anon, status, ...}  (예전 글은 kind가 없고 '어려웠어요'로 봐요)
// 매뉴얼을 고쳐 주세요: manualReqs/{id} = {text, status, ...}
// 나도 그래요: notes/me2_{글}__{uid} = {kind:'me2', ref:글, uid}
const FN = { hard: { i: '🤔', t: '이게 어려웠어요', q: '어떤 상황에서, 무엇이 헷갈렸나요?', ph: '예: 러버댐 클램프를 고를 때 어느 것을 써야 하는지 매번 헷갈려요' },
  tip: { i: '💡', t: '이렇게 하니 좋았어요', q: '어떤 방법이 도움이 됐나요?', ph: '예: 인상재를 섞기 전에 트레이를 먼저 맞춰 두니 훨씬 여유 있었어요' },
  fix: { i: '🔧', t: '매뉴얼을 고쳐 주세요', q: '빠졌거나 틀린 내용이 있나요?', ph: '예: 근관치료 페이지에 파일 순서 사진이 있으면 좋겠어요' } };
const FN_ST = { '접수': ['', '모으는 중'], '검토 중': ['st-ing', '검토 중'], '반영': ['st-ok', '✅ 매뉴얼에 반영'], '보류': ['st-hold', '다음에'] };
const fnKinds = () => (isCommon() ? ['fix'] : ['hard', 'tip', 'fix']);
// 글을 모두 같은 모양으로 읽어요. pageId를 주면 그 매뉴얼의 글만
async function loadFN(pageId) {
  const q = (c) => (pageId ? query(collection(db, c), where('pageId', '==', pageId)) : collection(db, c));
  const [a, b] = await Promise.all([isCommon() ? { docs: [] } : getDocs(q('notes')), getDocs(q('manualReqs'))]);
  const n = a.docs.map((d) => ({ id: d.id, ...d.data() })), me2 = {}; n.filter((x) => x.kind === 'me2').forEach((x) => (me2[x.ref] ||= []).push(x.uid));
  return [...n.filter((x) => x.kind !== 'me2').map((x) => ({ ...x, col: 'notes', k: FN[x.kind] ? x.kind : 'hard', text: x.mistake || '', st: x.reflected ? '반영' : x.status || '접수', ans: x.feedback, ansBy: x.feedbackBy })),
    ...b.docs.map((d) => { const x = d.data(); return { id: d.id, ...x, col: 'manualReqs', k: 'fix', st: x.status || '접수', ans: x.reply, ansBy: x.replyBy }; })]
    .map((x) => ({ ...x, me2: me2[x.id] || [] })).sort((x, y) => (y.at?.seconds || y.at?._seconds || 0) - (x.at?.seconds || x.at?._seconds || 0) || (y.date || '').localeCompare(x.date || ''));
}
const fnWho = (x) => (x.anon ? (isBoss() ? `${esc(x.realName || '')} <small class="muted">(이름 숨김)</small>` : x.uid === me.uid ? '나 <small class="muted">(이름 숨김)</small>' : '동료') : esc(x.name || ''));
const safePage = () => mPages().find((p) => /환자안전사고|안전사고/.test(p.title));
const safeNote = () => { const p = safePage(); return `<p class="sm fnSafe">🚨 환자분께 영향이 있었거나 그럴 뻔한 일은 여기에 쓰지 말고, <b>바로 원장님께 알린 뒤 종이 보고서</b>에 적어 주세요.${p ? ` <a href="#" data-pg="${esc(p.id)}">방법 보기</a>` : ''}</p>`; };
// 쓰기 칸: 종류를 누르면 한 칸만 나와요. fixed가 있으면 그 매뉴얼에 바로 붙어요
function fnForm(el, fixed, done, k0) {
  let k = k0 || '';
  const draw = async () => {
    const wr = k ? await writerField() : '';
    el.innerHTML = `<div class="fnK">${fnKinds().map((x) => `<button type="button" data-fk="${x}" class="${k === x ? 'on' : ''}"><i>${FN[x].i}</i>${FN[x].t}</button>`).join('')}</div>
      ${!k ? '' : `<div class="form fnF"><label>${FN[k].q}<textarea rows="3" id="fnT" maxlength="1500" placeholder="${FN[k].ph}"></textarea></label>
        ${fixed ? '' : `<label>어느 매뉴얼인가요? (선택)<select id="fnP"><option value="">잘 모르겠어요</option>${rGroupsAll().map(({ g, ps }) => `<optgroup label="${esc(g)}">${ps.map((p) => `<option value="${esc(p.id)}">${esc(p.title)}</option>`).join('')}</optgroup>`).join('')}</select></label>`}
        ${wr}${k === 'hard' ? `<label class="chk"><input type="checkbox" id="fnA"> 이름 숨기고 올리기 <small class="muted">동료에게는 이름이 안 보이고, 원장님·총괄실장님은 볼 수 있어요</small></label>${safeNote()}` : ''}
        <div class="row"><button type="button" class="primary" id="fnS">올리기</button><button type="button" class="ghost" id="fnX">취소</button></div></div>`}`;
    el.querySelectorAll('[data-fk]').forEach((b) => b.onclick = () => { const v = el.querySelector('#fnT')?.value || '', pg = el.querySelector('#fnP')?.value || ''; k = b.dataset.fk; draw().then(() => { const t = el.querySelector('#fnT'); t.value = v; if (pg) el.querySelector('#fnP').value = pg; t.focus(); }); });
    bindPgLinks(el); el.querySelector('#fnX')?.addEventListener('click', () => { k = ''; draw(); });
    el.querySelector('#fnS')?.addEventListener('click', async (e) => {
      const text = el.querySelector('#fnT').value.trim(); if (!text) return toast('한 줄이라도 적어 주세요');
      const by = writerName(); if (by === null) return; const pid = fixed || el.querySelector('#fnP').value, anon = !!el.querySelector('#fnA')?.checked;
      const base = { uid: me.uid, pageId: pid, pageTitle: pid ? mcache.pages[pid]?.title || '' : '', status: '접수', date: today(), at: serverTimestamp() };
      e.target.disabled = true;
      try { if (k === 'fix') await addDoc(collection(db, 'manualReqs'), { ...base, name: by, text }); else await addDoc(collection(db, 'notes'), { ...base, name: anon ? '' : by, anon, kind: k, mistake: text, plan: '', reflected: false }); }
      catch (x) { console.warn(x); e.target.disabled = false; return toast('올리지 못했어요. 다시 눌러 주세요'); }
      toast('올렸어요. 고마워요 🙌'); k = ''; await draw(); done?.();
    });
  };
  return draw();
}
const rGroupsAll = () => (mcache.tree.groups || []).map((g) => ({ g: g.name, ps: mPages().filter((p) => p.group === g.name).sort(mSort) })).filter((x) => x.ps.length);
const bindPgLinks = (root) => root.querySelectorAll('[data-pg]').forEach((a) => a.onclick = (e) => { e.preventDefault(); go('manual', { id: a.dataset.pg, ...(a.dataset.at ? { at: a.dataset.at } : {}) }); });
function fnCard(x, small) {
  const boss = canApprove(), mineN = x.uid === me.uid && !isCommon(), on = x.me2.includes(me.uid), [c, t] = FN_ST[x.st] || FN_ST['접수'];
  return `<section class="${small ? 'fnI' : 'card note'} fn-${x.k}" data-id="${x.id}"><div class="row between"><div><span class="fnTag">${FN[x.k].i} ${FN[x.k].t}</span> <b class="sm">${fnWho(x)}</b> <span class="muted sm">${md2(x.date)}</span></div><span class="stTag ${c}">${t}</span></div>
    ${!small && x.pageId && mcache.pages[x.pageId] ? `<a href="#" class="sm" data-pg="${esc(x.pageId)}">📘 ${esc(mcache.pages[x.pageId].title)}</a>` : ''}
    <div class="ntext">${esc(x.text)}</div>${x.plan ? `<div class="ntext muted">다음에는: ${esc(x.plan)}</div>` : ''}
    ${x.ans && !(boss && !small) ? `<div class="box tip"><p><b>💬 ${esc(x.ansBy || '')}</b></p><div class="ntext">${esc(x.ans)}</div></div>` : ''}
    ${(x.into || []).length || x.how ? `<p class="sm fnInto">${x.how ? esc(x.how) : '넣은 곳'}${(x.into || []).map((y) => { const [pg, k] = String(y).split('#'); return mcache.pages[pg] ? ` <a href="#" data-pg="${esc(pg)}" data-at="${esc(k || '')}">📘 ${esc(mcache.pages[pg].title)}</a>` : ''; }).join('')}</p>` : ''}
    <div class="row fnB">${x.col === 'notes' && !isCommon() ? (mineN ? (x.me2.length ? `<span class="sm muted">🙋 ${x.me2.length}명이 공감했어요</span>` : '') : `<button class="sm ${on ? 'on' : 'ghost'}" data-m2="${x.id}" aria-pressed="${on}">🙋 ${x.k === 'tip' ? '나도 해 볼게요' : '나도 그래요'}${x.me2.length ? ` ${x.me2.length}` : ''}</button>`) : ''}
      ${!boss && mineN ? `<button class="ghost sm" data-fd="${x.id}">지우기</button>` : ''}</div>
    ${boss && !small ? `<details class="fnBoss"><summary class="sm">💬 ${x.ans ? '답글 고치기 · ' : '답글 · '}처리하기</summary><textarea class="fb" rows="2" placeholder="답글 남기기 (올린 사람 홈에 알려 줘요)">${esc(x.ans || '')}</textarea>
      <div class="row"><select class="rst" style="width:auto">${Object.entries(FN_ST).map(([v, [, l]]) => `<option value="${v}" ${v === x.st ? 'selected' : ''}>${l}</option>`).join('')}</select><button class="primary sm" data-fs="${x.id}">저장</button><button class="ghost sm danger" data-fd="${x.id}">지우기</button></div></details>` : ''}</section>`;
}
function bindFN(root, list, again) {
  const f = (id) => list.find((x) => x.id === id); bindPgLinks(root);
  root.querySelectorAll('[data-m2]').forEach((b) => b.onclick = async () => { const x = f(b.dataset.m2), ref = doc(db, 'notes', `me2_${x.id}__${me.uid}`), on = x.me2.includes(me.uid); b.disabled = true;
    try { if (on) await deleteDoc(ref); else await setDoc(ref, { kind: 'me2', ref: x.id, uid: me.uid, pageId: x.pageId || '', at: serverTimestamp() }); again(); } catch (e) { console.warn(e); b.disabled = false; toast('저장하지 못했어요'); } });
  root.querySelectorAll('[data-fd]').forEach((b) => b.onclick = async () => { if (!confirm('이 글을 지울까요?')) return; const x = f(b.dataset.fd); try { await deleteDoc(doc(db, x.col, x.id)); toast('지웠어요'); again(); } catch (e) { console.warn(e); toast('지우지 못했어요'); } });
  root.querySelectorAll('[data-fs]').forEach((b) => b.onclick = async () => { const x = f(b.dataset.fs), c = b.closest('[data-id]'), t = c.querySelector('.fb').value.trim(), st = c.querySelector('.rst').value; b.disabled = true;
    try { await updateDoc(doc(db, x.col, x.id), x.col === 'notes' ? { feedback: t, feedbackBy: me.name, status: st, reflected: st === '반영', ansAt: Date.now() } : { reply: t, replyBy: me.name, status: st, ansAt: Date.now() }); toast('저장했어요'); hcache = null; again(); } catch (e) { console.warn(e); b.disabled = false; toast('저장하지 못했어요'); } });
}
async function renderNotes() {
  const [all, ppl] = await Promise.all([loadFN(), isBoss() ? loadPeople().catch(() => []) : []]); all.forEach((x) => { if (x.anon) x.realName = ppl.find((p) => p.uid === x.uid)?.name || (x.uid === me.uid ? me.name : ''); });
  const k = sub?.k || '', g = sub?.g || '', hot = !!sub?.hot, mine = !!sub?.mine;
  const gOf = (x) => mcache.pages[x.pageId]?.group || '', gl = [...new Set(all.map(gOf).filter(Boolean))];
  const list = all.filter((x) => (!k || x.k === k) && (!g || gOf(x) === g) && (!mine || x.uid === me.uid)); if (hot) list.sort((a, b) => b.me2.length - a.me2.length);
  const open = list.filter((x) => !['반영', '보류'].includes(x.st)), fin = list.filter((x) => ['반영', '보류'].includes(x.st));
  shell(`<h1>📝 현장노트</h1><p class="muted">일하다 어려웠던 것, 알아낸 꿀팁, 매뉴얼에 빠진 것을 나눠요. 여기 쓴 글은 <b>평가나 면담에 쓰지 않아요.</b> 모인 글로 매뉴얼을 함께 키워요.</p>
    <section class="card" id="fnNew"></section>
    <div class="row between fnBar"><div class="chips">${[['', '전체'], ...(isCommon() ? [] : Object.entries(FN).map(([v, x]) => [v, `${x.i} ${x.t}`]))].map(([v, t]) => `<button class="chip ${k === v ? 'on' : ''}" data-kk="${v}">${t}</button>`).join('')}</div>
      <div class="row">${gl.length > 1 ? `<select id="fnG" style="width:auto" aria-label="파트"><option value="">모든 파트</option>${gl.map((x) => `<option ${x === g ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>` : ''}${isCommon() ? '' : `<label class="chk sm"><input type="checkbox" id="fnH" ${hot ? 'checked' : ''}> 공감 많은 순</label><label class="chk sm"><input type="checkbox" id="fnM" ${mine ? 'checked' : ''}> 내 글만</label>`}</div></div>
    <div id="fnL">${open.map((x) => fnCard(x)).join('') || '<section class="card muted">아직 글이 없어요. 한 줄만 적어도 좋아요.</section>'}
    ${fin.length ? `<details class="card tMore" ${open.length ? '' : 'open'}><summary>✅ 반영했거나 다음으로 미룬 글 ${fin.length}개</summary>${fin.map((x) => fnCard(x)).join('')}</details>` : ''}</div>`);
  const nav = (o) => go('manual', { tab: 'notes', k, g, hot, mine, ...o }), again = () => nav({});
  fnForm(document.getElementById('fnNew'), '', again); bindFN(document.getElementById('fnL'), all, again);
  $app.querySelectorAll('[data-kk]').forEach((b) => b.onclick = () => nav({ k: b.dataset.kk }));
  document.getElementById('fnG')?.addEventListener('change', (e) => nav({ g: e.target.value })); document.getElementById('fnH')?.addEventListener('change', (e) => nav({ hot: e.target.checked })); document.getElementById('fnM')?.addEventListener('change', (e) => nav({ mine: e.target.checked }));
  markFnSeen(all.filter((x) => x.uid === me.uid));
}
// 내 글에 답글이 달리거나 반영되면 홈에 알려요. 본 것은 noticeReads/{나}에 적어 둬요
const fnNews = (l, reads) => l.filter((x) => x.ansAt && num(reads?.['f_' + x.id]) < num(x.ansAt));
async function markFnSeen(l) { if (isCommon()) return; const nt = await loadNotices().catch(() => null), n = fnNews(l, nt?.reads); if (!n.length) return;
  const o = Object.fromEntries(n.map((x) => ['f_' + x.id, x.ansAt])); try { await setDoc(doc(db, 'noticeReads', me.uid), o, { merge: true }); if (ncache) Object.assign(ncache.reads, o); hcache = null; } catch (e) { console.warn(e); } }
// 매뉴얼 아래: 그 쪽에 달린 글과 바로 쓰기
async function fnFoot(id) {
  const el = document.getElementById('fnFoot'); if (!el) return;
  let l = []; try { l = await loadFN(id); } catch (e) { console.warn(e); } if (!el.isConnected) return;
  if (isBoss() && l.some((x) => x.anon)) { const ppl = await loadPeople().catch(() => []); l.forEach((x) => { if (x.anon) x.realName = ppl.find((p) => p.uid === x.uid)?.name || ''; }); }
  const ok = l.filter((x) => x.st === '반영'), open = l.filter((x) => !['반영', '보류'].includes(x.st)), names = [...new Set(ok.map((x) => (x.anon || !x.name ? '동료' : x.name)))];
  el.innerHTML = `<section class="card"><h3>📝 현장노트</h3>${ok.length ? `<p class="fnThx">🙌 <b>${names.map(esc).join(', ')}</b>님 의견으로 이 매뉴얼을 보완했어요.</p>` : ''}<p class="muted sm">읽다가 떠오른 것이 있으면 한 줄만 적어 주세요.</p><div id="fnNew"></div>
    ${open.length ? `<div class="fnS">${open.slice(0, 3).map((x) => fnCard(x, 1)).join('')}</div>${open.length > 3 ? `<details class="tMore"><summary>${open.length - 3}개 더 보기</summary>${open.slice(3).map((x) => fnCard(x, 1)).join('')}</details>` : ''}` : ''}</section>`;
  fnForm(el.querySelector('#fnNew'), id, () => fnFoot(id)); bindFN(el, l, () => fnFoot(id));
}

// ---------- 목차·가져오기 (관리자) ----------
async function renderMAdmin() {
  const g = mcache.tree.groups.map((x) => ({ ...x }));
  const pages = mPages().map((p) => ({ id: p.id, title: p.title, group: p.group, sub: p.sub || '', order: p.order ?? 9999 })).sort(mSort);
  const draw = () => {
    shell(`
      <div class="crumb">원내매뉴얼 / 관리자</div>
      <h1>🗂️ 목차·가져오기</h1>
      <section class="card"><h3>📥 매뉴얼 파일 가져오기</h3>
        <p class="muted sm">Claude가 만들어 준 매뉴얼 파일(.json)을 올리면 목차와 페이지가 한 번에 들어가요. 같은 페이지가 있으면 새 내용으로 바뀌어요.</p>
        <div class="row"><label class="upload">📥 파일 고르기<input type="file" id="mimp" accept=".json" hidden></label><button class="ghost" id="mexp">📤 전체 백업 내려받기</button></div>
        <p id="mprog" class="muted sm"></p></section>
      <section class="card"><div class="row between"><h3>큰 제목(그룹) 순서</h3><button class="sm" id="gadd">+ 그룹 추가</button></div>
        ${g.map((x, i) => `<div class="trow"><input data-gn="${i}" value="${esc(x.name)}"><button class="sm ghost" data-gu="${i}">↑</button><button class="sm ghost" data-gd="${i}">↓</button>${pages.some((p) => p.group === x.name) ? '' : `<button class="sm ghost danger" data-gx="${i}">삭제</button>`}</div>`).join('')}
      </section>
      <section class="card"><h3>페이지 위치</h3><p class="muted sm">그룹과 작은 제목을 바꾸거나 ↑↓로 순서를 바꾼 뒤 아래 <b>저장</b>을 눌러요.</p>
        ${g.map((x) => `<h4 class="tgrp">${esc(x.name)}</h4>` + pages.filter((p) => p.group === x.name).map((p) => `
          <div class="trow" data-p="${p.id}"><span class="ttl">${esc(p.title)}</span>
            <input data-ps="${p.id}" value="${esc(p.sub)}" placeholder="작은 제목">
            <select data-pg2="${p.id}">${g.map((y) => `<option ${y.name === p.group ? 'selected' : ''}>${esc(y.name)}</option>`).join('')}</select>
            <button class="sm ghost" data-pu="${p.id}">↑</button><button class="sm ghost" data-pd="${p.id}">↓</button></div>`).join('')).join('')}
      </section>
      <div class="row"><button class="primary" id="tsave">저장</button></div>`);
    const renameMap = {};
    $app.querySelectorAll('[data-gn]').forEach((inp) => inp.onchange = () => { const i = +inp.dataset.gn; const old = g[i].name; g[i].name = inp.value.trim() || old; pages.forEach((p) => { if (p.group === old) p.group = g[i].name; }); renameMap[old] = g[i].name; draw(); });
    const mv = (arr, i, d) => { const j = i + d; if (j < 0 || j >= arr.length) return; [arr[i], arr[j]] = [arr[j], arr[i]]; };
    $app.querySelectorAll('[data-gu]').forEach((b) => b.onclick = () => { mv(g, +b.dataset.gu, -1); draw(); });
    $app.querySelectorAll('[data-gd]').forEach((b) => b.onclick = () => { mv(g, +b.dataset.gd, 1); draw(); });
    $app.querySelectorAll('[data-gx]').forEach((b) => b.onclick = () => { g.splice(+b.dataset.gx, 1); draw(); });
    document.getElementById('gadd').onclick = () => { const n = prompt('새 그룹 이름'); if (n) { g.push({ name: n }); draw(); } };
    $app.querySelectorAll('[data-ps]').forEach((inp) => inp.onchange = () => { pages.find((p) => p.id === inp.dataset.ps).sub = inp.value.trim(); });
    $app.querySelectorAll('[data-pg2]').forEach((s) => s.onchange = () => { const p = pages.find((x) => x.id === s.dataset.pg2); p.group = s.value; p.order = 99999; draw(); });
    const pmv = (id, d) => {
      const p = pages.find((x) => x.id === id); const same = pages.filter((x) => x.group === p.group);
      const i = same.indexOf(p), j = i + d; if (j < 0 || j >= same.length) return;
      const o = p.order; p.order = same[j].order; same[j].order = o; if (p.order === same[j].order) p.order += d;
      pages.sort((a, b) => a.order - b.order); draw();
    };
    $app.querySelectorAll('[data-pu]').forEach((b) => b.onclick = () => pmv(b.dataset.pu, -1));
    $app.querySelectorAll('[data-pd]').forEach((b) => b.onclick = () => pmv(b.dataset.pd, 1));
    document.getElementById('tsave').onclick = async () => {
      const btn = document.getElementById('tsave'); btn.disabled = true;
      await setDoc(doc(db, 'manualMeta', 'tree'), { groups: g.map((x) => ({ name: x.name })) });
      let k = 0;
      for (const x of g) for (const p of pages.filter((y) => y.group === x.name)) {
        const old = mcache.pages[p.id]; k++;
        if (old.group !== p.group || (old.sub || '') !== p.sub || old.order !== k) await setDoc(doc(db, 'manuals', p.id), { group: p.group, sub: p.sub, order: k }, { merge: true });
      }
      toast('저장했어요'); await loadManual(true); go('manual', { tab: 'admin' });
    };
    document.getElementById('mexp').onclick = async () => {
      const imgs = {}; for (const d of (await getDocs(collection(db, 'manualImages'))).docs) imgs[d.id] = d.data().data;
      const out = { type: 'plaire-manual-init', version: 1, createdAt: today(), tree: mcache.tree, pages: mPages().map(({ _text, updatedAt, ...p }) => p),
        special: Object.fromEntries(['_home', '_check'].filter((id) => mcache.pages[id]).map((id) => [id, { title: mcache.pages[id].title, body: mcache.pages[id].body }])), images: imgs };
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: 'application/json' }));
      a.download = `매뉴얼_백업_${today()}.json`; a.click();
    };
    document.getElementById('mimp').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      let d; try { d = JSON.parse(await f.text()); } catch (er) { alert('파일을 읽지 못했어요.'); return; }
      if (d.type === 'plaire-manual-patch') return applyManualPatch(d);
      if (d.type !== 'plaire-manual-init') { alert('매뉴얼 파일이 아니에요.'); return; }
      if (!confirm(`페이지 ${d.pages.length}개, 사진 ${Object.keys(d.images || {}).length}장을 가져올까요?\n같은 페이지가 있으면 새 내용으로 바뀌어요.`)) return;
      const pr = document.getElementById('mprog'); let i = 0; const total = d.pages.length + Object.keys(d.images || {}).length + 2;
      const step = (t) => { i++; pr.textContent = `가져오는 중… ${i}/${total} ${t}`; };
      try {
        for (const [id, data] of Object.entries(d.images || {})) { await setDoc(doc(db, 'manualImages', id), { data, at: serverTimestamp() }); step('사진'); }
        for (const p of d.pages) { const { id, ...rest } = p; await setDoc(doc(db, 'manuals', id), { ...rest, updatedAt: serverTimestamp(), updatedBy: me.name }); step(p.title); }
        for (const [id, p] of Object.entries(d.special || {})) await setDoc(doc(db, 'manuals', id), { ...p, updatedAt: serverTimestamp(), updatedBy: me.name });
        step('특별 페이지');
        const names = (d.tree?.groups || []).map((x) => x.name);
        const merged = [...names.map((n) => ({ name: n })), ...mcache.tree.groups.filter((x) => !names.includes(x.name))];
        await setDoc(doc(db, 'manualMeta', 'tree'), { groups: merged }, { merge: true }); step('목차');
        for (const l of d.log || []) await addMLog({ pageId: '', ...l });
        toast('가져왔어요'); await loadManual(true); go('manual');
      } catch (er) { console.error(er); alert('가져오는 중 문제가 생겼어요: ' + (er.code || er.message)); }
    };
  };
  draw();
}

// ---------- 용어 설명: 매뉴얼 속 묶음 이름(기본기구 등)을 누르면 구성품이 말풍선으로 보임 ----------
// 처음 목록은 원내 자료(기존 매뉴얼 준비물, 진료팀 임상 지식 허브)에서 가져옴. 관리자가 '용어 설명'에서 고침
const GLOSS_DEFAULT = [
  { term: '기본기구', aliases: ['기본 기구'], desc: '미러\n익스플로러\n핀셋\n치주낭 탐침\n타액흡인기 · 고용량 흡인기(HVE)\n3-way 팁\n소공포 · 종이컵' },
  { term: '레진카', aliases: [], desc: '에천트\n본딩 + 마이크로브러시\n레진\n필요 시: matrix band, mylar strip, shade guide\n필요 시: 러버댐 세트 + 클램프, 폴리싱 버 키트' },
  { term: '엔도카', aliases: [], desc: '엔도엔진\nRoot ZX + hook\n러버댐 세트 + 클램프\n필요 시 수산화칼슘\ncotton pellet (구치부 2개, 전치부 작은 것 1개)\nCaviton · stopper\n직전 WLD + 확대 파일 적은 종이' },
  { term: '러버댐 세트', aliases: ['러버댐 기구 세트', '러버댐 set', '러버댐 기구'], desc: '러버댐 시트 · 프레임\n펀치 · 악궁 템플릿 · 마커\n클램프 · 클램프 포셉\n회수용 치실\n필요 시 고정 코드 · 수용성 윤활제' },
];
let glossItems = GLOSS_DEFAULT;
function glossify(root) {
  const items = (glossItems || []).filter((g) => g.term && g.desc);
  if (!items.length || !root) return;
  const map = new Map(); items.forEach((g, i) => [g.term, ...(g.aliases || [])].filter(Boolean).forEach((t) => map.set(t.trim().toLowerCase(), i)));
  const terms = [...map.keys()].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*'));
  const re = new RegExp(terms.join('|'), 'gi');
  const skip = 'h1,h2,h3,h4,a,button,code,.gl,input,textarea,select';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.nodeValue.trim() && !n.parentElement.closest(skip) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach((n) => {
    const t = n.nodeValue; re.lastIndex = 0; if (!re.test(t)) return; re.lastIndex = 0;
    const frag = document.createDocumentFragment(); let last = 0, m;
    while ((m = re.exec(t))) {
      const key = m[0].replace(/\s+/g, ' ').toLowerCase(); let gi = map.get(key);
      if (gi === undefined) gi = [...map.entries()].find(([k]) => k.replace(/\s+/g, '') === key.replace(/\s+/g, ''))?.[1];
      if (gi === undefined) continue;
      frag.append(t.slice(last, m.index));
      const sp = document.createElement('span'); sp.className = 'gl'; sp.tabIndex = 0; sp.dataset.gi = gi; sp.textContent = m[0]; frag.append(sp); last = m.index + m[0].length;
    }
    frag.append(t.slice(last)); n.replaceWith(frag);
  });
  let pop = document.getElementById('glPop');
  if (!pop) { pop = document.createElement('div'); pop.id = 'glPop'; pop.className = 'glPop'; document.body.append(pop); }
  let cur = null;
  const hide = () => { pop.classList.remove('on'); cur = null; };
  const show = (el) => {
    const g = items[+el.dataset.gi]; if (!g) return; cur = el;
    const gi = (g.imgs || []).filter(Boolean);
    pop.innerHTML = `<b>${esc(g.term)}</b>${gi.length ? `<div class="glImgs">${gi.map((id) => `<img data-img="${esc(id)}" alt="">`).join('')}</div>` : ''}<ul>${g.desc.split(/\n/).map((x) => x.trim()).filter(Boolean).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
    pop.classList.toggle('wide', gi.length > 0); if (gi.length) hydrateImages(pop);
    pop.classList.add('on');
    const r = el.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    let x = r.left + r.width / 2 - w / 2; x = Math.max(8, Math.min(innerWidth - w - 8, x));
    let y = r.bottom + 8; if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 8);
    pop.style.left = `${x}px`; pop.style.top = `${y}px`;
  };
  const hoverable = matchMedia('(hover: hover)').matches;
  root.querySelectorAll('.gl').forEach((el) => {
    el.addEventListener('click', (e) => { e.stopPropagation(); cur === el ? hide() : show(el); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(el); } });
    if (hoverable) { el.addEventListener('mouseenter', () => show(el)); el.addEventListener('mouseleave', hide); }
  });
  if (!window.__glBound) {
    window.__glBound = true;
    document.addEventListener('click', (e) => { if (!e.target.closest('.gl,#glPop')) document.getElementById('glPop')?.classList.remove('on'); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('glPop')?.classList.remove('on'); });
    addEventListener('scroll', () => document.getElementById('glPop')?.classList.remove('on'), { passive: true });
  }
}
async function renderGloss() {
  const rows = (glossItems || []).map((g) => ({ term: g.term, aliases: (g.aliases || []).join(', '), desc: g.desc, imgs: [...(g.imgs || [])] }));
  const draw = () => {
    shell(`
      <div class="crumb">원내매뉴얼 / 관리자</div>
      <h1>📚 용어 설명</h1>
      <p class="muted">매뉴얼에 이 이름이 나오면 <span class="gl">점선 밑줄</span>이 생기고, 누르면(PC는 마우스를 대면) 구성품이 말풍선으로 보여요. 여기서 한 번 고치면 모든 페이지에 반영돼요.</p>
      ${rows.map((r, i) => `<section class="card glRow">
        <div class="row"><label>이름<input data-f="term" data-i="${i}" value="${esc(r.term)}" placeholder="예: 기본기구"></label>
          <label>같은 뜻으로 쓰는 다른 이름 <small class="muted">(쉼표로)</small><input data-f="aliases" data-i="${i}" value="${esc(r.aliases)}" placeholder="예: 기본 기구, basic set"></label>
          <button class="ghost sm danger" data-x="${i}">삭제</button></div>
        <label>구성품 <small class="muted">(한 줄에 하나)</small><textarea data-f="desc" data-i="${i}" rows="${Math.max(3, (r.desc || '').split('\n').length + 1)}">${esc(r.desc)}</textarea></label>
        <div class="glEdImgs">${(r.imgs || []).map((id, k) => `<span><img data-img="${esc(id)}" alt=""><button class="ghost sm" data-rmimg="${i}:${k}" title="사진 빼기">✕</button></span>`).join('')}
          <label class="ghost sm glAddImg">📷 사진 넣기<input type="file" accept="image/*" multiple data-addimg="${i}" hidden></label></div></section>`).join('')}
      <div class="row"><button id="gAdd">+ 용어 추가</button><button class="primary" id="gSave">저장</button></div>`);
    $app.querySelectorAll('[data-f]').forEach((el) => el.oninput = () => { rows[+el.dataset.i][el.dataset.f] = el.value; });
    hydrateImages($app);
    $app.querySelectorAll('[data-rmimg]').forEach((b) => b.onclick = () => { const [i, k] = b.dataset.rmimg.split(':').map(Number); rows[i].imgs.splice(k, 1); draw(); });
    $app.querySelectorAll('[data-addimg]').forEach((inp) => inp.onchange = async () => {
      const i = +inp.dataset.addimg;
      try {
        for (const f of inp.files) { const data = await compressImage(f); const id = 'gimg-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); await setDoc(doc(db, 'manualImages', id), { data, at: serverTimestamp() }); mimg[id] = data; (rows[i].imgs ||= []).push(id); }
        draw(); toast('사진을 넣었어요. 저장을 눌러야 반영돼요');
      } catch (e) { console.error(e); alert('사진을 올리지 못했어요: ' + (e.code || e.message)); }
    });
    $app.querySelectorAll('[data-x]').forEach((b) => b.onclick = () => { if (confirm(`"${rows[+b.dataset.x].term}"을(를) 지울까요?`)) { rows.splice(+b.dataset.x, 1); draw(); } });
    document.getElementById('gAdd').onclick = () => { rows.push({ term: '', aliases: '', desc: '', imgs: [] }); draw(); $app.querySelector('.glRow:last-of-type input')?.focus(); };
    document.getElementById('gSave').onclick = async () => {
      const items = rows.filter((r) => r.term.trim()).map((r) => ({ term: r.term.trim(), aliases: r.aliases.split(',').map((x) => x.trim()).filter(Boolean), desc: r.desc.trim(), imgs: (r.imgs || []).filter(Boolean) }));
      try { await setDoc(doc(db, 'manualMeta', 'glossary'), { items, updatedAt: serverTimestamp(), by: me.name }); glossItems = items; toast('저장했어요. 매뉴얼에 바로 반영돼요'); draw(); }
      catch (e) { console.error(e); alert('저장하지 못했어요: ' + (e.code || e.message)); }
    };
  };
  draw();
}

// 부분 업데이트 파일: 페이지의 한 Part(예: Part 1)만 바꾸고 나머지는 지금 내용 그대로 둠. 예전 내용은 접는 글로 남김
async function applyManualPatch(d) {
  await loadManual(true);
  const sec = d.section || 'Part 1';
  const ok = d.pages.filter((x) => mcache.pages[x.id]);
  if (!confirm(`${d.note || '매뉴얼 부분 업데이트'}\n페이지 ${ok.length}개의 "${sec}"만 바꿀까요?\n(나머지 내용은 그대로, 예전 내용은 접는 글로 남아요)`)) return;
  const pr = document.getElementById('mprog'); let n = 0; const skipped = [];
  const esc2 = sec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    for (const x of ok) {
      const pg = mcache.pages[x.id]; const body = pg.body || '';
      const re = new RegExp(`<h2[^>]*>\\s*${esc2}\\b[\\s\\S]*?</h2>`);
      const m = body.match(re);
      if (!m) { skipped.push(pg.title); continue; }
      const start = m.index + m[0].length;
      const nx = body.slice(start).search(/<h2[\s>]/);
      const end = nx < 0 ? body.length : start + nx;
      const prevRe = /<details class="mtog"><summary>이전 내용[\s\S]*?<\/details>/;
      const sect = body.slice(start, end), prev = sect.match(prevRe)?.[0] || '';
      const old = sect.replace(prevRe, '').trim();
      if (old === x.html.trim()) { skipped.push(pg.title + '(이미 같음)'); continue; }
      const keep = old.replace(/<[^>]+>/g, '').trim() ? `<details class="mtog"><summary>이전 내용 (참고용 · 필요 없으면 지워도 돼요)</summary>${old}</details>` : prev;
      const nb = body.slice(0, m.index) + `<h2>${x.heading || m[0].replace(/<[^>]+>/g, '')}</h2>` + x.html + keep + '\n' + body.slice(end);
      await setDoc(doc(db, 'manuals', x.id), { body: nb, updatedAt: serverTimestamp(), updatedBy: me.name }, { merge: true });
      await addMLog({ pageId: x.id, title: pg.title, summary: d.note || `${sec} 업데이트`, basis: '업데이트 파일' });
      n++; if (pr) pr.textContent = `바꾸는 중… ${n}/${ok.length} ${pg.title}`;
    }
    await loadManual(true);
    alert(`${n}개 페이지를 바꿨어요.` + (skipped.length ? `\n건너뛴 페이지: ${skipped.join(', ')}` : '') + (d.pages.length > ok.length ? `\n매뉴얼에 없는 페이지 ${d.pages.length - ok.length}개는 건너뛰었어요.` : ''));
    go('manual', { tab: 'log' });
  } catch (er) { console.error(er); alert('바꾸는 중 문제가 생겼어요: ' + (er.code || er.message)); }
}

// ---------- 연차·근무표 ----------
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseD = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
// 우리 치과 기준: 오전반차 0.4일, 오후반차 0.6일
const LEAVE_TYPES = { '연차': '종일', '오전반차': '오전반차', '오후반차': '오후반차' };
const HALF = { '오전반차': 0.4, '오후반차': 0.6 };
const canApprove = () => ['admin', 'chief'].includes(me?.role);
const daysOf = (l) => HALF[l.type] ?? Number(l.days ?? (l.hours || 0) / 8);
function fmtD(d) { return `${Math.round(d * 10) / 10}일`; }

// 연차 사용기한 = 다음 입사기념일 하루 전 (예: 입사 2025-02-05 → 2027-02-04)
const dayBefore = (d) => { const x = new Date(d); x.setDate(x.getDate() - 1); return ymd(x); };
const ddayOf = (s) => { const t = new Date(); t.setHours(0, 0, 0, 0); return Math.round((parseD(s) - t) / 86400000); };
const ddayCls = (n) => n <= 30 ? 'dd-red' : n <= 60 ? 'dd-yellow' : '';
const ddayTxt = (n) => n > 0 ? `D-${n}` : n === 0 ? 'D-DAY' : `D+${-n}`;
// 연차 대상 아님: 직원 명부에서 체크했거나, 대표원장
const noPay = (u, titleMap = {}) => u.noPay === true || (u.noPay === undefined && /대표원장/.test(`${u.job || ''} ${titleMap[u.name] || ''}`));   // 급여 관리에서 빼기
// 파트타임(예: 소독사 2시간 근무): 연차·비번·오버타임이 없어요. 그 메뉴가 안 보이고, 근무표·연차·오버타임 명단에서 빠져요
const isPart = (u) => u?.partTime === true;
const PART_HIDE = ['work:offreq', 'work:leave', 'work:ot'];
const noLeave = (u, titleMap = {}) => isPart(u) || u.noLeave === true || (u.noLeave === undefined && /대표원장/.test(`${u.job || ''} ${titleMap[u.name] || ''}`));

// 근로기준법 기준 연차 (입사일 기준, 출근율 80% 이상 가정)
// - 입사 1년 미만: 1개월 개근마다 1일 (최대 11일)
// - 1년 이상: 15일, 3년차부터 2년마다 1일 가산 (최대 25일)
function leavePeriod(hireDate, today = new Date()) {
  if (!hireDate) return null;
  const h = parseD(hireDate);
  let years = today.getFullYear() - h.getFullYear();
  const anniv = new Date(today.getFullYear(), h.getMonth(), h.getDate());
  if (today < anniv) years--;
  // 입사일이 아직 안 된 직원: 연차는 0일, 사용기한은 입사 1년이 되는 날 하루 전
  if (years < 0) { const e1 = new Date(h); e1.setFullYear(e1.getFullYear() + 1); return { start: hireDate, end: ymd(e1), last: dayBefore(e1), days: 0, label: '입사 전', next: null }; }
  if (years < 1) {
    let months = (today.getFullYear() - h.getFullYear()) * 12 + today.getMonth() - h.getMonth();
    if (today.getDate() < h.getDate()) months--;
    months = Math.max(0, Math.min(11, months));
    const end = new Date(h); end.setFullYear(end.getFullYear() + 1);
    const next = new Date(h); next.setMonth(h.getMonth() + months + 1);
    return { start: hireDate, end: ymd(end), last: dayBefore(end), days: months, label: `입사 1년 미만 · 근속 ${months}개월`,
      next: months < 11 ? `다음 연차 발생일 ${ymd(next)} (+1일)` : `1년이 되는 ${ymd(end)}에 15일 발생` };
  }
  const start = new Date(h); start.setFullYear(h.getFullYear() + years);
  const end = new Date(start); end.setFullYear(end.getFullYear() + 1);
  const days = Math.min(25, 15 + Math.floor((years - 1) / 2));
  const nextDays = Math.min(25, 15 + Math.floor(years / 2));
  return { start: ymd(start), end: ymd(end), last: dayBefore(end), days, label: `근속 ${years}년 (${years + 1}년차)`,
    next: `${ymd(end)}에 ${nextDays}일 새로 발생` };
}
// 남은 연차는 어느 화면에서나 이 함수 하나로 계산해요:
// 잔여 = 부여 − 사용(승인) − 승인 대기(신청 중). 연차에서 빠지는지는 신청할 때 저장한 deduct를 먼저 봐요(예전 종류 이름도 맞게)
const deductOf = (l) => (typeof l.deduct === 'boolean' ? l.deduct : isDeduct(l.type));
function balanceOf(user, leaves) {
  const p = leavePeriod(user.hireDate);
  const adj = Number(user.annualAdjust || 0);
  const inP = (l) => !p || (l.start >= p.start && l.start < p.end);
  const mine = leaves.filter((l) => l.uid === user.uid && inP(l));
  const approved = mine.filter((l) => l.status === '승인');
  const inPeriod = approved.filter(deductOf);
  const kinds = { '종일': { h: 0, n: 0 }, '오전반차': { h: 0, n: 0 }, '오후반차': { h: 0, n: 0 } };
  inPeriod.forEach((l) => { const k = kinds[LEAVE_TYPES[l.type] || '종일']; k.h += daysOf(l); k.n++; });
  const others = {}; approved.filter((l) => !deductOf(l)).forEach((l) => { const o = (others[l.type] ||= { h: 0, n: 0 }); o.h += daysOf(l); o.n++; });
  const used = inPeriod.reduce((s, l) => s + daysOf(l), 0);
  const waiting = mine.filter((l) => l.status === '대기');
  const pendDays = waiting.filter(deductOf).reduce((s, l) => s + daysOf(l), 0);
  const total = (p?.days || 0) + adj;
  return { total, used, pendDays, leftOk: total - used, left: total - used - pendDays, period: p, kinds, others, pending: waiting.length };
}
function countDays(start, end, type) {
  if (HALF[type]) return HALF[type];
  let n = 0;
  for (let d = parseD(start); d <= parseD(end); d.setDate(d.getDate() + 1)) if (d.getDay() !== 0) n++;
  return n;
}
async function loadLeaves() {
  const col = collection(db, 'leaves');
  const q = canApprove() ? col : query(col, where('uid', '==', me.uid));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => b.start.localeCompare(a.start));
}
// 근무표 변경 내역: schedules/_log_{달} 에 바뀐 칸을 남겨요 (관리자·총괄실장 근무표 아래에 보여요)
async function logSched(month, before, after, people, how) {
  const nm = (uid) => (people || []).find((p) => p.uid === uid)?.name || '';
  const ch = [];
  new Set([...Object.keys(before || {}), ...Object.keys(after || {})]).forEach((uid) => {
    new Set([...Object.keys(before?.[uid] || {}), ...Object.keys(after?.[uid] || {})]).forEach((d) => {
      const b = codeOf(before?.[uid]?.[d] || ''), a = codeOf(after?.[uid]?.[d] || '');
      if (b !== a) ch.push({ d: Number(d), n: nm(uid), from: b, to: a });
    });
  });
  if (!ch.length) return;
  ch.sort((x, y) => x.d - y.d || x.n.localeCompare(y.n, 'ko'));
  const ref = doc(db, 'schedules', '_log_' + month);
  const cur = (await getDoc(ref).catch(() => null))?.data()?.items || [];
  await setDoc(ref, { items: [...cur, { at: new Date().toISOString(), by: me.name || '', how, ch: ch.slice(0, 200) }].slice(-300) }).catch((e) => console.warn('근무표 내역', e));
}
const cloneCells = (c) => JSON.parse(JSON.stringify(c || {}));
// 승인된 연차를 근무표에 반영 (code가 null이면 지움)
async function stampLeave(l, code) {
  const byMonth = {};
  const days = HALF[l.type] ? [l.start] : [];
  if (!days.length) for (let d = parseD(l.start); d <= parseD(l.end); d.setDate(d.getDate() + 1)) if (d.getDay() !== 0) days.push(ymd(d));
  days.forEach((s) => { (byMonth[s.slice(0, 7)] ||= []).push(Number(s.slice(8))); });
  // 같은 날 근무표에서 직접 넣어 둔 '근무표 입력' 연차가 있으면 겹치지 않게 지워요 (이제 신청 연차로 셈)
  if (code && l.source !== 'schedule' && canApprove()) {
    const dup = (await getDocs(query(collection(db, 'leaves'), where('uid', '==', l.uid)))).docs.filter((d) => d.data().source === 'schedule' && days.includes(d.data().start));
    for (const d of dup) await deleteDoc(d.ref);
  }
  for (const [month, ds] of Object.entries(byMonth)) {
    const ref = doc(db, 'schedules', month);
    const snap = await getDoc(ref);
    const data = snap.exists() ? snap.data() : { people: [], cells: {} };
    data.cells ||= {}; data.cells[l.uid] ||= {}; data.people ||= [];
    const before = cloneCells(data.cells);
    ds.forEach((d) => { if (code) data.cells[l.uid][d] = code; else delete data.cells[l.uid][d]; });
    if (!data.people.some((p) => p.uid === l.uid)) data.people.push({ uid: l.uid, name: l.name, team: l.team || '' });
    await setDoc(ref, data);
    await logSched(month, before, data.cells, data.people, code ? '연차 승인' : '연차 취소');
  }
}
// 근무표에 원장·실장이 직접 넣은 연차·반차를 연차 사용 기록(leaves)과 맞춰요.
// - 근무표에 연차 칸이 있는데 그 날을 덮는 승인된 연차가 없으면 → '근무표 입력' 연차를 하나 만들어요(하루 1건)
// - 근무표에서 지웠거나 다른 종류로 바꾼 칸의 '근무표 입력' 연차는 지워요
// - 신청해서 승인된 연차는 건드리지 않아요 (취소는 연차 승인 화면에서)
const SCHED_LV = { '연차': ['연차', 1], '오전반차': ['오전반차', 0.4], '오후반차': ['오후반차', 0.6], '반차': ['반차', 0.5] };
async function syncSchedLeaves(month, data) {
  if (!canApprove()) return { add: 0, del: 0, kept: 0 };
  const from = new Date(month + '-01T00:00:00'); from.setDate(from.getDate() - 40);
  const snap = await getDocs(query(collection(db, 'leaves'), where('start', '>=', ymd(from)), where('start', '<=', month + '-31')));
  const all = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const mine = all.filter((l) => l.source === 'schedule' && l.start.startsWith(month));
  const covered = (uid, ds, code) => all.some((l) => l.source !== 'schedule' && l.uid === uid && l.status === '승인' && l.start <= ds && (l.end || l.start) >= ds && stampCode(l) === code);
  let add = 0, del = 0, kept = 0;
  const want = {};   // key uid|date → code
  Object.entries(data.cells || {}).forEach(([uid, days]) => Object.entries(days || {}).forEach(([d, c]) => { const code = codeOf(c); if (SCHED_LV[code]) want[`${uid}|${month}-${pad(+d)}`] = code; }));
  for (const l of mine) {   // 지웠거나 바뀐 칸
    const k = `${l.uid}|${l.start}`;
    if (want[k] === stampCode(l)) { delete want[k]; continue; }
    await deleteDoc(doc(db, 'leaves', l.id)); del++;
  }
  // 신청 연차인데 근무표에서 지운 칸은 알려만 줘요
  all.filter((l) => l.source !== 'schedule' && l.status === '승인' && SCHED_LV[stampCode(l)]).forEach((l) => {
    const days = HALF[l.type] ? [l.start] : []; if (!days.length) for (let d = parseD(l.start); d <= parseD(l.end || l.start); d.setDate(d.getDate() + 1)) if (d.getDay() !== 0) days.push(ymd(d));
    days.filter((ds) => ds.startsWith(month)).forEach((ds) => { if (codeOf(data.cells?.[l.uid]?.[+ds.slice(8)]) !== stampCode(l)) kept++; });
  });
  for (const [k, code] of Object.entries(want)) {
    const [uid, ds] = k.split('|');
    if (covered(uid, ds, code)) continue;
    const pp = (data.people || []).find((x) => x.uid === uid) || {};
    const [type, days] = SCHED_LV[code];
    await addDoc(collection(db, 'leaves'), { uid, name: pp.name || '', team: pp.team || '', type, start: ds, end: ds, days, deduct: true, reason: '근무표 입력',
      status: '승인', source: 'schedule', files: 0, createdAt: serverTimestamp(), createdBy: me.name, decidedBy: me.name });
    add++;
  }
  return { add, del, kept };
}
const syncMsg = (r) => [r.add ? `연차 기록 ${r.add}건 추가` : '', r.del ? `${r.del}건 정리` : '', r.kept ? `⚠️ 신청으로 승인된 연차 ${r.kept}일은 근무표에서 지워도 남아 있어요(연차 승인 화면에서 취소)` : ''].filter(Boolean).join(' · ');
const stampCode = (l) => ({ '종일': '연차', '오전반차': '오전반차', '오후반차': '오후반차' })[LEAVE_TYPES[l.type]] || l.type;

async function renderWork() {
  const tab = sub?.tab || 'schedule';
  if (tab === 'leave') return renderMyLeave();
  if (PART_HIDE.includes('work:' + tab) && isPart(me)) return shell('<section class="card"><p class="muted">파트타임 근무는 연차·비번·오버타임을 쓰지 않아요.</p></section>');
  if (tab === 'ot' && !isCommon()) return renderMyOT();
  if (tab === 'otall' && canApprove()) return renderOTAll();
  if (tab === 'all' && canApprove()) return renderLeaveAll();
  if (tab === 'offreq' && !isCommon()) return renderOffReq();
  return renderSchedule();
}

// 우리 치과 연차·근무표 확정 기준 (근무표 신청·내 연차 화면에 보여 줘요)
// 지금 단계 (희망 휴무 신청 D-day 등)
function scheduleStage() {
  const t = new Date(), d = t.getDate(), nx = new Date(t.getFullYear(), t.getMonth() + 1, 1), nm = nx.getMonth() + 1, cm = t.getMonth() + 1;
  return d <= 15 ? `<b>${nm}월 희망 휴무 신청 기간</b> · ${cm}/15까지 <span class="ddTag ${15 - d <= 3 ? 'dd-red' : 'dd-yellow'}">${15 - d === 0 ? '오늘 마감' : 'D-' + (15 - d)}</span>`
    : d <= 18 ? `<b>${nm}월 근무표 조율 중</b> (총괄실장 일괄 조율, ${cm}/16~18)` : d <= 20 ? `<b>${nm}월 근무표 작성·검증 중</b> · ${cm}/20 최종 공지` : `<b>${nm}월 근무표 확정</b> · 변경은 총괄실장에게 개별 요청`;
}
function scheduleRulesHtml(withStage = true) {
  const step = (n, title, body) => `<li><b>${n}. ${title}</b><div>${body}</div></li>`;
  return `<section class="card ruleBox"><div class="row between"><h3>📋 연차·근무표 확정 기준</h3>${withStage ? `<span class="sm">${scheduleStage()}</span>` : ''}</div>
    <ol class="ruleSteps">
      ${step(1, '매월 15일까지 · 희망 휴무 신청', '다음 달 연차와 OFF 희망일을 입력해요. 다른 직원이 신청한 날짜에도 자유롭게 신청할 수 있어요. <b>신청 순서가 휴무의 우선권을 뜻하지는 않아요.</b> 직원 간 사전 교환이나 양보는 요구하지 않아요.')}
      ${step(2, '16~18일 · 총괄실장 일괄 조율', `총괄실장이 아래 기준을 종합적으로 보고 전체 휴무 일정을 조율해요.
        <ul><li>원장 출근·오프 인원에 따른 진료실 적정 인력</li><li>진료실·데스크별 필수 인원과 업무 공백</li><li>연차 인력 구성과 업무 숙련도</li><li>토요일·공휴일 전후 휴무 기회의 형평성</li><li>개인별 휴무 사용 현황과 전체 진료 일정</li></ul>
        신청이 겹치면 신청 순서나 직급만으로 우선순위를 정하지 않고, 필요하면 해당 직원과 개별로 협의해요.`)}
      ${step(3, '19~20일 · 근무표 작성·검증', '총괄실장이 전체 근무표를 작성하고 진료 인원, 업무별 공백, 연속 근무와 휴무 배치를 최종 점검해요. 필요한 경우 해당 직원에게만 개별로 확인해요.')}
      ${step(4, '매월 20일 · 최종 근무표 공지', '확정된 OFF와 전체 근무 배치를 공유해요. 확정 뒤에는 단순 선호 변경이나 직원 간 비교를 이유로 전체 근무표를 다시 조율하지 않아요. 불가피한 일정 변경은 총괄실장에게 개별로 요청하고, 법정 연차휴가는 관련 법령에 따라 처리해요.')}
    </ol></section>`;
}

// ---------- 근무표 신청 (비번) ----------
// offReqs/{YYYY-MM}__{uid}: { month, uid, name, days: { "7": '대기'|'승인'|'반려' }, pending: 대기 수 }
// 승인되면 근무표(schedules)에 '비번'으로 들어가요. 근무표에는 승인된 것만 보여요
async function renderOffReq() {
  const now = new Date(); const nx = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  // 승인하는 사람이 달을 정하지 않고 들어오면(알림·처리할 일) 승인 대기가 있는 가장 빠른 달을 바로 열어요
  let pendMonth = '';
  if (!sub?.month && canApprove()) { const ps = await getDocs(query(collection(db, 'offReqs'), where('pending', '>', 0))).catch(() => null); pendMonth = (ps?.docs || []).map((d) => d.data().month).filter(Boolean).sort()[0] || ''; }
  const month = sub?.month || pendMonth || `${nx.getFullYear()}-${pad(nx.getMonth() + 1)}`;
  const [y, m] = month.split('-').map(Number); const last = new Date(y, m, 0).getDate();
  const shift = (k) => { const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const [ss, rs] = await Promise.all([getDoc(doc(db, 'schedules', month)), getDocs(query(collection(db, 'offReqs'), where('month', '==', month)))]);
  const sch = ss.exists() ? ss.data() : { people: [], cells: {}, holidays: {} }; sch.cells ||= {}; sch.people ||= []; sch.holidays ||= {};
  const reqs = rs.docs.map((d) => ({ id: d.id, ...d.data() }));
  const orgO = await loadOrg(); const look = personLook(orgO); const pcOf = look.cls;
  const gsnap = await getDoc(doc(db, 'settings', 'leaveGroups')).catch(() => null);
  const groups = gsnap?.exists() ? (gsnap.data().groups || []) : [];
  const boss0 = canApprove();
  const lvAll = boss0 && groups.length ? (await loadLeaves()).filter((l) => ['승인', '대기'].includes(l.status) && l.start <= `${month}-31` && (l.end || l.start) >= `${month}-01`) : [];
  // 업무 겹침 묶음: 그날 같은 묶음 사람이 비번(승인·신청)이나 휴가(승인·신청)인지
  const groupClash = (uid, d) => { const ds = `${month}-${pad(d)}`, out = [];
    groups.filter((g) => (g.uids || []).includes(uid)).forEach((g) => g.uids.filter((u) => u !== uid).forEach((u) => {
      const who = sch.people.find((p) => p.uid === u)?.name || reqs.find((r) => r.uid === u)?.name || lvAll.find((l) => l.uid === u)?.name || '';
      const c = codeOf(sch.cells[u]?.[d]);
      if (c) out.push(`${g.name}: ${who} ${c}`);
      else if (reqs.find((r) => r.uid === u && r.days?.[d] === '대기')) out.push(`${g.name}: ${who} 비번 신청 중`);
      else { const l = lvAll.find((x) => x.uid === u && x.status === '대기' && x.start <= ds && (x.end || x.start) >= ds); if (l) out.push(`${g.name}: ${who} ${l.type} 신청 중`); }
    }));
    return [...new Set(out)]; };
  const mine = reqs.find((r) => r.uid === me.uid) || { id: `${month}__${me.uid}`, month, uid: me.uid, name: me.name, days: {} };
  const boss = canApprove();
  const hol = (d) => sch.holidays[d] || HOLIDAYS[`${month}-${pad(d)}`] || '';
  const nm = (uid) => sch.people.find((p) => p.uid === uid)?.name || reqs.find((r) => r.uid === uid)?.name || '?';
  const first = new Date(y, m - 1, 1).getDay(); const cells = [];
  for (let i = 0; i < first; i++) cells.push(null); for (let d = 1; d <= last; d++) cells.push(d); while (cells.length % 7) cells.push(null);
  const dayHtml = (d) => {
    if (!d) return '<td class="cd out"></td>';
    const dw = new Date(y, m - 1, d).getDay(), h = hol(d), closed = dw === 0 || !!h;
    const lines = LINES.map(([label, codes]) => { const ns = Object.keys(sch.cells).filter((u) => codes.includes(codeOf(sch.cells[u]?.[d]))).sort((a, b) => look.byName(nm(a), nm(b)));
      return ns.length ? `<div class="ln l-${label}"><span>${label}</span>${ns.map((u) => `<em class="${u === me.uid ? 'mine' : ''} ${pcOf(nm(u))}">${esc(nm(u))}${SUFFIX[codeOf(sch.cells[u]?.[d])] || ''}</em>`).join('')}</div>` : ''; }).join('');
    const waits = reqs.filter((r) => r.days?.[d] === '대기').sort((a, b) => look.byName(a.name, b.name));
    const my = mine.days?.[d];
    return `<td class="cd ${dw === 0 ? 'sun' : dw === 6 ? 'sat' : ''} ${h ? 'hol' : ''} ${closed ? '' : 'pick'} ${my === '대기' ? 'myWait' : ''}" data-day="${d}">
      <div class="dn"><b>${d}</b>${h ? `<small>${esc(h)}</small>` : ''}</div>${closed && !lines ? '<div class="muted sm closed">휴진</div>' : lines}
      ${waits.length ? `<div class="ln l-wait"><span>신청</span>${waits.map((r) => `<em class="wt ${r.uid === me.uid ? 'mine' : ''} ${pcOf(r.name)}">${esc(r.name)}</em>`).join('')}</div>` : ''}
      ${my === '반려' ? '<div class="sm neg">내 신청 반려</div>' : ''}</td>`;
  };
  const pend = reqs.filter((r) => Object.values(r.days || {}).includes('대기'));
  shell(`
    <div class="row between"><div><p class="eyebrow">OFF REQUEST</p><h1>📝 비번 신청</h1></div></div>
    <div class="row between month"><button id="prev" class="ghost">◀</button><b>${y}년 ${m}월</b><button id="next" class="ghost">▶</button></div>
    <p class="muted sm">날짜를 누르면 그날 <b>내 비번</b>을 신청하고, 다시 누르면 취소돼요. 비번은 <b>한 주(월~토)에 1개</b>까지예요. 점선 칸은 다른 사람이 신청 중인 비번이라 겹치는지 미리 볼 수 있어요. 승인되면 근무표에 들어가요.</p>
    ${boss && pend.length ? `<section class="card warn"><h2>승인 대기 (${pend.reduce((s2, r) => s2 + Object.values(r.days).filter((v) => v === '대기').length, 0)}일)</h2>
      ${pend.map((r) => { const ds = Object.entries(r.days).filter(([, v]) => v === '대기').map(([d]) => +d).sort((a, b) => a - b);
        const gw = ds.map((d) => ({ d, w: groupClash(r.uid, d) })).filter((x) => x.w.length);
        return `<div class="offRow"><b>${esc(r.name)}</b><span class="row">${ds.map((d) => { const clash = reqs.some((o) => o.uid !== r.uid && o.days?.[d] === '대기') || Object.keys(sch.cells).some((u) => u !== r.uid && codeOf(sch.cells[u]?.[d]));
          return `<span class="offDay ${clash ? 'clash' : ''}" title="${clash ? '같은 날 쉬는 사람이 있어요' : ''}">${m}/${d}(${'일월화수목금토'[new Date(y, m - 1, d).getDay()]}) <button class="ghost sm" data-oa="${r.id}:${d}">승인</button><button class="ghost sm" data-or="${r.id}:${d}">반려</button></span>`; }).join('')}</span>
          <button class="primary sm" data-oall="${r.id}">모두 승인</button></div>
          ${gw.length ? `<div class="lvWarn">⚠️ 업무가 겹쳐요: ${gw.map((x) => `${m}/${x.d} — ${x.w.map(esc).join(', ')}`).join(' · ')}</div>` : ''}`; }).join('')}
      <p class="muted sm">빨간 테두리 날짜는 같은 날 이미 쉬거나 신청한 사람이 있는 날이에요.</p></section>` : ''}
    <div class="calWrap"><table class="cal"><tr>${'일월화수목금토'.split('').map((w, i) => `<th class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</th>`).join('')}</tr>
      ${Array.from({ length: cells.length / 7 }, (_, w) => `<tr>${cells.slice(w * 7, w * 7 + 7).map(dayHtml).join('')}</tr>`).join('')}</table></div>
    <div class="legend sm"><span class="ln l-비번"><span>비번</span></span> 승인된 비번 <span class="ln l-연차"><span>연차</span></span> 승인된 휴가 <span class="ln l-wait"><span>신청</span></span> 승인 대기 · <em class="mine">내 이름</em></div>
    <section class="card"><div class="row between"><h3>내 신청 (${m}월)</h3><span class="sm">${scheduleStage()}</span></div><p>${Object.entries(mine.days || {}).sort((a, b) => a[0] - b[0]).map(([d, v]) => `<span class="offDay ${v === '승인' ? 'ok' : v === '반려' ? 'no' : ''}">${m}/${d} ${v}</span>`).join(' ') || '<span class="muted">아직 없어요.</span>'}</p></section>
    ${scheduleRulesHtml(false)}`);
  document.getElementById('prev').onclick = () => go('work', { tab: 'offreq', month: shift(-1) });
  document.getElementById('next').onclick = () => go('work', { tab: 'offreq', month: shift(1) });
  const saveReq = async (r) => { const pending = Object.values(r.days).filter((v) => v === '대기').length;
    await setDoc(doc(db, 'offReqs', r.id), { month, uid: r.uid, name: r.name, days: r.days, pending, updatedAt: serverTimestamp() });
    // 여러 날을 연달아 고를 수 있어서 15초 모았다가 한 번에 알려요
    if (r.uid === me.uid && pending) { clearTimeout(offPushT); offPushId = r.id; offPushT = setTimeout(flushOffPush, 15000); } };
  $app.querySelectorAll('td.pick').forEach((td) => td.onclick = async () => {
    const d = td.dataset.day; const cur = mine.days?.[d]; const sc = codeOf(sch.cells[me.uid]?.[d]);
    if (cur === '승인' || sc) return toast(sc ? `이미 근무표에 ${sc}(으)로 들어가 있어요. 바꾸려면 총괄실장님께 말씀해 주세요` : '이미 승인된 날이에요');
    if (cur !== '대기') {   // 비번은 한 주(월~토)에 1개까지 — 신청 중 + 승인(근무표의 비번)을 같이 셈
      const day0 = new Date(y, m - 1, +d); const mon = new Date(day0); mon.setDate(day0.getDate() - ((day0.getDay() + 6) % 7));
      const week = Array.from({ length: 6 }, (_, i) => { const x = new Date(mon); x.setDate(mon.getDate() + i); return x; });
      const other = {};
      for (const x of week) { const mo = `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; if (mo === month || other[mo]) continue;
        const [s2, r2] = await Promise.all([getDoc(doc(db, 'schedules', mo)).catch(() => null), getDoc(doc(db, 'offReqs', `${mo}__${me.uid}`)).catch(() => null)]);
        other[mo] = { cells: s2?.exists() ? (s2.data().cells?.[me.uid] || {}) : {}, days: r2?.exists() ? (r2.data().days || {}) : {} }; }
      const taken = week.filter((x) => { const mo = `${x.getFullYear()}-${pad(x.getMonth() + 1)}`, dd = String(x.getDate());
        const src = mo === month ? { cells: sch.cells[me.uid] || {}, days: mine.days || {} } : other[mo];
        return isOff(codeOf(src.cells[dd])) || ['대기', '승인'].includes(src.days[dd]); });
      if (taken.length) { const t = taken[0]; return alert(`비번은 한 주(월~토)에 1개만 신청할 수 있어요.\n이번 주에는 ${t.getMonth() + 1}/${t.getDate()}에 이미 비번이 있어요. 바꾸려면 그 날을 먼저 눌러 취소해 주세요.`); }
    }
    if (cur !== '대기') { const w = groupClash(me.uid, +d); if (w.length && !confirm(`업무가 겹치는 사람이 그날 쉬어요.\n${w.join('\n')}\n\n그래도 신청할까요? (승인할 때 확인돼요)`)) return; }
    const days = { ...(mine.days || {}) }; if (cur === '대기') delete days[d]; else days[d] = '대기';
    try { await saveReq({ ...mine, days }); hcache = null; toast(cur === '대기' ? '신청을 취소했어요' : `${m}/${d} 비번을 신청했어요`); go('work', { tab: 'offreq', month }); }
    catch (e) { alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
  const decide = async (id, ds, ok) => {
    const r = reqs.find((x) => x.id === id); const days = { ...r.days }; ds.forEach((d) => { days[d] = ok ? '승인' : '반려'; });
    if (ok) { // 근무표에 비번 넣기
      const ref = doc(db, 'schedules', month); const cur = (await getDoc(ref)).data() || { people: [], cells: {}, holidays: {} };
      cur.people ||= []; cur.cells ||= {}; if (!cur.people.some((p) => p.uid === r.uid)) cur.people.push({ uid: r.uid, name: r.name, team: '' });
      const before = cloneCells(cur.cells);
      cur.cells[r.uid] = { ...(cur.cells[r.uid] || {}) }; ds.forEach((d) => { cur.cells[r.uid][d] = '비번'; });
      await setDoc(ref, { ...cur, updatedAt: serverTimestamp(), updatedBy: me.name });
      await logSched(month, before, cur.cells, cur.people, '비번 승인');
    }
    await saveReq({ ...r, days }); hcache = null; toast(ok ? '승인했어요 · 근무표에 넣었어요' : '반려했어요'); go('work', { tab: 'offreq', month });
  };
  $app.querySelectorAll('[data-oa]').forEach((b) => b.onclick = () => { const [id, d] = b.dataset.oa.split(':'); decide(id, [d], true); });
  $app.querySelectorAll('[data-or]').forEach((b) => b.onclick = () => { const [id, d] = b.dataset.or.split(':'); decide(id, [d], false); });
  $app.querySelectorAll('[data-oall]').forEach((b) => b.onclick = () => { const r = reqs.find((x) => x.id === b.dataset.oall); decide(r.id, Object.entries(r.days).filter(([, v]) => v === '대기').map(([d]) => d), true); });
}

// 연차 대시보드 (한 사람)
function leaveDash(user, leaves) {
  const b = balanceOf(user, leaves);
  const k = b.kinds;
  const sum = b.used || 1;
  const pct = (h) => (h / sum * 100).toFixed(1) + '%';
  return `
    ${b.period ? (() => { const n = ddayOf(b.period.last); return `
      <div class="leftBanner ${ddayCls(n)}">
        <div><small>남은 연차${b.pendDays ? ' (대기 포함)' : ''}</small><b>${fmtD(b.left)}</b></div>
        <div><small>사용기한</small><b>${b.period.last}</b><span class="ddTag">${ddayTxt(n)}</span></div>
        <div class="sm">${n <= 60 ? '⏰ 사용기한이 얼마 남지 않았어요. 남은 연차를 계획해 주세요.' : '남은 연차는 사용기한까지 사용해 주세요.'}</div>
      </div>
      <p class="muted sm">${b.period.label} · 연차 기간 ${b.period.start} ~ ${b.period.last}${b.period.next ? ' · ' + b.period.next : ''}</p>`; })()
      : '<p class="msg">입사일이 등록되지 않아 연차를 계산할 수 없어요. 직원 명부에서 입사일을 넣어 주세요.</p>'}
    <div class="kpis">
      <div class="kpi"><span>부여</span><b>${fmtD(b.total)}</b>${Number(user.annualAdjust || 0) ? `<small>조정 ${user.annualAdjust > 0 ? '+' : ''}${user.annualAdjust}일 포함</small>` : ''}</div>
      <div class="kpi"><span>사용 (승인)</span><b>${fmtD(b.used)}</b></div>
      <div class="kpi"><span>승인 대기</span><b>${fmtD(b.pendDays)}</b><small>${b.pending}건</small></div>
      <div class="kpi"><span>잔여</span><b class="${b.left < 0 ? 'neg' : 'accent'}">${fmtD(b.left)}</b><small>부여 − 사용 − 대기</small></div>
    </div>
    <section class="card">
      <div class="row between"><div><h2>사용 형태별 합계</h2><p class="muted sm">승인된 신청을 연차 차감량으로 환산했어요. (오전반차 0.4일 · 오후반차 0.6일)</p></div>
        <div class="right"><small class="muted">총합</small><div class="bigNum">${fmtD(b.used)}</div></div></div>
      <div class="kinds">
        <div><span class="ki k1">📅</span> 종일<b>${fmtD(k['종일'].h)}</b><small>${k['종일'].n}회</small></div>
        <div><span class="ki k2">🌅</span> 오전반차<b>${fmtD(k['오전반차'].h)}</b><small>${k['오전반차'].n}회 × 0.4일</small></div>
        <div><span class="ki k3">🌇</span> 오후반차<b>${fmtD(k['오후반차'].h)}</b><small>${k['오후반차'].n}회 × 0.6일</small></div>
      </div>
      <div class="bar">${b.used ? `<i class="b1" style="width:${pct(k['종일'].h)}"></i><i class="b2" style="width:${pct(k['오전반차'].h)}"></i><i class="b3" style="width:${pct(k['오후반차'].h)}"></i>` : ''}</div>
      ${Object.keys(b.others).length ? `<p class="sm" style="margin-top:.8rem"><b>연차 차감 없는 휴가</b> · ${Object.entries(b.others).map(([t, o]) => `${esc(t)} ${fmtD(o.h)} (${o.n}회)`).join(' · ')}</p>` : ''}
    </section>`;
}
function leaveRow(l, actions = '', files = null) {
  const when = l.start + (l.end && l.end !== l.start ? ' ~ ' + l.end : '');
  return `<div class="lv">
    <div><b>${esc(l.name)}</b> <span class="muted sm"><span class="tag ${deductOf(l) ? '' : 'gray'}">${esc(l.type)}</span> ${when} · ${fmtD(daysOf(l))}${deductOf(l) ? '' : ' (차감 없음)'}</span>
      ${l.reason ? `<div class="sm muted">${esc(l.reason)}</div>` : ''}${files?.[l.id] ? `<div class="sm">${fileLinks(files[l.id])}</div>` : ''}</div>
    <div class="row"><span class="tag ${l.status === '승인' ? '' : 'gray'}">${l.status}</span>${actions}</div></div>`;
}
function bindLeaveActions(leaves, back) {
  const find = (id) => leaves.find((l) => l.id === id);
  $app.querySelectorAll('[data-ok]').forEach((b) => b.onclick = async () => {
    const l = find(b.dataset.ok); b.disabled = true;
    await updateDoc(doc(db, 'leaves', l.id), { status: '승인', decidedBy: me.name });
    await stampLeave(l, stampCode(l));
    toast('승인하고 근무표에 반영했어요'); back();
  });
  $app.querySelectorAll('[data-no]').forEach((b) => b.onclick = async () => {
    await updateDoc(doc(db, 'leaves', b.dataset.no), { status: '반려', decidedBy: me.name });
    toast('반려했어요'); back();
  });
  $app.querySelectorAll('[data-undo]').forEach((b) => b.onclick = async () => {
    if (!confirm('승인을 취소할까요? 근무표에서도 지워져요.')) return;
    const l = find(b.dataset.undo);
    await updateDoc(doc(db, 'leaves', l.id), { status: '반려', decidedBy: me.name });
    await stampLeave(l, null);
    toast('승인을 취소했어요'); back();
  });
  $app.querySelectorAll('[data-cancel]').forEach((b) => b.onclick = async () => {
    if (!confirm('신청을 취소할까요? 첨부한 파일도 함께 지워져요.')) return;
    const fm = await loadLeaveFiles();
    for (const f of fm[b.dataset.cancel] || []) await deleteLeaveFile(f);
    await deleteDoc(doc(db, 'leaves', b.dataset.cancel)); toast('취소했어요'); back();
  });
}
const approverActions = (l) => l.status === '대기' ? `<button data-ok="${l.id}" class="primary sm">승인</button><button data-no="${l.id}" class="ghost sm">반려</button>`
  : l.status === '승인' ? `<button data-undo="${l.id}" class="ghost sm danger">승인 취소</button>` : '';

// ---------- 휴가 구분 · 신청서 · 첨부파일 ----------
const LEAVE_KINDS = ['연차', '오전반차', '오후반차', '무급', '군소집훈련', '여성보건', '출산전후', '출산전후(다태아)', '출산전후(미숙아)', '유산(사산)',
  '배우자출산', '육아휴직', '난임치료휴가(유급)', '난임치료휴가(무급)', '임산부 건강진단', '경조', '기타', '병가'];
// 신청할 때 고르는 구분은 단순하게: 그 밖의 휴가(병가·경조사·예비군 등)는 '기타' + 사유
const LEAVE_PICK = [['연차', '연차'], ['오전반차', '오전 반차'], ['오후반차', '오후 반차'], ['기타', '기타']];
const isDeduct = (t) => !!LEAVE_TYPES[t];   // 연차·오전반차·오후반차만 연차에서 차감
const FILE_MAX = 5 * 1024 * 1024, FILE_COUNT = 5, CHUNK = 700000;

async function loadLeaveFiles() {
  const col = collection(db, 'leaveFiles');
  const snap = await getDocs(canApprove() ? col : query(col, where('uid', '==', me.uid)));
  const map = {};
  snap.docs.forEach((d) => { const x = { id: d.id, ...d.data() }; (map[x.leaveId] ||= []).push(x); });
  return map;
}
// 파일은 카드 등록 없이 쓰도록 데이터베이스에 잘게 나눠 저장 (본인·관리자·총괄실장만 열람)
async function saveLeaveFile(leaveId, uid, file) {
  const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(file); });
  const n = Math.ceil(b64.length / CHUNK);
  const meta = await addDoc(collection(db, 'leaveFiles'), { leaveId, uid, name: file.name, type: file.type, size: file.size, chunks: n, createdAt: serverTimestamp(), by: me.name });
  for (let i = 0; i < n; i++) await setDoc(doc(db, 'leaveFiles', meta.id, 'chunks', String(i)), { d: b64.slice(i * CHUNK, (i + 1) * CHUNK) });
}
async function deleteLeaveFile(f) {
  for (let i = 0; i < (f.chunks || 0); i++) await deleteDoc(doc(db, 'leaveFiles', f.id, 'chunks', String(i))).catch(() => {});
  await deleteDoc(doc(db, 'leaveFiles', f.id));
}
async function openLeaveFile(f) {
  const w = window.open('', '_blank');
  if (w) w.document.write('<p style="font-family:sans-serif;padding:2rem">파일을 여는 중…</p>');
  const parts = [];
  for (let i = 0; i < f.chunks; i++) parts.push((await getDoc(doc(db, 'leaveFiles', f.id, 'chunks', String(i)))).data()?.d || '');
  const bin = atob(parts.join('')); const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([arr], { type: f.type || 'application/octet-stream' }));
  if (w) w.location = url; else { const a = document.createElement('a'); a.href = url; a.download = f.name; a.click(); }
}
const fileLinks = (files) => (files || []).map((f) => `<a href="#" class="fileLink" data-fid="${f.id}">📎 ${esc(f.name)}</a>`).join(' ');
function bindFileLinks(fileMap) {
  const all = Object.values(fileMap).flat();
  $app.querySelectorAll('[data-fid]').forEach((a) => a.onclick = (e) => { e.preventDefault(); openLeaveFile(all.find((f) => f.id === a.dataset.fid)); });
}

// 휴가신청서 (인쇄용)
function leaveFormDoc(v) {
  return `<div class="lform">
    <h2>휴 가 신 청 서</h2>
    <table class="slipTbl">
      <tr><th>성명</th><td>${esc(v.name)}</td><th>소속</th><td>${esc([v.dept, v.team].filter(Boolean).join(' / ') || '-')}</td></tr>
      <tr><th>직위</th><td>${esc(v.job || '-')}</td><th>휴가 구분</th><td>${esc(v.type)}</td></tr>
      <tr><th>기간</th><td colspan="3">${v.start}${v.end && v.end !== v.start ? ' ~ ' + v.end : ''} (${fmtD(v.days)})</td></tr>
      <tr><th>사유</th><td colspan="3" class="tall">${esc(v.reason || '')}</td></tr>
    </table>
    <p class="center">위와 같이 휴가를 신청합니다.</p>
    <p class="center">${v.today.replace(/-/g, '. ')}.</p>
    <p class="right">신청인 : ${esc(v.name)} (서명)</p>
    <table class="slipTbl sign"><tr><th>담당</th><th>총괄실장</th><th>대표원장</th></tr><tr><td></td><td></td><td></td></tr></table>
    <p class="center"><b>${esc(theme.clinicName)}</b></p>
  </div>`;
}

// 휴가 신청 양식 (직원: 본인 / 관리자·총괄실장: 직원 선택·즉시 승인)
function leaveFormHtml({ admin, people }) {
  const today = ymd(new Date());
  return `
    <section class="card form" id="reqCard" style="display:none">
      <h2>${admin ? '휴가 등록' : '휴가 신청'}</h2>
      ${admin ? `<div class="note" id="lnote" style="display:none">ℹ️ 이 직원은 아직 계정과 연결되어 있지 않아요. 신청·승인은 정상 처리되고, 직원 본인은 가입해서 명부와 연결된 뒤 내 연차에서 확인할 수 있어요.</div>` : ''}
      <div class="lfGrid ${admin ? 'adm' : ''}">
        ${admin ? `<label>직원<select id="lp"><option value="">선택</option>${people.map((p) => `<option value="${p.uid}">${esc(p.name)}${p.status === 'roster' ? ' (계정 미연결)' : ''}</option>`).join('')}</select></label>` : ''}
        <label>휴가 구분<select id="lt"><option value="">선택</option>${LEAVE_PICK.map(([t, l]) => `<option value="${t}">${l}${HALF[t] ? ` (${HALF[t]}일)` : ''}</option>`).join('')}</select></label>
        <label>시작일<input type="date" id="ls" value="${today}"></label>
        <label>종료일<input type="date" id="le" value="${today}"></label>
        <label>일수<input type="number" id="ld" step="0.1" min="0" value="1"></label>
      </div>
      <p class="muted sm" id="lhint"></p>
      <label>사유 <span class="muted sm">(기타는 꼭 적어 주세요 · 연차에서 빠지지 않아요)</span><input id="lr" placeholder="예: 개인 사정 / 기타: 병가, 경조사, 예비군, 출산휴가"></label>
      <b class="sm">서류 첨부 (선택)</b>
      <div class="row" style="margin:.4rem 0">
        <button id="lformBtn" class="ghost sm" disabled>📝 휴가신청서 작성</button>
        <label class="upload ghostUp sm">📎 파일 올리기<input type="file" id="lfile" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" multiple hidden></label>
      </div>
      <div id="lfiles" class="row"></div>
      <p class="muted sm">휴가 구분을 먼저 고르면 휴가신청서를 작성할 수 있어요. PDF, JPG, PNG 파일을 파일당 5MB까지, 최대 5개까지 올릴 수 있어요. 진단서 등 첨부파일은 본인과 관리자·총괄실장만 볼 수 있어요.</p>
      ${admin ? `<label class="row sm"><input type="checkbox" id="linst" checked> 즉시 승인</label>
        <div class="note sm">ℹ️ 체크를 해제하면 '대기' 상태로 등록되어 승인 대기 목록에서 따로 승인해야 해요.</div>` : ''}
      <div class="row"><button id="lsend" class="primary">휴가 신청</button><button id="closeReq" class="ghost">닫기</button></div>
    </section>`;
}
function bindLeaveForm({ admin, people, after, leaves = [] }) {
  const card = document.getElementById('reqCard');
  document.getElementById('openReq').onclick = () => { card.style.display = ''; card.scrollIntoView({ behavior: 'smooth' }); };
  document.getElementById('closeReq').onclick = () => { card.style.display = 'none'; };
  const files = [];
  const drawFiles = () => {
    document.getElementById('lfiles').innerHTML = files.map((f, i) => `<span class="tag gray">📎 ${esc(f.name)} (${(f.size / 1024 / 1024).toFixed(1)}MB) <a href="#" data-rm="${i}">✕</a></span>`).join('');
    document.querySelectorAll('[data-rm]').forEach((a) => a.onclick = (e) => { e.preventDefault(); files.splice(+a.dataset.rm, 1); drawFiles(); });
  };
  document.getElementById('lfile').onchange = (e) => {
    for (const f of e.target.files) {
      if (!/pdf|jpe?g|png/i.test(f.type + f.name)) { toast(`${f.name}: PDF, JPG, PNG만 올릴 수 있어요`); continue; }
      if (f.size > FILE_MAX) { toast(`${f.name}: 5MB를 넘어요`); continue; }
      if (files.length >= FILE_COUNT) { toast('최대 5개까지 올릴 수 있어요'); break; }
      files.push(f);
    }
    e.target.value = ''; drawFiles();
  };
  const who = () => admin ? people.find((p) => p.uid === val('lp')) : me;
  const upd = (auto = true) => {
    const t = val('lt'), half = !!HALF[t];
    document.getElementById('le').disabled = half;
    if (half) document.getElementById('le').value = val('ls');
    const s = val('ls'), e = val('le');
    if (auto && t && s && e >= s) document.getElementById('ld').value = countDays(s, e, t);
    document.getElementById('ld').disabled = half;
    document.getElementById('lformBtn').disabled = !t;
    const pb = who() ? balanceOf(who(), leaves) : null, dd = half ? HALF[t] : (Number(val('ld')) || 0);
    const after2 = pb?.period ? ` 신청하면 남는 연차: ${fmtD(pb.left - dd)}${pb.pendDays ? ` (이미 신청 중인 ${fmtD(pb.pendDays)} 포함 계산)` : ''}` : '';
    document.getElementById('lhint').textContent = !t ? '' : isDeduct(t) ? `연차에서 ${fmtD(dd)} 차감돼요.${after2}${half ? '' : ' (일요일 제외로 계산, 필요하면 일수를 고쳐 주세요)'}` : '연차에서 차감되지 않는 휴가예요. 일수는 필요하면 직접 고쳐 주세요.';
    if (admin) document.getElementById('lnote').style.display = who()?.status === 'roster' ? '' : 'none';
  };
  ['lt', 'ls', 'le'].forEach((id) => document.getElementById(id).oninput = () => upd(true));
  document.getElementById('ld').oninput = () => upd(false);
  if (admin) document.getElementById('lp').onchange = () => upd(false);
  upd(true);
  document.getElementById('lformBtn').onclick = () => {
    const p = who(); if (!p) return toast('직원을 먼저 골라 주세요');
    const v = { name: p.name, dept: p.dept, team: p.team, job: p.job, type: val('lt'), start: val('ls'), end: val('le'), days: Number(val('ld')) || 0, reason: val('lr'), today: ymd(new Date()) };
    const w = document.createElement('div'); w.className = 'modal printable';
    w.innerHTML = `<div class="modalBox">${leaveFormDoc(v)}<div class="row noprint"><button class="primary" id="pf">🖨️ 인쇄 / PDF 저장</button><button class="ghost" id="cf">닫기</button></div></div>`;
    document.body.appendChild(w);
    w.querySelector('#cf').onclick = () => w.remove();
    w.querySelector('#pf').onclick = () => { document.body.classList.add('printModal'); window.print(); document.body.classList.remove('printModal'); };
  };
  document.getElementById('lsend').onclick = async (ev) => {
    const p = who(); if (!p) return toast('직원을 골라 주세요');
    const type = val('lt'); if (!type) return toast('휴가 구분을 골라 주세요');
    if (type === '기타' && !val('lr')) return toast('기타는 사유를 적어 주세요 (예: 병가, 경조사)');
    const start = val('ls'), end = HALF[type] ? start : val('le');
    if (!start || end < start) return toast('날짜를 확인해 주세요');
    const days = HALF[type] || Number(val('ld')) || 0;
    const pb = balanceOf(p, leaves);
    if (isDeduct(type) && pb.period && pb.left - days < 0 && !confirm(`이 신청을 하면 남는 연차가 ${fmtD(pb.left - days)}가 돼요.${pb.pendDays ? `\n(승인 대기 중인 ${fmtD(pb.pendDays)} 포함)` : ''}\n그래도 신청할까요?`)) return;
    const instant = admin && document.getElementById('linst').checked;
    ev.target.disabled = true; ev.target.textContent = files.length ? '파일 올리는 중…' : '처리 중…';
    const data = { uid: p.uid, name: p.name, team: p.team || '', type, start, end, days, deduct: isDeduct(type), reason: val('lr'),
      status: instant ? '승인' : '대기', files: files.length, createdAt: serverTimestamp(), createdBy: me.name, ...(instant ? { decidedBy: me.name } : {}) };
    const ref = await addDoc(collection(db, 'leaves'), data);
    for (const f of files) await saveLeaveFile(ref.id, p.uid, f);
    if (instant) await stampLeave({ ...data, id: ref.id }, stampCode(data));
    else if (p.uid === me.uid) pushReq('leave', ref.id);
    toast(instant ? '등록하고 근무표에 반영했어요' : '신청했어요'); after();
  };
}

const DEFAULT_RULES = '';
async function rulesSection() {
  const d = await getDoc(doc(db, 'settings', 'leaveRules'));
  const text = d.exists() ? d.data().text || '' : DEFAULT_RULES;
  return { text, html: `
    <section class="card" id="rulesCard">
      <div class="row between"><h2>📖 우리 치과 연차 사용 규칙</h2>${me.role === 'admin' ? '<button id="editRules" class="ghost sm">수정</button>' : ''}</div>
      <div class="manual" id="rulesBody">${text ? esc(text) : '<span class="muted">아직 등록된 규칙이 없어요.</span>'}</div>
    </section>` };
}
function bindRules(text) {
  document.getElementById('editRules')?.addEventListener('click', () => {
    document.getElementById('rulesBody').outerHTML = `<div id="rulesBody"><textarea id="rulesText" rows="12" placeholder="예)\n1. 연차는 사용 2주 전까지 신청합니다.\n2. 같은 팀은 같은 날 2명 이상 연차를 쓸 수 없습니다.\n3. 반차는 오전 9:30~13:30 / 오후 14:30~18:30 기준입니다.">${esc(text)}</textarea>
      <div class="row"><button id="saveRules" class="primary">저장</button></div></div>`;
    document.getElementById('editRules').remove();
    document.getElementById('saveRules').onclick = async () => {
      await setDoc(doc(db, 'settings', 'leaveRules'), { text: document.getElementById('rulesText').value, updatedAt: serverTimestamp(), updatedBy: me.name });
      toast('규칙을 저장했어요'); render();
    };
  });
}

// ---------- 오버타임(초과근무) ----------
// overtime/{id}: { uid, name, team, date, month, kind: 'ot'(초과 +) | 'early'(조기퇴근 사용 −), patient, work, reason, min, status 대기|승인|반려 }
// otMonth/{YYYY-MM}__{uid}: { carry(지난달에서 넘어온 분), net(이달 승인 합계), total, choice '이월'|'수당', at }
const fmtM = (m) => { m = Math.round(m || 0); const neg = m < 0; m = Math.abs(m); const h = Math.floor(m / 60), r = m % 60; return (neg ? '−' : '') + (h ? `${h}시간` : '') + (r ? `${h ? ' ' : ''}${r}분` : h ? '' : '0분'); };
const prevMonth = (mo) => { const d = new Date(mo + '-01T00:00:00'); d.setMonth(d.getMonth() - 1); return ymd(d).slice(0, 7); };
const nextMonth = (mo) => { const d = new Date(mo + '-01T00:00:00'); d.setMonth(d.getMonth() + 1); return ymd(d).slice(0, 7); };
// 한 사람의 한 달 계산: 이월 + 초과(승인) − 조기퇴근(승인)
function otNet(list, uid, month) { return list.filter((x) => x.uid === uid && x.month === month && x.status === '승인').reduce((s, x) => s + (x.kind === 'early' ? -1 : 1) * num(x.min), 0); }
// docs: { prev: 지난달 otMonth, pp: 지지난달 otMonth } — 지난달이 확정 전이면 지금 내역으로 다시 계산해요
function otSum(list, uid, month, docs = {}) {
  const { prev, pp } = docs;
  const prevTotal = prev?.locked ? num(prev.total) : (pp?.choice === '이월' ? num(pp.total) : 0) + otNet(list, uid, prevMonth(month));
  const mine = list.filter((x) => x.uid === uid && x.month === month);
  const ok = mine.filter((x) => x.status === '승인');
  const plus = ok.filter((x) => x.kind !== 'early').reduce((s, x) => s + num(x.min), 0);
  const minus = ok.filter((x) => x.kind === 'early').reduce((s, x) => s + num(x.min), 0);
  const wait = mine.filter((x) => x.status === '대기').reduce((s, x) => s + (x.kind === 'early' ? -1 : 1) * num(x.min), 0);
  const carry = prev?.choice === '이월' ? prevTotal : 0;
  return { carry, plus, minus, wait, waitN: mine.filter((x) => x.status === '대기').length, total: carry + plus - minus, prevUndecided: !prev?.choice && prevTotal !== 0 };
}
function otForm(admin, people) {
  return `<section class="card" id="otCard" style="display:none"><div class="row between"><h2>⏱️ ${admin ? '오버타임 직접 입력' : '오버타임 신청'}</h2><button class="ghost sm" id="otClose">닫기</button></div>
    <div class="grid2">
      ${admin ? `<label>직원<select id="op"><option value="">선택</option>${people.map((p) => `<option value="${p.uid}">${esc(p.name)}</option>`).join('')}</select></label>` : ''}
      <label>구분<select id="ok"><option value="ot">초과근무 (+)</option><option value="early">조기퇴근에 사용 (−)</option></select></label>
      <label>날짜<input type="date" id="od" value="${ymd(new Date())}"></label>
      <label>초과 시간 (분)<span class="row"><input type="number" id="omin" min="1" step="1" inputmode="numeric" placeholder="예: 40" style="width:7em"> 분 <small class="muted" id="ominTxt"></small></span></label>
      <label class="otP">환자명<input id="opat" placeholder="예: 홍길동"></label>
      <label class="otP">진료내용<input id="owork" placeholder="예: #36 임플란트 식립 어시스트"></label>
    </div>
    <label>사유<textarea id="oreason" rows="2" placeholder="예: 수술이 길어져 마무리까지 진행"></textarea></label>
    ${admin ? '<label class="chk"><input type="checkbox" id="oinst" checked> 바로 승인으로 등록</label>' : ''}
    <div class="row"><button class="primary" id="osend">${admin ? '등록' : '신청하기'}</button><span class="muted sm" id="ohint"></span></div></section>`;
}
function bindOTForm({ admin, people = [], after }) {
  const card = document.getElementById('otCard');
  document.getElementById('otOpen').onclick = () => { card.style.display = ''; card.scrollIntoView({ behavior: 'smooth' }); };
  document.getElementById('otClose').onclick = () => { card.style.display = 'none'; };
  const upd = () => { const early = val('ok') === 'early'; card.querySelectorAll('.otP').forEach((x) => { x.style.display = early ? 'none' : ''; });
    document.getElementById('ohint').textContent = early ? '모은 초과 시간에서 빼요.' : '승인되면 이번 달 누적 시간에 더해져요.'; };
  document.getElementById('ok').onchange = upd; upd();
  document.getElementById('omin').oninput = () => { const m = num(val('omin')); document.getElementById('ominTxt').textContent = m >= 60 ? `= ${fmtM(m)}` : ''; };
  document.getElementById('osend').onclick = async (ev) => {
    const p = admin ? people.find((x) => x.uid === val('op')) : me; if (!p) return toast('직원을 골라 주세요');
    const kind = val('ok'), date = val('od'), min = Math.round(num(val('omin')));
    if (!date) return toast('날짜를 골라 주세요'); if (!min) return toast('시간을 골라 주세요');
    if (kind === 'ot' && !val('opat').trim() && !val('oreason').trim()) return toast('환자명이나 사유를 적어 주세요');
    const inst = admin && document.getElementById('oinst').checked;
    ev.target.disabled = true;
    try {
      const ref = await addDoc(collection(db, 'overtime'), { uid: p.uid, name: p.name, team: p.team || '', kind, date, month: date.slice(0, 7), min,
        patient: kind === 'ot' ? val('opat').trim() : '', work: kind === 'ot' ? val('owork').trim() : '', reason: val('oreason').trim(),
        status: inst ? '승인' : '대기', createdAt: serverTimestamp(), createdBy: me.name, ...(inst ? { decidedBy: me.name } : {}) });
      if (!inst && p.uid === me.uid) pushReq('ot', ref.id);
      toast(inst ? '등록했어요' : '신청했어요'); after(date.slice(0, 7));
    } catch (e) { ev.target.disabled = false; alert('저장하지 못했어요: ' + (e.code || e.message)); }
  };
}
function otRow(x, actions = '') {
  const early = x.kind === 'early';
  return `<div class="lv"><div><b>${esc(x.name)}</b> <span class="muted sm">${x.date} · <span class="tag ${early ? 'gray' : ''}">${early ? '조기퇴근 사용' : '초과근무'}</span> <b>${early ? '−' : '+'}${fmtM(x.min)}</b></span>
    ${early ? '' : `<div class="sm">${x.patient ? `환자: ${esc(x.patient)}` : ''}${x.work ? ` · ${esc(x.work)}` : ''}</div>`}${x.reason ? `<div class="sm muted">${esc(x.reason)}</div>` : ''}</div>
    <div class="row"><span class="tag ${x.status === '승인' ? '' : 'gray'}">${x.status}</span>${actions}</div></div>`;
}
const otMonthNav = (month) => `<div class="row between month"><button id="omPrev" class="ghost">◀</button><b>${month.slice(0, 4)}년 ${+month.slice(5)}월</b><button id="omNext" class="ghost">▶</button></div>`;
async function renderMyOT() {
  const month = sub?.month || ymd(new Date()).slice(0, 7);
  const md = (mo) => getDoc(doc(db, 'otMonth', `${mo}__${me.uid}`)).then((d) => (d.exists() ? d.data() : null)).catch(() => null);
  const [snap, ppDoc, prevDoc, curDoc] = await Promise.all([getDocs(query(collection(db, 'overtime'), where('uid', '==', me.uid))), md(prevMonth(prevMonth(month))), md(prevMonth(month)), md(month)]);
  const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const t = otSum(list, me.uid, month, { prev: prevDoc, pp: ppDoc });
  const rows = list.filter((x) => x.month === month).sort((a, b) => b.date.localeCompare(a.date));
  const today0 = ymd(new Date()), lastDay = ymd(new Date(+month.slice(0, 4), +month.slice(5), 0));
  const canDecide = today0 >= ymd(new Date(+month.slice(0, 4), +month.slice(5) - 1, 24)) && !curDoc?.locked;   // 24일부터 결정 가능
  shell(`
    <div class="row between"><div><p class="eyebrow">OVERTIME</p><h1>⏱️ 오버타임</h1></div><button class="primary" id="otOpen">+ 오버타임 신청</button></div>
    ${otMonthNav(month)}
    <div class="leftBanner otBanner"><div><small>${+month.slice(5)}월 누적 초과 시간</small><b>${fmtM(t.total)}</b></div>
      <div class="sm">${t.carry ? `지난달 이월 ${fmtM(t.carry)} + ` : ''}초과 ${fmtM(t.plus)}${t.minus ? ` − 조기퇴근 ${fmtM(t.minus)}` : ''}${t.waitN ? `<br>승인 대기 ${t.waitN}건 (${fmtM(t.wait)})` : ''}</div>
      <div class="sm">${curDoc?.choice ? `월말 선택: <b>${curDoc.choice === '수당' ? '💰 수당으로 받기' : '➡️ 다음 달로 이월'}</b>` : '월말에 이월할지 수당으로 받을지 정해 주세요.'}</div></div>
    ${t.prevUndecided ? `<p class="msg">⚠️ 지난달(${+prevMonth(month).slice(5)}월) 누적 시간을 아직 정하지 않았어요. <a href="#" id="goPrev">지난달로 가서 정하기</a></p>` : ''}
    ${canDecide && (t.total || curDoc?.choice) ? `<section class="card"><h2>📌 ${+month.slice(5)}월 마감: 누적 ${fmtM(t.total)}를 어떻게 할까요?</h2>
      <div class="row"><button class="${curDoc?.choice === '이월' ? 'primary' : 'ghost'}" data-oc="이월">➡️ 다음 달로 이월</button><button class="${curDoc?.choice === '수당' ? 'primary' : 'ghost'}" data-oc="수당">💰 수당으로 받기</button></div>
      <p class="muted sm">${lastDay}까지 바꿀 수 있어요. 관리자가 급여를 확정하면 바꿀 수 없어요. 승인 대기 중인 시간은 승인된 뒤 다시 계산돼요.</p></section>` : ''}
    ${otForm(false)}
    <section class="card"><h2>${+month.slice(5)}월 내역</h2>${rows.map((x) => otRow(x, x.status === '대기' ? `<button class="ghost sm" data-odel="${x.id}">취소</button>` : '')).join('') || '<p class="muted">이번 달 내역이 없어요.</p>'}</section>`);
  document.getElementById('omPrev').onclick = () => go('work', { tab: 'ot', month: prevMonth(month) });
  document.getElementById('omNext').onclick = () => go('work', { tab: 'ot', month: nextMonth(month) });
  document.getElementById('goPrev')?.addEventListener('click', (e) => { e.preventDefault(); go('work', { tab: 'ot', month: prevMonth(month) }); });
  bindOTForm({ admin: false, after: (mo) => go('work', { tab: 'ot', month: mo }) });
  $app.querySelectorAll('[data-odel]').forEach((b) => b.onclick = async () => { if (!confirm('이 신청을 취소할까요?')) return; await deleteDoc(doc(db, 'overtime', b.dataset.odel)); go('work', { tab: 'ot', month }); });
  $app.querySelectorAll('[data-oc]').forEach((b) => b.onclick = async () => {
    try { await setDoc(doc(db, 'otMonth', `${month}__${me.uid}`), { uid: me.uid, name: me.name, month, carry: t.carry, net: t.plus - t.minus, total: t.total, choice: b.dataset.oc, at: serverTimestamp() }, { merge: true });
      toast(b.dataset.oc === '수당' ? '수당으로 받기로 했어요' : '다음 달로 이월했어요'); go('work', { tab: 'ot', month }); }
    catch (e) { alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
}
async function renderOTAll() {
  const month = sub?.month || ymd(new Date()).slice(0, 7);
  const [snap, mPP, mPrev, mCur, people] = await Promise.all([getDocs(query(collection(db, 'overtime'), where('month', 'in', [month, prevMonth(month)]))),
    getDocs(query(collection(db, 'otMonth'), where('month', '==', prevMonth(prevMonth(month))))), getDocs(query(collection(db, 'otMonth'), where('month', '==', prevMonth(month)))), getDocs(query(collection(db, 'otMonth'), where('month', '==', month))), loadPeople()]);
  const ppm = {}; mPP.docs.forEach((d) => { ppm[d.data().uid] = d.data(); });
  const pendSnap = await getDocs(query(collection(db, 'overtime'), where('status', '==', '대기')));
  const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const pend = pendSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.date.localeCompare(b.date));
  const pm = {}; mPrev.docs.forEach((d) => { pm[d.data().uid] = d.data(); });
  const cm = {}; mCur.docs.forEach((d) => { cm[d.data().uid] = { id: d.id, ...d.data() }; });
  const staff = people.filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사' && p.role !== 'common' && !noPay(p) && !isPart(p));
  const rows = staff.map((p) => ({ p, t: otSum(list, p.uid, month, { prev: pm[p.uid], pp: ppm[p.uid] }), c: cm[p.uid] }))
    .filter((r) => r.t.total || r.t.plus || r.t.minus || r.t.waitN || r.c).sort((a, b) => b.t.total - a.t.total);
  const sumAll = rows.reduce((s, r) => s + r.t.total, 0), payAll = rows.filter((r) => r.c?.choice === '수당').reduce((s, r) => s + r.t.total, 0);
  const pick = sub?.who ? staff.find((p) => p.uid === sub.who) : null;
  shell(`
    <div class="row between"><div><p class="eyebrow">OVERTIME</p><h1>⏱️ 오버타임 승인·현황</h1></div><div class="row"><button class="ghost" id="otBulkOpen">📥 이전 기록 한꺼번에 넣기</button><button class="primary" id="otOpen">+ 직접 입력</button></div></div>
    ${otForm(true, staff)}
    <section class="card" id="otBulk" style="display:none"><div class="row between"><h2>📥 이전 초과근무 한꺼번에 넣기</h2><button class="ghost sm" id="otBulkClose">닫기</button></div>
      <p class="sm">엑셀·구글 시트에서 칸을 그대로 복사해 붙여 넣으세요. 한 줄에 한 건이고, 두 가지 형식 중 하나면 돼요.</p>
      <div class="grid2 sm"><div class="pwTip"><b>① 사람별 남은 시간만</b> (지금까지 쌓인 시간)<br><code>이름 · 분</code><br>예) 김하나 &nbsp;750 &nbsp;(=12시간 30분)<br><span class="muted">숫자만 쓰면 <b>분</b>이에요. 12:30처럼 쓰면 12시간 30분이에요.</span></div>
        <div class="pwTip"><b>② 건별 기록</b><br><code>날짜 · 이름 · 환자명 · 진료내용 · 사유 · 시간</code><br>예) 2026-11-20 &nbsp;김하나 &nbsp;홍길동 &nbsp;임플란트 &nbsp;수술 지연 &nbsp;90<br><span class="muted">시간 앞에 −를 붙이면 조기퇴근 사용으로 들어가요.</span></div></div>
      <label>①은 이 달에 넣을게요<input type="month" id="obMonth" value="${month}"></label>
      <textarea id="obText" rows="8" placeholder="여기에 붙여 넣기"></textarea>
      <div class="row"><button class="ghost" id="obPreview">미리보기</button><button class="primary" id="obSave" disabled>모두 승인으로 넣기</button></div>
      <div id="obOut" class="sm"></div>
      <details class="sm" style="margin-top:.8rem"><summary>잘못 넣었을 때: 가져온 기록 모두 지우기</summary>
        <p>이 화면으로 가져온 기록만 지워요. 직원이 신청한 기록과 직접 입력한 기록은 그대로예요.</p><button class="ghost danger sm" id="obClear">📥 가져온 기록 모두 지우기</button></details></section>
    <section class="card"><h2>승인 대기 ${pend.length ? `<span class="badge">${pend.length}</span>` : ''}</h2>
      ${pend.map((x) => otRow(x, `<button class="sm" data-oya="${x.id}">승인</button><button class="ghost sm" data-ono="${x.id}">반려</button>`)).join('') || '<p class="muted">대기 중인 신청이 없어요.</p>'}</section>
    ${otMonthNav(month)}
    <div class="kpis"><div class="kpi"><span>${+month.slice(5)}월 누적 합계</span><b>${fmtM(sumAll)}</b></div><div class="kpi"><span>수당 선택</span><b>${fmtM(payAll)}</b></div>
      <div class="kpi"><span>미결정</span><b>${rows.filter((r) => !r.c?.choice && r.t.total).length}명</b></div></div>
    <section class="card"><h2>직원별 ${+month.slice(5)}월 오버타임</h2><div class="tbl"><table>
      <tr><th>이름</th><th>팀</th><th>이월</th><th>초과(승인)</th><th>조기퇴근</th><th>누적</th><th>대기</th><th>월말 선택</th><th></th></tr>
      ${rows.map(({ p, t, c }) => `<tr class="click" data-ow="${p.uid}"><td><b>${esc(p.name)}</b></td><td>${esc(p.team || '-')}</td><td>${t.carry ? fmtM(t.carry) : ''}</td><td>${fmtM(t.plus)}</td><td>${t.minus ? '−' + fmtM(t.minus) : ''}</td>
        <td><b>${fmtM(t.total)}</b></td><td>${t.waitN ? `${t.waitN}건` : ''}</td>
        <td>${c?.choice ? `<span class="tag ${c.choice === '수당' ? '' : 'gray'}">${c.choice === '수당' ? '💰 수당' : '➡️ 이월'}</span>` : t.total ? '<span class="muted sm">미정</span>' : ''}${t.prevUndecided ? ' <span class="tag gray">지난달 미정</span>' : ''}</td>
        <td>${c?.locked ? '🔒' : ''}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">이번 달 오버타임이 없어요.</td></tr>'}
    </table></div>
    <div class="row"><button class="ghost sm" id="otLock">🔒 ${+month.slice(5)}월 확정 (직원 선택 잠그기)</button><span class="muted sm">급여에 반영한 뒤 누르면 직원이 선택을 바꿀 수 없어요. 미정인 사람은 '이월'로 확정돼요.</span></div>
    <p class="muted sm">누적 = 지난달 이월 + 초과(승인) − 조기퇴근 사용(승인). 이름을 누르면 그 직원의 이번 달 내역을 봐요.</p></section>
    ${pick ? `<section class="card"><h2>${esc(pick.name)} · ${+month.slice(5)}월 내역</h2>${list.filter((x) => x.uid === pick.uid && x.month === month).sort((a, b) => a.date.localeCompare(b.date)).map((x) => otRow(x, `<button class="ghost sm" data-odx="${x.id}">삭제</button>`)).join('') || '<p class="muted">내역이 없어요.</p>'}</section>` : ''}`);
  const back = (extra = {}) => go('work', { tab: 'otall', month, ...extra });
  document.getElementById('omPrev').onclick = () => go('work', { tab: 'otall', month: prevMonth(month) });
  document.getElementById('omNext').onclick = () => go('work', { tab: 'otall', month: nextMonth(month) });
  bindOTForm({ admin: true, people: staff, after: (mo) => go('work', { tab: 'otall', month: mo }) });
  // 이전 기록 한꺼번에 넣기
  const bulk = document.getElementById('otBulk');
  document.getElementById('otBulkOpen').onclick = () => { bulk.style.display = ''; bulk.scrollIntoView({ behavior: 'smooth' }); };
  document.getElementById('otBulkClose').onclick = () => { bulk.style.display = 'none'; };
  const toMin = (t) => { t = String(t || '').trim().replace(/시간\s*/, ':').replace(/분/, '').replace(/\s/g, ''); if (!t) return NaN; const neg = /^[-−]/.test(t); t = t.replace(/^[-−+]/, '');
    let m; if ((m = t.match(/^(\d+):(\d{1,2})$/))) m = +m[1] * 60 + +m[2]; else if (/^\d+(\.\d+)?$/.test(t)) m = Math.round(parseFloat(t)); else return NaN; return neg ? -m : m; };   // 숫자만 쓰면 '분'
  const normDate = (t) => { const m = String(t || '').trim().match(/^(\d{4})[-./]\s*(\d{1,2})[-./]\s*(\d{1,2})/); return m ? `${m[1]}-${pad(+m[2])}-${pad(+m[3])}` : ''; };
  let parsed = [];
  document.getElementById('obPreview').onclick = () => {
    const mo = val('obMonth') || month; parsed = []; const bad = [];
    val('obText').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((l, i) => {
      const c = (l.includes('\t') ? l.split('\t') : l.split(/\s*[,，]\s*|\s{2,}/)).map((x) => x.trim());
      const cells = c.length >= 6 ? c : l.includes('\t') || /[,，]/.test(l) ? c : l.split(/\s+/);
      let row;
      if (cells.length >= 6 && normDate(cells[0])) row = { date: normDate(cells[0]), name: cells[1], patient: cells[2], work: cells[3], reason: cells[4], min: toMin(cells[5]) };
      else if (cells.length >= 2) row = { date: `${mo}-01`, name: cells[0], patient: '', work: '', reason: '이전 누적 시간', min: toMin(cells[cells.length - 1]) };
      const p = row && staff.find((x) => x.name === row.name);
      if (!row || !p || !Number.isFinite(row.min) || !row.min) { bad.push(`${i + 1}줄: ${esc(l)}${row && !p ? ' (이름을 찾지 못했어요)' : ' (시간을 읽지 못했어요)'}`); return; }
      parsed.push({ ...row, p });
    });
    document.getElementById('obOut').innerHTML = `<p><b>${parsed.length}건</b> 넣을 수 있어요${bad.length ? ` · <span class="neg">${bad.length}줄은 건너뛰어요</span>` : ''}.</p>
      <div class="tbl"><table><tr><th>날짜</th><th>이름</th><th>시간</th><th>내용</th></tr>${parsed.map((r) => `<tr><td>${r.date}</td><td>${esc(r.name)}</td><td>${r.min < 0 ? '−' : '+'}${fmtM(Math.abs(r.min))}</td><td class="muted">${esc([r.patient, r.work, r.reason].filter(Boolean).join(' · '))}</td></tr>`).join('')}</table></div>
      ${bad.length ? `<p class="muted">${bad.join('<br>')}</p>` : ''}`;
    document.getElementById('obSave').disabled = !parsed.length;
  };
  document.getElementById('obClear').onclick = async (ev) => {
    const sn = await getDocs(query(collection(db, 'overtime'), where('source', '==', 'import')));
    if (!sn.size) return toast('가져온 기록이 없어요');
    if (!confirm(`가져온 기록 ${sn.size}건을 모두 지울까요? (되돌릴 수 없어요)`)) return;
    ev.target.disabled = true; for (const d of sn.docs) await deleteDoc(d.ref);
    toast(`${sn.size}건을 지웠어요. 다시 붙여 넣어 주세요`); go('work', { tab: 'otall', month });
  };
  document.getElementById('obSave').onclick = async (ev) => {
    if (!parsed.length || !confirm(`${parsed.length}건을 승인된 기록으로 넣을까요?`)) return;
    ev.target.disabled = true;
    for (const r of parsed) await addDoc(collection(db, 'overtime'), { uid: r.p.uid, name: r.p.name, team: r.p.team || '', kind: r.min < 0 ? 'early' : 'ot', date: r.date, month: r.date.slice(0, 7), min: Math.abs(r.min),
      patient: r.patient, work: r.work, reason: r.reason, status: '승인', source: 'import', createdAt: serverTimestamp(), createdBy: me.name, decidedBy: me.name });
    toast(`${parsed.length}건을 넣었어요`); go('work', { tab: 'otall', month: parsed[parsed.length - 1].date.slice(0, 7) });
  };
  $app.querySelectorAll('[data-ow]').forEach((r) => r.onclick = () => back({ who: r.dataset.ow }));
  const decide = async (id, st) => { await updateDoc(doc(db, 'overtime', id), { status: st, decidedBy: me.name, decidedAt: serverTimestamp() }); hcache = null; toast(st === '승인' ? '승인했어요' : '반려했어요'); back({ who: sub?.who }); };
  $app.querySelectorAll('[data-oya]').forEach((b) => b.onclick = () => decide(b.dataset.oya, '승인'));
  $app.querySelectorAll('[data-ono]').forEach((b) => b.onclick = () => decide(b.dataset.ono, '반려'));
  $app.querySelectorAll('[data-odx]').forEach((b) => b.onclick = async (e) => { e.stopPropagation(); if (!confirm('이 내역을 지울까요?')) return; await deleteDoc(doc(db, 'overtime', b.dataset.odx)); back({ who: sub?.who }); });
  document.getElementById('otLock').onclick = async () => {
    if (!confirm(`${+month.slice(5)}월 오버타임을 확정할까요?\n· 직원별 누적 시간이 지금 숫자로 고정돼요\n· 미정인 사람은 '이월'로 처리돼요`)) return;
    for (const { p, t, c } of rows) await setDoc(doc(db, 'otMonth', `${month}__${p.uid}`), { uid: p.uid, name: p.name, month, carry: t.carry, net: t.plus - t.minus, total: t.total, choice: c?.choice || '이월', locked: true, lockedBy: me.name, at: serverTimestamp() }, { merge: true });
    toast('확정했어요'); back();
  };
}
async function renderMyLeave() {
  const leaves = (await loadLeaves()).filter((l) => l.uid === me.uid);
  const tm = {}; ((await loadOrg()).groups || []).forEach((g) => (g.members || []).forEach((m) => { tm[m.name] = m.title || ''; }));
  if (noLeave(me, tm)) return shell(`<p class="eyebrow">MY LEAVE</p><h1>내 연차</h1><section class="card"><p class="muted">연차 관리 대상이 아니에요.</p></section>`);
  const rules = await rulesSection();
  const fileMap = await loadLeaveFiles();
  shell(`
    <div class="row between"><div><p class="eyebrow">MY LEAVE</p><h1>내 연차</h1><p class="muted sm">연차 신청 내역을 확인하고 새로운 신청을 합니다.</p></div>
      <button id="openReq" class="primary">＋ 휴가 신청</button></div>
    ${leaveFormHtml({ admin: false })}
    ${scheduleRulesHtml()}
    ${leaveDash(me, leaves)}
    <section class="card"><h2>내 신청 내역</h2>
      ${leaves.map((l) => leaveRow(l, l.status === '대기' ? `<button data-cancel="${l.id}" class="ghost sm">취소</button>` : '', fileMap)).join('') || '<p class="muted">아직 신청 내역이 없어요.</p>'}
    </section>
    ${rules.html}`);
  bindLeaveForm({ admin: false, leaves, after: () => go('work', { tab: 'leave' }) });
  bindFileLinks(fileMap);
  bindLeaveActions(leaves, () => go('work', { tab: 'leave' }));
  bindRules(rules.text);
}

// 관리자·총괄실장: 직원 전체 연차 현황
async function renderLeaveAll() {
  const leaves = await loadLeaves();
  const fileMap = await loadLeaveFiles();
  const people = (await loadPeople()).filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사');
  const back = () => go('work', { tab: 'all', uid: sub?.uid });

  if (sub?.uid) {
    const p = people.find((x) => x.uid === sub.uid);
    if (!p) return go('work', { tab: 'all' });
    const mine = leaves.filter((l) => l.uid === p.uid);
    shell(`
      <button id="back" class="ghost">← 전체 현황</button>
      <h1>${esc(p.name)} <span class="muted sm">${esc(p.job || '')}${p.team ? ' · ' + esc(p.team) : ''} · 입사 ${p.hireDate || '-'}</span></h1>
      ${leaveDash(p, leaves)}
      <section class="card"><h2>사용 내역</h2>${mine.map((l) => leaveRow(l, approverActions(l), fileMap)).join('') || '<p class="muted">내역이 없어요.</p>'}</section>`);
    document.getElementById('back').onclick = () => go('work', { tab: 'all' });
    bindFileLinks(fileMap);
    bindLeaveActions(leaves, back);
    return;
  }

  const pending = leaves.filter((l) => l.status === '대기');
  const gs = await getDoc(doc(db, 'settings', 'leaveGroups')).catch(() => null);
  const groups = gs?.exists() ? (gs.data().groups || []) : [];
  // 대기 중인 휴가 기간의 근무표 비번(승인)과 비번 신청(대기)도 같이 봐요
  const pMonths = [...new Set(pending.flatMap((l) => dayRange(l.start, l.end || l.start).map((d) => d.slice(0, 7))))];
  const offInfo = {};
  if (groups.length) await Promise.all(pMonths.map(async (mo) => { const [sc, rq] = await Promise.all([getDoc(doc(db, 'schedules', mo)).catch(() => null), getDocs(query(collection(db, 'offReqs'), where('month', '==', mo))).catch(() => ({ docs: [] }))]);
    offInfo[mo] = { cells: sc?.exists() ? (sc.data().cells || {}) : {}, reqs: rq.docs.map((x) => x.data()) }; }));
  const conflictsOf = (l) => { const out = [];
    groups.filter((g) => (g.uids || []).includes(l.uid)).forEach((g) => {
      leaves.forEach((o) => {
        if (o.id === l.id || o.uid === l.uid || !g.uids.includes(o.uid) || !['승인', '대기'].includes(o.status)) return;
        if (o.start <= (l.end || l.start) && (o.end || o.start) >= l.start) out.push(`<b>${esc(g.name)}</b> 묶음의 ${esc(o.name)} 님 ${o.start}${o.end && o.end !== o.start ? '~' + o.end : ''} ${esc(o.type)} (${o.status === '승인' ? '승인됨' : '신청 중'})`); });
      dayRange(l.start, l.end || l.start).forEach((ds) => { const info = offInfo[ds.slice(0, 7)]; if (!info) return; const dd = String(+ds.slice(8));
        g.uids.filter((u) => u !== l.uid).forEach((u) => {
          if (isOff(codeOf(info.cells[u]?.[dd]))) out.push(`<b>${esc(g.name)}</b> 묶음의 ${esc(info.reqs.find((r) => r.uid === u)?.name || people.find((p) => p.uid === u)?.name || '')} 님 ${ds} 비번 (승인됨)`);
          const rq = info.reqs.find((r) => r.uid === u && r.days?.[dd] === '대기'); if (rq) out.push(`<b>${esc(g.name)}</b> 묶음의 ${esc(rq.name)} 님 ${ds} 비번 (신청 중)`); }); });
    });
    return [...new Set(out)]; };
  const warnHtml = (l) => { const c = conflictsOf(l); return c.length ? `<div class="lvWarn">⚠️ 업무가 겹쳐요: ${c.join(' · ')}</div>` : ''; };
  const org = await loadOrg();
  const tm = {}, deptOf = {}; (org.groups || []).forEach((g) => (g.members || []).forEach((m) => { tm[m.name] = m.title || ''; deptOf[m.name] = g.name; }));
  // 달력용: 그 달 비번(근무표 승인분 + 신청 중) — 연차 계산에는 쓰지 않고 표시만
  // 달력: 정하지 않았으면 승인 대기 중인 가장 빠른 휴가가 있는 달(없으면 이번 달)
  const calM = sub?.cal || pending.map((l) => (l.start || '').slice(0, 7)).filter(Boolean).sort()[0] || ymd(new Date()).slice(0, 7);
  const colorOf = {}; (org.groups || []).forEach((g) => (g.members || []).forEach((m) => { colorOf[m.name] = m.color || ''; }));
  const [calSch, calReq] = await Promise.all([getDoc(doc(db, 'schedules', calM)).catch(() => null), getDocs(query(collection(db, 'offReqs'), where('month', '==', calM))).catch(() => ({ docs: [] }))]);
  const offs = [];
  if (calSch?.exists()) { const cd = calSch.data(); Object.entries(cd.cells || {}).forEach(([u, days]) => Object.entries(days).forEach(([d, c]) => { if (isOff(codeOf(c))) offs.push({ sfx: SUFFIX[codeOf(c)] || '', name: (cd.people || []).find((p) => p.uid === u)?.name || people.find((p) => p.uid === u)?.name || '', date: `${calM}-${pad(d)}`, ok: true }); })); }
  calReq.docs.forEach((x) => { const r = x.data(); Object.entries(r.days || {}).forEach(([d, v]) => { if (v === '대기') offs.push({ name: r.name, date: `${calM}-${pad(d)}`, ok: false }); }); });
  const calExtra = { offs, colorOf, look: personLook(org) };
  const rows = people.filter((p) => !noLeave(p, tm)).map((p) => ({ p, b: balanceOf(p, leaves) }))
    .sort((a, b) => b.b.left - a.b.left || a.p.name.localeCompare(b.p.name, 'ko'));
  const ord = orgOrder(org); const rk = (n) => { const i = ord.findIndex((o) => o.name === n); return i < 0 ? 999 : i; };
  const formPeople = people.filter((p) => !isPart(p)).sort((a, b) => rk(a.name) - rk(b.name) || a.name.localeCompare(b.name, 'ko'));
  const month = sub?.month || '';
  const months = [...new Set(leaves.map((l) => l.start.slice(0, 7)))].sort().reverse();
  const hist = leaves.filter((l) => !month || l.start.startsWith(month));
  shell(`
    <div class="row between"><div><p class="eyebrow">LEAVE OVERVIEW</p><h1>직원 연차 현황</h1></div><button id="openReq" class="primary">＋ 휴가 등록</button></div>
    ${leaveFormHtml({ admin: true, people: formPeople })}
    <div class="kpis">
      <div class="kpi"><span>연차 대상</span><b>${rows.length}명</b></div>
      <div class="kpi"><span>전체 부여</span><b>${fmtD(rows.reduce((s, r) => s + r.b.total, 0))}</b></div>
      <div class="kpi"><span>전체 사용</span><b>${fmtD(rows.reduce((s, r) => s + r.b.used, 0))}</b></div>
      <div class="kpi"><span>승인 대기</span><b class="${pending.length ? 'accent' : ''}">${pending.length}건</b></div>
    </div>
    ${pending.length ? `<section class="card warn"><h2>승인 대기 (${pending.length})</h2>${pending.map((l) => leaveRow(l, approverActions(l), fileMap) + warnHtml(l)).join('')}</section>` : ''}
    ${leaveCalendar(leaves, calM, calExtra)}
    ${leaveGroupsHtml(groups, people, sub?.gedit)}
    <section class="card">
      <h2>직원별 연차</h2>
      <div class="tbl"><table>
        <tr><th>이름</th><th>부서</th><th>팀</th><th>입사일</th><th>근속</th><th>사용기한</th><th>남은 날</th><th>부여</th><th>사용</th><th>대기</th><th>잔여</th><th>사용률</th></tr>
        ${rows.map(({ p, b }) => { const n = b.period ? ddayOf(b.period.last) : null; return `<tr class="click" data-u="${p.uid}">
          <td><b>${esc(p.name)}</b>${p.status === 'roster' ? ' <span class="tag gray">미가입</span>' : ''}</td>
          <td>${esc(p.dept || deptOf[p.name] || '-')}</td><td>${esc(p.team || '-')}</td>
          <td>${p.hireDate || '<span class="msg">미등록</span>'}</td><td class="sm">${b.period ? b.period.label.replace('입사 1년 미만 · ', '') : '-'}</td>
          <td>${b.period ? b.period.last : '-'}</td><td>${n === null ? '-' : `<span class="ddTag ${ddayCls(n)}">${ddayTxt(n)}</span>`}</td>
          <td>${fmtD(b.total)}</td><td>${fmtD(b.used)}</td><td>${b.pendDays ? fmtD(b.pendDays) : ''}</td><td><b class="${b.left < 0 ? 'neg' : ''}">${fmtD(b.left)}</b></td>
          <td><div class="mini"><i style="width:${b.total ? Math.min(100, b.used / b.total * 100) : 0}%"></i></div></td></tr>`; }).join('')}
      </table></div>
      <p class="muted sm">잔여 = 부여 − 사용(승인) − 대기(신청 중)예요. 직원 본인 화면과 같은 계산이에요. 잔여일이 많은 순서예요. 사용기한(다음 입사기념일 하루 전)까지 <span class="ddTag dd-yellow">60일 이내</span> <span class="ddTag dd-red">30일 이내</span>는 색으로 표시돼요. 이름을 누르면 그 직원의 연차 대시보드를 볼 수 있어요.<br>대표원장처럼 연차 대상이 아닌 사람은 목록에서 빠져요. (직원 명부 → "연차 대상 아님"으로 바꿀 수 있어요)</p>
    </section>
    <section class="card">
      <div class="row between"><h2>전체 사용 내역</h2>
        <select id="mon" style="width:auto;flex:none"><option value="">전체 기간</option>${months.map((m) => `<option ${m === month ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
      ${hist.slice(0, 200).map((l) => leaveRow(l, approverActions(l), fileMap)).join('') || '<p class="muted">내역이 없어요.</p>'}
    </section>`);
  $app.querySelectorAll('tr[data-u]').forEach((tr) => tr.onclick = () => go('work', { tab: 'all', uid: tr.dataset.u }));
  $app.querySelectorAll('[data-cal]').forEach((b) => b.onclick = () => go('work', { tab: 'all', cal: b.dataset.cal }));
  bindLeaveGroups(groups, sub?.cal);
  document.getElementById('mon').onchange = (e) => go('work', { tab: 'all', month: e.target.value });
  bindLeaveActions(leaves, () => go('work', { tab: 'all', month }));
  bindLeaveForm({ admin: true, people: formPeople, leaves, after: () => go('work', { tab: 'all' }) });
  bindFileLinks(fileMap);
}

// ---------- 달력 이름 순서·색 (근무표·비번 신청·연차 달력 공통) ----------
// 순서: 원장 → 경영실 → 총괄실장 → 고객지원팀 → 진료지원팀 → 진료팀(팀장 → 시니어 → 주니어 → 엔트리), 같으면 조직도 순서
// 색: 조직도에서 정한 색. 아무도 색이 없으면 진료팀 고년차/저년차 색
function personLook(org) {
  const info = {}; const order = orgOrder(org); let anyColor = false;
  const deptRank = (g, doctor) => doctor || /원장/.test(g) ? 0 : /경영/.test(g) ? 1 : /총괄/.test(g) ? 2 : /고객|데스크|코디/.test(g) ? 3 : /진료지원/.test(g) ? 4 : /진료/.test(g) ? 5 : 6;
  const titleRank = (t) => /대표/.test(t) ? 0 : /팀장|실장/.test(t) ? 1 : /시니어|고년차/.test(t) ? 2 : /주니어/.test(t) ? 3 : /엔트리|저년차|신입/.test(t) ? 4 : 5;
  const mem = {}; (org.groups || []).forEach((g) => (g.members || []).forEach((m) => { mem[(m.name || '').trim()] = m; if (m.color) anyColor = true; }));
  order.forEach((o, i) => { const m = mem[o.name] || {}; info[o.name] = { rank: deptRank(o.group, o.doctor) * 10000 + titleRank(m.title || '') * 1000 + i, color: m.color || '', title: m.title || '' }; });
  const rank = (n) => info[n]?.rank ?? 999999;
  const cls = (n) => { const x = info[n]; if (!x) return ''; if (x.color) return 'pc pc-' + x.color; if (anyColor) return '';
    return /팀장|시니어|고년차/.test(x.title) ? 't-senior' : /주니어|엔트리|저년차|신입/.test(x.title) ? 't-junior' : ''; };
  return { rank, cls, byName: (a, b) => rank(a) - rank(b) || String(a).localeCompare(String(b), 'ko') };
}

// 연차 달력: 승인된 연차(진하게)와 신청 중(점선)을 날짜 칸에 이름으로 (근무표와 같은 모양·순서·색)
function leaveCalendar(leaves, cal, extra = {}) {
  const look = extra.look || { cls: () => '', byName: (a, b) => String(a).localeCompare(String(b), 'ko') };
  const now = new Date(); const ym = cal || `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const [y, m] = ym.split('-').map(Number); const first = new Date(y, m - 1, 1), last = new Date(y, m, 0).getDate();
  const sh = (k) => { const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const live = leaves.filter((l) => ['승인', '대기'].includes(l.status));
  const cells = [];
  for (let i = 0; i < first.getDay(); i++) cells.push('<div class="lcD empty"></div>');
  for (let d = 1; d <= last; d++) {
    const ds = `${ym}-${pad(d)}`, dow = new Date(y, m - 1, d).getDay(), hol = HOLIDAYS[ds];
    const on = live.filter((l) => l.start <= ds && (l.end || l.start) >= ds);
    cells.push(`<div class="lcD ${dow === 0 || hol ? 'off' : ''} ${ds === ymd(new Date()) ? 'today' : ''}"><span class="lcN">${d}${hol ? ` <small>${esc(hol)}</small>` : ''}</span>
      ${dow === 0 || hol ? '' : (() => {
        // 근무표처럼 줄로 나눠 이름만: 연차 줄(반차는 (오전)/(오후)) · 비번 줄
        const sfx = { '오전반차': '(오전)', '오후반차': '(오후)', '연차': '' };
        const lv = [...on].sort((a, b) => look.byName(a.name, b.name)).map((l) => `<em class="${l.status === '승인' ? '' : 'wt'} ${look.cls(l.name)}" title="${esc(l.name)} ${esc(l.type)} · ${l.status}">${esc(l.name)}${sfx[l.type] ?? `(${esc(l.type)})`}</em>`).join('');
        const of = (extra.offs || []).filter((o) => o.date === ds).sort((a, b) => look.byName(a.name, b.name)).map((o) => `<em class="${o.ok ? '' : 'wt'} ${look.cls(o.name)}" title="${esc(o.name)} 비번 · ${o.ok ? '승인' : '신청 중'}">${esc(o.name)}${o.sfx || ''}</em>`).join('');
        return (lv ? `<div class="ln l-연차"><span>연차</span>${lv}</div>` : '') + (of ? `<div class="ln l-비번"><span>비번</span>${of}</div>` : '');
      })()}</div>`);
  }
  return `<section class="card"><div class="row between"><h2>📅 연차 달력</h2><div class="row"><button class="ghost sm" data-cal="${sh(-1)}">◀</button><b>${y}년 ${m}월</b><button class="ghost sm" data-cal="${sh(1)}">▶</button></div></div>
    <div class="lcal">${'일월화수목금토'.split('').map((x) => `<div class="lcH">${x}</div>`).join('')}${cells.join('')}</div>
    <p class="muted sm">진한 이름 = 승인됨 · <span class="ln l-wait"><em class="wt">점선</em></span> = 신청 중 · 이름 색은 조직도에서 정한 색이에요 · 비번은 달력에만 보이고 연차 일수에는 들어가지 않아요</p></section>`;
}
// 업무가 겹치는 사람 묶음: 같은 묶음 사람이 같은 날 쉬면 승인할 때 경고 (settings/leaveGroups)
function leaveGroupsHtml(groups, people, gedit) {
  const nm = (u) => people.find((p) => p.uid === u)?.name || '?';
  const editing = gedit !== undefined && gedit !== null ? (groups[gedit] || { name: '', uids: [] }) : null;
  return `<section class="card"><div class="row between"><h2>👥 업무가 겹치는 사람 묶음</h2>${me.role === 'admin' && !editing ? '<button class="ghost sm" id="lgNew">+ 묶음 추가</button>' : ''}</div>
    <p class="muted sm">같은 묶음에 있는 사람이 같은 날 쉬려고 하면, 승인 대기 목록에 경고가 떠요. (예: 데스크 2명, 진료1팀 고연차, 수면진료 가능자)</p>
    ${groups.map((g, i) => `<div class="row between lgRow"><span><b>${esc(g.name)}</b> <span class="muted sm">${(g.uids || []).map((u) => esc(nm(u))).join(', ')}</span></span>${me.role === 'admin' ? `<span class="row"><button class="ghost sm" data-lge="${i}">수정</button><button class="ghost sm" data-lgx="${i}">삭제</button></span>` : ''}</div>`).join('') || '<p class="muted sm">아직 묶음이 없어요.</p>'}
    ${editing ? `<div class="lgEdit"><label>묶음 이름<input id="lgName" value="${esc(editing.name)}" placeholder="예: 데스크"></label>
      <div class="chips" id="lgPick">${people.filter((p) => p.status === 'active' || p.status === 'roster').map((p) => `<button type="button" class="chip ${(editing.uids || []).includes(p.uid) ? 'on' : ''}" data-u="${p.uid}">${esc(p.name)}</button>`).join('')}</div>
      <div class="row"><button class="primary" id="lgSave" data-i="${gedit === 'new' ? '' : gedit}">저장</button><button class="ghost" id="lgCancel">취소</button></div></div>` : ''}</section>`;
}
function bindLeaveGroups(groups, cal) {
  const save = async (gs) => { await setDoc(doc(db, 'settings', 'leaveGroups'), { groups: gs, updatedAt: serverTimestamp() }); toast('저장했어요'); go('work', { tab: 'all', cal }); };
  document.getElementById('lgNew')?.addEventListener('click', () => go('work', { tab: 'all', cal, gedit: 'new' }));
  document.getElementById('lgCancel')?.addEventListener('click', () => go('work', { tab: 'all', cal }));
  $app.querySelectorAll('[data-lge]').forEach((b) => b.onclick = () => go('work', { tab: 'all', cal, gedit: +b.dataset.lge }));
  $app.querySelectorAll('[data-lgx]').forEach((b) => b.onclick = () => { if (confirm('이 묶음을 지울까요?')) save(groups.filter((_, i) => i !== +b.dataset.lgx)); });
  $app.querySelectorAll('#lgPick .chip').forEach((b) => b.onclick = () => b.classList.toggle('on'));
  document.getElementById('lgSave')?.addEventListener('click', (e) => {
    const name = document.getElementById('lgName').value.trim(); const uids = [...$app.querySelectorAll('#lgPick .chip.on')].map((x) => x.dataset.u);
    if (!name || uids.length < 2) return alert('묶음 이름과 2명 이상을 골라 주세요.');
    const gs = [...groups]; const i = e.target.dataset.i; if (i === '') gs.push({ name, uids }); else gs[+i] = { name, uids }; save(gs);
  });
}

// ---------- 급여 관리 (관리자) ----------
// 세무사무소 급상여대장 항목 그대로
// 급여대장에서 읽는 전체 지급 항목 / 화면·명세서에 기본으로 보이는 항목
const PAY_ALL = ['기본급', '연장수당', '상여', '여름휴가비', '교통비지원', '초과근무수당', '식대', '직책수당', '월차수당', '자가운전보조금', '야간근로수당', '미사용연차수당'];
const PAY_ITEMS = ['기본급', '연장수당', '상여', '교통비지원', '초과근무수당', '식대', '미사용연차수당'];
const hiddenPay = (r) => PAY_ALL.filter((k) => !PAY_ITEMS.includes(k)).reduce((s, k) => s + num(r.pay?.[k]), 0);
// 회사 부담 4대보험: 직원 공제액을 바탕으로 계산 (2026년 기준)
// 국민연금·건강보험·장기요양 = 직원과 같은 금액
// 고용보험 = 직원 실업급여분과 같은 금액 + 고용안정·직업능력개발 0.25%(150인 미만) × 과세 급여 (고용보험 공제가 없는 직원은 0)
// 산재보험 = 과세 급여 × 산재 요율 (기본 0.66% = 보건업 0.6% + 출퇴근재해 0.06%, 관리자가 바꿀 수 있음)
// 과세 급여 = 지급 합계 − 비과세(식대·자가운전보조금 각 월 20만 원까지)
const ACC_DEFAULT = 0.66;
const EMP_STABLE = 0.25;
const taxablePay = (r) => payOf(r) - Math.min(num(r.pay?.['식대']), 200000) - Math.min(num(r.pay?.['자가운전보조금']), 200000);
function employerOf(r, accRate = ACC_DEFAULT) {
  const d = r.ded || {}, r10 = (x) => Math.round(x / 10) * 10, base = Math.max(0, taxablePay(r));
  const empEe = num(d['고용보험']);
  const x = { '국민연금': num(d['국민연금']), '건강보험': num(d['건강보험']), '장기요양보험': num(d['장기요양보험']),
    '고용보험': empEe ? r10(empEe + base * EMP_STABLE / 100) : 0, '산재보험': r10(base * accRate / 100) };
  return { ...x, total: Object.values(x).reduce((a, b) => a + b, 0) };
}
const DED_ITEMS = ['국민연금', '건강보험', '장기요양보험', '고용보험', '소득세', '지방소득세', '농특세', '중도정산소득세', '중도정산지방소득세'];
const ROLE_RANK = { admin: 0, doctor: 1, chief: 2, leader: 3, staff: 4 };
const num = (v) => Number(String(v ?? '').replace(/[^\d.-]/g, '')) || 0;
const comma = (n) => Math.round(n).toLocaleString('ko-KR');
const payOf = (r) => Object.values(r.pay || {}).reduce((s, v) => s + num(v), 0);
const dedOf = (r) => Object.values(r.ded || {}).reduce((s, v) => s + num(v), 0);
const netOf = (r) => payOf(r) - dedOf(r);
const costOf = (r) => payOf(r) + num(r.retire) + num(r.support);
const monthTitle = (month) => { const [y, m] = month.split('-').map(Number); return `${y}년 ${m}월분`; };

// 급상여대장 엑셀 읽기: 3줄이 한 직원 (사번·성명·지급·공제 / 입사일·직위·… / 퇴사일·부서·합계)
async function parsePayrollExcel(file) {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer());
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
  const norm = (v) => String(v ?? '').replace(/\s+/g, '');
  const flat = rows.slice(0, 15).map((r) => r.join(' ')).join(' ');
  const mm = flat.match(/(\d{4})\s*년\s*(\d{1,2})\s*월분/) || flat.match(/(\d{4})\s*년\s*(\d{1,2})\s*월/);
  const pd = flat.match(/지급일\s*:?\s*(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  const month = mm ? `${mm[1]}-${pad(mm[2])}` : null;
  const payDate = pd ? `${pd[1]}-${pad(pd[2])}-${pad(pd[3])}` : '';
  const h = rows.findIndex((r) => r.some((c) => norm(c) === '사원번호'));
  if (h < 0) throw new Error('"사원번호" 머리글을 찾지 못했어요. 급상여대장 엑셀이 맞는지 확인해 주세요.');
  const pos = {};   // 항목 이름 → [줄 위치, 열]
  for (let off = 0; off < 3; off++) (rows[h + off] || []).forEach((c, col) => { const k = norm(c); if (k) pos[k] = [off, col]; });
  const at = (r, k) => pos[k] ? (rows[r + pos[k][0]] || [])[pos[k][1]] : '';
  const people = [];
  for (let r = h + 3; r < rows.length; r++) {
    const sabun = norm(at(r, '사원번호')), name = norm(at(r, '성명'));
    if (!/^\d+$/.test(sabun) || !name) continue;
    const pay = {}, ded = {};
    PAY_ALL.forEach((k) => { const v = num(at(r, k)); if (v) pay[k] = v; });
    DED_ITEMS.forEach((k) => { const v = num(at(r, k)); if (v) ded[k] = v; });
    const fix = (d) => { const s = String(d || '').trim().replace(/\./g, '-'); return /^\d{4}-\d{1,2}-\d{1,2}$/.test(s) ? s.split('-').map((x, i) => i ? pad(x) : x).join('-') : ''; };
    people.push({ sabun, name, pay, ded, hireDate: fix(at(r, '입사일')), quitDate: fix(at(r, '퇴사일')), job: String(at(r, '직위') || '').trim(), dept: String(at(r, '부서') || '').trim(),
      filePay: num(at(r, '지급합계')), fileDed: num(at(r, '공제합계')), fileNet: num(at(r, '차인지급액')) });
    r += 2;
  }
  if (!people.length) throw new Error('직원 급여 내용을 찾지 못했어요.');
  return { month, payDate, people };
}

// ---------- 파트타임 직원 관리 ----------
// partTime/conf: { people: { uid: { dows: [요일], hours: 하루 시간, wage: 시급 } } }  (원장만)
// partTime/{YYYY-MM}: { off: { uid: { 일: true } } (원래 나오는 날인데 안 나옴), extra: { uid: { 일: true } } (원래 안 나오는 날인데 나옴) }
async function renderPartTime() {
  const month = sub?.month || ymd(new Date()).slice(0, 7);
  const [y, m] = month.split('-').map(Number), last = new Date(y, m, 0).getDate();
  const shift = (k) => { const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const [people, cfD, moD, org] = await Promise.all([loadPeople(), getDoc(doc(db, 'partTime', 'conf')).catch(() => null), getDoc(doc(db, 'partTime', month)).catch(() => null), loadOrg()]);
  const conf = cfD?.exists() ? cfD.data() : { people: {} }; conf.people ||= {};
  const mo = moD?.exists() ? moD.data() : {}; mo.off ||= {}; mo.extra ||= {};
  const ord = orgOrder(org), rk = (n) => { const i = ord.findIndex((o) => o.name === n); return i < 0 ? 999 : i; };
  const list = people.filter((p) => isPart(p) && ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사').sort((a, b) => rk(a.name) - rk(b.name) || a.name.localeCompare(b.name, 'ko'));
  const cf = (u) => ({ dows: [], hours: 2, wage: 0, ...(conf.people[u] || {}) });
  const closed = (d) => { const dt = new Date(y, m - 1, d); return dt.getDay() === 0 || !!HOLIDAYS[`${month}-${pad(d)}`]; };
  const planned = (u, d) => cf(u).dows.includes(new Date(y, m - 1, d).getDay()) && !closed(d);
  const worked = (u, d) => (planned(u, d) && !mo.off[u]?.[d]) || !!mo.extra[u]?.[d];
  const daysOf = (u) => Array.from({ length: last }, (_, i) => i + 1).filter((d) => worked(u, d));
  const DW = [[1, '월'], [2, '화'], [3, '수'], [4, '목'], [5, '금'], [6, '토']];
  const row = (p) => { const c = cf(p.uid), ds = daysOf(p.uid), hrs = ds.length * num(c.hours);
    return `<section class="card ptCard"><div class="row between"><h3>${esc(p.name)} <small class="muted">${esc(p.job || '')}</small></h3>
      <div class="kpis mini3"><div class="kpi"><span>근무일</span><b>${ds.length}일</b></div><div class="kpi"><span>근무시간</span><b>${hrs}시간</b></div><div class="kpi"><span>급여</span><b>${c.wage ? comma(hrs * num(c.wage)) + '원' : '-'}</b></div></div></div>
      <div class="row wrap sm">근무 요일 ${DW.map(([d, l]) => `<label class="chk"><input type="checkbox" data-pdw="${p.uid}" value="${d}" ${c.dows.includes(d) ? 'checked' : ''}> ${l}</label>`).join('')}
        · 하루 <input type="number" class="numBox" data-phr="${p.uid}" value="${c.hours}" min="0.5" step="0.5" style="width:4.5em">시간
        · 시급 <input class="numBox" data-pwg="${p.uid}" inputmode="numeric" value="${c.wage ? comma(c.wage) : ''}" placeholder="예: 13,000" style="width:7em">원</div>
      <div class="ptCal">${Array.from({ length: last }, (_, i) => { const d = i + 1, dw = new Date(y, m - 1, d).getDay(), pl = planned(p.uid, d), w = worked(p.uid, d);
        const st = closed(d) ? 'closed' : w ? (pl ? 'on' : 'extra') : pl ? 'off' : '';
        return `<button class="ptD ${st}" data-pt="${p.uid}:${d}" ${closed(d) && !w ? 'disabled' : ''} title="${st === 'off' ? '안 나온 날 (누르면 출근으로)' : st === 'extra' ? '추가로 나온 날' : st === 'on' ? '출근 (누르면 안 나온 날로)' : '누르면 추가 출근'}"><small>${'일월화수목금토'[dw]}</small>${d}<i>${w ? '●' : st === 'off' ? '✕' : ''}</i></button>`; }).join('')}</div></section>`; };
  shell(`
    <div class="row between"><div><p class="eyebrow">PART-TIME</p><h1>🧽 파트타임 직원 관리</h1></div>
      <div class="row"><button class="primary" id="ptXlsx" ${list.length ? '' : 'disabled'}>📥 세무사용 엑셀 받기</button></div></div>
    <div class="row between month"><button id="pPrev" class="ghost">◀</button><b>${y}년 ${m}월</b><button id="pNext" class="ghost">▶</button></div>
    <p class="muted sm">근무 요일을 정하면 그 요일에 <b>●</b>(출근)이 자동으로 찍혀요. 못 나온 날은 눌러서 <b>✕</b>로, 원래 요일이 아닌데 나온 날은 빈칸을 눌러 <b>●</b>(초록)으로 바꿔요. 일요일·공휴일은 빼요.</p>
    ${list.length ? list.map(row).join('') : '<section class="card"><p class="muted">파트타임 직원이 없어요. 직원 명부에서 그 직원의 <b>☑ 파트타임</b>을 체크해 주세요.</p></section>'}
    <label class="chk sm"><input type="checkbox" id="ptRrn"> 엑셀에 주민등록번호 넣기 <span class="muted">(직원 명부에 입력된 번호)</span></label>`);
  document.getElementById('pPrev').onclick = () => go('parttime', { month: shift(-1) });
  document.getElementById('pNext').onclick = () => go('parttime', { month: shift(1) });
  const saveConf = async (uid, patch) => { conf.people[uid] = { ...cf(uid), ...patch }; await setDoc(doc(db, 'partTime', 'conf'), { people: conf.people, updatedAt: serverTimestamp() }); go('parttime', { month }); };
  $app.querySelectorAll('[data-pdw]').forEach((c) => c.onchange = () => { const u = c.dataset.pdw; saveConf(u, { dows: [...$app.querySelectorAll(`[data-pdw="${u}"]:checked`)].map((x) => +x.value) }); });
  $app.querySelectorAll('[data-phr]').forEach((c) => c.onchange = () => saveConf(c.dataset.phr, { hours: num(c.value) || 2 }));
  $app.querySelectorAll('[data-pwg]').forEach((c) => c.onchange = () => saveConf(c.dataset.pwg, { wage: num(c.value) }));
  $app.querySelectorAll('[data-pt]').forEach((b) => b.onclick = async () => {
    const [u, d] = b.dataset.pt.split(':'); const dn = +d;
    if (planned(u, dn)) { (mo.off[u] ||= {}); if (mo.off[u][dn]) delete mo.off[u][dn]; else mo.off[u][dn] = true; }
    else { (mo.extra[u] ||= {}); if (mo.extra[u][dn]) delete mo.extra[u][dn]; else mo.extra[u][dn] = true; }
    await setDoc(doc(db, 'partTime', month), { off: mo.off, extra: mo.extra, updatedAt: serverTimestamp(), updatedBy: me.name }); go('parttime', { month });
  });
  document.getElementById('ptXlsx').onclick = async (ev) => {
    ev.target.disabled = true;
    try {
      const withRrn = document.getElementById('ptRrn').checked;
      const rrn = {}; if (withRrn) await Promise.all(list.map(async (p) => { const d = await getDoc(doc(db, 'privInfo', p.uid)).catch(() => null); rrn[p.uid] = d?.exists() ? d.data().rrn || '' : ''; }));
      const mod = await import('exceljs/dist/exceljs.min.js'); const ExcelJS = mod.default || mod;
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet(`${m}월`);
      const thin = { style: 'thin' }, box = { top: thin, left: thin, bottom: thin, right: thin };
      const hours0 = list.length ? num(cf(list[0].uid).hours) : 2;
      ws.getCell('A1').value = `${y}년`; ws.getCell('B1').value = `${m}월`; ws.getCell('C1').value = `● : 한타임 근무 (${hours0}시간)`;
      // 머리글 (3~4행): 성명 · 주민등록번호 · 1~15 / 16~31 · 근무일수 · 근무시간(정상·연장) · 급여 칸
      const H1 = 3, H2 = 4, dayCol = (i) => 3 + i;   // C열부터 16칸
      ws.mergeCells(H1, 1, H2, 1); ws.getCell(H1, 1).value = '성명';
      ws.mergeCells(H1, 2, H2, 2); ws.getCell(H1, 2).value = '주민등록번호';
      for (let i = 0; i < 16; i++) { ws.getCell(H1, dayCol(i)).value = i < 15 ? i + 1 : ''; ws.getCell(H2, dayCol(i)).value = 16 + i <= 31 ? 16 + i : ''; }
      const cW = dayCol(16), cN = cW + 1, cX = cW + 2, cPay = cW + 3;
      ws.mergeCells(H1, cW, H2, cW); ws.getCell(H1, cW).value = '근무\n일수';
      ws.mergeCells(H1, cN, H1, cX); ws.getCell(H1, cN).value = '근무시간'; ws.getCell(H2, cN).value = '정상'; ws.getCell(H2, cX).value = '연장';
      [['급여총액', '건강보험료'], ['국민연금', '요양보험료'], ['소득세등', '기타공제액'], ['고용보험료', '차인지급액']].forEach(([a, b], k) => { ws.getCell(H1, cPay + k).value = a; ws.getCell(H2, cPay + k).value = b; });
      let r = H2 + 1, sumPay = 0;
      list.forEach((p) => {
        const c = cf(p.uid), ds = new Set(daysOf(p.uid)), hrs = ds.size * num(c.hours), pay = hrs * num(c.wage); sumPay += pay;
        ws.mergeCells(r, 1, r + 1, 1); ws.getCell(r, 1).value = p.name;
        ws.mergeCells(r, 2, r + 1, 2); ws.getCell(r, 2).value = withRrn ? rrn[p.uid] || '' : '';
        for (let i = 0; i < 16; i++) { if (i < 15 && ds.has(i + 1)) ws.getCell(r, dayCol(i)).value = '●'; if (16 + i <= last && ds.has(16 + i)) ws.getCell(r + 1, dayCol(i)).value = '●'; }
        ws.mergeCells(r, cW, r + 1, cW); ws.getCell(r, cW).value = ds.size;
        ws.mergeCells(r, cN, r + 1, cN); ws.getCell(r, cN).value = hrs;
        ws.mergeCells(r, cX, r + 1, cX);
        ws.getCell(r, cPay).value = pay || null; ws.getCell(r + 1, cPay + 3).value = pay || null;
        r += 2;
      });
      ws.mergeCells(r, 1, r + 1, 2); ws.getCell(r, 1).value = `인원 : ${list.length}명`;
      ws.getCell(r, cPay).value = sumPay || null; ws.getCell(r + 1, cPay + 3).value = sumPay || null;
      for (let rr = H1; rr <= r + 1; rr++) for (let cc = 1; cc <= cPay + 3; cc++) { const cell = ws.getCell(rr, cc); cell.border = box; cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; if (rr <= H2) cell.font = { bold: true }; }
      for (let rr = H2 + 1; rr <= r + 1; rr++) for (let k = 0; k < 4; k++) ws.getCell(rr, cPay + k).numFmt = '#,##0';
      ws.getColumn(1).width = 10; ws.getColumn(2).width = 16; for (let i = 0; i < 16; i++) ws.getColumn(dayCol(i)).width = 4.2;
      [cW, cN, cX].forEach((c2) => { ws.getColumn(c2).width = 6; }); for (let k = 0; k < 4; k++) ws.getColumn(cPay + k).width = 11;
      const buf = await wb.xlsx.writeBuffer();
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      a.download = `파트타임_근무_${y}년${m}월.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast('엑셀을 받았어요');
    } catch (e) { console.error(e); alert('엑셀을 만들지 못했어요: ' + (e.message || e)); }
    ev.target.disabled = false;
  };
}
async function renderPayroll() {
  const now = new Date();
  const month = sub?.month || `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const [y, m] = month.split('-').map(Number);
  const shift = (k) => { const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const all = await loadPeople();
  const ref = doc(db, 'payroll', month);
  const snap = await getDoc(ref);
  const saved = snap.exists() ? snap.data() : {};
  const rows = JSON.parse(JSON.stringify(saved.rows || {}));
  let payDate = saved.payDate || '';
  if (sub?.imported) { Object.assign(rows, sub.imported.rows); payDate = sub.imported.payDate || payDate; }
  const sal = {};
  (await getDocs(collection(db, 'salaries'))).docs.forEach((d) => { sal[d.id] = d.data(); });
  const conf = (await getDoc(doc(db, 'settings', 'payrollConf'))).data() || {};
  let accRate = conf.accRate === undefined || conf.accRate === null || conf.accRate === '' ? ACC_DEFAULT : Number(conf.accRate);
  const monthlyOf = (uid) => sal[uid]?.annual ? Math.round(sal[uid].annual / 12) : num(sal[uid]?.monthly);
  // 퇴직연금: 세전 월급여의 1/12. 입사 달은 실제 지급한 급여의 1/12, 입사 달보다 이전 달은 0원
  const hireMonth = (uid) => (all.find((p) => p.uid === uid)?.hireDate || '').slice(0, 7);
  const notYet = (uid) => { const h = all.find((p) => p.uid === uid)?.hireDate || ''; return !!h && (h.slice(0, 7) > month || (h.slice(0, 7) === month && h > ymd(now))); };
  const retireOf = (uid) => { const h = hireMonth(uid); if (h > month) return 0; if (h === month) return Math.round(payOf(rows[uid] || {}) / 12); const m = monthlyOf(uid); return m ? Math.round(m / 12) : 0; };
  const orgData = await loadOrg();
  const tmap = {}; (orgData.groups || []).forEach((g) => (g.members || []).forEach((m) => { tmap[m.name] = m.title || ''; }));
  const skip = new Set(all.filter((p) => noPay(p, tmap)).map((p) => p.uid));
  const hasData = (r) => r && (payOf(r) || dedOf(r));
  const current = all.filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사' && !skip.has(p.uid));
  const ids = [...new Set([...current.map((p) => p.uid), ...Object.keys(rows).filter((id) => !skip.has(id) || hasData(rows[id]))])];
  Object.keys(rows).forEach((id) => { if (!ids.includes(id)) delete rows[id]; });
  const pord = orgOrder(orgData); const prk = (n) => { const i = pord.findIndex((o) => o.name === n); return i < 0 ? 999 : i; };
  const people = ids.map((id) => all.find((p) => p.uid === id) || { uid: id, name: rows[id]?.name || '(삭제된 직원)', role: 'staff' })
    .sort((a, b) => prk(a.name) - prk(b.name) || (ROLE_RANK[a.role] ?? 9) - (ROLE_RANK[b.role] ?? 9) || a.name.localeCompare(b.name, 'ko'));
  people.forEach((p) => {
    rows[p.uid] ||= { pay: {}, ded: {}, status: '작성중' };
    rows[p.uid].pay ||= {}; rows[p.uid].ded ||= {};
  });
  const detail = sub?.detail ?? false;
  const warn = sub?.warn || '';
  let dirty = !!sub?.imported;

  const inp = (uid, grp, k, cls = '') => `<td class="${cls}"><input class="pin" data-u="${uid}" data-g="${grp}" data-k="${k}" inputmode="numeric" value="${num(rows[uid][grp]?.[k] ?? rows[uid][k]) ? comma(num(rows[uid][grp]?.[k] ?? rows[uid][k])) : ''}" placeholder="0"></td>`;
  const anyHidden = Object.values(rows).some((r) => hiddenPay(r));
  const payCols = detail ? PAY_ITEMS : ['기본급'];
  const dedCols = detail ? DED_ITEMS : [];
  shell(`
    <div class="row between"><div><p class="eyebrow">PAYROLL</p><h1>급여 관리</h1></div>
      <div class="row"><button id="prev" class="ghost">◀</button><div class="monthBox"><b>${monthTitle(month)} 급여</b>
        <label class="sm">지급일 <input type="date" id="payDate" value="${payDate}"></label></div><button id="next" class="ghost">▶</button></div></div>
    ${warn ? `<div class="card warn sm">${warn}</div>` : ''}
    ${!snap.exists() && !sub?.imported ? `<div class="card sm muted">${monthTitle(month)} 급여는 아직 입력되지 않았어요. 세무 급여대장 엑셀을 올리거나 칸에 직접 입력해 주세요.</div>` : ''}
    <div class="row between toolbar">
      <div class="row">
        <label class="upload primary">📤 세무 급여대장 엑셀 올리기<input type="file" id="xls" accept=".xlsx,.xls" hidden></label>
        <button id="copyPrev" class="ghost sm">📋 전월 불러오기</button>
        ${snap.exists() ? '<button id="delMonth" class="ghost sm danger">🗑️ 이 달 전체 삭제</button>' : ''}
        <button id="detail" class="ghost sm">${detail ? '🙈 항목 간단히' : '👁 항목 자세히 보기'}</button>
      </div>
      <label class="sm row">산재 요율 <input id="accRate" type="number" step="0.01" min="0" value="${accRate}" placeholder="0.66" title="치과(보건업) 0.6% + 출퇴근재해 0.06% = 0.66%. 근로복지공단 고지서 요율이 다르면 바꿔 주세요" style="width:5rem;flex:none">%</label>
      <label class="sm row">전체 상태 <select id="allStatus" style="width:auto;flex:none"><option value="">선택</option><option>작성중</option><option>확정</option><option>지급완료</option></select></label>
    </div>
    <div class="pay"><table>
      <thead>
        <tr><th rowspan="2">순번</th><th rowspan="2" class="nm">직원명</th><th rowspan="2">팀</th><th rowspan="2">직위</th>
          <th rowspan="2" class="hl">총 인건비<br><small>(지급+퇴직+지원)</small></th><th rowspan="2">실수령액</th>
          <th colspan="${payCols.length + 1 + (detail && anyHidden ? 1 : 0)}" class="ga">지급 항목</th><th colspan="${dedCols.length + 1}" class="gb">공제 항목</th>
          <th class="gc">퇴직</th><th class="gd">지원</th><th rowspan="2">메모</th><th rowspan="2">상태</th></tr>
        <tr>${payCols.map((t) => `<th>${t}</th>`).join('')}${detail && anyHidden ? '<th title="여름휴가비·직책수당·월차수당·자가운전보조금·야간근로수당">그 외</th>' : ''}<th class="ga">지급 계</th>${dedCols.map((t) => `<th>${t}</th>`).join('')}<th class="gb">공제 계</th>
          <th class="gc">월급여÷12</th><th class="gd">4대보험 회사분</th></tr>
      </thead>
      <tbody>
        ${people.map((p, i) => `<tr data-row="${p.uid}">
          <td>${i + 1}</td><td class="nm"><a href="#" data-slip="${p.uid}" title="명세서 미리보기"><b>${esc(p.name)}</b></a>${p.status === 'roster' ? ' <span class="tag gray">미가입</span>' : ''}${(p.work === '퇴사' || rows[p.uid].quitDate) ? ' <span class="tag gray">퇴사</span>' : ''}${notYet(p.uid) ? ` <span class="tag gray" title="입사일 ${esc(p.hireDate)}">입사 전</span>` : ''}</td>
          <td>${p.team ? `<span class="tag">${esc(p.team)}</span>` : '-'}</td><td>${esc(rows[p.uid].job || p.job || ROLES[p.role] || '')}</td>
          <td class="hl" data-t="cost"></td><td data-t="net"></td>
          ${payCols.map((k) => inp(p.uid, 'pay', k)).join('')}${detail && anyHidden ? `<td>${hiddenPay(rows[p.uid]) ? comma(hiddenPay(rows[p.uid])) : ''}</td>` : ''}<td class="ga" data-t="pay"></td>
          ${dedCols.map((k) => inp(p.uid, 'ded', k)).join('')}<td class="gb" data-t="ded"></td>
          <td class="gc"><input class="pin rin" data-u="${p.uid}" data-k="retireManual" inputmode="numeric" value="${rows[p.uid].retireManual === undefined || rows[p.uid].retireManual === null || rows[p.uid].retireManual === '' ? '' : comma(num(rows[p.uid].retireManual))}" title="비워 두면 자동(${hireMonth(p.uid) === month ? '입사 달이라 실제 지급한 급여÷12' : '세전 월급여÷12'}). 0을 넣으면 이 달은 퇴직연금 없음"></td><td class="gd" data-t="support"></td>
          <td><input class="pin memo" data-u="${p.uid}" data-g="" data-k="memo" value="${esc(rows[p.uid].memo || '')}"></td>
          <td><select data-u="${p.uid}" data-g="" data-k="status" class="st">${['작성중', '확정', '지급완료'].map((s) => `<option ${rows[p.uid].status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
        </tr>`).join('')}
      </tbody>
      <tfoot><tr><td colspan="4">합계 (${people.length}명)</td><td class="hl" data-f="cost"></td><td data-f="net"></td>
        ${payCols.map((k) => `<td data-f="p_${k}"></td>`).join('')}${detail && anyHidden ? '<td></td>' : ''}<td class="ga" data-f="pay"></td>${dedCols.map((k) => `<td data-f="d_${k}"></td>`).join('')}<td class="gb" data-f="ded"></td>
        <td class="gc" data-f="retire"></td><td class="gd" data-f="support"></td><td colspan="2"></td></tr></tfoot>
    </table></div>
    <div class="kpis">
      <div class="kpi big"><span>${monthTitle(month)} 총 인건비</span><b class="accent" id="fCost"></b></div>
      <div class="kpi"><span>지급 총액</span><b id="fPay"></b></div>
      <div class="kpi"><span>실수령 총액</span><b id="fNet"></b></div>
      <div class="kpi"><span>1인 평균 인건비</span><b id="fAvg"></b></div>
    </div>
    <div class="card sm" id="insSum"></div>
    <div class="row"><button id="savePay" class="primary">저장</button><span class="muted sm" id="dirty">${dirty ? '엑셀 내용을 불러왔어요. 확인 후 저장을 눌러 주세요.' : ''}</span></div>
    <p class="muted sm">· 상태가 <b>확정</b> 또는 <b>지급완료</b>인 직원은 저장하면 본인 계정의 <b>급여명세서</b>에 바로 보여요.<br>
      · 총 인건비 = 지급 계 + <b>퇴직연금(세전 월급여÷12, 자동 — 칸에 직접 숫자를 넣으면 그 달만 바뀌고, 비우면 다시 자동)</b> + <b>4대보험 회사 부담분(자동)</b>. 퇴직연금은 직원 명부에 연봉(세전 월급여)이 있어야 계산되고, <b>입사한 달</b>은 실제 지급한 급여(지급 계)÷12, <b>입사 전</b>은 0원이에요.<br>
      · 4대보험 회사분 = 국민연금·건강보험·장기요양은 직원 공제액과 같은 금액, 고용보험은 직원분 + 과세 급여×0.25%, 산재보험은 과세 급여×산재 요율(과세 급여 = 지급 계 − 식대·자가운전보조금 비과세분). 숫자에 마우스를 올리면 항목별 금액이 보여요.<br>
      · 직원 이름을 누르면 명세서를 미리 볼 수 있어요.</p>`);

  const recalc = () => {
    const t = { cost: 0, net: 0, pay: 0, ded: 0, retire: 0, support: 0 };
    people.forEach((p) => {
      const r = rows[p.uid], tr = $app.querySelector(`tr[data-row="${p.uid}"]`);
      const er = employerOf(r, accRate);
      const manual = r.retireManual !== undefined && r.retireManual !== null && r.retireManual !== '';
      r.retire = manual ? num(r.retireManual) : retireOf(p.uid); r.support = er.total;
      const ri = tr.querySelector('.rin'); ri.placeholder = retireOf(p.uid) ? comma(retireOf(p.uid)) : '0'; ri.classList.toggle('manual', manual);
      const sc = tr.querySelector('[data-t=support]'); sc.textContent = comma(er.total);
      sc.title = Object.entries(er).filter(([k]) => k !== 'total').map(([k, v]) => `${k} ${comma(v)}`).join('\n');
      tr.querySelector('[data-t=pay]').textContent = comma(payOf(r));
      tr.querySelector('[data-t=ded]').textContent = comma(dedOf(r));
      tr.querySelector('[data-t=net]').textContent = comma(netOf(r));
      tr.querySelector('[data-t=cost]').textContent = comma(costOf(r));
      t.cost += costOf(r); t.net += netOf(r); t.pay += payOf(r); t.ded += dedOf(r); t.retire += num(r.retire); t.support += num(r.support);
      payCols.forEach((k) => t['p_' + k] = (t['p_' + k] || 0) + num(r.pay[k]));
      dedCols.forEach((k) => t['d_' + k] = (t['d_' + k] || 0) + num(r.ded[k]));
    });
    Object.entries(t).forEach(([k, v]) => { const el = $app.querySelector(`[data-f="${k}"]`); if (el) el.textContent = comma(v); });
    const ins = { hl: 0, pen: 0, emp: 0, acc: 0 }, co = { hl: 0, pen: 0, emp: 0, acc: 0 };
    people.forEach((p) => { const r = rows[p.uid], d = r.ded || {}, er = employerOf(r, accRate);
      co.hl += er['건강보험'] + er['장기요양보험']; co.pen += er['국민연금']; co.emp += er['고용보험']; co.acc += er['산재보험'];
      ins.hl += num(d['건강보험']) + num(d['장기요양보험']) + er['건강보험'] + er['장기요양보험'];
      ins.pen += num(d['국민연금']) + er['국민연금']; ins.emp += num(d['고용보험']) + er['고용보험']; ins.acc += er['산재보험']; });
    const coSum = co.hl + co.pen + co.emp + co.acc, insSum = ins.hl + ins.pen + ins.emp + ins.acc;
    document.getElementById('insSum').innerHTML = `<b>회사가 추가로 내는 4대보험 (회사분) ${comma(coSum)}원</b><br>
      건강보험+장기요양 ${comma(co.hl)}원 · 국민연금 ${comma(co.pen)}원 · 고용보험 ${comma(co.emp)}원 · 산재보험 ${comma(co.acc)}원
      <br><br><b>고지서와 비교할 금액 (직원분 + 회사분) ${comma(insSum)}원</b><br>
      건강보험+장기요양 ${comma(ins.hl)}원 · 국민연금 ${comma(ins.pen)}원 · 고용보험 ${comma(ins.emp)}원 · 산재보험 ${comma(ins.acc)}원
      <br><span class="muted">직원분은 월급에서 이미 공제된 돈이라 회사 비용이 아니에요. 고지서에는 대표원장님 본인 보험료(전액 본인 부담)도 들어 있으니 그 금액을 빼고 비교해 주세요. 고용·산재는 신고된 월평균 보수로 고지돼서 매달 조금씩 다를 수 있어요.</span>`;
    document.getElementById('fCost').textContent = comma(t.cost) + '원';
    document.getElementById('fPay').textContent = comma(t.pay) + '원';
    document.getElementById('fNet').textContent = comma(t.net) + '원';
    document.getElementById('fAvg').textContent = people.length ? comma(t.cost / people.length) + '원' : '-';
  };
  const mark = () => { dirty = true; document.getElementById('dirty').textContent = '저장 안 된 변경 있음'; };
  $app.querySelectorAll('.pin, .st').forEach((el) => {
    const { u, g, k } = el.dataset;
    const text = el.classList.contains('memo') || el.classList.contains('st');
    el.oninput = () => { const v = el.classList.contains('rin') ? (el.value.trim() === '' ? '' : num(el.value)) : text ? el.value : num(el.value); if (g) rows[u][g][k] = v; else rows[u][k] = v; mark(); recalc(); };
    if (el.classList.contains('rin')) {
      el.onfocus = () => { el.value = el.value.trim() === '' ? '' : String(num(el.value)); el.select(); };
      el.onblur = () => { el.value = el.value.trim() === '' ? '' : comma(num(el.value)); };
    } else if (!text) {
      el.onfocus = () => { el.value = num(el.value) || ''; el.select(); };
      el.onblur = () => { el.value = num(el.value) ? comma(num(el.value)) : ''; };
    }
  });
  recalc();
  document.getElementById('payDate').oninput = (e) => { payDate = e.target.value; mark(); };
  document.getElementById('accRate').onchange = async (e) => {
    accRate = e.target.value === '' ? ACC_DEFAULT : Number(e.target.value) || 0; e.target.value = accRate; recalc();
    await setDoc(doc(db, 'settings', 'payrollConf'), { accRate, updatedAt: serverTimestamp() }); toast('산재 요율을 저장했어요');
  };
  const leave = (fn) => () => { if (dirty && !confirm('저장하지 않은 변경이 있어요. 이동할까요?')) return; fn(); };
  document.getElementById('prev').onclick = leave(() => go('payroll', { month: shift(-1), detail }));
  document.getElementById('next').onclick = leave(() => go('payroll', { month: shift(1), detail }));
  document.getElementById('detail').onclick = leave(() => go('payroll', { month, detail: !detail }));
  document.getElementById('allStatus').onchange = (e) => {
    if (!e.target.value) return;
    people.forEach((p) => rows[p.uid].status = e.target.value);
    $app.querySelectorAll('.st').forEach((s) => s.value = e.target.value); mark();
  };
  $app.querySelectorAll('[data-slip]').forEach((a) => a.onclick = (e) => {
    e.preventDefault();
    const p = people.find((x) => x.uid === a.dataset.slip);
    const w = document.createElement('div'); w.className = 'modal';
    w.innerHTML = `<div class="modalBox">${slipHtml(slipData(month, payDate, p, rows[p.uid]))}<div class="row"><button class="primary" id="closeM">닫기</button></div></div>`;
    document.body.appendChild(w); w.onclick = (ev) => { if (ev.target === w || ev.target.id === 'closeM') w.remove(); };
  });
  document.getElementById('delMonth')?.addEventListener('click', async () => {
    if (!confirm(`${monthTitle(month)} 급여 내용을 모두 지울까요?\n직원들에게 공개된 이 달 급여명세서도 함께 지워지고, 되돌릴 수 없어요.`)) return;
    const slips = await getDocs(collection(db, 'payslips'));
    for (const d of slips.docs) if (d.id.startsWith(month + '_')) await deleteDoc(d.ref);
    await deleteDoc(ref);
    toast('삭제했어요'); go('payroll', { month, detail });
  });
  document.getElementById('copyPrev').onclick = async () => {
    const p = await getDoc(doc(db, 'payroll', shift(-1)));
    if (!p.exists()) return toast('전월 급여 기록이 없어요');
    if (!confirm('전월 금액으로 이번 달 표를 채울까요? (저장 전까지는 반영되지 않아요)')) return;
    const prev = p.data().rows || {};
    const imported = { rows: {}, payDate };
    Object.entries(prev).forEach(([id, r]) => { imported.rows[id] = { ...JSON.parse(JSON.stringify(r)), status: '작성중' }; });
    go('payroll', { month, detail, imported });
  };
  document.getElementById('xls').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    let data;
    try { data = await parsePayrollExcel(file); } catch (err) { console.error(err); return alert(err.message || '엑셀을 읽지 못했어요.'); }
    const target = data.month || month;
    if (data.month && data.month !== month && !confirm(`엑셀은 ${monthTitle(data.month)} 급여대장이에요. ${monthTitle(data.month)} 급여로 넣을까요?`)) return;
    const msgs = [];
    // 이름으로 직원 찾기, 없으면 명부(미가입)로 추가
    const missing = data.people.filter((x) => !all.some((p) => p.name === x.name && p.status !== 'rejected'));
    if (missing.length && confirm(`직원 명부에 없는 이름이 ${missing.length}명 있어요: ${missing.map((x) => x.name).join(', ')}\n명부에 추가할까요? (취소하면 이 사람들은 건너뛰어요)`)) {
      for (const x of missing) {
        const r = await addDoc(collection(db, 'users'), { name: x.name, job: x.job, dept: x.dept, team: '', role: 'staff', phone: '', email: '',
          hireDate: x.hireDate, work: x.quitDate ? '퇴사' : '재직', annualAdjust: 0, status: 'roster', createdAt: serverTimestamp() });
        all.push({ uid: r.id, name: x.name, status: 'roster', role: 'staff', hireDate: x.hireDate });
      }
      msgs.push(`명부에 ${missing.length}명을 새로 추가했어요.`);
    }
    const imported = { rows: {}, payDate: data.payDate };
    const prevRows = target === month ? rows : ((await getDoc(doc(db, 'payroll', target))).data()?.rows || {});
    const filled = [];
    for (const x of data.people) {
      const p = all.find((q) => q.name === x.name && q.status !== 'rejected');
      if (!p) continue;
      const old = prevRows[p.uid] || {};
      imported.rows[p.uid] = { pay: x.pay, ded: x.ded, memo: old.memo || '', status: '확정', ...(old.retireManual !== undefined ? { retireManual: old.retireManual } : {}),
        name: x.name, job: x.job, dept: x.dept, hireDate: x.hireDate, quitDate: x.quitDate };
      const calc = imported.rows[p.uid];
      if (x.fileNet && Math.abs(netOf(calc) - x.fileNet) > 1) msgs.push(`⚠️ ${x.name}: 엑셀 실수령액(${comma(x.fileNet)})과 계산값(${comma(netOf(calc))})이 달라요. 확인해 주세요.`);
      if (!p.hireDate && x.hireDate && p.status) { await updateDoc(doc(db, 'users', p.uid), { hireDate: x.hireDate }); filled.push(x.name); }
    }
    if (filled.length) msgs.push(`입사일이 비어 있던 ${filled.join(', ')}의 입사일을 엑셀 기준으로 넣었어요.`);
    msgs.unshift(`📤 ${monthTitle(target)} 급여대장에서 ${Object.keys(imported.rows).length}명을 불러왔어요. 확인 후 <b>저장</b>을 눌러 주세요.`);
    go('payroll', { month: target, detail: true, imported, warn: msgs.join('<br>') });
  };
  document.getElementById('savePay').onclick = async (ev) => {
    ev.target.disabled = true;
    const clean = {};
    people.forEach((p) => { clean[p.uid] = JSON.parse(JSON.stringify({ ...rows[p.uid], name: p.name })); });
    await setDoc(ref, { rows: clean, payDate, updatedAt: serverTimestamp(), updatedBy: me.name });
    // 직원별 명세서 공개/회수
    let n = 0;
    const fail = [];
    for (const p of people) {
      const sref = doc(db, 'payslips', `${month}_${p.uid}`);
      try {
        if (['확정', '지급완료'].includes(clean[p.uid].status)) { await setDoc(sref, slipData(month, payDate, p, clean[p.uid])); n++; }
        else await deleteDoc(sref).catch(() => {});
      } catch (er) { console.error(er); fail.push(p.name); }
    }
    if (fail.length) alert('명세서를 만들지 못한 직원: ' + fail.join(', '));
    dirty = false; document.getElementById('dirty').textContent = ''; ev.target.disabled = false;
    toast(`저장했어요 · 명세서 ${n}명 공개`);
  };
}

// ---------- 급여명세서 ----------
function slipData(month, payDate, p, r) {
  return {
    uid: p.uid, month, payDate: payDate || '', clinicName: theme.clinicName,
    name: p.name, dept: r.dept || p.dept || '', job: r.job || p.job || '', hireDate: r.hireDate || p.hireDate || '',
    pay: PAY_ALL.filter((k) => PAY_ITEMS.includes(k) || num(r.pay?.[k])).map((k) => ({ k, v: num(r.pay?.[k]) })), ded: DED_ITEMS.map((k) => ({ k, v: num(r.ded?.[k]) })),   // Firestore는 배열 안 배열을 못 저장해서 {k, v} 모양
    payTotal: payOf(r), dedTotal: dedOf(r), net: netOf(r)
  };
}
function slipHtml(s) {
  const kv = (x) => Array.isArray(x) ? x : x ? [x.k, x.v] : [];
  s = { ...s, pay: (s.pay || []).map(kv), ded: (s.ded || []).map(kv) };
  const n = Math.max(s.pay.length, s.ded.length);
  const v = (x) => x ? comma(x) : '';
  return `<div class="slip">
    <h2 class="slipTitle">${monthTitle(s.month)} 급상여명세서</h2>
    <div class="slipInfo">
      <div>회사명 : ${esc(s.clinicName)}</div><div>입사일 : ${esc(s.hireDate || '-')}</div>
      <div>성명 : <b>${esc(s.name)}</b></div><div>지급일 : ${esc(s.payDate || '-')}</div>
      <div>부서 : ${esc(s.dept || '')}</div><div>직위 : ${esc(s.job || '')}</div>
    </div>
    <table class="slipTbl">
      <tr><th colspan="4" class="cap">세부 내역</th></tr>
      <tr><th colspan="2">지 급</th><th colspan="2">공 제</th></tr>
      <tr><th>임금 항목</th><th>지급 금액</th><th>공제 항목</th><th>공제 금액</th></tr>
      ${Array.from({ length: n }, (_, i) => `<tr><td>${s.pay[i]?.[0] || ''}</td><td class="r">${v(s.pay[i]?.[1])}</td><td>${s.ded[i]?.[0] || ''}</td><td class="r">${v(s.ded[i]?.[1])}</td></tr>`).join('')}
      <tr class="sum"><th>지급액 계</th><td class="r">${comma(s.payTotal)}</td><th>공제액 계</th><td class="r">${comma(s.dedTotal)}</td></tr>
      <tr class="sum"><td colspan="2" class="blank"></td><th>실수령액</th><td class="r net">${comma(s.net)}</td></tr>
    </table>
    <p class="slipFoot">귀하의 노고에 감사드립니다.</p>
  </div>`;
}
// 내 급여명세서: 누구든 본인 것만. 급여명세서 관리(원장): 직원을 골라서 봐요
async function renderMySlips(adminMode) {
  const admin = adminMode && me.role === 'admin';
  const snap = await getDocs(admin ? collection(db, 'payslips') : query(collection(db, 'payslips'), where('uid', '==', me.uid)));
  const all = snap.docs.map((d) => d.data());
  // 관리자: 직원을 골라서 볼 수 있음
  let who = me.uid, people = [];
  if (admin) {
    const names = {}; all.forEach((x) => { names[x.uid] = x.name || names[x.uid] || ''; });
    const order = orgOrder(await loadOrg());
    const rankOf = (n) => { const i = order.findIndex((o) => o.name === n); return i < 0 ? 999 : i; };
    people = Object.entries(names).map(([uid, name]) => ({ uid, name })).sort((a, b) => rankOf(a.name) - rankOf(b.name) || a.name.localeCompare(b.name, 'ko'));
    who = sub?.uid || people[0]?.uid;
  }
  const slips = all.filter((x) => x.uid === who).sort((a, b) => b.month.localeCompare(a.month));
  const cur = slips.find((x) => x.month === sub?.month) || slips[0];
  shell(`
    <div class="row between noprint"><div><p class="eyebrow">PAYSLIP</p><h1>${admin ? '급여명세서 관리' : '내 급여명세서'}</h1></div>
      <div class="row">
        ${admin && people.length ? `<select id="su" style="width:auto;flex:none" title="관리자: 직원 선택">${people.map((x) => `<option value="${x.uid}" ${x.uid === who ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}
        ${slips.length ? `<select id="sm" style="width:auto;flex:none">${slips.map((x) => `<option value="${x.month}" ${x === cur ? 'selected' : ''}>${monthTitle(x.month)}</option>`).join('')}</select>
        <button id="print" class="ghost">🖨️ 인쇄 / PDF 저장</button>` : ''}</div></div>
    ${admin ? '<p class="muted sm noprint">관리자는 직원을 골라 그 직원이 보는 명세서를 그대로 확인할 수 있어요. (상태가 확정·지급완료인 달만 직원에게 보여요)</p>' : ''}
    ${cur ? `<section class="card slipCard">${slipHtml(cur)}</section>` : '<section class="card"><p class="muted">아직 공개된 급여명세서가 없어요.</p></section>'}
    <p class="muted sm noprint">명세서는 본인과 관리자만 볼 수 있어요.</p>`);
  const v = admin ? 'slipsAdm' : 'slips';
  document.getElementById('su')?.addEventListener('change', (e) => go(v, { uid: e.target.value }));
  document.getElementById('sm')?.addEventListener('change', (e) => go(v, { uid: who, month: e.target.value }));
  document.getElementById('print')?.addEventListener('click', () => window.print());
}

// ---------- 근무표 (달력 / 표) ----------
// 우리 치과 근무표 형식: 그날 '연차' / '비번(주휴)' / '야간빠짐(월요일 야간 오프)' 인 사람을 표시
const LEGACY = { '휴무': '비번', '야간': '야간빠짐', '오전': '오전반차', '오후': '오후반차', '시간차': '반차' };
const codeOf = (c) => LEGACY[c] || c || '';
// 오전비번·오후비번: 비번을 반나절씩 나눠 쓰는 날 (근무표에서 관리자·총괄실장만 넣어요)
const HALF_OFF = ['오전비번', '오후비번'];
const isOff = (c) => c === '비번' || HALF_OFF.includes(c);
const LINES = [['연차', ['연차', '오전반차', '오후반차', '반차', ...LEAVE_KINDS.slice(3)]], ['비번', ['비번', ...HALF_OFF]], ['야간빠짐', ['야간빠짐']]];
const SUFFIX = { '오전반차': '(오전)', '오후반차': '(오후)', '반차': '(반)', '오전비번': '(오전)', '오후비번': '(오후)' };
const HOLIDAYS = {
  '2026-01-01': '신정', '2026-02-16': '설날', '2026-02-17': '설날', '2026-02-18': '설날', '2026-03-01': '삼일절', '2026-03-02': '대체공휴일',
  '2026-05-05': '어린이날', '2026-05-24': '부처님 오신 날', '2026-05-25': '대체공휴일', '2026-06-03': '지방선거', '2026-06-06': '현충일',
  '2026-08-15': '광복절', '2026-08-17': '대체공휴일', '2026-09-24': '추석', '2026-09-25': '추석', '2026-09-26': '추석', '2026-10-03': '개천절',
  '2026-10-05': '대체공휴일', '2026-10-09': '한글날', '2026-12-25': '성탄절',
  '2027-01-01': '신정', '2027-02-06': '설날', '2027-02-07': '설날', '2027-02-08': '설날', '2027-02-09': '설날 대체공휴일', '2027-03-01': '삼일절',
  '2027-05-01': '근로자의 날', '2027-05-03': '근로자의 날 대체공휴일', '2027-05-05': '어린이날', '2027-05-13': '부처님 오신 날', '2027-06-06': '현충일',
  '2027-07-17': '제헌절', '2027-07-19': '제헌절 대체공휴일', '2027-08-15': '광복절', '2027-08-16': '광복절 대체공휴일', '2027-09-14': '추석',
  '2027-09-15': '추석', '2027-09-16': '추석', '2027-10-03': '개천절', '2027-10-04': '개천절 대체공휴일', '2027-10-09': '한글날',
  '2027-10-11': '한글날 대체공휴일', '2027-12-25': '성탄절', '2027-12-27': '성탄절 대체공휴일'
};

// 고정 비번(매주 같은 요일): schedules/_fixed { fixed: { uid: [요일] } }
// 그 달 근무표를 처음 열 때 빈칸에 비번을 넣고, 넣은 사람은 fixedApplied에 적어 둬요 (그 뒤 손으로 바꾼 건 그대로 둬요)
async function loadFixedOff() { const d = await getDoc(doc(db, 'schedules', '_fixed')).catch(() => null); return (d?.exists() && d.data().fixed) || {}; }
function applyFixedOff(data, month, fixed, force = []) {
  const [y, m] = month.split('-').map(Number), last = new Date(y, m, 0).getDate(); let n = 0;
  data.fixedApplied ||= {};
  Object.entries(fixed).forEach(([uid, dows]) => {
    if (data.fixedApplied[uid] && !force.includes(uid)) return;
    if (!data.people.some((p) => p.uid === uid)) return;
    data.cells[uid] ||= {};
    for (let d = 1; d <= last; d++) { const dt = new Date(y, m - 1, d); if (!dows.includes(dt.getDay()) || HOLIDAYS[`${month}-${pad(d)}`] || data.holidays?.[d]) continue; if (!data.cells[uid][d]) { data.cells[uid][d] = '비번'; n++; } }
    data.fixedApplied[uid] = true;
  });
  return n;
}
async function renderSchedule() {
  const now = new Date();
  const month = sub?.month || `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const mode = sub?.mode || 'cal';
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  const ref = doc(db, 'schedules', month);
  const snap = await getDoc(ref);
  const data = snap.exists() ? snap.data() : { people: [], cells: {}, holidays: {} };
  data.cells ||= {}; data.people ||= []; data.holidays ||= {};
  Object.values(data.cells).forEach((c) => Object.keys(c).forEach((d) => { c[d] = codeOf(c[d]); }));
  const editor = canApprove();
  let savedCells = cloneCells(data.cells);   // 마지막으로 저장된 상태 (변경 내역 비교용)
  const org = await loadOrg();
  const order = orgOrder(org);
  let seeded = false;
  if (editor) {   // 재직자로 명단 맞추기
    const act = (await loadPeople()).filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사' && !isPart(p));
    act.forEach((p) => { const o = data.people.find((x) => x.uid === p.uid); if (o) { o.name = p.name; o.team = p.team || ''; } else data.people.push({ uid: p.uid, name: p.name, team: p.team || '' }); });
    data.people = data.people.filter((x) => act.some((p) => p.uid === x.uid) || Object.keys(data.cells[x.uid] || {}).length);
  }
  // 조직도 순서로 정렬 + 그룹
  const rank = (name) => { const i = order.findIndex((o) => o.name === name); return i < 0 ? 999 : i; };
  const groupOf = (name) => order.find((o) => o.name === name) || { group: '기타', doctor: false, gi: 999 };
  // 진료팀 고년차/저년차 색: 조직도의 직급으로 정해요 (팀장·시니어 = 고년차, 주니어·엔트리 = 저년차)
  const titleOf = {}, colorOf = {}; (org.groups || []).forEach((g) => (g.members || []).forEach((m) => { titleOf[m.name] = m.title || ''; colorOf[m.name] = m.color || ''; }));
  const anyColor = Object.values(colorOf).some(Boolean);
  const look = personLook(org); const tierOf = look.cls;
  data.people.sort((a, b) => look.byName(a.name, b.name));
  const shift = (k) => { const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const hol = (d) => data.holidays[d] || HOLIDAYS[`${month}-${pad(d)}`] || '';
  const nameOf = (uid) => data.people.find((p) => p.uid === uid)?.name || '';
  const fixed = await loadFixedOff();
  let fixedNew = 0;
  if (editor && month >= ymd(new Date()).slice(0, 7)) fixedNew = applyFixedOff(data, month, fixed);   // 이번 달·앞으로의 달만
  const saveAll = async (how = '근무표 수정') => {
    await setDoc(ref, { people: data.people, cells: data.cells, holidays: data.holidays, fixedApplied: data.fixedApplied || {}, updatedAt: serverTimestamp(), updatedBy: me.name });
    await logSched(month, savedCells, data.cells, data.people, how); savedCells = cloneCells(data.cells);
    try { const r = await syncSchedLeaves(month, data); const msg = syncMsg(r); if (msg) setTimeout(() => toast('🌴 ' + msg), 600); }
    catch (e) { console.warn(e); alert('근무표는 저장했지만 연차 기록을 맞추지 못했어요: ' + (e.code || e.message)); }
  };

  const head = `
    <div class="row between"><div><p class="eyebrow">SCHEDULE</p><h1>근무표</h1></div>
      <div class="chips seg2"><button data-mode="cal" class="${mode === 'cal' ? 'on' : ''}">📅 달력</button><button data-mode="table" class="${mode === 'table' ? 'on' : ''}">📋 표</button></div></div>
    <div class="row between month"><button id="prev" class="ghost">◀</button><b>${y}년 ${m}월</b><button id="next" class="ghost">▶</button></div>
    ${seeded ? `<div class="card warn sm row between"><span>📥 근무표2027 시트에 입력돼 있던 ${y}년 ${m}월 내용을 불러왔어요. 확인 후 저장해 주세요.</span><button id="saveSeed" class="primary sm">저장</button></div>` : ''}`;

  if (mode === 'cal') {
    const first = new Date(y, m - 1, 1).getDay();
    const cells = [];
    for (let i = 0; i < first; i++) cells.push(null);
    for (let d = 1; d <= last; d++) cells.push(d);
    while (cells.length % 7) cells.push(null);
    const dayHtml = (d) => {
      if (!d) return '<td class="cd out"></td>';
      const dw = new Date(y, m - 1, d).getDay(), h = hol(d);
      const lines = LINES.map(([label, codes]) => {
        const ns = data.people.filter((p) => codes.includes(codeOf(data.cells[p.uid]?.[d])));
        if (!ns.length) return '';
        return `<div class="ln l-${label}"><span>${label}</span>${ns.map((p) => { const c = codeOf(data.cells[p.uid][d]); return `<em class="${p.uid === me.uid ? 'mine' : ''} ${tierOf(p.name)}">${esc(p.name)}${SUFFIX[c] || (c !== '연차' && c !== label ? `(${esc(c)})` : '')}</em>`; }).join('')}</div>`;
      }).join('');
      return `<td class="cd ${dw === 0 ? 'sun' : dw === 6 ? 'sat' : ''} ${h ? 'hol' : ''} ${editor ? 'edit' : ''}" data-day="${d}">
        <div class="dn"><b>${d}</b>${h ? `<small>${esc(h)}</small>` : ''}</div>${dw === 0 && !lines ? '<div class="muted sm closed">휴진</div>' : lines}</td>`;
    };
    shell(`${head}
      <div class="calWrap"><table class="cal"><tr>${'일월화수목금토'.split('').map((w, i) => `<th class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</th>`).join('')}</tr>
        ${Array.from({ length: cells.length / 7 }, (_, w) => `<tr>${cells.slice(w * 7, w * 7 + 7).map(dayHtml).join('')}</tr>`).join('')}</table></div>
      <div class="legend sm"><span class="ln l-연차"><span>연차</span></span> (오전)=오전반차 0.4일 (오후)=오후반차 0.6일 <span class="ln l-비번"><span>비번</span></span> 주휴 (비번 줄의 (오전)·(오후)=반나절 비번) <span class="ln l-야간빠짐"><span>야간빠짐</span></span> 월요일 야간 오프 · ${anyColor ? '이름 색은 조직도에서 정한 업무 그룹 색이에요' : '<em class="t-senior">고년차</em> <em class="t-junior">저년차</em>'}
        ${editor ? ' · <b>날짜를 누르면 쉬는 사람을 넣을 수 있어요.</b>' : ''}</div>`);
  } else {
    let stamp = sub?.stamp ?? '비번';
    const DOW = '일월화수목금토';
    const STAMPS2 = [['', '근무'], ['비번', '비번'], ['오전비번', '오전비번'], ['오후비번', '오후비번'], ['연차', '연차'], ['오전반차', '오전반차'], ['오후반차', '오후반차'], ['야간빠짐', '야간빠짐']];
    const SHORT = { '야간빠짐': '야간', '오전반차': '오전', '오후반차': '오후', '오전비번': '비전', '오후비번': '비후' };
    const cellHtml = (uid, d) => { const c = codeOf(data.cells[uid]?.[d]); return `<td data-u="${uid}" data-d="${d}" title="${esc(c)}" class="c ${c ? (['비번', '연차', '오전반차', '오후반차', '야간빠짐', '반차'].includes(c) ? 'k-' + c : isOff(c) ? 'k-비번' : 'k-etc') : ''} ${new Date(y, m - 1, d).getDay() === 0 ? 'sun' : ''} ${hol(d) ? 'hol' : ''}">${SHORT[c] || (c.length > 3 ? c.slice(0, 2) : c)}</td>`; };
    let lastG = null;
    const rows = data.people.map((p) => {
      const g = groupOf(p.name);
      const sep = g.group !== lastG ? `<tr class="grp ${g.doctor ? 'doc' : ''}"><th class="nm" colspan="${last + 1}">${esc(g.group)}</th></tr>` : '';
      lastG = g.group;
      return sep + `<tr class="${p.uid === me.uid ? 'mine' : ''}"><th class="nm"><span class="${tierOf(p.name)}">${esc(p.name)}</span></th>${Array.from({ length: last }, (_, i) => cellHtml(p.uid, i + 1)).join('')}</tr>`;
    }).join('');
    shell(`${head}
      ${editor ? `<div class="chips stamps">${STAMPS2.map(([k, t]) => `<button data-s="${k}" class="${stamp === k ? 'on' : ''} ${k ? 'k-' + k : ''}">${t}</button>`).join('')}</div>
        <p class="muted sm">도장을 고르고 칸을 누르세요. 빈칸은 정상 근무예요.</p>` : ''}
      <div class="sched"><table>
        <tr><th class="nm">이름</th>${Array.from({ length: last }, (_, i) => { const dw = new Date(y, m - 1, i + 1).getDay(); return `<th class="${dw === 0 || hol(i + 1) ? 'sun' : dw === 6 ? 'sat' : ''}" title="${esc(hol(i + 1))}">${i + 1}<br><small>${DOW[dw]}</small></th>`; }).join('')}</tr>
        ${rows || `<tr><td class="muted" colspan="${last + 1}">아직 근무표가 없어요.</td></tr>`}
      </table></div>
      ${editor ? `<div class="row"><button id="saveSched" class="primary">근무표 저장</button><button class="ghost" id="fixOpen">📌 고정 비번</button><span class="muted sm" id="dirty"></span></div><div id="fixBox"></div>` : ''}`);
  if (fixedNew) { await saveAll('고정 비번 자동'); toast(`📌 고정 비번 ${fixedNew}칸을 넣었어요`); }
  document.getElementById('fixOpen')?.addEventListener('click', async () => {
    const box = document.getElementById('fixBox'); const fx = JSON.parse(JSON.stringify(fixed));
    const DW = [[1, '월'], [2, '화'], [3, '수'], [4, '목'], [5, '금'], [6, '토']];
    box.innerHTML = `<section class="card"><h2>📌 고정 비번</h2><p class="muted sm">매주 같은 요일에 쉬는 사람을 정해 두면, 근무표를 열 때 그 요일 빈칸에 비번이 자동으로 들어가요. 이미 들어간 비번을 그 주만 바꾸려면 근무표에서 그 칸만 고치면 돼요.</p>
      <div class="tbl"><table><tr><th>이름</th>${DW.map(([, l]) => `<th>${l}</th>`).join('')}</tr>
      ${data.people.map((p) => `<tr><td>${esc(p.name)}</td>${DW.map(([d]) => `<td><input type="checkbox" data-fx="${p.uid}" data-fd="${d}" ${(fx[p.uid] || []).includes(d) ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}</table></div>
      <div class="row"><button class="primary" id="fixSave">저장하고 이 달에 넣기</button></div></section>`;
    box.scrollIntoView({ behavior: 'smooth' });
    document.getElementById('fixSave').onclick = async () => {
      const nf = {}; box.querySelectorAll('[data-fx]:checked').forEach((c) => { (nf[c.dataset.fx] ||= []).push(+c.dataset.fd); });
      const changed = [...new Set([...Object.keys(nf), ...Object.keys(fixed)])].filter((u) => JSON.stringify(nf[u] || []) !== JSON.stringify(fixed[u] || []));
      await setDoc(doc(db, 'schedules', '_fixed'), { fixed: nf, updatedAt: serverTimestamp(), updatedBy: me.name });
      const n = applyFixedOff(data, month, nf, changed.filter((u) => nf[u]));
      await saveAll('고정 비번'); toast(`고정 비번을 저장했어요${n ? ` · 이 달에 ${n}칸 넣었어요` : ''}`); go('work', { tab: 'schedule', month, mode });
    };
  });
    if (editor) {
      $app.querySelectorAll('.stamps button').forEach((b) => b.onclick = () => { stamp = b.dataset.s; $app.querySelectorAll('.stamps button').forEach((x) => x.classList.toggle('on', x === b)); });
      const bindCell = (td) => td.onclick = () => {
        const { u, d } = td.dataset;
        data.cells[u] ||= {};
        const next = codeOf(data.cells[u][d]) === stamp ? '' : stamp;
        if (next) data.cells[u][d] = next; else delete data.cells[u][d];
        td.outerHTML = cellHtml(u, Number(d));
        bindCell($app.querySelector(`td[data-u="${u}"][data-d="${d}"]`));
        document.getElementById('dirty').textContent = '저장 안 된 변경 있음';
      };
      $app.querySelectorAll('td.c').forEach(bindCell);
      document.getElementById('saveSched').onclick = async () => { await saveAll(); toast('근무표를 저장했어요'); document.getElementById('dirty').textContent = ''; };
    }
  }

  // 관리자·총괄실장: 이 달 근무표 변경 내역
  if (editor) {
    const lg = (await getDoc(doc(db, 'schedules', '_log_' + month)).catch(() => null))?.data()?.items || [];
    const lbl = (c) => c || '근무';
    const when = (iso) => { const t = new Date(iso); return `${t.getMonth() + 1}/${t.getDate()} ${pad(t.getHours())}:${pad(t.getMinutes())}`; };
    const row = (e) => `<div class="slog"><div class="slogH"><b>${when(e.at)}</b> · ${esc(e.by || '')} <span class="tag gray">${esc(e.how || '')}</span></div>
      <div class="slogC">${(e.ch || []).map((c) => `<span>${m}/${c.d} <b>${esc(c.n)}</b> ${esc(lbl(c.from))} → <b>${esc(lbl(c.to))}</b></span>`).join('')}</div></div>`;
    const list = [...lg].reverse();
    const sec = document.createElement('section'); sec.className = 'card schedLog';
    sec.innerHTML = `<h3>📝 ${m}월 근무표 변경 내역 <small class="muted">(관리자·총괄실장만 보여요 · 최근 것이 위)</small></h3>
      ${list.length ? list.slice(0, 20).map(row).join('') + (list.length > 20 ? `<details><summary class="sm">이전 내역 ${list.length - 20}건 더 보기</summary>${list.slice(20).map(row).join('')}</details>` : '')
        : '<p class="muted sm">아직 이 달에 바뀐 내역이 없어요. 앞으로 입력·수정·삭제하면 여기에 쌓여요.</p>'}`;
    (document.querySelector('main') || $app).appendChild(sec);
  }

  // 공통 버튼
  const cur = { month, mode };
  $app.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => go('work', { tab: 'schedule', month, mode: b.dataset.mode }));
  document.getElementById('prev').onclick = () => go('work', { tab: 'schedule', ...cur, month: shift(-1) });
  document.getElementById('next').onclick = () => go('work', { tab: 'schedule', ...cur, month: shift(1) });
  document.getElementById('saveSeed')?.addEventListener('click', async () => { await saveAll(); toast('저장했어요'); go('work', { tab: 'schedule', ...cur }); });

  // 달력에서 날짜 누르면 편집 창 (마지막에 고른 종류를 기억해요)
  let dStamp = '연차';
  if (editor && mode === 'cal') $app.querySelectorAll('td.cd[data-day]').forEach((td) => td.onclick = () => {
    const d = Number(td.dataset.day);
    const dw = '일월화수목금토'[new Date(y, m - 1, d).getDay()];
    const sel = {};   // uid → code
    data.people.forEach((p) => { const c = codeOf(data.cells[p.uid]?.[d]); if (c) sel[p.uid] = c; });
    const w = document.createElement('div'); w.className = 'modal';
    const groups = [];
    data.people.forEach((p) => { const g = groupOf(p.name).group; let x = groups.find((q) => q.g === g); if (!x) groups.push(x = { g, ps: [] }); x.ps.push(p); });
    const DCODES = [['연차', '연차', '종일'], ['오전반차', '오전반차', '0.4일'], ['오후반차', '오후반차', '0.6일'], ['비번', '비번', '종일'], ['오전비번', '오전 비번', '반나절'], ['오후비번', '오후 비번', '반나절'], ['야간빠짐', '야간빠짐', '월 야간'], ['', '근무로 되돌리기', '']];
    const lineOf = (c) => (LINES.find((l) => l[1].includes(c)) || ['기타'])[0];
    const SHORTL = { '오전반차': '오전반차', '오후반차': '오후반차', '오전비번': '오전비번', '오후비번': '오후비번' };
    const drawM = () => {
      const summ = DCODES.filter(([c]) => c).map(([c, l]) => { const ns = data.people.filter((p) => sel[p.uid] === c).map((p) => esc(p.name)); return ns.length ? `<div><b class="ln l-${lineOf(c)}"><span>${l}</span></b> ${ns.join(', ')}</div>` : ''; }).join('');
      w.innerHTML = `<div class="modalBox dayEd">
        <h2>${m}월 ${d}일 (${dw})</h2>
        <label class="sm">휴일 이름 (비우면 기본 공휴일)<input id="holName" value="${esc(data.holidays[d] || '')}" placeholder="${esc(HOLIDAYS[`${month}-${pad(d)}`] || '예: 원내 휴진, 여름휴가')}"></label>
        <p class="sm"><b>① 종류를 고르고 ② 이름을 누르세요.</b> 같은 이름을 다시 누르면 근무로 돌아가요.</p>
        <div class="dStamps">${DCODES.map(([c, l, h]) => `<button data-st="${c}" class="${dStamp === c ? 'on' : ''} ${c ? 'k-' + (isOff(c) ? '비번' : c) : ''}">${l}${h ? `<small>${h}</small>` : ''}</button>`).join('')}</div>
        <div class="pickG">${groups.map((g) => `<div><small class="muted">${esc(g.g)}</small>${g.ps.map((p) => { const c = sel[p.uid]; return `<button data-p="${p.uid}" class="chip ${c ? 'k-' + (isOff(c) ? '비번' : ['연차', '오전반차', '오후반차', '야간빠짐'].includes(c) ? c : '반차') + ' set' : tierOf(p.name)}">${esc(p.name)}${c ? `<small> · ${esc(SHORTL[c] || c)}</small>` : ''}</button>`; }).join('')}</div>`).join('')}</div>
        <div class="daySum">${summ || '<span class="muted sm">아직 쉬는 사람이 없어요.</span>'}</div>
        <div class="row"><button id="applyM" class="primary">저장</button><button id="closeM" class="ghost">닫기</button></div></div>`;
      w.querySelectorAll('[data-st]').forEach((b) => b.onclick = () => { dStamp = b.dataset.st; const hv = w.querySelector('#holName').value; drawM(); w.querySelector('#holName').value = hv; });
      w.querySelectorAll('[data-p]').forEach((b) => b.onclick = () => { const p = b.dataset.p; sel[p] = !dStamp || sel[p] === dStamp ? undefined : dStamp; const hv = w.querySelector('#holName').value; drawM(); w.querySelector('#holName').value = hv; });
      w.querySelector('#closeM').onclick = () => w.remove();
      w.querySelector('#applyM').onclick = async () => {
        data.people.forEach((p) => { data.cells[p.uid] ||= {}; if (sel[p.uid]) data.cells[p.uid][d] = sel[p.uid]; else delete data.cells[p.uid][d]; });
        const hn = w.querySelector('#holName').value.trim(); if (hn) data.holidays[d] = hn; else delete data.holidays[d];
        await saveAll(); w.remove(); toast('저장했어요'); go('work', { tab: 'schedule', ...cur });
      };
    };
    drawM(); document.body.appendChild(w);
    w.onclick = (ev) => { if (ev.target === w) w.remove(); };
  });
}

// ---------- 조직도 ----------
// 직원 이름 등 개인 정보는 코드에 넣지 않음 — 관리자가 입력하거나 올린 파일 내용만 Firebase(로그인 필요)에 저장
const DEFAULT_ORG = { groups: [{ name: '원장', doctor: true, members: [] }] };
async function loadOrg() {
  const d = await getDoc(doc(db, 'org', 'main'));
  return withTree(d.exists() ? d.data() : JSON.parse(JSON.stringify(DEFAULT_ORG)));
}
// 부서마다 id와 상위 부서(parent) 정하기. 처음엔: 원장 → 경영지원/총괄 → 나머지 부서
function withTree(org) {
  const g = org.groups || (org.groups = []);
  g.forEach((x) => { x.id ||= 'g' + Math.random().toString(36).slice(2, 8); });
  if (g.length && !g.some((x) => 'parent' in x)) {
    const top = g.find((x) => x.doctor) || g[0];
    const mid = g.find((x) => x !== top && /경영|총괄/.test(x.name));
    g.forEach((x) => { x.parent = x === top ? '' : x === mid ? top.id : (mid || top).id; });
  }
  g.forEach((x) => { if (x.parent && !g.some((y) => y.id === x.parent)) x.parent = ''; });
  return org;
}
// 근무표에서 쓰는 사람별 색 (조직도 편집에서 고름)
const PCOLORS = { green: '초록', red: '빨강', orange: '주황', yellow: '노랑', lime: '연두', purple: '보라', blue: '파랑', pink: '분홍', gray: '회색' };
// 트리 구조 도우미: 첫 번째 최상위 부서가 가운데(맨 위), 나머지 최상위 부서와 '옆' 부서는 그 옆에 붙여 표시
function orgTree(org) {
  const g = org.groups || [];
  const main = g.find((x) => !x.parent);
  const kids = (id) => g.filter((x) => x.parent === id && !x.side);
  const sides = (id) => [...g.filter((x) => x.parent === id && x.side), ...(main && id === main.id ? g.filter((x) => !x.parent && x !== main) : [])];
  return { g, main, kids, sides };
}
// 트리 순서(위→아래, 왼→오)로 부서 나열 — 옆 부서는 기준 부서 바로 다음
function orgTreeList(org) {
  const { g, main, kids, sides } = orgTree(org), out = [];
  const visit = (x, depth, side) => { if (out.some((o) => o.g === x)) return; out.push({ g: x, depth, side }); sides(x.id).forEach((s2) => visit(s2, depth, true)); kids(x.id).forEach((c) => visit(c, depth + 1, false)); };
  if (main) visit(main, 0, false);
  g.forEach((x) => { if (!out.some((o) => o.g === x)) out.push({ g: x, depth: 0, side: true }); });
  return out;
}
// 근무표·명단 순서: 조직도 트리 순서 그대로 (맨 위 가운데 부서 = 원장진)
function orgOrder(org) {
  const out = [];
  orgTreeList(withTree(org)).forEach(({ g, depth, side }, gi) => (g.members || []).forEach((m) => out.push({ name: m.name, group: g.name, doctor: depth === 0 && !side, gi })));
  return out;
}

// 조직도·근무표·연차 규칙 자료 파일(.json) 불러오기 — 직원 정보는 코드가 아니라 로그인해야 볼 수 있는 Firebase에만 저장
async function importInitFile(file) {
  if (!file) return;
  let init;
  try { init = JSON.parse(await file.text()); } catch { return alert('파일을 읽지 못했어요.'); }
  if (init.type !== 'plaire-portal-init') return alert('직원포털 자료 파일이 아니에요.');
  if (!init.org && init.colors) {   // 색만 바꾸는 파일: 지금 조직도는 그대로 두고 이름별 색만 넣기
    const org = await loadOrg(); let n = 0;
    org.groups.forEach((g) => (g.members || []).forEach((m) => { if (init.colors[m.name] !== undefined) { m.color = init.colors[m.name]; n++; } }));
    if (!confirm(`조직도는 그대로 두고 ${n}명의 근무표 색만 바꿀까요?`)) return;
    await setDoc(doc(db, 'org', 'main'), { groups: org.groups, updatedAt: serverTimestamp(), updatedBy: me.name });
    toast(`${n}명 색을 바꿨어요`); return go('org');
  }
  const months = Object.keys(init.schedules || {});
  if (!confirm(`이 파일로 다음을 채울까요?\n· 조직도 ${orgOrder(init.org).length}명\n· 근무표 ${months.length}개월 (${months.join(', ')})${init.leaveRules ? '\n· 연차 사용 규칙 (비어 있을 때만)' : ''}\n\n지금 조직도는 파일 내용으로 바뀌어요.`)) return;
  let people = await loadPeople();
  const missing = orgOrder(init.org).filter((x) => !people.some((p) => p.name === x.name && p.status !== 'rejected'));
  for (const x of missing) {
    const grp = init.org.groups.find((g) => g.name === x.group); const m = grp.members.find((y) => y.name === x.name);
    await addDoc(collection(db, 'users'), { name: x.name, job: m.title || '', ...orgPlace(init.org.groups, grp.name), role: grp.doctor ? 'doctor' : 'staff',
      phone: '', email: '', hireDate: '', work: '재직', annualAdjust: 0, status: 'roster', createdAt: serverTimestamp() });
  }
  if (missing.length) people = await loadPeople();
  await setDoc(doc(db, 'org', 'main'), { groups: withTree(init.org).groups, updatedAt: serverTimestamp(), updatedBy: me.name });
  for (const month of months) {
    const ref = doc(db, 'schedules', month);
    const cur = (await getDoc(ref)).data() || { people: [], cells: {}, holidays: {} };
    cur.people ||= []; cur.cells ||= {}; cur.holidays ||= {};
    Object.entries(init.schedules[month]).forEach(([name, days]) => {
      const p = people.find((x) => x.name === name && x.status !== 'rejected'); if (!p) return;
      if (!cur.people.some((x) => x.uid === p.uid)) cur.people.push({ uid: p.uid, name: p.name, team: p.team || '' });
      cur.cells[p.uid] = { ...(cur.cells[p.uid] || {}), ...days };
    });
    await setDoc(ref, cur);
    await syncSchedLeaves(month, cur).catch((e) => console.warn(e));
  }
  if (init.leaveRules && !(await getDoc(doc(db, 'settings', 'leaveRules'))).exists())
    await setDoc(doc(db, 'settings', 'leaveRules'), { text: init.leaveRules, updatedAt: serverTimestamp(), updatedBy: me.name });
  toast(`불러왔어요${missing.length ? ` · 명부에 ${missing.length}명 추가` : ''}`); go('org');
}

// 조직도에서 부서를 옮기면 직원 명부의 부서·팀도 같이 맞춰요 (팀장 권한·연차 승인 범위가 팀 기준이라서). 관리자만
async function syncUserTeams(groups) {
  if (me.role !== 'admin') return 0;
  const gmap = orgGroupMap({ groups }); let n = 0;
  for (const p of await loadPeople(true)) {
    const g = gmap[(p.name || '').trim()]; if (!g || !['active', 'roster'].includes(p.status)) continue;
    const { dept, team } = orgPlace(groups, g);
    if ((p.team || '') !== team || (p.dept || '') !== dept) { await updateDoc(doc(db, 'users', p.uid), { team, dept }); n++; }
  }
  return n;
}
async function renderOrg() {
  await keepBasis().catch((e) => console.warn(e));
  const org = await loadOrg();
  const editing = sub?.edit && can.editManual();
  const total = (org.groups || []).reduce((s, g) => s + (g.members || []).length, 0);
  if (!editing) {
    const moving = !!sub?.move && can.editManual();
    const person = (m, gid, mi) => `<div class="op ${moving ? 'dragOn' : ''}" data-gid="${gid}" data-mi="${mi}"><div>${moving ? '<span class="grip">⠿</span>' : ''}<b>${esc(m.name)}</b>${m.title ? `<span class="tag">${esc(m.title)}</span>` : ''}</div>
      ${m.rr ? `<p>${esc(m.rr)}</p>` : ''}${m.duty ? `<p class="muted">🔧 ${esc(m.duty)}</p>` : ''}${m.backup ? `<p class="muted">🤝 휴무 시 인계: ${esc(m.backup)}</p>` : ''}</div>`;
    const T = orgTree(org);
    const card = (g, cls) => `<div class="og ${cls} ${moving ? 'dropOn' : ''}" data-gid="${g.id}"><div class="ogh">${esc(g.name)}${(g.members || []).length ? ` <small>${(g.members || []).length}명</small>` : ''}</div>${(g.members || []).map((m, mi) => person(m, g.id, mi)).join('')}${moving && !(g.members || []).length ? '<div class="op empty muted sm">여기로 끌어다 놓으세요</div>' : ''}</div>`;
    const node = (g, depth) => {
      const kids = T.kids(g.id), sides = T.sides(g.id);
      return `<li><div class="nodeBox">${card(g, depth === 0 ? 'doc' : '')}
          ${sides.length ? `<div class="sides">${sides.map((x) => `<span class="sideLine"></span>${card(x, 'side')}`).join('')}</div>` : ''}</div>
        ${kids.length ? `<ul>${kids.map((k) => node(k, depth + 1)).join('')}</ul>` : ''}</li>`;
    };
    const roots = T.main ? [T.main] : [];
    shell(`
      <div class="row between"><div><p class="eyebrow">ORGANIZATION</p><h1>조직도</h1><p class="muted sm">총 ${total}명 · 근무표에도 이 순서대로 보여요.</p></div>
        <div class="row">${me.role === 'admin' ? '<label class="upload ghostUp">📥 자료 파일 불러오기<input type="file" id="initFile" accept=".json" hidden></label>' : ''}
        ${can.editManual() ? `<button id="moveMode" class="${moving ? 'primary' : 'ghost'}">${moving ? '✓ 옮기기 끝' : '↔ 사람 옮기기'}</button><button id="edit" class="${moving ? 'ghost' : 'primary'}">✏️ 조직도 편집</button>` : ''}</div></div>
      ${moving ? '<p class="reqNow">사람 카드를 꾹 눌러 다른 부서로 끌어다 놓으면 바로 저장돼요. 부서 안 원하는 자리에 놓으면 순서도 바뀌어요.</p>' : ''}
      ${!total ? '<div class="card sm muted">아직 조직도가 비어 있어요. 관리자가 "자료 파일 불러오기"로 받은 파일을 올리거나 "조직도 편집"에서 직접 입력해 주세요.</div>' : ''}
      <div class="tree"><ul>${roots.map((r) => node(r, 0)).join('')}</ul></div>`);
    document.getElementById('edit')?.addEventListener('click', () => go('org', { edit: true }));
    document.getElementById('moveMode')?.addEventListener('click', () => go('org', moving ? {} : { move: 1 }));
    if (moving) orgDrag(org);
    document.getElementById('initFile')?.addEventListener('change', (e) => importInitFile(e.target.files[0]));
    return;
  }

  const people = await loadPeople();
  const g = JSON.parse(JSON.stringify(org.groups || []));
  const descendants = (id) => { const out = []; const w = (p) => g.filter((x) => x.parent === p).forEach((x) => { out.push(x.id); w(x.id); }); w(id); return out; };
  const draw = () => {
    const list = orgTreeList({ groups: g });
    shell(`
      <div class="row between"><div><p class="eyebrow">ORGANIZATION</p><h1>조직도 편집</h1>
        <p class="muted sm">부서마다 <b>"어디 밑에 있나요?"</b>를 고르면 계층이 정해져요. 같은 상위 부서 밑에 있으면 같은 줄에 나란히 보여요.<br>"○○ 옆"을 고르면 그 부서 바로 옆에 붙어서 보여요 (예: 경영지원을 원장 옆에). 맨 위 부서가 여러 개면 두 번째부터는 첫 번째 옆에 붙어요.<br>↑↓는 같은 줄 안의 순서예요. 근무표 순서도 같이 바뀌어요.</p></div>
        <div class="row"><button id="cancel" class="ghost">취소</button><button id="saveOrg" class="primary">저장</button></div></div>
      <datalist id="names">${people.filter((p) => ['active', 'roster'].includes(p.status)).map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>
      ${list.map(({ g: grp, depth, side }) => { const gi = g.indexOf(grp); const bad = [grp.id, ...descendants(grp.id)]; return `
        <div class="lvLine"><span>${depth + 1}단계${side ? ' · 옆' : ''}</span></div>
        <section class="card oe" style="margin-left:${Math.min(depth, 4) * 1.6}rem">
          <div class="row">
            <span class="depth">${'└'.repeat(depth ? 1 : 0)}</span>
            <input class="gname" data-g="${gi}" value="${esc(grp.name)}" placeholder="부서·팀 이름">
            <label class="sm row parentSel">어디 밑에 있나요?
              <select data-par="${gi}"><option value="">맨 위 (최상위)</option>${g.filter((x) => !bad.includes(x.id)).map((x) => `<option value="${x.id}" ${grp.parent === x.id && !grp.side ? 'selected' : ''}>${esc(x.name)} 밑</option><option value="side:${x.id}" ${grp.parent === x.id && grp.side ? 'selected' : ''}>${esc(x.name)} 옆 (나란히)</option>`).join('')}</select></label>
            <button data-gu="${gi}" class="ghost sm" title="같은 줄에서 앞으로">↑</button><button data-gd="${gi}" class="ghost sm" title="같은 줄에서 뒤로">↓</button>
            <button data-gx="${gi}" class="ghost sm danger">부서 삭제</button></div>
          <div class="tbl"><table class="oeT"><tr><th></th><th>이름</th><th>직급</th><th>근무표 색</th><th>R&R (역할)</th><th>담당 업무</th><th>휴무 시 인계</th><th></th></tr>
            ${(grp.members || []).map((m, mi) => `<tr>
              <td class="nowrap"><button data-mu="${gi}:${mi}" class="ghost sm">↑</button><button data-md="${gi}:${mi}" class="ghost sm">↓</button></td>
              ${['name', 'title'].map((k) => `<td><input data-m="${gi}:${mi}:${k}" value="${esc(m[k] || '')}" ${k === 'name' ? 'list="names"' : ''}></td>`).join('')}
              <td><select data-m="${gi}:${mi}:color" class="pcSel pc-${m.color || ''}"><option value="">없음</option>${Object.entries(PCOLORS).map(([k, t]) => `<option value="${k}" ${m.color === k ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
              ${['rr', 'duty', 'backup'].map((k) => `<td><input data-m="${gi}:${mi}:${k}" value="${esc(m[k] || '')}"></td>`).join('')}
              <td><button data-mx="${gi}:${mi}" class="ghost sm danger">✕</button></td></tr>`).join('')}
          </table></div>
          <div class="row"><button data-ma="${gi}" class="ghost sm">＋ 사람 추가</button><button data-sub="${gi}" class="ghost sm">＋ 이 부서 밑에 하위 부서 추가</button></div>
        </section>`; }).join('')}
      <div class="lvLine"><span>＋</span></div>
      <button id="addG" class="ghost">＋ 최상위 부서 추가</button>`);
    // 같은 상위 부서끼리 순서 바꾸기
    const swapSib = (gi, dir) => {
      const sib = g.filter((x) => (x.parent || '') === (g[gi].parent || ''));
      const k = sib.indexOf(g[gi]), t = sib[k + dir]; if (!t) return;
      const a = g.indexOf(g[gi]), b = g.indexOf(t); [g[a], g[b]] = [g[b], g[a]]; draw();
    };
    const sw = (arr, i, j) => { if (j < 0 || j >= arr.length) return; [arr[i], arr[j]] = [arr[j], arr[i]]; draw(); };
    $app.querySelectorAll('.gname').forEach((el) => el.oninput = () => { g[el.dataset.g].name = el.value; });
    $app.querySelectorAll('[data-par]').forEach((el) => el.onchange = () => {
      const x = g[el.dataset.par], v = el.value;
      x.side = v.startsWith('side:'); x.parent = x.side ? v.slice(5) : v; draw();
    });
    $app.querySelectorAll('[data-m]').forEach((el) => el.oninput = el.onchange = () => {
      const [gi, mi, k] = el.dataset.m.split(':'); g[gi].members[mi][k] = el.value;
      if (k === 'color') el.className = 'pcSel pc-' + el.value;
    });
    $app.querySelectorAll('[data-gu]').forEach((b) => b.onclick = () => swapSib(+b.dataset.gu, -1));
    $app.querySelectorAll('[data-gd]').forEach((b) => b.onclick = () => swapSib(+b.dataset.gd, 1));
    $app.querySelectorAll('[data-gx]').forEach((b) => b.onclick = () => {
      const x = g[+b.dataset.gx];
      if (!confirm(`"${x.name}" 부서를 지울까요?${g.some((y) => y.parent === x.id) ? ' 밑에 있던 부서는 한 단계 위로 올라가요.' : ''}`)) return;
      g.forEach((y) => { if (y.parent === x.id) y.parent = x.parent || ''; }); g.splice(+b.dataset.gx, 1); draw();
    });
    $app.querySelectorAll('[data-mu]').forEach((b) => b.onclick = () => { const [gi, mi] = b.dataset.mu.split(':').map(Number); sw(g[gi].members, mi, mi - 1); });
    $app.querySelectorAll('[data-md]').forEach((b) => b.onclick = () => { const [gi, mi] = b.dataset.md.split(':').map(Number); sw(g[gi].members, mi, mi + 1); });
    $app.querySelectorAll('[data-mx]').forEach((b) => b.onclick = () => { const [gi, mi] = b.dataset.mx.split(':').map(Number); g[gi].members.splice(mi, 1); draw(); });
    $app.querySelectorAll('[data-ma]').forEach((b) => b.onclick = () => { (g[+b.dataset.ma].members ||= []).push({ name: '', title: '', rr: '', duty: '', backup: '' }); draw(); });
    const newId = () => 'g' + Math.random().toString(36).slice(2, 8);
    $app.querySelectorAll('[data-sub]').forEach((b) => b.onclick = () => { g.push({ id: newId(), name: '새 부서', parent: g[+b.dataset.sub].id, members: [] }); draw(); });
    document.getElementById('addG').onclick = () => { g.push({ id: newId(), name: '새 부서', parent: '', members: [] }); draw(); };
    document.getElementById('cancel').onclick = () => go('org');
    document.getElementById('saveOrg').onclick = async () => {
      g.forEach((grp) => { grp.members = (grp.members || []).filter((m) => m.name.trim()).map((m) => ({ ...m, name: m.name.trim() })); grp.side = !!grp.side; });
      const mainG = g.find((x) => !x.parent); g.forEach((grp) => { grp.doctor = grp === mainG; });
      const missing = orgOrder({ groups: g }).map((x) => x.name).filter((n) => !people.some((p) => p.name === n && p.status !== 'rejected'));
      if (missing.length && me.role === 'admin' && confirm(`회원 명부에 없는 이름이 있어요: ${missing.join(', ')}\n명부(미가입)에 추가할까요? 추가해야 근무표에 나와요.`)) {
        for (const n of missing) {
          const grp = g.find((x) => x.members.some((m) => m.name === n)); const m = grp.members.find((x) => x.name === n);
          await addDoc(collection(db, 'users'), { name: n, job: m.title || '', ...orgPlace(g, grp.name), role: !grp.parent ? 'doctor' : 'staff',
            phone: '', email: '', hireDate: '', work: '재직', annualAdjust: 0, status: 'roster', createdAt: serverTimestamp() });
        }
      }
      await keepBasis(); await setDoc(doc(db, 'org', 'main'), { groups: g, updatedAt: serverTimestamp(), updatedBy: me.name });
      const n = await syncUserTeams(g);
      toast(`조직도를 저장했어요${n ? ` · 직원 명부 팀 ${n}명 맞춤` : ''}`); go('org');
    };
  };
  draw();
}

// 조직도에서 사람 카드를 끌어 다른 부서로 옮기기 (마우스·터치 둘 다)
function orgDrag(org) {
  let drag = null;
  const groups = org.groups;
  const clear = () => $app.querySelectorAll('.og.over, .op.before').forEach((e) => e.classList.remove('over', 'before'));
  const targetAt = (x, y) => { const el = document.elementFromPoint(x, y); return { og: el?.closest('.og[data-gid]'), op: el?.closest('.op[data-mi]') }; };
  $app.querySelectorAll('.op.dragOn').forEach((card) => {
    card.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return; e.preventDefault();
      const r = card.getBoundingClientRect();
      const ghost = card.cloneNode(true); ghost.className = 'op dragGhost'; ghost.style.width = r.width + 'px';
      document.body.appendChild(ghost);
      drag = { card, ghost, dx: e.clientX - r.left, dy: e.clientY - r.top, from: card.dataset.gid, mi: +card.dataset.mi };
      card.classList.add('dragging'); card.setPointerCapture(e.pointerId);
      const pos = (ev) => { ghost.style.left = ev.clientX - drag.dx + 'px'; ghost.style.top = ev.clientY - drag.dy + 'px'; };
      pos(e);
      card.onpointermove = (ev) => {
        pos(ev); clear(); const t = targetAt(ev.clientX, ev.clientY);
        if (t.og) t.og.classList.add('over'); if (t.op && t.op !== card) t.op.classList.add('before');
        if (ev.clientY < 60) scrollBy(0, -12); else if (ev.clientY > innerHeight - 60) scrollBy(0, 12);
      };
      card.onpointerup = async (ev) => {
        card.onpointermove = card.onpointerup = null; ghost.remove(); card.classList.remove('dragging'); clear();
        const t = targetAt(ev.clientX, ev.clientY); const d = drag; drag = null;
        if (!t.og) return;
        const src = groups.find((g) => g.id === d.from), dst = groups.find((g) => g.id === t.og.dataset.gid);
        const [m] = src.members.splice(d.mi, 1);
        let at = dst.members?.length || 0;
        if (t.op && t.op.dataset.gid === dst.id && t.op !== card) { at = +t.op.dataset.mi; if (src === dst && d.mi < at) at--; }
        (dst.members ||= []).splice(at, 0, m);
        if (src === dst && at === d.mi) return go('org', { move: 1 });
        try {
          await keepBasis(); await setDoc(doc(db, 'org', 'main'), { groups, updatedAt: serverTimestamp(), updatedBy: me.name });
          const n = src !== dst ? await syncUserTeams(groups) : 0;
          toast(src !== dst ? `${m.name} → ${dst.name}${n ? ' (직원 명부 팀도 바꿨어요)' : ''}` : '순서를 바꿨어요');
        } catch (er) { alert('저장하지 못했어요: ' + (er.code || er.message)); }
        go('org', { move: 1 });
      };
    });
  });
}

// ---------- 보안정책 ----------
function renderSecurity() {
  const sec = (n, t, items) => `<section class="sec"><h2>${n}. ${t}</h2>${items.map((i) => `<p>· ${i}</p>`).join('')}</section>`;
  const qa = [
    ['다른 직원이 내 급여나 연봉을 볼 수 있나요?', '아니요. 급여명세서는 본인과 관리자(대표원장, 경영실장)만, 연봉 정보는 관리자만 볼 수 있어요. 총괄실장, 팀장, 다른 원장님도 볼 수 없어요.'],
    ['원장님이나 관리자가 내 비밀번호를 알 수 있나요?', '아니요. 비밀번호는 구글(Firebase)의 인증 시스템에 암호화되어 보관되고, 관리자를 포함해 누구도 볼 수 없어요. 잊어버리면 로그인 화면의 "비밀번호 찾기"로 다시 설정하세요.'],
    ['환자 정보도 여기에 저장되나요?', '아니요. 이 직원포털에는 환자의 이름·연락처·진료기록을 저장하지 않아요.'],
    ['공용 PC에서 써도 되나요?', '사용 후 꼭 오른쪽 위 "로그아웃"을 눌러 주세요. 로그아웃하지 않으면 그 기기에서 로그인 상태가 유지돼요.'],
    ['퇴사하면 어떻게 되나요?', '관리자가 재직상태를 "퇴사"로 바꾸는 즉시 접속이 막혀요.']
  ];
  shell(`
    <p class="eyebrow">SECURITY</p><h1>보안정책</h1>
    <section class="card secCard">
      ${sec(1, '데이터 보관', ['모든 데이터는 구글 클라우드(Firebase)의 서울 리전 데이터베이스에 저장돼요.', '주고받는 모든 내용은 암호화된 연결(HTTPS)로 전송돼요.'])}
      ${sec(2, '접근 권한', ['로그인한 뒤 관리자가 가입을 승인한 직원만 사용할 수 있어요.', '관리자·원장·총괄실장·팀장·직원 등 역할에 따라 볼 수 있는 화면과 데이터가 나뉘어요.', '이 권한은 화면에서만 숨기는 게 아니라 데이터베이스(서버)에서 직접 막혀 있어서, 다른 방법으로 접근해도 볼 수 없어요.'])}
      ${sec(3, '개인정보 보호', ['연봉은 관리자만, 급여명세서와 주민등록번호·주소·급여계좌는 본인과 관리자만, 연차 신청 내역은 본인과 관리자·총괄실장(같은 팀 팀장)만 볼 수 있어요.', '주민등록번호는 근로계약서·재직증명서를 만들 때만 쓰고, 화면에서는 뒷자리를 가려서 보여 줘요.', '환자 개인정보는 저장하지 않아요.'])}
      ${sec(4, '계정 보호', ['비밀번호는 구글 인증 시스템에 암호화되어 보관되며, 치과에서는 볼 수 없어요.', '퇴사 처리된 계정은 즉시 접속이 차단돼요.'])}
    </section>
    <section class="card secCard">
      <h2 class="secH">자주 묻는 질문</h2>
      ${qa.map(([q, a]) => `<div class="qa"><b>Q. ${q}</b><p>A. ${a}</p></div>`).join('')}
    </section>`);
}

// ---------- 화면 설정 (관리자) ----------
function renderSettings() {
  const t = { ...theme };
  shell(`
    <h1>화면 설정</h1>
    <p class="muted sm">여기서 바꾼 내용은 모든 직원 화면에 적용돼요.</p>
    <section class="card">
      <h2>글씨체</h2>
      <div class="chips" id="font">${Object.entries(FONTS).map(([k, f]) => `<button data-v="${k}" style="font-family:${f.family.replace(/"/g, "'")}">${f.label}</button>`).join('')}</div>
      <h2 class="mt">기본 글씨 크기</h2>
      <div class="chips" id="size">${Object.entries(SIZES).map(([k, v]) => `<button data-v="${k}">${v[0]}</button>`).join('')}</div>
      <h2 class="mt">대표 색상</h2>
      <div class="swatches" id="color">${COLORS.map((c) => `<button data-v="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}
        <label class="custom">직접 고르기<input type="color" id="colorPick" value="${t.color}"></label></div>
    </section>
    <section class="card form">
      <h2>치과 이름과 로고</h2>
      <label>치과 이름<input id="clinicName" value="${esc(t.clinicName)}"></label>
      <label>로고 이미지 (정사각형 권장)<input type="file" id="logoFile" accept="image/*"></label>
      <div class="row" id="logoRow">${t.logo ? `<img src="${t.logo}" class="logoPrev"><button id="logoDel" class="ghost danger sm">로고 빼기</button>` : '<span class="muted sm">로고 없음</span>'}</div>
    </section>
    <section class="card">
      <h2>미리보기</h2>
      <div id="preview" class="preview"></div>
    </section>
    <div class="row"><button id="save" class="primary">저장하고 모두에게 적용</button><button id="reset" class="ghost">처음 상태로</button></div>`);

  const mark = () => {
    for (const [id, key] of [['font', 'font'], ['size', 'size'], ['color', 'color']])
      document.querySelectorAll(`#${id} button`).forEach((b) => b.classList.toggle('on', b.dataset.v === t[key]));
    const f = FONTS[t.font];
    if (f.css && !document.querySelector(`link[data-font="${t.font}"]`)) {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = f.css; l.dataset.font = t.font; document.head.appendChild(l);
    }
    document.getElementById('preview').innerHTML = `
      <div style="font-family:${f.family.replace(/"/g, "'")};font-size:${SIZES[t.size][1]}px;--c:${t.color}">
        <div class="brand small">${t.logo ? `<img src="${t.logo}" alt="">` : ''}${esc(t.clinicName)}<span>직원포털</span></div>
        <p>환자분께 친절하게, 기구는 깨끗하게. 오늘도 수고 많으셨습니다.</p>
        <button class="primary">버튼 예시</button>
      </div>`;
  };
  ['font', 'size', 'color'].forEach((id) => document.querySelectorAll(`#${id} button`).forEach((b) => b.onclick = () => { t[id] = b.dataset.v; mark(); }));
  document.getElementById('colorPick').oninput = (e) => { t.color = e.target.value; mark(); };
  document.getElementById('clinicName').oninput = (e) => { t.clinicName = e.target.value.trim() || '치과'; mark(); };
  document.getElementById('logoFile').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    t.logo = await shrinkImage(file, 160);
    document.getElementById('logoRow').innerHTML = `<img src="${t.logo}" class="logoPrev">`;
    mark();
  };
  document.getElementById('logoDel')?.addEventListener('click', () => { t.logo = ''; document.getElementById('logoRow').innerHTML = '<span class="muted sm">로고 없음</span>'; mark(); });
  document.getElementById('save').onclick = async () => {
    await setDoc(doc(db, 'settings', 'app'), { font: t.font, size: t.size, color: t.color, clinicName: t.clinicName, logo: t.logo });
    theme = t; localStorage.setItem('theme', JSON.stringify(theme)); applyTheme();
    toast('모두에게 적용했어요'); render();
  };
  document.getElementById('reset').onclick = () => { Object.assign(t, DEFAULT_THEME); renderSettingsKeep(t); };
  mark();
}
function renderSettingsKeep(t) { const old = theme; theme = t; renderSettings(); theme = old; }

// 로고를 작게 줄여서 저장 (파일 저장소 없이 설정에 바로 저장)
function shrinkImage(file, max) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/png'));
    };
    img.src = URL.createObjectURL(file);
  });
}

// ---------- 공지사항 ----------
// notices/{id}: 제목·내용·고정·중요 (원장·총괄실장이 써요)
// noticeReads/{uid}: n_<공지id> = 확인한 시각 (본인만 쓰고, 원장·총괄실장이 읽음 현황을 봐요)
const canNotice = () => ['admin', 'chief', 'leader', 'common'].includes(me?.role);
let ncache = null;          // { at, list, reads } — 한 번 불러오면 2분 동안 다시 읽지 않아요 (읽기 줄이기)
let noticeUnread = 0;
async function loadNotices(force = false) {
  if (!force && ncache && Date.now() - ncache.at < 120000) return ncache;
  const [ns, rd] = await Promise.all([getDocs(query(collection(db, 'notices'), orderBy('at', 'desc'), limit(30))), getDoc(doc(db, 'noticeReads', me.uid)).catch(() => null)]);
  const list = ns.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || nOrd(b) - nOrd(a));
  const reads = rd?.exists() ? rd.data() : {};
  ncache = { at: Date.now(), list, reads };
  noticeUnread = isCommon() ? 0 : list.filter((n) => n.by !== me.uid && !reads['n_' + n.id]).length;
  return ncache;
}
// 공지 순서: ord가 클수록 위 (없으면 올린 시각)
const nOrd = (n) => (typeof n.ord === 'number' ? n.ord : tsMs(n.at));
const tsMs = (t) => (t?.toDate ? t.toDate().getTime() : t?.seconds ? t.seconds * 1000 : t?.__ts ? new Date(t.__ts).getTime() : 0);
const nDate = (t) => { const ms = tsMs(t); if (!ms) return ''; const d = new Date(ms); return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`; };
const linkify = (t) => esc(t).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>').replace(/\n/g, '<br>');
async function readNotice(id) {
  await setDoc(doc(db, 'noticeReads', me.uid), { ['n_' + id]: serverTimestamp(), name: me.name }, { merge: true });
  if (ncache) { ncache.reads['n_' + id] = { __ts: new Date().toISOString() }; noticeUnread = Math.max(0, noticeUnread - 1); }
}
async function renderNotice() {
  const { list, reads } = await loadNotices(!!sub?.fresh);
  const boss = canNotice();
  let people = [], allReads = {};
  if (boss) {
    // 읽음 현황 대상: 가입·재직 중인 직원 (직원 이름 목록 — 팀장도 읽을 수 있어요)
    const [ps, rs] = await Promise.all([loadStaffList(), getDocs(collection(db, 'noticeReads')).catch(() => ({ docs: [] }))]);
    people = ps;
    rs.docs.forEach((d) => { allReads[d.id] = d.data(); });
  }
  const editing = sub?.edit !== undefined ? (list.find((n) => n.id === sub.edit) || {}) : null;
  const wr = editing && !editing.id ? await writerField() : '';
  const card = (n) => {
    const mine = reads['n_' + n.id]; const own = n.by === me.uid || isCommon();
    const targets = people.filter((p) => p.uid !== n.by);
    const done = targets.filter((p) => allReads[p.uid]?.['n_' + n.id]); const not = targets.filter((p) => !allReads[p.uid]?.['n_' + n.id]);
    const open = n.pin || (!mine && !own) || sub?.open === n.id;
    return `<details class="card notice ${n.imp ? 'imp' : ''} ${!mine && !own ? 'unread' : ''}" ${open ? 'open' : ''} id="n_${n.id}">
      <summary><div><b>${n.pin ? '📌 ' : ''}${n.imp ? '<span class="impTag">중요</span> ' : ''}${esc(n.title)}</b>
        <div class="muted sm">${nDate(n.at)} · ${esc(n.byName || '')}${n.editedAt ? ' · 수정됨' : ''}</div></div>
        <span class="nState">${own ? '' : mine ? '✅ 확인' : '<span class="newDot">NEW</span>'}${boss ? ` <button class="ghost sm nMove" data-nup="${n.id}" title="위로">▲</button><button class="ghost sm nMove" data-ndn="${n.id}" title="아래로">▼</button>` : ''}</span></summary>
      <div class="nBody">${linkify(n.body || '')}</div>
      <div class="row between nFoot">
        <div>${!own && !mine ? `<button class="primary" data-read="${n.id}">확인했어요</button>` : !own ? `<span class="muted sm">${nDate(mine)}에 확인했어요</span>` : ''}</div>
        ${boss ? `<div class="row"><button class="ghost sm" data-ned="${n.id}">수정</button><button class="ghost sm" data-ndel="${n.id}">삭제</button></div>` : ''}</div>
      ${boss ? `<details class="mtog nRead"><summary>읽음 ${done.length}/${targets.length}명${not.length ? ` · 아직 안 읽은 사람 ${not.length}명` : ' · 모두 확인'}</summary>
        <p class="sm">${not.length ? `<b>안 읽음</b> ${not.map((p) => esc(p.name)).join(', ')}<br>` : ''}${done.length ? `<span class="muted"><b>확인</b> ${done.map((p) => esc(p.name)).join(', ')}</span>` : ''}</p></details>` : ''}
    </details>`;
  };
  shell(`
    <div class="row between"><div><p class="eyebrow">NOTICE</p><h1>📢 공지사항</h1></div>${boss && !editing ? '<button class="primary" id="nNew">+ 새 공지</button>' : ''}</div>
    ${editing ? `<section class="card"><h3>${editing.id ? '공지 수정' : '새 공지'}</h3>
      <label>제목<input id="nT" value="${esc(editing.title || '')}" maxlength="80"></label>
      <label>내용<textarea id="nB" rows="8" placeholder="링크를 붙여 넣으면 누를 수 있게 바뀌어요.">${esc(editing.body || '')}</textarea></label>
      <div class="row"><label class="chk"><input type="checkbox" id="nP" ${editing.pin ? 'checked' : ''}> 📌 맨 위에 고정</label>
        <label class="chk"><input type="checkbox" id="nI" ${editing.imp ? 'checked' : ''}> 중요 표시</label></div>
      ${wr}
      <div class="row"><button class="primary" id="nSave">${editing.id ? '저장' : '올리기'}</button><button class="ghost" id="nCancel">취소</button></div>
      ${pushOn() && !editing.id ? '<label class="chk"><input type="checkbox" id="nPush" checked> 🔔 직원들 휴대폰으로 알림 보내기</label>' : ''}
      ${editing.id ? '<p class="muted sm">내용을 크게 바꿨다면, 아래 "다시 확인 받기"를 켜면 모두 다시 확인 버튼을 눌러야 해요.</p><label class="chk"><input type="checkbox" id="nRe"> 다시 확인 받기</label>' : ''}</section>` : ''}
    ${list.length ? list.map(card).join('') : '<section class="card"><p class="muted">아직 공지가 없어요.</p></section>'}
    <p class="muted sm">최근 공지 30개까지 보여요.</p>`);
  document.getElementById('nNew')?.addEventListener('click', () => go('notice', { edit: null }));
  document.getElementById('nCancel')?.addEventListener('click', () => go('notice'));
  document.getElementById('nSave')?.addEventListener('click', async () => {
    const title = document.getElementById('nT').value.trim(), body = document.getElementById('nB').value.trim();
    if (!title) return alert('제목을 써 주세요.');
    const d = { title, body, pin: document.getElementById('nP').checked, imp: document.getElementById('nI').checked };
    try {
      if (editing.id) {
        const re = document.getElementById('nRe')?.checked;
        if (re) { const x = { ...editing, ...d, at: serverTimestamp(), editedAt: serverTimestamp() }; delete x.id; await addDoc(collection(db, 'notices'), x); await deleteDoc(doc(db, 'notices', editing.id)); }
        else await updateDoc(doc(db, 'notices', editing.id), { ...d, editedAt: serverTimestamp() });
      } else {
        const bn = writerName(); if (bn === null) return;
        const ref = await addDoc(collection(db, 'notices'), { ...d, ord: Date.now(), at: serverTimestamp(), by: me.uid, byName: bn });
        if (document.getElementById('nPush')?.checked) sendPush({ kind: 'notice', id: ref.id }).then((r) => r && toast(`📲 ${r.sent}대 기기에 알림을 보냈어요`)).catch((e) => alert('공지는 올렸지만 알림을 보내지 못했어요: ' + e.message));
      }
      toast(editing.id ? '저장했어요' : '공지를 올렸어요'); go('notice', { fresh: 1 });
    } catch (e) { console.error(e); alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
  $app.querySelectorAll('[data-read]').forEach((b) => b.onclick = async () => { b.disabled = true; try { await readNotice(b.dataset.read); toast('확인했어요'); go('notice', { open: b.dataset.read }); } catch (e) { b.disabled = false; alert('저장하지 못했어요: ' + (e.code || e.message)); } });
  $app.querySelectorAll('[data-ned]').forEach((b) => b.onclick = () => go('notice', { edit: b.dataset.ned }));
  const move = async (id, dir) => {
    const i = list.findIndex((n) => n.id === id); const j = i + dir; const a = list[i], b = list[j];
    if (!b || !!a.pin !== !!b.pin) return toast(dir < 0 ? '맨 위예요' : '맨 아래예요');
    let oa = nOrd(b), ob = nOrd(a); if (oa === ob) oa += dir < 0 ? 1 : -1;
    await Promise.all([updateDoc(doc(db, 'notices', a.id), { ord: oa }), updateDoc(doc(db, 'notices', b.id), { ord: ob })]);
    hcache = null; go('notice', { fresh: 1, open: id });
  };
  $app.querySelectorAll('[data-nup]').forEach((b) => b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); move(b.dataset.nup, -1); });
  $app.querySelectorAll('[data-ndn]').forEach((b) => b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); move(b.dataset.ndn, 1); });
  $app.querySelectorAll('[data-ndel]').forEach((b) => b.onclick = async () => { if (!confirm('이 공지를 지울까요? 되돌릴 수 없어요.')) return; await deleteDoc(doc(db, 'notices', b.dataset.ndel)); toast('지웠어요'); go('notice', { fresh: 1 }); });
  if (sub?.open) document.getElementById('n_' + sub.open)?.scrollIntoView({ block: 'start' });
}

// ---------- 업무일지 ----------
// tasks/{id}: cat(구분), text, by/byName(작성자), to('all' 또는 uid 목록), targets(확인할 사람 uid), checks{uid: 시각}, status(진행중/완료), at, doneAt
// 전직원 업무는 모두 '확인'하면, 담당자 지정 업무는 담당자가 모두 '완료'하면 자동으로 완료 업무로 옮겨져요
// 기공은 '원내 기공' 화면에서 따로 관리해요 (예전 '기공관련' 글은 그대로 보여요)
const TASK_CATS = ['업무관련', '요청', '재료/주문', '환자관련', '결제관련', '수리관련', '건의사항', '협업요청', '기타'];
let tcache = null, taskMine = 0;
// 직원 이름 목록(담당자 고르기용): 직원은 다른 사람 정보를 못 읽어서, 원장님이 접속할 때 이름·uid만 따로 저장해 둬요
async function loadStaffList() { const d = await getDoc(doc(db, 'settings', 'staffList')).catch(() => null); return d?.exists() ? (d.data().list || []) : []; }
async function syncStaffList() {
  if (me.role !== 'admin') return;
  const list = (await loadPeople()).filter((p) => p.status === 'active' && (p.work || '재직') !== '퇴사').map((p) => ({ uid: p.uid, name: p.name || '', team: p.team || '' }));
  const cur = await loadStaffList();
  if (JSON.stringify(cur) !== JSON.stringify(list)) await setDoc(doc(db, 'settings', 'staffList'), { list, at: serverTimestamp() });
  if (tcache) tcache.staff = list;
}
// 전직원 업무의 확인 대상은 '지금 가입·재직 중인 직원' 기준이에요 (나중에 가입한 직원도 포함)
const tgOf = (t) => (t.to === 'all' ? (tcache?.staff || []).map((s) => s.uid) : (t.targets || []));
const needMe = (t) => !isCommon() && tgOf(t).includes(me.uid) && !t.checks?.[me.uid];
const toLabel = (t) => t.to === 'all' ? '전직원' : (t.toNames || []).join(', ') || '-';
async function loadTasks(force = false) {
  if (!force && tcache && Date.now() - tcache.at < 120000) return tcache;
  const [ts, staff] = await Promise.all([getDocs(query(collection(db, 'tasks'), where('status', '==', '진행중'))), loadStaffList()]);
  const list = ts.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => tsMs(b.at) - tsMs(a.at));
  tcache = { at: Date.now(), list, staff };
  taskMine = list.filter(needMe).length;
  return tcache;
}
const canTaskEdit = (t) => ['admin', 'chief', 'common'].includes(me.role) || t.by === me.uid;
function taskCard(t, staff, done = false) {
  const nm = (u) => staff.find((s) => s.uid === u)?.name || t.names?.[u] || (Array.isArray(t.to) ? t.toNames?.[t.to.indexOf(u)] : '') || '?';
  const tg = t.to === 'all' ? staff.map((s) => s.uid) : (t.targets || []); const ok = tg.filter((u) => t.checks?.[u]); const no = tg.filter((u) => !t.checks?.[u]);
  const all = t.to === 'all'; const mine = tg.includes(me.uid) && !isCommon();
  const btns = [];
  if (!done && mine) btns.push(t.checks?.[me.uid] ? `<button class="ghost sm" data-tun="${t.id}">✅ ${all ? '확인함' : '완료함'} · 취소</button>` : `<button class="primary" data-tck="${t.id}">${all ? '확인했어요' : '완료했어요'}</button>`);
  if (canTaskEdit(t)) btns.push(done ? `<button class="ghost sm" data-treopen="${t.id}">다시 진행</button>` : `<button class="ghost sm" data-tdone="${t.id}">완료 처리</button><button class="ghost sm" data-ted="${t.id}">수정</button>`, `<button class="ghost sm" data-tdel="${t.id}">삭제</button>`);
  return `<section class="card task ${!done && needMe(t) ? 'unread' : ''}" id="t_${t.id}">
    <div class="row between"><div><span class="tcat">${esc(t.cat || '업무')}</span> <span class="muted sm">${nDate(t.at)} · ${esc(t.byName || '')} → <b>${esc(toLabel(t))}</b></span></div>
      ${!done && needMe(t) ? '<span class="newDot">내 확인</span>' : done ? `<span class="muted sm">${nDate(t.doneAt)} 완료</span>` : ''}</div>
    <div class="nBody">${linkify(t.text || '')}</div>
    <div class="row between nFoot"><details class="mtog ackD"><summary>${!done && !all && no.length && no.length <= 3 ? `⏳ ${no.map((u) => esc(nm(u))).join(', ')} 님 완료 기다리는 중` : `${all ? '확인' : '완료'} ${ok.length}/${tg.length}명`}</summary>
      <p class="sm">${no.length ? `<b>${all ? '아직 확인 안 함' : '아직 안 함'}</b> ${no.map((u) => esc(nm(u))).join(', ')}<br>` : ''}${ok.length ? `<span class="muted"><b>${all ? '확인' : '완료'}</b> ${ok.map((u) => esc(nm(u))).join(', ')}</span>` : ''}</p></details>
      <div class="row">${btns.join('')}</div></div></section>`;
}
function bindTasks(list, after) {
  const find = (id) => list.find((x) => x.id === id);
  const save = async (id, data, msg) => { try { await updateDoc(doc(db, 'tasks', id), data); toast(msg); tcache = null; hcache = null; after(id); } catch (e) { console.error(e); alert('저장하지 못했어요: ' + (e.code || e.message)); } };
  $app.querySelectorAll('[data-tck]').forEach((b) => b.onclick = () => {
    const t = find(b.dataset.tck); const checks = { ...(t.checks || {}), [me.uid]: new Date() };
    const finished = tgOf(t).every((u) => checks[u]);
    b.disabled = true;
    save(t.id, finished ? { checks, status: '완료', doneAt: serverTimestamp() } : { checks }, finished ? '모두 확인해서 완료 업무로 옮겼어요' : '확인했어요');
  });
  $app.querySelectorAll('[data-tun]').forEach((b) => b.onclick = () => { const t = find(b.dataset.tun); const checks = { ...(t.checks || {}) }; delete checks[me.uid]; save(t.id, { checks }, '취소했어요'); });
  $app.querySelectorAll('[data-tdone]').forEach((b) => b.onclick = () => { if (confirm('완료 업무로 옮길까요?')) save(b.dataset.tdone, { status: '완료', doneAt: serverTimestamp() }, '완료 업무로 옮겼어요'); });
  $app.querySelectorAll('[data-treopen]').forEach((b) => b.onclick = () => save(b.dataset.treopen, { status: '진행중', doneAt: null }, '진행 중 업무로 되돌렸어요'));
  $app.querySelectorAll('[data-ted]').forEach((b) => b.onclick = () => go('log', { edit: b.dataset.ted }));
  $app.querySelectorAll('[data-tdel]').forEach((b) => b.onclick = async () => { if (!confirm('이 업무를 지울까요? 되돌릴 수 없어요.')) return; await deleteDoc(doc(db, 'tasks', b.dataset.tdel)); toast('지웠어요'); tcache = null; hcache = null; after(); });
}
// 업무일지 위쪽: 진행 중 · 완료 업무 탭과 업무 올리기
const logTabs = (done) => `<div class="row logTabs"><div class="seg"><button data-ld="0" class="${done ? '' : 'on'}">진행 중</button><button data-ld="1" class="${done ? 'on' : ''}">완료 업무</button></div><button class="primary" id="tNew">+ 업무 올리기</button></div>`;
const bindLogTabs = () => {
  $app.querySelectorAll('[data-ld]').forEach((b) => b.onclick = () => go('log', b.dataset.ld === '1' ? { done: 1 } : null));
  document.getElementById('tNew')?.addEventListener('click', () => go('log', { edit: null }));
};
async function renderLog() {
  if (sub?.done) return renderLogDone();
  const { list, staff } = await loadTasks(!!sub?.fresh);
  const f = sub?.f || 'all';
  const editing = sub?.edit !== undefined ? (list.find((x) => x.id === sub.edit) || { to: 'all' }) : null;
  const wr = editing && !editing.id ? await writerField() : '';
  const shown = list.filter((t) => f === 'mine' ? needMe(t) || tgOf(t).includes(me.uid) && t.to !== 'all' : f === 'by' ? t.by === me.uid : true);
  const sel = new Set(editing && editing.to !== 'all' ? editing.to : []);
  shell(`
    <div class="row between"><div><p class="eyebrow">WORK LOG</p><h1>📋 업무일지</h1></div>${!editing ? logTabs(false) : ''}</div>
    <p class="muted sm">전직원 업무는 모두 "확인"하면, 담당자를 정한 업무는 담당자가 "완료"하면 자동으로 완료 업무로 옮겨져요.</p>
    ${editing ? `<section class="card"><h3>${editing.id ? '업무 수정' : '새 업무'}</h3>
      <label>구분<select id="tC">${[...TASK_CATS, ...(editing.cat && !TASK_CATS.includes(editing.cat) ? [editing.cat] : [])].map((c) => `<option ${c === (editing.cat || '업무관련') ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <label>내용<textarea id="tT" rows="5" placeholder="예) 디톡시온 재고 1앰플 남음. 주문 부탁드려요.">${esc(editing.text || '')}</textarea></label>
      <label>담당자</label>
      <div class="chips" id="tTo"><button type="button" class="chip ${editing.to === 'all' ? 'on' : ''}" data-to="all">전직원</button>${staff.map((p) => `<button type="button" class="chip ${sel.has(p.uid) ? 'on' : ''}" data-to="${p.uid}">${esc(p.name)}</button>`).join('')}</div>
      ${staff.length ? '' : '<p class="muted sm">직원 이름 목록이 아직 없어요. 원장님이 한 번 접속하면 채워져요.</p>'}
      ${wr}
      <div class="row"><button class="primary" id="tSave">${editing.id ? '저장' : '올리기'}</button><button class="ghost" id="tCancel">취소</button></div></section>` : ''}
    <div class="chips logF">${[['all', `전체 ${list.length}`], ['mine', `내가 할 일 ${taskMine}`], ['by', '내가 올린 것']].map(([k, l]) => `<button class="chip ${f === k ? 'on' : ''}" data-tf="${k}">${l}</button>`).join('')}</div>
    ${shown.length ? shown.map((t) => taskCard(t, staff)).join('') : '<section class="card"><p class="muted">진행 중인 업무가 없어요 👍</p></section>'}`);
  $app.querySelectorAll('[data-tf]').forEach((b) => b.onclick = () => go('log', { f: b.dataset.tf }));
  bindLogTabs();
  document.getElementById('tCancel')?.addEventListener('click', () => go('log'));
  $app.querySelectorAll('#tTo .chip').forEach((b) => b.onclick = () => {
    if (b.dataset.to === 'all') { $app.querySelectorAll('#tTo .chip').forEach((x) => x.classList.toggle('on', x === b)); return; }
    b.classList.toggle('on'); $app.querySelector('#tTo [data-to="all"]').classList.toggle('on', !$app.querySelector('#tTo .chip.on:not([data-to="all"])'));
  });
  document.getElementById('tSave')?.addEventListener('click', async () => {
    const text = document.getElementById('tT').value.trim(); if (!text) return alert('내용을 써 주세요.');
    const picks = [...$app.querySelectorAll('#tTo .chip.on')].map((x) => x.dataset.to).filter((x) => x !== 'all');
    const all = !picks.length;
    const d = { cat: document.getElementById('tC').value, text, to: all ? 'all' : picks, toNames: all ? [] : picks.map((u) => staff.find((s) => s.uid === u)?.name || ''),
      targets: all ? [] : picks };
    try {
      if (editing.id) await updateDoc(doc(db, 'tasks', editing.id), d);
      else { const bn = writerName(); if (bn === null) return; await addDoc(collection(db, 'tasks'), { ...d, checks: {}, status: '진행중', by: me.uid, byName: bn, at: serverTimestamp() }); }
      toast(editing.id ? '저장했어요' : '업무를 올렸어요'); hcache = null; go('log', { fresh: 1 });
    } catch (e) { console.error(e); alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
  bindTasks(list, (id) => go('log', { fresh: 1, f, open: id }));
  if (sub?.open) document.getElementById('t_' + sub.open)?.scrollIntoView({ block: 'start' });
}
async function renderLogDone() {
  const [ts, staff] = await Promise.all([getDocs(query(collection(db, 'tasks'), orderBy('doneAt', 'desc'), limit(60))), loadStaffList()]);
  const list = ts.docs.map((d) => ({ id: d.id, ...d.data() })).filter((t) => t.status === '완료');
  shell(`<div class="row between"><div><p class="eyebrow">WORK LOG</p><h1>📋 업무일지</h1></div>${logTabs(true)}</div><p class="muted sm">최근에 끝난 업무 60건까지 보여요. 지난 기록은 구글 시트 '완료 업무'에 그대로 있어요.</p>
    ${list.length ? list.map((t) => taskCard(t, staff, true)).join('') : '<section class="card"><p class="muted">아직 완료된 업무가 없어요.</p></section>'}`);
  bindLogTabs();
  bindTasks(list, () => go('log', { done: 1 }));
}
// ---------- 반복 업무 ----------
// routines/{id}: title, freq(daily/weekly/monthly), dows[0~6](매주), dom(1~31 또는 'last', 매월), who(담당 글자), by
// routineDone/{YYYY-MM-DD}: { <업무id>: { name, at } } — 그날 누가 했는지
const canRoutine = () => ['admin', 'chief', 'leader'].includes(me?.role);
const DOW = '일월화수목금토';
// 반복 업무 담당: to = { type: 'all' } | { type: 'dept', name: 부서 } | { type: 'person', uid, name }, backup = { uid, name } (담당자가 비번·연차인 날 대신)
// 원장·총괄실장은 전부 보고, 다른 직원은 내 부서(위 부서 포함)·내 담당·오늘 대신 맡은 것만 봐요
async function loadRoutines() {
  const today = ymd(new Date());
  const [rs, dn, org, sch] = await Promise.all([getDocs(collection(db, 'routines')), getDoc(doc(db, 'routineDone', today)).catch(() => null),
    loadOrg().catch(() => null), getDoc(doc(db, 'schedules', today.slice(0, 7))).catch(() => null)]);
  const all = sortRoutines(rs.docs.map((d) => ({ id: d.id, ...d.data() })));
  const ctx = routineCtx(org, sch?.exists() ? sch.data() : {}, today);
  all.forEach((r) => { r._sub = ''; r._by = routineHandler(r, ctx); r._area = routineArea(r, ctx); const t0 = routineTo(r, ctx); r._mine = (t0.type === 'person' && t0.uid === me?.uid) || r._by?.uid === me?.uid;
    if (r._by) r._sub = `${r._by.why} → ${r._by.name} 대신`; else if (routineAbsent(r, ctx)) r._sub = `${routineAbsent(r, ctx)} · 대신할 사람 없음`; });
  const list = ['admin', 'chief'].includes(me?.role) ? all : all.filter((r) => routineVisible(r, ctx));
  return { list, all, done: dn?.exists() ? dn.data() : {}, today, ctx };
}
function routineCtx(org, sch, today) {
  const groups = org?.groups || [];
  const byId = Object.fromEntries(groups.map((g) => [g.id, g]));
  const groupOfName = (n) => groups.find((g) => (g.members || []).some((m) => (m.name || '').trim() === n));
  const mine = groupOfName(me?.name);
  const chain = new Set(); for (let g = mine; g; g = byId[g.parent]) chain.add(g.name);
  // 부서장(직원 명부 역할 '팀장' 또는 조직도 직함이 '~장')은 자기 부서 아래 팀들까지 (그 사람들 담당 업무도 봐요)
  const isHead = (n, role) => role === 'leader' || /장$/.test(((groups.flatMap((g) => g.members || []).find((m) => (m.name || '').trim() === n) || {}).title || '').trim());
  // 위 부서가 사람 없는 묶음(예: 진료팀 아래 진료팀1·2)이면 묶음 전체를 봐요 → 진료팀1·2 팀장은 두 팀 업무를 모두 봐요
  const down = new Set(); if (isHead(me?.name, me?.role) && mine) {
    let top = mine; while (byId[top.parent] && !(byId[top.parent].members || []).length && byId[top.parent].parent) top = byId[top.parent];
    const walk = (g) => { down.add(g.name); groups.filter((x) => x.parent === g.id).forEach(walk); }; walk(top); down.forEach((n) => chain.add(n)); }
  const subtree = (name) => { const out = new Set(); const walk = (g) => { out.add(g); groups.filter((x) => x.parent === g.id).forEach(walk); }; const g0 = groups.find((g) => g.name === name); if (g0) walk(g0); return [...out]; };
  const nameToUid = Object.fromEntries((sch.people || []).map((p) => [p.name, p.uid]));
  const deptUids = (name) => subtree(name).flatMap((g) => (g.members || []).map((m) => nameToUid[(m.name || '').trim()])).filter(Boolean);
  const absent = {}; Object.entries(sch.cells || {}).forEach(([uid, days]) => { const c = codeOf(days?.[+today.slice(8)]); if (c === '비번' || c === '연차') absent[uid] = c; });
  const uidToName = Object.fromEntries((sch.people || []).map((p) => [p.uid, p.name]));
  return { groups: groups.map((g) => g.name), chain, down, absent, deptUids, uidToName, groupOfName, orgGroups: groups, byId, isHead };
}
// 구역(공통·진료실·데스크·운영): 부서의 맨 위 부서 이름으로 정해요. 사람 담당은 그 사람 부서로
const R_AREAS = ['공통', '진료실', '데스크', '운영'];
// 그 부서부터 위로 올라가며 이름에 데스크·고객 / 진료가 처음 나오는 곳으로 정해요 (예: 진료팀2 → 진료팀 → 진료실). 끝까지 없으면 운영(총괄·경영실·원장)
function deptArea(name, ctx) {
  const pick = (n) => (/데스크|고객|코디|상담/.test(n) ? '데스크' : /진료/.test(n) ? '진료실' : '');
  if (!name) return '운영';
  let g = ctx.orgGroups.find((x) => x.name === name);
  if (!g) return pick(name) || '운영';
  for (let i = 0; g && i < 20; g = ctx.byId[g.parent], i++) { const a = pick(g.name); if (a) return a; }
  return '운영';
}
function routineArea(r, ctx) {
  const t = routineTo(r, ctx);
  if (t.type === 'all') return '공통';
  if (t.type === 'dept') return deptArea(t.name, ctx);
  return deptArea(ctx.groupOfName(t.name)?.name, ctx);
}
// 담당이 오늘 비번·연차인지 (부서는 그 부서 사람이 모두 없을 때)
function routineAbsent(r, ctx) {
  const t = routineTo(r, ctx);
  if (t.type === 'person') return ctx.absent[t.uid] ? `${t.name} ${ctx.absent[t.uid]}` : '';
  if (t.type === 'dept') { const us = ctx.deptUids(t.name); return us.length && us.every((u) => ctx.absent[u]) ? `${t.name} 모두 부재` : ''; }
  return '';
}
// 오늘 대신할 사람: 1순위가 있으면 1순위, 1순위도 없으면 2순위
function routineHandler(r, ctx) {
  const why = routineAbsent(r, ctx); if (!why) return null;
  for (const b of [r.backup, r.backup2]) if (b?.uid && !ctx.absent[b.uid]) return { ...b, why };
  return null;
}
// 예전에 글자로 적은 담당(who)도 부서·이름으로 맞춰 봐요
function routineTo(r, ctx) {
  if (r.to?.type) return r.to;
  const w = (r.who || '').replace(/\s/g, '');
  if (!w || /전직원|전체|모두|공통/.test(w)) return { type: 'all' };
  const g = ctx.groups.find((n) => n.replace(/\s/g, '') === w) || ctx.groups.find((n) => n.replace(/\s/g, '').includes(w) || w.includes(n.replace(/\s/g, '')));
  if (g) return { type: 'dept', name: g };
  if (w === me?.name) return { type: 'person', uid: me.uid, name: me.name };
  return { type: 'all' };
}
function routineVisible(r, ctx) {
  const t = routineTo(r, ctx);
  if (t.type === 'all') return true;
  if (r._by?.uid === me.uid) return true;   // 오늘 내가 대신 맡은 업무
  if (t.type === 'dept') return ctx.chain.has(t.name);
  if (t.uid === me.uid) return true;
  const g = ctx.groupOfName(t.name); return !!(g && ctx.down.has(g.name));   // 담당자의 팀장도 봐요
}
// 기본 순서: 전직원 대상(담당 비었거나 '전직원') → 데스크 → 나머지. 직접 ▲▼로 바꾸면 ord 순서를 따라요
const routineRank = (r) => { const w = (r.who || '').replace(/\s/g, ''); return !w || /전직원|전체|모두|공통/.test(w) ? 0 : /데스크|고객지원/.test(w) ? 1 : 2; };
const FREQ_ORD = { daily: 0, weekly: 1, monthly: 2 };
function sortRoutines(list) {
  const key = (r) => (typeof r.ord === 'number' ? r.ord : 1e6 + routineRank(r) * 1e4);
  return list.sort((a, b) => (FREQ_ORD[a.freq] ?? 9) - (FREQ_ORD[b.freq] ?? 9) || key(a) - key(b) || routineRank(a) - routineRank(b) || (a.title || '').localeCompare(b.title || '', 'ko'));
}
function isRoutineOn(r, d = new Date()) {
  if (r.freq === 'daily') return true;
  if (r.freq === 'weekly') return (r.dows || []).includes(d.getDay());
  if (r.freq === 'monthly') {
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    if (r.dom === 'last') {   // 말일: 그 달의 마지막 근무일 (일요일·공휴일이면 앞으로 당겨요)
      const x = new Date(d.getFullYear(), d.getMonth(), last);
      while (x.getDay() === 0 || HOLIDAYS[ymd(x)]) x.setDate(x.getDate() - 1);
      return d.getDate() === x.getDate();
    }
    if (r.dom === 'first') {   // 첫 근무일: 그 달 1일부터 일요일·공휴일을 건너뛰어요
      const x = new Date(d.getFullYear(), d.getMonth(), 1);
      while (x.getDay() === 0 || HOLIDAYS[ymd(x)]) x.setDate(x.getDate() + 1);
      return d.getDate() === x.getDate();
    }
    // 정한 날(말일보다 크면 말일)이 휴진일이면 그 전 근무일로 당겨요
    const x = new Date(d.getFullYear(), d.getMonth(), Math.min(Number(r.dom) || 1, last));
    while ((x.getDay() === 0 || HOLIDAYS[ymd(x)]) && x.getDate() > 1) x.setDate(x.getDate() - 1);
    if (x.getDay() === 0 || HOLIDAYS[ymd(x)]) { x.setDate(Math.min(Number(r.dom) || 1, last)); while (x.getDay() === 0 || HOLIDAYS[ymd(x)]) x.setDate(x.getDate() + 1); }   // 1일 앞에 근무일이 없으면 뒤로
    return d.getDate() === x.getDate() && d.getMonth() === x.getMonth();
  }
  return false;
}
const todayRoutines = (list) => list.filter((r) => isRoutineOn(r));
const freqLabel = (r) => r.freq === 'daily' ? '매일' : r.freq === 'weekly' ? `매주 ${(r.dows || []).sort().map((x) => DOW[x]).join('·')}` : `매월 ${r.dom === 'last' ? '마지막 근무일' : r.dom === 'first' ? '첫 근무일' : r.dom + '일'}`;
// 여러 구역 업무가 보이는 사람(공용 PC·원장·총괄실장·팀장)은 위에 구역 버튼이 생겨요. 고른 구역은 이 기기에 기억해요
const rAreaGet = () => { try { return localStorage.getItem('rArea') || '전체'; } catch (e) { return '전체'; } };
function routineList(list, done) {
  if (!list.length) return '<p class="muted sm">오늘 할 반복 업무가 없어요.</p>';
  const areas = R_AREAS.filter((a) => list.some((r) => r._area === a));
  const multi = areas.filter((a) => a !== '공통').length > 1;
  let area = multi ? rAreaGet() : '전체'; if (area !== '전체' && !areas.includes(area)) area = '전체';
  const shown = area === '전체' ? list : list.filter((r) => r._area === area);
  const mine = shown.filter((r) => r._mine), rest = shown.filter((r) => !r._mine);
  const row = (r) => { const d = done[r.id]; return `<button class="rRow ${d ? 'done' : ''} ${r._mine ? 'rMine' : ''}" data-rck="${r.id}" data-on="${d ? 1 : 0}">
    <span class="rBox">${d ? '✓' : ''}</span><span class="rT">${r._mine ? '⭐ ' : ''}${esc(r.title)}${r.who ? ` <small class="muted">· ${esc(r.who)}</small>` : ''}${r._sub ? ` <small class="tag gray">🔁 ${esc(r._sub)}</small>` : ''}</span>
    <small class="muted">${d ? `${esc(d.name || '')} 완료` : freqLabel(r)}</small></button>`; };
  const cnt = (a) => (a === '전체' ? list : list.filter((r) => r._area === a)).filter((r) => !done[r.id]).length;
  return `${multi ? `<div class="chips rArea">${['전체', ...areas].map((a) => `<button class="chip ${a === area ? 'on' : ''}" data-rarea="${a}">${a}${cnt(a) ? ` <small>${cnt(a)}</small>` : ' ✓'}</button>`).join('')}</div>` : ''}
    <div class="rList">${mine.length ? `<p class="xs muted">⭐ 내 담당</p>${mine.map(row).join('')}${rest.length ? '<p class="xs muted">그 밖의 업무</p>' : ''}` : ''}${rest.map(row).join('') || (mine.length ? '' : '<p class="muted sm">이 구역에 오늘 할 업무가 없어요.</p>')}</div>`;
}
function bindRoutines(after) {
  $app.querySelectorAll('[data-rarea]').forEach((b) => b.onclick = () => { try { localStorage.setItem('rArea', b.dataset.rarea); } catch (e) { /* 무시 */ } after(); });
  $app.querySelectorAll('[data-rck]').forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try { await setDoc(doc(db, 'routineDone', ymd(new Date())), { [b.dataset.rck]: b.dataset.on === '1' ? null : { name: me.name, uid: me.uid, at: new Date() } }, { merge: true }); after(); }
    catch (e) { b.disabled = false; alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
}
async function renderRoutine() {
  const { list, done, ctx } = await loadRoutines();
  const people = await loadRoster().catch(() => []);
  const editing = sub?.edit !== undefined ? (list.find((r) => r.id === sub.edit) || { freq: 'daily', dows: [] }) : null;
  const group = (f, l) => { const xs = list.filter((r) => r.freq === f); return xs.length ? `<div class="rGroup rg-${f}"><h4 class="rgHead">${l} <small>${xs.length}개</small></h4>${xs.map((r, i) => `<div class="row between rEdit"><span>${canRoutine() ? `<span class="rMove"><button class="ghost xs" data-rup="${r.id}" ${i ? '' : 'disabled'} title="위로">▲</button><button class="ghost xs" data-rdn="${r.id}" ${i < xs.length - 1 ? '' : 'disabled'} title="아래로">▼</button></span>` : ''}<b>${esc(r.title)}</b> <small class="muted">${freqLabel(r)} · ${r.who ? esc(r.who) : '전직원'}${r.backup?.name ? ` (부재 시 ${esc(r.backup.name)}${r.backup2?.name ? ` → ${esc(r.backup2.name)}` : ''})` : ''}</small></span>${canRoutine() ? `<span class="row"><button class="ghost sm" data-red="${r.id}">수정</button><button class="ghost sm" data-rdel="${r.id}">삭제</button></span>` : ''}</div>`).join('')}</div>` : ''; };
  shell(`
    <div class="row between"><div><p class="eyebrow">ROUTINE</p><h1>🔁 반복 업무</h1></div>${canRoutine() && !editing ? '<button class="primary" id="rNew">+ 반복 업무 추가</button>' : ''}</div>
    ${editing ? `<section class="card"><h3>${editing.id ? '반복 업무 수정' : '새 반복 업무'}</h3>
      <label>할 일<input id="rT" value="${esc(editing.title || '')}" placeholder="예) 대기실 정수기 주변 청소"></label>
      ${(() => { const t = routineTo(editing, ctx); const cur = t.type === 'dept' ? 'd:' + t.name : t.type === 'person' ? 'p:' + t.uid : 'all';
        return `<label>담당 <span class="muted sm">(그 부서·사람에게만 보여요. 원장·총괄실장은 모두 봐요)</span><select id="rW"><option value="all" ${cur === 'all' ? 'selected' : ''}>👥 전직원</option>
          <optgroup label="부서 (아래 팀 포함)">${ctx.groups.map((n) => `<option value="d:${esc(n)}" ${cur === 'd:' + n ? 'selected' : ''}>🏷️ ${esc(n)}</option>`).join('')}</optgroup>
          <optgroup label="담당자">${people.map((p) => `<option value="p:${p.uid}" ${cur === 'p:' + p.uid ? 'selected' : ''}>👤 ${esc(p.name)}</option>`).join('')}</optgroup></select></label>
        <div id="rBkL" class="grid2" ${t.type === 'all' ? 'hidden' : ''}>
          <label>부재 시 인계 1순위 <span class="muted sm">(담당자가 비번·연차인 날 · 부서면 부서 전원이 없는 날)</span><select id="rBk"><option value="">없음</option>${people.map((p) => `<option value="${p.uid}" ${editing.backup?.uid === p.uid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
          <label>인계 2순위 <span class="muted sm">(1순위도 없는 날)</span><select id="rBk2"><option value="">없음</option>${people.map((p) => `<option value="${p.uid}" ${editing.backup2?.uid === p.uid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label></div>`; })()}
      <label>반복</label><div class="chips" id="rF">${[['daily', '매일'], ['weekly', '매주'], ['monthly', '매월']].map(([k, l]) => `<button type="button" class="chip ${editing.freq === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
      <div id="rWk" class="chips" ${editing.freq === 'weekly' ? '' : 'hidden'}>${[1, 2, 3, 4, 5, 6, 0].map((x) => `<button type="button" class="chip ${(editing.dows || []).includes(x) ? 'on' : ''}" data-d="${x}">${DOW[x]}</button>`).join('')}</div>
      <label id="rMo" ${editing.freq === 'monthly' ? '' : 'hidden'}>매월 며칠 <span class="muted sm">(그날이 일요일·공휴일이면 그 전 근무일에 떠요)</span><select id="rD"><option value="first" ${editing.dom === 'first' ? 'selected' : ''}>첫 근무일</option>${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${String(editing.dom) === String(i + 1) ? 'selected' : ''}>${i + 1}일</option>`).join('')}<option value="last" ${editing.dom === 'last' ? 'selected' : ''}>말일 (마지막 근무일)</option></select></label>
      <div class="row"><button class="primary" id="rSave">저장</button><button class="ghost" id="rCancel">취소</button></div></section>` : ''}
    <section class="card"><h3>오늘 (${new Date().getMonth() + 1}/${new Date().getDate()} ${DOW[new Date().getDay()]})</h3>${routineList(todayRoutines(list), done)}</section>
    ${['admin', 'chief'].includes(me.role) ? '<section class="card" id="rHist"><p class="muted sm">지난 기록을 불러오는 중…</p></section>' : ''}
    ${['admin', 'chief'].includes(me.role) ? (() => { const role = Object.fromEntries(people.map((p) => [p.name, p.role]));
      const rows = ctx.orgGroups.map((g) => { const heads = (g.members || []).filter((m) => ctx.isHead((m.name || '').trim(), role[(m.name || '').trim()]));
        const subs = ctx.orgGroups.filter((x) => x.parent === g.id).map((x) => x.name);
        return `<tr><td><b>${esc(g.name)}</b>${g.parent && ctx.byId[g.parent] ? ` <small class="muted">(${esc(ctx.byId[g.parent].name)} 아래)</small>` : ''}</td><td>${heads.length ? heads.map((m) => `${esc(m.name)} <small class="muted">${esc(m.title || '')}${role[(m.name || '').trim()] === 'leader' ? ' · 역할 팀장' : ''}</small>`).join(', ') : '<span class="muted">없음</span>'}</td><td class="muted sm">${subs.length ? esc(subs.join(', ')) + ' 업무도 봐요' : ''}</td></tr>`; }).join('');
      return `<details class="card"><summary><b>🔎 부서장 확인</b> <small class="muted">(반복 업무에서 '윗사람'으로 보는 사람)</small></summary>
        <p class="muted sm">조직도 직함이 '~장'(팀장·실장 등)이거나 직원 명부 역할이 '팀장'인 사람을 그 부서의 장으로 봐요. 부서장은 자기 부서와 아래 팀 사람이 담당인 업무를 함께 봐요. 위 부서가 사람 없는 묶음(예: 진료팀)이면 묶음 안의 팀 업무를 모두 봐요. 틀리면 조직도의 직함이나 직원 명부의 역할을 고쳐 주세요.</p>
        <div class="tbl"><table><tr><th>부서</th><th>부서장</th><th></th></tr>${rows}</table></div></details>`; })() : ''}
    <section class="card"><h3>전체 반복 업무</h3>${canRoutine() && list.length ? '<p class="muted sm">▲▼로 순서를 바꿀 수 있어요. 바꾼 순서는 홈 화면과 오늘 목록에도 똑같이 적용돼요.</p>' : ''}${list.length ? group('daily', '매일') + group('weekly', '매주') + group('monthly', '매월') : `<p class="muted sm">아직 없어요.${canRoutine() ? ' "+ 반복 업무 추가"를 눌러 만들어 보세요.' : ''}</p>`}</section>`);
  bindRoutines(() => go('routine', { wk: sub?.wk }));
  if (document.getElementById('rHist')) routineHistory(list, sub?.wk || 0);
  document.getElementById('rNew')?.addEventListener('click', () => go('routine', { edit: null }));
  document.getElementById('rCancel')?.addEventListener('click', () => go('routine'));
  $app.querySelectorAll('#rF .chip').forEach((b) => b.onclick = () => { $app.querySelectorAll('#rF .chip').forEach((x) => x.classList.toggle('on', x === b)); document.getElementById('rWk').hidden = b.dataset.f !== 'weekly'; document.getElementById('rMo').hidden = b.dataset.f !== 'monthly'; });
  $app.querySelectorAll('#rWk .chip').forEach((b) => b.onclick = () => b.classList.toggle('on'));
  document.getElementById('rW')?.addEventListener('change', (e) => { document.getElementById('rBkL').hidden = e.target.value === 'all'; });
  document.getElementById('rSave')?.addEventListener('click', async () => {
    const title = document.getElementById('rT').value.trim(); if (!title) return alert('할 일을 써 주세요.');
    const freq = $app.querySelector('#rF .chip.on')?.dataset.f || 'daily';
    const dows = [...$app.querySelectorAll('#rWk .chip.on')].map((x) => Number(x.dataset.d));
    if (freq === 'weekly' && !dows.length) return alert('요일을 하나 이상 골라 주세요.');
    const wv = document.getElementById('rW').value, pp = wv.startsWith('p:') ? people.find((p) => p.uid === wv.slice(2)) : null;
    const to = wv === 'all' ? { type: 'all' } : wv.startsWith('d:') ? { type: 'dept', name: wv.slice(2) } : { type: 'person', uid: pp?.uid || '', name: pp?.name || '' };
    const pick = (id) => (to.type === 'all' ? null : people.find((p) => p.uid === document.getElementById(id).value) || null);
    let bk = pick('rBk'), bk2 = pick('rBk2'); if (!bk && bk2) { bk = bk2; bk2 = null; }
    if ([bk, bk2].some((b) => b && b.uid === to.uid)) return alert('인계자는 담당자와 달라야 해요.');
    if (bk && bk2 && bk.uid === bk2.uid) return alert('1순위와 2순위는 다른 사람으로 골라 주세요.');
    const d = { title, to, who: to.type === 'all' ? '전직원' : to.name, backup: bk ? { uid: bk.uid, name: bk.name } : null, backup2: bk2 ? { uid: bk2.uid, name: bk2.name } : null, freq, dows: freq === 'weekly' ? dows : [], dom: freq === 'monthly' ? document.getElementById('rD').value : '' };
    try { if (editing.id) await updateDoc(doc(db, 'routines', editing.id), d); else {
      const xs = list.filter((r) => r.freq === freq && typeof r.ord === 'number'); const rk = routineRank(d);
      const before = xs.filter((r) => routineRank(r) <= rk).map((r) => r.ord);
      const extra = xs.length ? { ord: before.length ? Math.max(...before) + 0.5 : Math.min(...xs.map((r) => r.ord)) - 0.5 } : {};
      await addDoc(collection(db, 'routines'), { ...d, ...extra, by: me.uid, at: serverTimestamp() });
    } hcache = null; toast('저장했어요'); go('routine'); }
    catch (e) { alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
  // 순서 바꾸기: 같은 반복(매일·매주·매월) 안에서 위아래로. 처음 바꿀 때 지금 보이는 순서대로 번호를 매겨요
  const move = async (id, dir) => {
    const r0 = list.find((r) => r.id === id); const xs = list.filter((r) => r.freq === r0.freq); const i = xs.indexOf(r0), j = i + dir;
    if (j < 0 || j >= xs.length) return;
    [xs[i], xs[j]] = [xs[j], xs[i]];
    try { await Promise.all(xs.map((r, k) => (r.ord === k ? null : updateDoc(doc(db, 'routines', r.id), { ord: k }))).filter(Boolean)); hcache = null; go('routine', { wk: sub?.wk }); }
    catch (e) { alert('저장하지 못했어요: ' + (e.code || e.message)); }
  };
  $app.querySelectorAll('[data-rup]').forEach((b) => b.onclick = () => move(b.dataset.rup, -1));
  $app.querySelectorAll('[data-rdn]').forEach((b) => b.onclick = () => move(b.dataset.rdn, 1));
  $app.querySelectorAll('[data-red]').forEach((b) => b.onclick = () => go('routine', { edit: b.dataset.red }));
  $app.querySelectorAll('[data-rdel]').forEach((b) => b.onclick = async () => { if (!confirm('이 반복 업무를 지울까요?')) return; await deleteDoc(doc(db, 'routines', b.dataset.rdel)); hcache = null; go('routine'); });
}

// 지난 반복 업무 확인 (원장·총괄실장): 한 주씩 날짜별 완료 여부
async function routineHistory(list, wk) {
  const box = document.getElementById('rHist'); if (!box) return;
  const end = new Date(); end.setHours(0, 0, 0, 0); end.setDate(end.getDate() - 1 - wk * 7);   // 어제부터 7일
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(end); d.setDate(end.getDate() - 6 + i); return d; });
  const snaps = await Promise.all(days.map((d) => getDoc(doc(db, 'routineDone', ymd(d))).catch(() => null)));
  const done = snaps.map((x) => (x?.exists() ? x.data() : {}));
  let miss = 0, tot = 0;
  const rows = list.map((r) => { const born = tsMs(r.at); return `<tr><th>${esc(r.title)}<br><small class="muted">${freqLabel(r)}</small></th>${days.map((d, i) => {
    const closed = d.getDay() === 0 || HOLIDAYS[ymd(d)];
    if (!isRoutineOn(r, d) || (born && born > d.getTime() + 86400000)) return '<td class="na">·</td>';
    const x = done[i][r.id]; if (!closed || x) { tot++; if (!x) miss++; }
    return x ? `<td class="ok" title="${esc(x.name || '')}">✓<small>${esc((x.name || '').slice(-2))}</small></td>` : `<td class="${closed ? 'na' : 'no'}">${closed ? '휴진' : '✗'}</td>`; }).join('')}</tr>`; }).join('');
  box.innerHTML = `<div class="row between"><h3>📅 지난 반복 업무 확인</h3><div class="row"><button class="ghost sm" id="rhPrev">◀ 이전 주</button>${wk ? '<button class="ghost sm" id="rhNext">다음 주 ▶</button>' : ''}</div></div>
    <p class="muted sm">${days[0].getMonth() + 1}/${days[0].getDate()} ~ ${days[6].getMonth() + 1}/${days[6].getDate()} · 해야 할 일 ${tot}건 중 안 된 것 <b class="${miss ? 'neg' : 'accent'}">${miss}건</b></p>
    ${list.length ? `<div class="tblWrap"><table class="rhTbl"><thead><tr><th></th>${days.map((d) => `<th class="${d.getDay() === 0 ? 'sun' : ''}">${d.getMonth() + 1}/${d.getDate()}<br>${DOW[d.getDay()]}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted sm">반복 업무가 없어요.</p>'}`;
  document.getElementById('rhPrev').onclick = () => go('routine', { wk: wk + 1 });
  document.getElementById('rhNext')?.addEventListener('click', () => go('routine', { wk: wk - 1 }));
}

// ---------- 원내 기공 ----------
// labs/{id}: date(작업일), patient, work(기공 내용), nextVisit(다음 내원일), who/whoName(담당), done, doneBy, by
// 다음 내원일이 지나면 목록에서 자동으로 빠져요 (기록은 남아요)
async function loadLabs() {
  const ts = await getDocs(query(collection(db, 'labs'), where('nextVisit', '>=', ymd(new Date()))));
  return ts.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.nextVisit || '').localeCompare(b.nextVisit || '') || (a.date || '').localeCompare(b.date || ''));
}
const md = (s) => s ? `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}` : '-';
function labList(list, edit = false) {
  if (!list.length) return '<p class="muted sm">예정된 원내 기공이 없어요.</p>';
  const td = ymd(new Date());
  // 마감(다음 내원일)이 가까운 순서. 끝낸 작업은 아래로
  const sorted = [...list].sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || (a.nextVisit || '9').localeCompare(b.nextVisit || '9') || (a.date || '').localeCompare(b.date || ''));
  const dd = (x) => { if (x.done || !x.nextVisit) return ''; const n = Math.round((new Date(x.nextVisit + 'T00:00:00') - new Date(td + 'T00:00:00')) / 86400000);
    return `<span class="ddTag ${n <= 1 ? 'dd-red' : n <= 3 ? 'dd-yellow' : 'dd-gray'}">${n <= 0 ? '오늘' : n === 1 ? '내일' : 'D-' + n}</span> `; };
  return `<div class="labList">${sorted.map((x) => `<div class="labRow ${x.done ? 'done' : ''}">
    <button class="labCk" data-lck="${x.id}" title="${x.done ? '누르면 완료 취소' : '작업 완료'}">${x.done ? '✓' : ''}</button>
    <div class="labTxt">${dd(x)}<b>${esc(x.patient || '')}</b> · ${esc(x.work || '')}
      <div class="sm muted">작업 ${md(x.date)} · 완성 기한(다음 내원) <b class="${x.nextVisit === td ? 'accent' : ''}">${md(x.nextVisit)}</b> · 담당 ${esc(x.whoName || '미정')}${x.done && x.doneBy ? ` · ${esc(x.doneBy)} 완료` : ''}</div></div>
    ${edit && canLabEdit(x) ? `<span class="row"><button class="ghost sm" data-led="${x.id}">수정</button><button class="ghost sm" data-ldel="${x.id}">삭제</button></span>` : ''}</div>`).join('')}</div>`;
}
const canLabEdit = (x) => ['admin', 'chief', 'leader', 'common'].includes(me.role) || x.by === me.uid;
function bindLabs(list, after) {
  $app.querySelectorAll('[data-lck]').forEach((b) => b.onclick = async () => {
    const x = list.find((y) => y.id === b.dataset.lck); b.disabled = true;
    try { await updateDoc(doc(db, 'labs', x.id), x.done ? { done: false, doneBy: '', doneAt: null } : { done: true, doneBy: me.name, doneAt: serverTimestamp() }); toast(x.done ? '완료를 취소했어요' : '작업 완료!'); after(); }
    catch (e) { b.disabled = false; alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
}
// ---------- 식사(점심 도시락) 주문 ----------
// meals/{그 주 월요일}: { picks: { uid: { 'YYYY-MM-DD': '밥'|'샐러드'|'안 먹음' } }, ok: { uid: true }, ordered, orderedBy }
// meals/_config: { uids: [명단 순서] } — 원장·총괄실장이 정해요
const MEAL_OPTS = ['밥', '샐러드', '샌드위치', '안 먹음'];
const MEAL_DOW = [1, 2, 3, 5];   // 월·화·수·금 (목요일은 다른 메뉴)
const mondayOf = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const mealOrderWeek = () => { const m = mondayOf(new Date()); m.setDate(m.getDate() + 7); return ymd(m); };   // 월요일마다 다음 주 주문으로 넘어가요
// 식사 업체 주문·마감 뒤 수정: 관리자·총괄실장·공용 PC, 그리고 고객지원팀(데스크) 직원
// 데스크 여부는 직원 명부의 부서(dept, 조직도를 저장할 때 맞춰져요) — 권한 규칙도 같은 기준이에요
const isDeskStaff = () => /고객지원|데스크/.test(me?.dept || '') || /고객지원|데스크/.test(me?.team || '');
const canMealAll = () => ['admin', 'chief', 'common'].includes(me?.role) || isDeskStaff();
async function renderMeal() {
  const wk = sub?.wk || mealOrderWeek();
  const mon = new Date(wk + 'T00:00:00');
  const dates = MEAL_DOW.map((dw) => { const d = new Date(mon); d.setDate(d.getDate() + dw - 1); return ymd(d); });
  const deadline = new Date(mon); deadline.setDate(deadline.getDate() - 3); deadline.setHours(14, 0, 0, 0);   // 전주 금요일 오후 2시
  const wkOf = (k) => { const d = new Date(mon); d.setDate(d.getDate() - 7 * k); return ymd(d); };
  const months = [...new Set(dates.map((d) => d.slice(0, 7)))];
  const [cfgD, curD, ...rest] = await Promise.all([getDoc(doc(db, 'meals', '_config')).catch(() => null), getDoc(doc(db, 'meals', wk)).catch(() => null),
    ...[1, 2, 3, 4].map((k) => getDoc(doc(db, 'meals', wkOf(k))).catch(() => null)), ...months.map((mo) => getDoc(doc(db, 'schedules', mo)).catch(() => null))]);
  const prevs = rest.slice(0, 4).map((x) => (x?.exists() ? x.data() : {}));
  const sch = {}; rest.slice(4).forEach((x, i) => { sch[months[i]] = x?.exists() ? x.data() : {}; });
  const cur = curD?.exists() ? curD.data() : {}; cur.picks ||= {}; cur.ok ||= {};
  // 명단: 저장된 명단 → 없으면 재직 중인 전 직원(조직도 순서)
  // 직원 명부는 관리자·총괄실장·원장만 읽을 수 있어요 → 그 사람들이 열 때 명단 이름을 식사 설정에 같이 저장해 두고,
  // 다른 직원·공용 PC·팀장은 그 저장본(없으면 근무표 명단)을 써요
  const cfg = cfgD?.exists() ? cfgD.data() : {};
  const fullRead = ['admin', 'chief', 'doctor'].includes(me.role);
  let people = null;
  if (fullRead) people = await loadPeople().then((ps) => ps.filter((p) => ['active', 'roster'].includes(p.status) && (p.work || '재직') !== '퇴사' && p.role !== 'common')).catch(() => null);
  if (people && canApprove()) {
    const snap = people.map((p) => ({ uid: p.uid, name: p.name || '', part: isPart(p) ? true : false }));
    if (JSON.stringify(snap) !== JSON.stringify(cfg.people || [])) setDoc(doc(db, 'meals', '_config'), { people: snap }, { merge: true }).catch(() => {});
  }
  if (!people) {
    const fromSch = []; Object.values(sch).forEach((sd) => (sd.people || []).forEach((x) => { if (x?.uid && !fromSch.some((y) => y.uid === x.uid)) fromSch.push({ uid: x.uid, name: x.name || '' }); }));
    people = (cfg.people?.length ? cfg.people : fromSch).map((x) => ({ ...x, partTime: !!x.part }));
  }
  const orgM = await loadOrg().catch(() => ({}));
  if (me.role === 'admin' && orgM.groups?.length) syncUserTeams(orgM.groups).catch(() => {});
  const ord = orgOrder(orgM); const rk = (n) => { const i = ord.findIndex((o) => o.name === n); return i < 0 ? 999 : i; };
  people.sort((a, b) => rk(a.name) - rk(b.name));
  let uids = cfg.uids ? cfg.uids : people.filter((p) => !isPart(p)).map((p) => p.uid);
  const list = uids.map((u) => people.find((p) => p.uid === u)).filter(Boolean);
  // 비번·연차·반차인 날은 식사 안 해요 (반차도 보통 안 먹어요). 아직 열어 보지 않은 달은 근무표의 고정 비번도 반영해요
  const fixedS = await loadFixedOff();
  const offOf = (uid, ds) => { const sd = sch[ds.slice(0, 7)] || {}; let c = codeOf(sd.cells?.[uid]?.[+ds.slice(8)]);
    if (!c && !sd.fixedApplied?.[uid] && (fixedS[uid] || []).includes(new Date(ds + 'T00:00:00').getDay())) c = '비번';
    return ['비번', '연차'].includes(c) ? c : HALF_OFF.includes(c) ? '비번' : ['오전반차', '오후반차', '반차'].includes(c) ? '반차' : ''; };
  // 기본값: 지난 주(없으면 그 전 주) 같은 요일에 고른 것
  const dowOf = (ds) => new Date(ds + 'T00:00:00').getDay();
  const prevPick = (uid, ds) => { for (const [k, pv] of prevs.entries()) { const pd = ymd(new Date(new Date(ds + 'T00:00:00').getTime() - 7 * (k + 1) * 86400000)); const v = pv.picks?.[uid]?.[pd]; if (MEAL_OPTS.includes(v)) return v; } return ''; };
  const holi = (ds) => HOLIDAYS[ds] || '';
  const eff = (uid, ds) => holi(ds) ? '' : offOf(uid, ds) || cur.picks[uid]?.[ds] || prevPick(uid, ds);
  const late = new Date() > deadline, locked = !!cur.ordered;
  // 업체에 주문 완료를 누르면 누구도 못 바꿔요. 바꾸려면 '주문 완료 취소'(관리자·총괄실장·데스크·공용 PC)를 먼저 눌러요
  const canEdit = () => !locked && (canMealAll() || (!late && !isCommon()));
  const cnt = (ds) => { const c = { 밥: 0, 샐러드: 0, 샌드위치: 0, '안 먹음': 0, 비번: 0, 연차: 0, 반차: 0, 미정: 0 }; list.forEach((p) => { const v = eff(p.uid, ds); c[v || '미정'] = (c[v || '미정'] || 0) + 1; }); return c; };
  const dl = (ds) => { const d = new Date(ds + 'T00:00:00'); return `${d.getMonth() + 1}/${d.getDate()}(${'일월화수목금토'[d.getDay()]})`; };
  const cls = { 밥: 'm-rice', 샐러드: 'm-salad', 샌드위치: 'm-sand', '안 먹음': 'm-no', 비번: 'm-off', 연차: 'm-off', 반차: 'm-off' };
  const thisWk = ymd(mondayOf(new Date()));
  shell(`
    <div class="row between"><div><p class="eyebrow">LUNCH</p><h1>🍱 식사 주문</h1></div>
      <div class="row"><button class="ghost" id="mlCopy">📋 주문 내용 복사</button>${canApprove() ? '<button class="ghost" id="mlCfg">👥 명단</button>' : ''}</div></div>
    <div class="row between month"><button id="mlPrev" class="ghost">◀</button><b>${dl(dates[0])} ~ ${dl(dates[3])} ${wk === mealOrderWeek() ? '<span class="tag">주문할 주</span>' : wk === thisWk ? '<span class="tag gray">이번 주</span>' : ''}</b><button id="mlNext" class="ghost">▶</button></div>
    <p class="${late && !locked ? 'msg' : 'muted sm'}">${locked ? `✅ ${esc(cur.orderedBy || '')}님이 업체에 주문을 넣어서 잠겼어요. 바꿔야 하면 데스크에 말해 주세요.${canMealAll() ? ' (아래 \'주문 완료 취소\'를 누르면 다시 고칠 수 있어요)' : ''}` : late ? `⏰ 주문 마감(${dl(ymd(deadline))} 오후 2시)이 지났어요. 바꿔야 하면 데스크에 말해 주세요.` : `주문 마감: <b>${dl(ymd(deadline))} 오후 2시</b> · 지난주 주문이 기본으로 들어가 있어요. 바꿀 것만 고르고 '확인'을 눌러 주세요.`}</p>
    <section class="card"><div class="tbl"><table class="mealT">
      <tr><th>이름</th>${dates.map((ds) => `<th>${dl(ds)}${holi(ds) ? `<br><small class="neg">${esc(holi(ds))}</small>` : ''}</th>`).join('')}<th>확인</th></tr>
      ${list.map((p) => `<tr${p.uid === me.uid ? ' class="meRow"' : ''}><td><b>${esc(p.name)}</b></td>${dates.map((ds) => { const off = offOf(p.uid, ds), v = eff(p.uid, ds);
        if (holi(ds)) return '<td class="muted">휴진</td>';
        if (off) return `<td><span class="mchip m-off">${off}</span></td>`;
        return `<td><select class="mchip ${cls[v] || 'm-none'}" data-mu="${p.uid}" data-md="${ds}" ${canEdit(p.uid) ? '' : 'disabled'}><option value="">선택</option>${MEAL_OPTS.map((o) => `<option ${o === v ? 'selected' : ''}>${o}</option>`).join('')}</select></td>`; }).join('')}
        <td><input type="checkbox" data-mok="${p.uid}" ${cur.ok[p.uid] ? 'checked' : ''} ${canEdit(p.uid) ? '' : 'disabled'}></td></tr>`).join('')}
    </table></div>
    <p class="muted sm">근무표에 <b>비번·연차·반차</b>가 있는 날은 자동으로 빠져요(승인된 것만). 다른 사람 칸도 마감 전까지 바꿀 수 있어요.</p></section>
    <section class="card"><h2>📊 요일별 합계</h2><div class="tbl"><table class="mealT">
      <tr><th>메뉴</th>${dates.map((ds) => `<th>${dl(ds)}</th>`).join('')}</tr>
      ${['밥', '샐러드', '샌드위치', '안 먹음', '비번', '연차', '반차', '미정'].map((k) => `<tr><td><span class="mchip ${cls[k] || 'm-none'}">${k}</span></td>${dates.map((ds) => { const n = holi(ds) ? '' : cnt(ds)[k]; return `<td class="r ${k === '미정' && n ? 'neg' : ''}">${n === '' ? '-' : n}</td>`; }).join('')}</tr>`).join('')}
      <tr class="strong"><td>명단 ${list.length}명 맞는지</td>${dates.map((ds) => { if (holi(ds)) return '<td class="r">-</td>'; const c = cnt(ds); const s2 = Object.values(c).reduce((a, b) => a + b, 0); return `<td class="r">${s2 === list.length ? '✅' : '⚠️'} ${s2}</td>`; }).join('')}</tr>
    </table></div>
    ${canMealAll() ? `<div class="row">${locked ? `<button class="ghost" id="mlUnlock">주문 완료 취소</button>` : `<button class="primary" id="mlOrder">✅ 업체에 주문 완료</button>`}<span class="muted sm">주문 완료를 누르면 지금 내용이 그대로 저장되고 모두 잠겨요. 고치려면 '주문 완료 취소'를 먼저 눌러요.</span></div>` : ''}</section>
    <div id="mlCfgBox"></div>`);
  const ref = doc(db, 'meals', wk);
  document.getElementById('mlPrev').onclick = () => go('meal', { wk: wkOf(1) });
  document.getElementById('mlNext').onclick = () => { const d = new Date(mon); d.setDate(d.getDate() + 7); go('meal', { wk: ymd(d) }); };
  $app.querySelectorAll('[data-mu]').forEach((el) => el.onchange = async () => {
    try { await setDoc(ref, { picks: { [el.dataset.mu]: { [el.dataset.md]: el.value } }, updatedAt: serverTimestamp() }, { merge: true }); go('meal', { wk }); }
    catch (e) { alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
  $app.querySelectorAll('[data-mok]').forEach((el) => el.onchange = async () => {
    // 확인을 누르면 지금 보이는 기본값(지난주 주문)도 그대로 저장해요
    const u = el.dataset.mok, row = {}; dates.forEach((ds) => { if (!holi(ds) && !offOf(u, ds)) { const v = eff(u, ds); if (v) row[ds] = v; } });
    try { await setDoc(ref, { picks: { [u]: row }, ok: { [u]: el.checked }, updatedAt: serverTimestamp() }, { merge: true }); toast(el.checked ? '확인했어요' : '확인을 풀었어요'); }
    catch (e) { el.checked = !el.checked; alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
  const text = () => [`[플레르치과 도시락 주문] ${dl(dates[0])} ~ ${dl(dates[3])}`, ...dates.filter((ds) => !holi(ds)).map((ds) => { const c = cnt(ds); return `${dl(ds)} 밥 ${c.밥} · 샐러드 ${c.샐러드}${c.샌드위치 ? ` · 샌드위치 ${c.샌드위치}` : ''}`; })].join('\n');
  document.getElementById('mlCopy').onclick = async () => { try { await navigator.clipboard.writeText(text()); toast('주문 내용을 복사했어요'); } catch (e) { prompt('아래 내용을 복사해 주세요', text()); } };
  document.getElementById('mlOrder')?.addEventListener('click', async () => {
    const miss = dates.filter((ds) => !holi(ds)).reduce((s2, ds) => s2 + cnt(ds).미정, 0);
    if (miss && !confirm(`아직 '미정'인 칸이 ${miss}개 있어요. 그래도 주문 완료로 할까요?`)) return;
    const picks = {}; list.forEach((p) => { picks[p.uid] = {}; dates.forEach((ds) => { if (!holi(ds)) { const v = eff(p.uid, ds); if (v) picks[p.uid][ds] = v; } }); });
    await setDoc(ref, { picks, ordered: true, orderedBy: me.role === 'common' ? '데스크' : me.name, orderedAt: serverTimestamp() }, { merge: true });
    try { await navigator.clipboard.writeText(text()); toast('주문 완료 · 주문 내용을 복사했어요'); } catch (e) { toast('주문 완료로 저장했어요'); }
    go('meal', { wk });
  });
  document.getElementById('mlUnlock')?.addEventListener('click', async () => { await setDoc(ref, { ordered: false }, { merge: true }); go('meal', { wk }); });
  document.getElementById('mlCfg')?.addEventListener('click', () => {
    const box = document.getElementById('mlCfgBox');
    box.innerHTML = `<section class="card"><h2>👥 식사 명단</h2><p class="muted sm">체크한 사람만 주문표에 나와요. ▲▼로 순서를 바꿔요.</p><div id="mlPeople"></div><div class="row"><button class="primary" id="mlCfgSave">명단 저장</button></div></section>`;
    let order = [...uids, ...people.filter((p) => !uids.includes(p.uid)).map((p) => p.uid)], on = new Set(uids);
    const draw = () => { document.getElementById('mlPeople').innerHTML = order.map((u, i) => { const p = people.find((x) => x.uid === u); return p ? `<div class="row"><label class="chk"><input type="checkbox" data-mc="${u}" ${on.has(u) ? 'checked' : ''}> ${esc(p.name)}</label><button class="ghost xs" data-mup="${i}">▲</button><button class="ghost xs" data-mdn="${i}">▼</button>
</div>` : ''; }).join('');
      box.querySelectorAll('[data-mc]').forEach((c) => c.onchange = () => { c.checked ? on.add(c.dataset.mc) : on.delete(c.dataset.mc); });
      box.querySelectorAll('[data-mup]').forEach((b) => b.onclick = () => { const i = +b.dataset.mup; if (i) { [order[i - 1], order[i]] = [order[i], order[i - 1]]; draw(); } });
      box.querySelectorAll('[data-mdn]').forEach((b) => b.onclick = () => { const i = +b.dataset.mdn; if (i < order.length - 1) { [order[i + 1], order[i]] = [order[i], order[i + 1]]; draw(); } }); };
    draw(); box.scrollIntoView({ behavior: 'smooth' });
    document.getElementById('mlCfgSave').onclick = async () => { await setDoc(doc(db, 'meals', '_config'), { uids: order.filter((u) => on.has(u)), people: people.map((p) => ({ uid: p.uid, name: p.name || '', part: isPart(p) ? true : false })), updatedAt: serverTimestamp(), updatedBy: me.name }); toast('명단을 저장했어요'); go('meal', { wk }); };
  });
}
async function renderLab() {
  const [list, staff] = await Promise.all([loadLabs(), loadStaffList()]);
  const editing = sub?.edit !== undefined ? (list.find((x) => x.id === sub.edit) || { date: ymd(new Date()) }) : null;
  const wr = editing && !editing.id ? await writerField() : '';
  shell(`
    <div class="row between"><div><p class="eyebrow">IN-HOUSE LAB</p><h1>🦷 원내 기공</h1></div>${!editing ? '<button class="primary" id="lNew">+ 기공 추가</button>' : ''}</div>
    <p class="muted sm">담당자가 작업을 마치면 동그라미를 눌러요(다시 누르면 취소). 다음 내원일이 지나면 목록에서 자동으로 빠져요.</p>
    ${editing ? `<section class="card"><h3>${editing.id ? '기공 수정' : '새 기공'}</h3>
      <div class="grid2"><label>작업 날짜<input type="date" id="lD" value="${esc(editing.date || '')}"></label>
      <label>다음 내원일<input type="date" id="lN" value="${esc(editing.nextVisit || '')}"></label></div>
      <label>환자명<input id="lP" value="${esc(editing.patient || '')}"></label>
      <label>기공 내용<input id="lW" value="${esc(editing.work || '')}" placeholder="예) #17,27 stamp RF, 임시치아 제작"></label>
      <label>담당<select id="lWho"><option value="">미정</option>${staff.map((p) => `<option value="${p.uid}" ${editing.who === p.uid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      ${wr}
      <div class="row"><button class="primary" id="lSave">저장</button><button class="ghost" id="lCancel">취소</button></div></section>` : ''}
    <section class="card">${labList(list, true)}</section>`);
  bindLabs(list, () => go('lab'));
  document.getElementById('lNew')?.addEventListener('click', () => go('lab', { edit: null }));
  document.getElementById('lCancel')?.addEventListener('click', () => go('lab'));
  document.getElementById('lSave')?.addEventListener('click', async () => {
    const v = (id) => document.getElementById(id).value.trim();
    const d = { date: v('lD'), nextVisit: v('lN'), patient: v('lP'), work: v('lW'), who: v('lWho'), whoName: staff.find((p) => p.uid === v('lWho'))?.name || '' };
    if (!d.patient || !d.work) return alert('환자명과 기공 내용을 써 주세요.');
    if (!d.nextVisit) return alert('다음 내원일을 골라 주세요. (내원일이 지나면 목록에서 빠져요)');
    try { if (editing.id) await updateDoc(doc(db, 'labs', editing.id), d); else { const bn = writerName(); if (bn === null) return; await addDoc(collection(db, 'labs'), { ...d, done: false, by: me.uid, byName: bn, at: serverTimestamp() }); } hcache = null; toast('저장했어요'); go('lab'); }
    catch (e) { alert('저장하지 못했어요: ' + (e.code || e.message)); }
  });
  $app.querySelectorAll('[data-led]').forEach((b) => b.onclick = () => go('lab', { edit: b.dataset.led }));
  $app.querySelectorAll('[data-ldel]').forEach((b) => b.onclick = async () => { if (!confirm('이 기공 기록을 지울까요?')) return; await deleteDoc(doc(db, 'labs', b.dataset.ldel)); hcache = null; go('lab'); });
}

// ---------- 시작 ----------
// ---------- 장비: 고장·수리, 장비 대장 ----------
// equip/{id}: 장비 카드 · equipIssues/{id}: 고장 한 건(신고→접수→완료→승인). 처리 과정이 log에 저절로 쌓여요
// small: 수리를 보내는 소장비(승인 없이 '돌아옴'에서 끝) · dr: 다시 쓰기 전에 원장이 승인하는 장비
const EQ_CATS = ['체어', '소장비', '엑스레이', '디지털', '소독·멸균', '수면·응급', '진료 장비', '시설', '전산'];
const EQ_OWNER = '총괄실장';   // 고장 신고를 받고 업체에 연락하는 담당
const EQ_SYM = {
  '체어': ['석션이 약해요', '물이 안 나와요', '의자가 안 움직여요', '라이트가 안 켜져요'],
  '소장비': ['작동을 안 해요', '힘이 약해요', '소리가 이상해요', '충전이 안 돼요', '물이 안 나와요', '떨어뜨렸어요'],
  '엑스레이': ['촬영이 안 돼요', '화면에 오류가 떠요', '사진이 흐려요'],
  '디지털': ['전원이 안 켜져요', '화면에 오류가 떠요', '결과물이 이상해요'],
  '소독·멸균': ['중간에 멈춰요', '화면에 오류가 떠요', '물이 새요'],
  '수면·응급': ['전원이 안 켜져요', '경보가 계속 울려요', '수치가 안 나와요'],
  '시설': ['작동을 안 해요', '물이 새요', '소리가 이상해요'],
  '전산': ['안 켜져요', '느려요', '연결이 안 돼요', '화면에 오류가 떠요']
};
const EQ_SYM0 = ['작동을 안 해요', '소리가 이상해요', '화면에 오류가 떠요'];
const EQ_LV = { warn: ['써도 되지만 이상해요', '쓸 수는 있는데 평소와 달라요.'], stop: ['못 써요', '애매하면 이걸 고르세요. 바로 사용 금지로 표시돼요.'], urgent: ['환자가 위험할 수 있어요', '바로 사용 금지로 표시하고 급한 건으로 올려요.'] };
const EQ_RANK = ['warn', 'stop', 'urgent'];
const EQ_ST = { ok: '사용 가능', warn: '주의해서 사용', stop: '사용 금지' };
// 처음 넣는 목록: [이름, 분류, 위치, 다시 쓰기 전에 확인할 것, 원장 승인]. 위치를 모르는 것은 비워 둬요 — 화면에서 고쳐요
const EQ_START = (() => {
  const ch = ['물·공기가 나오는지', '석션 흡입력', '의자 움직임'], st = ['시험 운전에서 오류 없음', '멸균 확인 지표 통과'];
  const S = (names, chk) => names.map((n) => [n, '소장비', '', chk]);
  return [
    ...['오픈 1번', '오픈 2번', '오픈 3번', '오픈 4번', '오픈 5번', '오픈 6번', '룸3', '룸4', '수술 1번방', '수술 2번방', '예진실'].map((l) => [l + ' 체어', '체어', l, ch]),
    ...S(['큐어링 라이트 1번', '큐어링 라이트 2번'], ['빛이 제대로 나오는지', '충전 상태']),
    ...S(['하이스피드 핸드피스 1번', '하이스피드 핸드피스 2번', '로우스피드 핸드피스 1번', '로우스피드 핸드피스 2번'], ['회전과 소리', '버가 단단히 고정되는지', '물이 나오는지']),
    ...S(['엔도 모터 1번'], ['회전과 멈춤', '충전 상태']), ...S(['임플란트 모터·핸드피스 1번'], ['회전과 힘', '물이 나오는지']),
    ...S(['배리오스 1번'], ['진동', '물이 나오는지']), ...S(['로토믹스(GI 믹서)', '알지네이트 믹서'], ['시험 작동']),
    ...S(['카메라', '왕카메라'], ['시험 촬영', '플래시']), ...S(['무전기(나노 N2)'], ['소리', '충전 상태']),
    ['파노라마 (HDX Dentri)', '엑스레이', '', ['시험 촬영', '오류 표시 없음'], 1], ['포터블 엑스레이', '엑스레이', '', ['시험 촬영', '충전 상태'], 1], ['구강 센서', '엑스레이', '', ['시험 촬영'], 1],
    ['프라임스캔', '디지털', '', ['시험 스캔', '프로그램 연결']], ['밀링기 (DWX-51D)', '디지털', '', ['시험 가공', '이상한 소리 없음']], ['3D 프린터 (제니스 L2)', '디지털', '', ['시험 출력']], ['3D 프린터 (엘레고)', '디지털', '', ['시험 출력']], ['집진기', '디지털', '', ['흡입력']],
    ['오토클레이브', '소독·멸균', '', st, 1], ['플라즈마 소독기', '소독·멸균', '', st, 1], ['자외선 소독기', '소독·멸균', '', ['시험 작동'], 1], ['노바케어 (멸균수)', '소독·멸균', '', ['물 공급', '오류 표시 없음'], 1],
    ['N2O 장비', '수면·응급', '', ['산소 공급', '가스가 새지 않음', '경보 작동'], 1], ['환자감시장치', '수면·응급', '', ['수치 표시', '경보 작동'], 1], ['산소 공급장치', '수면·응급', '', ['산소 공급'], 1], ['AED', '수면·응급', '', ['상태 표시등', '패드 유효기간'], 1],
    ['옴니백', '진료 장비', '', ['시험 작동']], ['아쿠아케어', '진료 장비', '', ['시험 작동']], ['미백기', '진료 장비', '', ['시험 작동']], ['Actilink 1번', '진료 장비', '', ['시험 작동']], ['Actilink 2번', '진료 장비', '', ['시험 작동']], ['PRF 원심분리기', '진료 장비', '', ['회전과 소리', '뚜껑 잠김']],
    ['컴프레서', '시설', '', ['압력 정상', '물 빠짐']], ['중앙석션', '시설', '', ['흡입력', '이상한 소리 없음']], ['급배수', '시설', '', ['물이 새지 않음']], ['냉난방', '시설', '', ['시험 작동']],
    ['덴트웹 서버', '전산', '', ['덴트웹 접속']], ['NAS', '전산', '', ['접속']], ['네트워크(인터넷)', '전산', '', ['접속']]
  ];
})();
let eqCache = null, eqOpen = [], eqOpenAt = 0;   // eqOpen: 아직 안 끝난 고장
const canEq = () => ['admin', 'chief'].includes(me?.role);                                  // 접수·수리 기록·장비 편집
const canEqOk = (i) => ['admin', 'doctor'].includes(me?.role) || (me?.role === 'chief' && !i.dr);   // 다시 사용 승인
const eqNeedOk = (i) => i.lv !== 'warn' && !i.small;
const eqState = (id) => { const i = eqOpen.find((x) => x.eq === id); return !i ? 'ok' : i.lv === 'warn' ? 'warn' : 'stop'; };
const eqTag = (s) => `<span class="eqTag ${s}">${EQ_ST[s]}</span>`;
// '내가 할 일' 숫자: 담당인 총괄실장에게, 원장 승인 장비의 승인만 원장에게 (관리자도 버튼은 모두 쓸 수 있어요)
const eqMine = (i) => (i.step === 2 && i.dr ? ['admin', 'doctor'].includes(me?.role) : me?.role === 'chief');
const eqTodo = () => eqOpen.filter(eqMine).length;
const eqLate = (i) => i.step === 1 && i.due && i.due < ymd(new Date());
const eqTime = (ms) => { const d = new Date(ms); return `${d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + '.'}${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
async function loadEqOpen(force = false) {
  if (!force && Date.now() - eqOpenAt < 60000) return eqOpen;
  const s = await getDocs(query(collection(db, 'equipIssues'), where('status', '==', 'open')));
  eqOpen = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (b.lv === 'urgent') - (a.lv === 'urgent') || (a.lv === 'warn') - (b.lv === 'warn') || num(b.ms) - num(a.ms));
  eqOpenAt = Date.now(); return eqOpen;
}
async function loadEquip(force = false) {
  if (!force && eqCache && Date.now() - eqCache.at < 300000) return eqCache.list;
  const s = await getDocs(collection(db, 'equip'));
  eqCache = { at: Date.now(), list: s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => num(a.ord) - num(b.ord) || (a.name || '').localeCompare(b.name || '', 'ko', { numeric: true })) };
  return eqCache.list;
}
const eqCatsOf = (list) => [...EQ_CATS, ...list.map((e) => e.cat)].filter((c, i, a) => c && a.indexOf(c) === i && list.some((e) => e.cat === c));
const eqFail = (e) => alert(e.code === 'permission-denied' ? '저장 권한이 없어요. 화면을 새로 열어 보고, 계속되면 관리자에게 알려 주세요.' : '저장하지 못했어요: ' + (e.code || e.message));
const eqLogs = (l) => `<ul class="eqLog">${[...(l || [])].reverse().map((x) => `<li><span class="muted">${eqTime(x.ms)}</span><span><b>${esc(x.by)}</b> ${esc(x.x)}</span></li>`).join('')}</ul>`;
// 한 건을 고칠 때는 늘 최신 내용을 다시 읽어서, 그사이 다른 사람이 적은 기록이 지워지지 않게 해요
async function eqSave(id, step, x, data) {
  const ref = doc(db, 'equipIssues', id), cur = (await getDoc(ref)).data();
  if (!cur || cur.step !== step || cur.status !== 'open') { eqOpenAt = 0; toast('그사이 다른 사람이 처리했어요. 새로 불러왔어요'); render(); return false; }
  await updateDoc(ref, { ...data, lastUid: me.uid, log: [...(cur.log || []), { ms: Date.now(), by: me.name, x }] });
  eqOpenAt = 0; hcache = null; return true;
}
function eqNext(i, e) {
  const chk = (e?.chk || []);
  if (i.step === 0) return !canEq() ? `<p class="eqNext">${EQ_OWNER}님이 확인하고 있어요.</p>` : `<details class="eqNext"><summary><span><b>할 일</b> 업체에 연락해요</span><em>수리 접수</em></summary>
    <div class="chips" data-ways>${['수리 보냄', '업체 방문', '직접 해결'].map((w, n) => `<button type="button" class="chip ${n === (i.small ? 0 : 1) ? 'on' : ''}" data-way="${w}">${w}</button>`).join('')}</div>
    <label>업체 이름<input data-f="v" value="${esc(e?.vendor || '')}" placeholder="모르면 비워 두세요"></label>
    <label>돌아올 날 · 방문할 날<input type="date" data-f="d"></label>
    <button class="primary" data-eqdo="take" data-i="${i.id}">접수하기</button></details>`;
  if (i.step === 1) { const fin = !eqNeedOk(i);
    return !canEq() ? `<p class="eqNext">${i.way === '수리 보냄' ? '수리를 보냈어요. 돌아오기를 기다리고 있어요.' : '수리를 기다리고 있어요.'}</p>` : `<details class="eqNext"><summary><span><b>할 일</b> ${i.way === '수리 보냄' ? '돌아오면 내용을 적어요' : '수리가 끝나면 내용을 적어요'}</span><em>${i.way === '수리 보냄' ? '돌아왔어요' : '수리 완료'}</em></summary>
    <label>무엇을 고쳤나요?<input data-f="x" placeholder="예) 베어링 교체"></label>
    <label>비용 (원, 없으면 비워 두세요)<input data-f="c" inputmode="numeric"></label>
    ${fin && chk.length ? `<b class="sm">다시 쓰기 전에 확인해 주세요</b>${chk.map((c) => `<label class="chk"><input type="checkbox" data-ck>${esc(c)}</label>`).join('')}` : ''}
    <div class="row"><button class="primary" data-eqdo="fixed" data-i="${i.id}">${fin ? '확인하고 다시 쓰기' : '저장하기'}</button><button class="ghost" data-eqdo="scrap" data-i="${i.id}">못 고쳐서 폐기</button></div></details>`; }
  if (!canEqOk(i)) return `<p class="eqNext">수리는 끝났지만 아직 쓰면 안 돼요. ${i.dr ? '원장님' : '총괄실장님이나 원장님'}의 사용 승인을 기다리고 있어요.</p>`;
  return `<div class="eqNext"><b>다시 쓰기 전에 확인해 주세요</b>${chk.map((c) => `<label class="chk"><input type="checkbox" data-ck>${esc(c)}</label>`).join('')}
    <div class="row"><button class="primary" data-eqdo="ok" data-i="${i.id}">다시 사용 승인</button><button class="ghost" data-eqdo="back" data-i="${i.id}">아직 문제가 있어요</button></div></div>`;
}
function eqCard(i, e) {
  const names = eqNeedOk(i) ? ['신고', '수리 접수', '수리 완료', '사용 승인'] : ['신고', i.small ? '수리 보냄' : '수리 접수', i.small ? '돌아옴' : '수리 완료'];
  return `<section class="card eqC ${eqMine(i) ? 'unread' : ''}" id="eq_${i.id}"><div class="row between"><h3><a href="#" data-eqid="${i.eq}">${esc(i.eqName)}</a></h3>${eqTag(i.lv === 'warn' ? 'warn' : 'stop')}</div>
    <p>${i.lv === 'urgent' ? '<span class="impTag">긴급</span> ' : ''}${esc(i.x)}</p>
    ${i.step === 1 && (i.way || i.due) ? `<p class="sm ${eqLate(i) ? 'neg' : 'muted'}">${esc(i.way || '')}${i.vendor ? ' · ' + esc(i.vendor) : ''}${i.due ? ` · ${md(i.due)} ${i.way === '수리 보냄' ? '돌아올 예정' : '예정'}${eqLate(i) ? ' (날짜가 지났어요)' : ''}` : ''}</p>` : ''}
    ${i.photo ? `<button class="ghost sm" data-eqph="${esc(i.photo)}">📷 사진 보기</button>` : ''}
    <ol class="eqSteps" style="--n:${names.length}">${names.map((n, k) => `<li class="${k <= i.step ? 'done' : k === i.step + 1 ? 'cur' : ''}">${n}</li>`).join('')}</ol>
    ${eqNext(i, e)}<details class="mtog"><summary>지금까지 기록 ${(i.log || []).length}건</summary>${eqLogs(i.log)}</details></section>`;
}
function bindEq(root, list, equip, again) {
  root.querySelectorAll('[data-eqid]').forEach((b) => b.onclick = (ev) => { ev.preventDefault(); go('equiplist', { id: b.dataset.eqid }); });
  root.querySelectorAll('[data-eqph]').forEach((b) => b.onclick = async () => { b.disabled = true; const d = await getDoc(doc(db, 'equipImages', b.dataset.eqph)).catch(() => null); const im = document.createElement('img'); im.className = 'eqPh'; im.alt = '고장 사진'; if (d?.exists()) { im.src = d.data().data; b.replaceWith(im); } else toast('사진을 불러오지 못했어요'); });
  root.querySelectorAll('[data-way]').forEach((b) => b.onclick = () => b.parentElement.querySelectorAll('[data-way]').forEach((x) => x.classList.toggle('on', x === b)));
  root.querySelectorAll('[data-eqdo]').forEach((b) => b.onclick = async () => {
    const i = list.find((x) => x.id === b.dataset.i), box = b.closest('.eqNext'), f = (k) => box.querySelector(`[data-f="${k}"]`)?.value.trim() || '', e = equip.find((x) => x.id === i.eq);
    const all = [...box.querySelectorAll('[data-ck]')].every((x) => x.checked);
    let ok = false, msg = '';
    b.disabled = true;
    try {
      if (b.dataset.eqdo === 'take') {
        const way = box.querySelector('[data-way].on')?.dataset.way || '', v = f('v'), d = f('d');
        ok = await eqSave(i.id, 0, `수리 접수: ${way}${v ? ', ' + v : ''}${d ? ', ' + md(d) + ' 예정' : ''}`, { step: 1, way, vendor: v, due: d }); msg = '접수했어요';
      } else if (b.dataset.eqdo === 'fixed') {
        const x = f('x'), c = num(f('c'));
        if (!x) { b.disabled = false; return alert('무엇을 고쳤는지 적어 주세요.'); }
        if (!all) { b.disabled = false; return alert('확인할 것을 모두 체크해 주세요.'); }
        const fin = !eqNeedOk(i);
        ok = await eqSave(i.id, 1, `수리 완료: ${x}${c ? ', ' + won(c) : ''}`, { step: 2 + (fin ? 1 : 0), cost: num(i.cost) + c, fix: x, ...(fin ? { status: 'done', doneMs: Date.now() } : {}) });
        msg = fin ? '이제 다시 쓸 수 있어요' : '저장했어요. 사용 승인을 기다려요';
        if (ok && !fin) pushReq('equip', i.id);
      } else if (b.dataset.eqdo === 'scrap') {
        if (!confirm(`${i.eqName}을(를) 폐기로 처리할까요? 장비 대장에서 빠지고 기록은 남아요.`)) { b.disabled = false; return; }
        const x = f('x'), c = num(f('c'));
        ok = await eqSave(i.id, 1, `폐기${x ? ': ' + x : ''}${c ? ', ' + won(c) : ''}`, { step: 1, status: 'done', scrap: true, cost: num(i.cost) + c, doneMs: Date.now() });
        if (ok && e) { await updateDoc(doc(db, 'equip', e.id), { off: true }); eqCache = null; }
        msg = '폐기로 처리했어요';
      } else if (b.dataset.eqdo === 'ok') {
        if (!all) { b.disabled = false; return alert('확인할 것을 모두 체크해 주세요.'); }
        ok = await eqSave(i.id, 2, `사용 승인${e?.chk?.length ? ': ' + e.chk.join(', ') + ' 확인' : ''}`, { step: 3, status: 'done', doneMs: Date.now() }); msg = '이제 다시 쓸 수 있어요';
      } else if (b.dataset.eqdo === 'back') { ok = await eqSave(i.id, 2, '아직 문제가 있어 수리로 되돌림', { step: 1, due: '' }); msg = '수리 단계로 되돌렸어요'; }
      if (ok) { toast(msg); again(); }
    } catch (err) { console.error(err); b.disabled = false; eqFail(err); }
  });
}
const eqSetup = (e) => shell(`<h1>🔧 고장·수리</h1><section class="card"><p>아직 준비 중이에요.</p><p class="muted sm">${me.role === 'admin' ? 'Firebase 보안 규칙에 장비(equip) 부분을 넣어야 열려요.' : '관리자가 설정을 마치면 열려요.'} (${esc(e.code || e.message)})</p></section>`);
async function renderEquip() {
  let equip; try { [equip] = await Promise.all([loadEquip(), loadEqOpen(true)]); } catch (e) { return eqSetup(e); }
  if (sub?.new) return renderEqReport(equip);
  const act = equip.filter((e) => !e.off), cnt = (s) => act.filter((e) => eqState(e.id) === s).length;
  const f = sub?.f || 'all', out = eqOpen.filter((i) => i.step === 1 && i.way === '수리 보냄'), mine = eqOpen.filter(eqMine);
  const shown = f === 'out' ? out : f === 'mine' ? mine : eqOpen;
  shell(`<div class="row between"><h1>🔧 고장·수리</h1>${act.length ? '<button class="primary" id="eqNew">고장 신고</button>' : ''}</div>
    ${!act.length ? `<section class="card"><p>아직 등록된 장비가 없어요.</p>${canEq() ? '<button class="primary" id="eqGoList">장비 대장에서 시작하기</button>' : `<p class="muted sm">${EQ_OWNER}님이 장비를 등록하면 쓸 수 있어요.</p>`}</section>` : `
    <div class="eqSum"><div class="stop"><b>${cnt('stop')}</b>사용 금지</div><div class="warn"><b>${cnt('warn')}</b>주의해서 사용</div><div class="ok"><b>${cnt('ok')}</b>사용 가능</div></div>
    <div class="chips">${[['all', `전체 ${eqOpen.length}`], ...(mine.length ? [['mine', `내가 할 일 ${mine.length}`]] : []), ['out', `수리 나간 것 ${out.length}`]].map(([k, l]) => `<button class="chip ${f === k ? 'on' : ''}" data-eqf="${k}">${l}</button>`).join('')}</div>
    ${shown.map((i) => eqCard(i, equip.find((e) => e.id === i.eq))).join('') || `<section class="card"><p class="muted">${f === 'out' ? '수리 나간 장비가 없어요.' : '처리 중인 고장이 없어요 👍'}</p></section>`}`}
    <details class="mtog" id="eqDone"><summary>끝난 수리 보기</summary><div><p class="muted sm">불러오는 중…</p></div></details>`);
  document.getElementById('eqNew')?.addEventListener('click', () => go('equip', { new: 1 }));
  document.getElementById('eqGoList')?.addEventListener('click', () => go('equiplist'));
  $app.querySelectorAll('[data-eqf]').forEach((b) => b.onclick = () => go('equip', { f: b.dataset.eqf }));
  bindEq($app, eqOpen, equip, () => render());
  document.getElementById('eqDone').addEventListener('toggle', async (ev) => {
    if (!ev.target.open || ev.target.dataset.on) return; ev.target.dataset.on = 1;
    const s = await getDocs(query(collection(db, 'equipIssues'), orderBy('doneMs', 'desc'), limit(40))).catch(() => null), box = ev.target.querySelector('div');
    box.innerHTML = s?.docs.length ? s.docs.map((d) => d.data()).map((i) => `<section class="card"><div class="row between"><b>${esc(i.eqName)}</b><span class="muted sm">${i.scrap ? '폐기 · ' : ''}${i.cost ? won(i.cost) : '비용 없음'}</span></div><p>${esc(i.x)}</p>${eqLogs(i.log)}</section>`).join('') : '<p class="muted sm">아직 끝난 수리가 없어요.</p>';
  });
}
async function renderEqReport(equip) {
  const r = { cat: '', eq: '', x: '', lv: '', ph: '' }, act = equip.filter((e) => !e.off), e0 = act.find((e) => e.id === sub.eq);
  if (e0) { r.eq = e0.id; r.cat = e0.cat; }
  const wr = await writerField(); shell('<div id="eqR"></div>');
  const box = document.getElementById('eqR');
  const draw = () => {
    const e = act.find((x) => x.id === r.eq), open = e && eqOpen.find((i) => i.eq === e.id), keepBy = document.getElementById('wrBy')?.value;
    box.innerHTML = `<h1>고장 신고</h1><section class="card"><b>어떤 장비인가요?</b>
      <div class="chips eqBig">${eqCatsOf(act).map((c) => `<button class="chip ${c === r.cat ? 'on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      ${r.cat ? `<select id="eqS" aria-label="장비 고르기"><option value="">장비를 고르세요</option>${act.filter((x) => x.cat === r.cat).map((x) => `<option value="${x.id}" ${x.id === r.eq ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}</section>
      ${e ? `${open ? '<section class="card warn"><p>이미 신고된 장비예요. 지금 쓰는 내용은 그 기록에 이어서 남아요.</p></section>' : ''}
      <section class="card"><b>어떻게 이상한가요?</b><div class="chips eqBig">${(EQ_SYM[e.cat] || EQ_SYM0).map((s) => `<button class="chip ${r.x === s ? 'on' : ''}" data-s="${s}">${s}</button>`).join('')}</div><input id="eqX" aria-label="증상 직접 쓰기" placeholder="직접 써도 돼요" value="${esc(r.x)}"></section>
      <section class="card"><b>지금 써도 되나요?</b><div class="eqLv">${Object.entries(EQ_LV).map(([k, v]) => `<button class="${r.lv === k ? 'on' : ''}" data-l="${k}"><b>${v[0]}</b><span class="muted sm">${v[1]}</span></button>`).join('')}</div>${r.lv === 'urgent' ? '<p class="eqAlert">신고보다 먼저, 지금 바로 원장님께 말로 알리세요.</p>' : ''}</section>
      <section class="card"><label>사진 <small class="muted">(없어도 돼요)</small><input type="file" id="eqP" accept="image/*"></label>${r.ph ? `<img class="eqPh" src="${r.ph}" alt="고른 사진">` : ''}${wr}<button class="primary" id="eqSend" style="width:100%">신고하기</button></section>` : ''}`;
    if (keepBy && document.getElementById('wrBy')) document.getElementById('wrBy').value = keepBy;
    box.querySelectorAll('[data-c]').forEach((b) => b.onclick = () => { r.cat = b.dataset.c; r.eq = ''; r.x = ''; draw(); });
    box.querySelectorAll('[data-s]').forEach((b) => b.onclick = () => { r.x = b.dataset.s; draw(); });
    box.querySelectorAll('[data-l]').forEach((b) => b.onclick = () => { r.lv = b.dataset.l; draw(); });
    box.querySelector('#eqS')?.addEventListener('change', (ev) => { r.eq = ev.target.value; draw(); });
    box.querySelector('#eqX')?.addEventListener('input', (ev) => { r.x = ev.target.value; });
    box.querySelector('#eqP')?.addEventListener('change', async (ev) => { if (ev.target.files[0]) { r.ph = await compressImage(ev.target.files[0]); draw(); } });
    box.querySelector('#eqSend')?.addEventListener('click', async (ev) => {
      const x = r.x.trim(); if (!x) return alert('어떻게 이상한지 골라 주세요.'); if (!r.lv) return alert('지금 써도 되는지 골라 주세요.');
      const by = writerName(); if (by === null) return; ev.target.disabled = true;
      try {
        let photo = ''; if (r.ph) photo = (await addDoc(collection(db, 'equipImages'), { data: r.ph, uid: me.uid, at: serverTimestamp() })).id;
        await loadEqOpen(true); const o = eqOpen.find((i) => i.eq === e.id); let id;
        if (o) { id = o.id; const cur = (await getDoc(doc(db, 'equipIssues', id))).data();
          await updateDoc(doc(db, 'equipIssues', id), { log: [...(cur.log || []), { ms: Date.now(), by, x: '추가 신고: ' + x }], lv: EQ_RANK.indexOf(r.lv) > EQ_RANK.indexOf(cur.lv) ? r.lv : cur.lv, step: cur.step === 2 ? 1 : cur.step, reports: num(cur.reports) + 1, lastUid: me.uid, ...(photo ? { photo } : {}) });
        } else id = (await addDoc(collection(db, 'equipIssues'), { eq: e.id, eqName: e.name, cat: e.cat, small: e.cat === '소장비', dr: !!e.dr, lv: r.lv, step: 0, status: 'open', x, photo, reports: 1, uid: me.uid, byName: by, lastUid: me.uid, ms: Date.now(), at: serverTimestamp(), log: [{ ms: Date.now(), by, x: '고장 신고: ' + x }] })).id;
        pushReq('equip', id); eqOpenAt = 0; hcache = null; toast('신고했어요'); go('equip');
      } catch (err) { console.error(err); ev.target.disabled = false; eqFail(err); }
    });
  };
  draw();
}
async function renderEquipList() {
  let list; try { [list] = await Promise.all([loadEquip(), loadEqOpen()]); } catch (e) { return eqSetup(e); }
  if (sub?.edit !== undefined && canEq()) return renderEqEdit(list);
  if (sub?.id) return renderEqOne(list);
  const act = list.filter((e) => !e.off), off = list.filter((e) => e.off), c = sub?.c || '전체';
  const row = (e) => `<button class="eqRow" data-eqid="${e.id}"><span><b>${esc(e.name)}</b><small>${esc(e.cat)}${e.loc ? ' · ' + esc(e.loc) : ''}</small></span>${e.off ? '<span class="muted sm">폐기</span>' : eqTag(eqState(e.id))}</button>`;
  const rows = (q = '') => { const l = act.filter((e) => (c === '전체' || e.cat === c) && (!q || `${e.name} ${e.loc || ''} ${e.cat}`.toLowerCase().includes(q.toLowerCase()))); return l.map(row).join('') || '<p class="muted">찾는 장비가 없어요.</p>'; };
  shell(`<div class="row between"><h1>🧰 장비 대장</h1>${canEq() ? '<button class="primary" id="eqAdd">+ 장비 추가</button>' : ''}</div>
    ${!act.length ? `<section class="card"><p>아직 등록된 장비가 없어요.</p>${canEq() ? `<button class="primary" id="eqSeed">기본 목록 ${EQ_START.length}개 넣기</button><p class="muted sm">알고 있는 장비로 만든 목록이에요. 넣은 뒤 이름·위치·개수를 고치면 돼요.</p>` : ''}</section>` : `
    <input type="search" id="eqQ" placeholder="장비 이름이나 위치로 찾기" aria-label="장비 찾기">
    <div class="chips eqBig">${['전체', ...eqCatsOf(act)].map((x) => `<button class="chip ${x === c ? 'on' : ''}" data-eqc="${esc(x)}">${esc(x)}</button>`).join('')}</div><div id="eqRows">${rows()}</div>`}
    ${off.length && canEq() ? `<details class="mtog"><summary>폐기한 장비 ${off.length}개</summary>${off.map(row).join('')}</details>` : ''}`);
  const bind = () => $app.querySelectorAll('.eqRow').forEach((b) => b.onclick = () => go('equiplist', { id: b.dataset.eqid })); bind();
  document.getElementById('eqAdd')?.addEventListener('click', () => go('equiplist', { edit: null }));
  $app.querySelectorAll('[data-eqc]').forEach((b) => b.onclick = () => go('equiplist', { c: b.dataset.eqc }));
  document.getElementById('eqQ')?.addEventListener('input', (ev) => { document.getElementById('eqRows').innerHTML = rows(ev.target.value.trim()); bind(); });
  document.getElementById('eqSeed')?.addEventListener('click', async (ev) => {
    ev.target.disabled = true; ev.target.textContent = '넣는 중…';
    // 번호를 정해 둔 문서라 두 번 눌러도 겹치지 않아요
    try { await Promise.all(EQ_START.map(([name, cat, loc, chk, dr], i) => setDoc(doc(db, 'equip', 'start-' + i), { name, cat, loc, chk, dr: !!dr, ord: i * 10, at: serverTimestamp() }))); eqCache = null; toast('목록을 넣었어요'); render(); }
    catch (err) { ev.target.disabled = false; eqFail(err); }
  });
}
async function renderEqOne(list) {
  const e = list.find((x) => x.id === sub.id); if (!e) return go('equiplist');
  const s = await getDocs(query(collection(db, 'equipIssues'), where('eq', '==', e.id)));
  const hist = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => num(b.ms) - num(a.ms)), cur = eqOpen.find((i) => i.eq === e.id), old = hist.filter((i) => i.status === 'done');
  const yr = Date.now() - 365 * 86400000, yc = hist.filter((i) => num(i.ms) > yr);
  const dl = [['분류', e.cat], ['위치', e.loc], ['담당', EQ_OWNER], ['A/S 업체', e.vendor], ['A/S 전화', e.tel], ['구입일', e.buy], ['보증 끝나는 날', e.warranty], ['다시 사용 승인', e.cat === '소장비' ? '돌아왔을 때 담당자가 확인' : e.dr ? '원장만' : '총괄실장 또는 원장'], ['메모', e.memo]];
  shell(`<button class="ghost sm" id="eqBack">← 장비 대장</button><div class="row between"><h1>${esc(e.name)}</h1>${e.off ? '<span class="muted">폐기</span>' : eqTag(eqState(e.id))}</div>
    <section class="card"><dl class="info eqInfo">${dl.filter(([k, v]) => v || !['메모'].includes(k)).map(([k, v]) => `<dt>${k}</dt><dd>${k === 'A/S 전화' && v ? `<a href="tel:${esc(v.replace(/[^0-9+]/g, ''))}">${esc(v)}</a>` : v ? esc(v) : '<span class="muted">아직 없음</span>'}</dd>`).join('')}</dl>
      <div class="row">${e.off ? '' : '<button class="primary" id="eqRep">고장 신고</button>'}${canEq() ? '<button class="ghost" id="eqEd">✏️ 수정</button><button class="ghost" id="eqCp">같은 장비 더 넣기</button>' : ''}</div></section>
    ${cur ? `<h2>지금 처리 중</h2>${eqCard(cur, e)}` : ''}
    <h2>수리 기록</h2><section class="card">${hist.length ? `<p>최근 1년 고장 <b>${yc.length}번</b>, 수리비 <b>${won(yc.reduce((n, i) => n + num(i.cost), 0))}</b></p>${old.map((i) => `<details class="mtog"><summary>${eqTime(i.ms).split(' ')[0]} · ${esc(i.x)}${i.cost ? ' · ' + won(i.cost) : ''}</summary>${eqLogs(i.log)}</details>`).join('')}` : '<p class="muted">아직 고장 기록이 없어요.</p>'}</section>`);
  document.getElementById('eqBack').onclick = () => go('equiplist');
  document.getElementById('eqRep')?.addEventListener('click', () => go('equip', { new: 1, eq: e.id }));
  document.getElementById('eqEd')?.addEventListener('click', () => go('equiplist', { edit: e.id }));
  // 핸드피스처럼 같은 것이 여러 개일 때: 번호만 이어서 하나 더
  document.getElementById('eqCp')?.addEventListener('click', async (ev) => {
    const base = e.name.replace(/\s*\d+번$/, ''), ns = list.map((x) => x.name === base ? 1 : (x.name.startsWith(base + ' ') && /^\d+번$/.test(x.name.slice(base.length + 1)) ? parseInt(x.name.slice(base.length + 1)) : 0)), name = `${base} ${Math.max(...ns) + 1}번`;
    ev.target.disabled = true;
    try { await addDoc(collection(db, 'equip'), { name, cat: e.cat, loc: e.loc || '', chk: e.chk || [], dr: !!e.dr, vendor: e.vendor || '', tel: e.tel || '', ord: num(e.ord) + 1, at: serverTimestamp() }); await loadEquip(true); toast(`${name}을 넣었어요`); ev.target.disabled = false; list = eqCache.list; }
    catch (err) { ev.target.disabled = false; eqFail(err); }
  });
  bindEq($app, cur ? [cur] : [], list, async () => { await loadEqOpen(true); render(); });
}
function renderEqEdit(list) {
  const e = list.find((x) => x.id === sub.edit) || { cat: '소장비' }, isNew = !e.id;
  const inp = (id, l, v, x = '') => `<label>${l}<input id="${id}" value="${esc(v || '')}" ${x}></label>`;
  shell(`<h1>${isNew ? '장비 추가' : '장비 수정'}</h1><section class="card">${inp('qN', '이름', e.name, 'placeholder="예) 하이스피드 핸드피스 3번"')}
    <label>분류<select id="qC">${EQ_CATS.concat(e.cat && !EQ_CATS.includes(e.cat) ? [e.cat] : []).map((c) => `<option ${c === e.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    ${inp('qL', '위치', e.loc)}${inp('qV', 'A/S 업체', e.vendor)}${inp('qT', 'A/S 전화', e.tel, 'inputmode="tel"')}
    <div class="grid2">${inp('qB', '구입일', e.buy, 'type="date"')}${inp('qW', '보증 끝나는 날', e.warranty, 'type="date"')}</div>
    <label>다시 쓰기 전에 확인할 것 <small class="muted">(한 줄에 하나씩)</small><textarea id="qK" rows="3">${esc((e.chk || []).join('\n'))}</textarea></label>
    ${me.role === 'admin' ? `<label class="chk"><input type="checkbox" id="qD" ${e.dr ? 'checked' : ''}>다시 쓰기 전에 원장님만 승인해요</label>` : ''}
    <label>메모<textarea id="qM" rows="2">${esc(e.memo || '')}</textarea></label>
    <div class="row"><button class="primary" id="qSave">저장</button><button class="ghost" id="qNo">취소</button>${!isNew ? `<button class="ghost danger" id="qOff">${e.off ? '다시 쓰기' : '대장에서 빼기'}</button>` : ''}</div></section>`);
  const back = () => go('equiplist', e.id ? { id: e.id } : null);
  document.getElementById('qNo').onclick = back;
  document.getElementById('qSave').onclick = async (ev) => {
    const d = { name: val('qN'), cat: val('qC'), loc: val('qL'), vendor: val('qV'), tel: val('qT'), buy: val('qB'), warranty: val('qW'), chk: val('qK').split('\n').map((x) => x.trim()).filter(Boolean), memo: val('qM'), dr: document.getElementById('qD') ? document.getElementById('qD').checked : !!e.dr };
    if (!d.name) return alert('장비 이름을 써 주세요.');
    ev.target.disabled = true;
    try { if (isNew) { const last = list.filter((x) => x.cat === d.cat).map((x) => num(x.ord)); await addDoc(collection(db, 'equip'), { ...d, ord: last.length ? Math.max(...last) + 1 : 9000, at: serverTimestamp() }); } else await updateDoc(doc(db, 'equip', e.id), d); eqCache = null; toast('저장했어요'); back(); }
    catch (err) { ev.target.disabled = false; eqFail(err); }
  };
  document.getElementById('qOff')?.addEventListener('click', async () => {
    if (!e.off && eqOpen.some((i) => i.eq === e.id)) return alert('처리 중인 고장이 있어요. 먼저 끝낸 뒤 빼 주세요.');
    if (!e.off && !confirm(`${e.name}을(를) 장비 대장에서 뺄까요? 수리 기록은 남아요.`)) return;
    try { await updateDoc(doc(db, 'equip', e.id), { off: !e.off }); eqCache = null; toast(e.off ? '다시 넣었어요' : '대장에서 뺐어요'); go('equiplist'); } catch (err) { eqFail(err); }
  });
}

async function loadMe(user, rerender = true) {
  const d = await getDoc(doc(db, 'users', user.uid));
  if (!d.exists()) { await signOut(auth); return renderAuth('login', '직원 정보가 없어요. 관리자에게 문의해 주세요.'); }
  me = { uid: user.uid, ...d.data() };
  applyTheme();
  if (!rerender) return;
  if (me.status !== 'active' || me.work === '퇴사') return renderWaiting();
  await Promise.all([getDoc(doc(db, 'settings', 'manualOpen')).then((x) => { const o = x.exists() ? x.data() : {}; mOpen = o.lv || 'lead'; mHide = { g: o.hide || [], p: o.hidePages || [] }; }).catch(() => { mOpen = 'boss'; }), countDocPending(), countMeetPending(), loadNotices().catch(() => null), loadTasks().catch(() => null), syncStaffList().catch(() => null)]);
  const hk = HASH_KEY[location.hash.slice(1)];
  if (hk) history.replaceState(null, '', location.pathname);
  render();
  if (hk) goKey(hk);
  enablePush(false).catch(() => null);   // 이미 허용한 기기는 알림 주소를 새로 고쳐 둬요
  if (isBiz()) syncDwMirror().catch((e) => console.warn('dailyDw sync', e));   // 공용 PC 회의 자료용 숫자 사본 맞추기
}
// 원장·총괄실장이 포털을 열 때(하루 한 번) 최근 13개월 일계표의 덴트웹 숫자를 공용 PC용 사본(dailyDw)에 맞춰요
async function syncDwMirror() {
  const key = 'dwSync:' + today(); if (localStorage.getItem(key)) return;
  const d0 = new Date(); const months = Array.from({ length: 13 }, (_, i) => { const x = new Date(d0.getFullYear(), d0.getMonth() - i, 1); return ymd(x).slice(0, 7); });
  for (let i = 0; i < months.length; i += 10) {
    const ms = months.slice(i, i + 10);
    const [ds, mm] = await Promise.all([getDocs(query(collection(db, 'daily'), where('month', 'in', ms))), getDocs(query(collection(db, 'dailyDw'), where('month', 'in', ms)))]);
    const have = {}; mm.docs.forEach((x) => { have[x.id] = canonJ(x.data().dw || {}); });
    await Promise.all(ds.docs.map((x) => ({ id: x.id, ...x.data() })).filter((x) => x.dw && have[x.id] !== canonJ(dwPub(x.dw))).map((x) => dwMirror(x.id, x)));
  }
  localStorage.setItem(key, '1');
}
// 알림을 눌러 이미 열린 포털로 들어올 때
const HASH_KEY = { notice: 'notice', leave: 'work:all', offreq: 'work:offreq', docs: 'docs', get meet() { return canMeetAny() ? 'meet1' : 'mymeet'; }, ot: 'work:otall', equip: 'equip' };
window.addEventListener('hashchange', () => { const hk = HASH_KEY[location.hash.slice(1)]; if (me && hk) { history.replaceState(null, '', location.pathname); goKey(hk); } });

applyTheme();
loadTheme().then(() => document.querySelectorAll('.brand').forEach((b) => { if (!b.closest('.preview')) b.outerHTML = brand(b.classList.contains('small') ? 'small' : ''); }));

onAuthStateChanged(auth, async (user) => {
  if (signingUp) return;
  if (!user) { me = null; applyTheme(); return renderAuth('login'); }
  try { await loadMe(user); keepBasis().catch((e) => console.warn('지난달 명단 고정', e)); }
  catch (e) { console.error(e); renderAuth('login', '정보를 불러오지 못했어요: ' + (e.code || e.message)); }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

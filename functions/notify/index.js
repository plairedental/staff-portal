// 플레르치과 직원 포털 — 휴대폰 알림 보내기 (Cloud Run functions, 진입점: notify)
// 포털에서 공지를 올리거나(공지 권한자) 연차·비번·서류·면담을 신청한 사람이 호출해요. 로그인과 권한을 서버에서 다시 확인해요.
const functions = require('@google-cloud/functions-framework');
const admin = require('firebase-admin');
admin.initializeApp();
const db = admin.firestore();
const ORIGIN = 'https://plairedental.github.io';
const PORTAL = ORIGIN + '/staff-portal/';
const SENDERS = ['admin', 'chief', 'leader', 'common'];
// 신청 종류: 어느 컬렉션, 기다리는 상태인지, 누구에게 보낼지
const REQ = {
  leave: { col: 'leaves', to: ['admin', 'chief'], hash: 'leave', title: '🌴 연차 승인 요청', waiting: (x) => x.status === '대기', key: () => 'new',
    body: (x) => `${x.name || ''} · ${x.type || ''} ${x.start || ''}${x.end && x.end !== x.start ? '~' + x.end : ''}` },
  offreq: { col: 'offReqs', to: ['admin', 'chief'], hash: 'offreq', title: '📝 비번 신청', waiting: (x) => (x.pending || 0) > 0, every: 2 * 60 * 1000,
    key: (x) => Object.keys(x.days || {}).filter((d) => x.days[d] === '대기').sort().join(','),
    body: (x) => `${x.name || ''} · ${String(x.month || '').slice(5).replace(/^0/, '')}월 ${Object.keys(x.days || {}).filter((d) => x.days[d] === '대기').sort((a, b) => a - b).join(', ')}일 승인 대기` },
  doc: { col: 'docReqs', to: ['admin'], hash: 'docs', title: '📨 서류 발급 신청', waiting: (x) => x.status === '신청', key: () => 'new',
    body: (x) => `${x.name || ''} · ${x.type || ''}${x.needDate ? ' (' + x.needDate + '까지)' : ''}` },
  // 고장 신고 → 총괄실장(급한 건은 원장도) · 수리 완료 → 사용 승인할 사람
  equip: { col: 'equipIssues', who: (x) => x.lastUid, hash: 'equip', waiting: (x) => x.status === 'open' && x.step !== 1,
    to: (x) => (x.step === 2 ? (x.dr ? ['admin', 'doctor'] : ['admin', 'chief']) : x.lv === 'urgent' ? ['admin', 'doctor', 'chief'] : ['chief']),
    title: (x) => (x.step === 2 ? '🔧 사용 승인 요청' : x.lv === 'urgent' ? '🚨 긴급 고장 신고' : '🔧 고장 신고'),
    key: (x) => x.step + '-' + (x.log || []).length, body: (x) => `${x.eqName || ''} · ${x.step === 2 ? '수리 완료, 확인해 주세요' : String(x.x || '').slice(0, 60)}` },
  ot: { col: 'overtime', to: ['admin', 'chief'], hash: 'ot', title: '⏱️ 오버타임 신청', waiting: (x) => x.status === '대기', key: () => 'new',
    body: (x) => `${x.name || ''} · ${x.date || ''} ${x.kind === 'early' ? '조기퇴근 사용' : '초과근무'} ${Math.floor((x.min || 0) / 60) ? Math.floor(x.min / 60) + '시간 ' : ''}${(x.min || 0) % 60 ? (x.min % 60) + '분' : ''}` },
};
// 면담: 직원 ↔ 면담하는 사람(관리자·총괄실장 또는 직원이 고른 팀장) 양쪽으로 알림
const MEET_BOSS = ['admin', 'chief'];

functions.http('notify', async (req, res) => {
  res.set('Access-Control-Allow-Origin', ORIGIN);
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).send('POST only');
  try {
    const idToken = (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const u = await admin.auth().verifyIdToken(idToken);
    const meDoc = await db.doc('users/' + u.uid).get();
    const me = meDoc.data() || {};
    if (me.status !== 'active') return res.status(403).json({ error: 'forbidden' });

    const { kind, id, test } = req.body || {};
    let title, body, link = PORTAL, tag, toRoles = null;
    if ((test || kind === 'notice') && !SENDERS.includes(me.role)) return res.status(403).json({ error: 'forbidden' });
    const R = REQ[kind];
    let toUids = null;
    if (kind === 'meet') {
      if (typeof id !== 'string' || !id || id.includes('/')) return res.status(400).json({ error: 'bad id' });
      const ref = db.doc('meetReqs/' + id);
      const x = (await ref.get()).data();
      if (!x || !['조율 중', '확정'].includes(x.status)) return res.json({ sent: 0, skip: true });
      const staffSide = x.uid === u.uid && x.turn === 'admin';
      const bossSide = x.uid !== u.uid && (MEET_BOSS.includes(me.role) || (x.toName && x.toName === me.name)) && (x.turn === 'staff' || x.status === '확정');
      if (!staffSide && !bossSide) return res.json({ sent: 0, skip: true });
      const key = 'm' + (x.msgs || []).length + x.status + (x.turn || '');
      if (x.pushedKey === key) return res.json({ sent: 0, already: true });
      await ref.update({ pushedKey: key, pushedAt: admin.firestore.FieldValue.serverTimestamp() });
      const tp = x.topic ? ' — ' + String(x.topic).slice(0, 40) : '';
      if (staffSide) {
        title = (x.msgs || []).length ? '🗣️ 면담 일정 답변' : '🗣️ 면담 신청';
        body = `${x.name || ''}${(x.msgs || []).length ? ' · 일정에 답했어요' : ' · 새 면담 신청'}${tp}`;
        // 직원이 고른 사람에게 (없으면 관리자·총괄실장)
        const us = x.toName ? await db.collection('users').where('name', '==', x.toName).get() : await db.collection('users').where('role', 'in', MEET_BOSS).get();
        toUids = new Set(us.docs.filter((d) => d.data().status === 'active').map((d) => d.id));
      } else {
        title = x.status === '확정' ? '🗣️ 면담 일정 확정' : '🗣️ 면담 요청';
        body = x.status === '확정' ? '면담 시간이 정해졌어요' : `${x.byName || me.name || ''}님이 면담을 요청했어요${x.self && !x.selfDone ? ' · 셀프체크를 먼저 써 주세요' : ''}${tp}`;
        toUids = new Set([x.uid]);
      }
      link = PORTAL + '#meet'; tag = 'meet_' + id;
    } else if (R) {
      // 신청 알림: 신청한 본인만 부를 수 있고, 같은 신청은 한 번만 (비번은 바뀐 날짜가 있을 때, 2분에 한 번까지)
      if (typeof id !== 'string' || !id || id.includes('/')) return res.status(400).json({ error: 'bad id' });
      const ref = db.doc(R.col + '/' + id);
      const x = (await ref.get()).data();
      if (!x || (R.who ? R.who(x) : x.uid) !== u.uid || !R.waiting(x)) return res.json({ sent: 0, skip: true });
      const key = R.key(x);
      if (x.pushedKey === key && (!R.every || Date.now() - (x.pushedAt?.toMillis?.() || 0) < R.every)) return res.json({ sent: 0, already: true });
      await ref.update({ pushedKey: key, pushedAt: admin.firestore.FieldValue.serverTimestamp() });
      title = typeof R.title === 'function' ? R.title(x) : R.title; body = R.body(x, me); link = PORTAL + '#' + R.hash; tag = kind + '_' + id; toRoles = typeof R.to === 'function' ? R.to(x) : R.to;
    } else if (test) { title = '🔔 알림 시험'; body = '포털 알림이 잘 도착했어요.'; tag = 'test'; }
    else if (kind === 'notice' && typeof id === 'string' && id) {
      const ref = db.doc('notices/' + id);
      const n = (await ref.get()).data();
      if (!n) return res.status(404).json({ error: 'not found' });
      if (n.pushedAt) return res.json({ sent: 0, already: true });   // 같은 공지는 한 번만
      await ref.update({ pushedAt: admin.firestore.FieldValue.serverTimestamp() });
      title = (n.imp ? '📢 [중요] ' : '📢 ') + '새 공지';
      body = String(n.title || '').slice(0, 120);
      link = PORTAL + '#notice'; tag = 'n_' + id;
    } else return res.status(400).json({ error: 'bad request' });

    const snap = await db.collection('pushTokens').get();
    let docs = snap.docs;
    if (test) docs = docs.filter((d) => d.data().uid === u.uid);   // 시험은 나에게만
    if (toUids) docs = docs.filter((d) => toUids.has(d.data().uid));
    if (toRoles) {   // 신청은 처리할 사람(원장·총괄실장)에게만
      const us = await db.collection('users').where('role', 'in', toRoles).get();
      const ok = new Set(us.docs.filter((d) => d.data().status === 'active').map((d) => d.id));
      docs = docs.filter((d) => ok.has(d.data().uid));
    }
    const tokens = docs.map((d) => d.id);
    if (!tokens.length) return res.json({ sent: 0, fail: 0 });
    let sent = 0, fail = 0;
    for (let i = 0; i < tokens.length; i += 500) {
      const part = tokens.slice(i, i + 500);
      const r = await admin.messaging().sendEachForMulticast({
        tokens: part,
        data: { title, body, link, tag: tag || '' },
        webpush: { headers: { Urgency: 'high', TTL: '86400' } }
      });
      sent += r.successCount; fail += r.failureCount;
      // 지워진 기기(앱 삭제·알림 끔)는 목록에서 빼요
      await Promise.all(r.responses.map((x, k) => {
        const c = x.error?.code || '';
        return /registration-token-not-registered|invalid-registration-token|invalid-argument/.test(c) ? db.doc('pushTokens/' + part[k]).delete() : null;
      }));
    }
    res.json({ sent, fail });
  } catch (e) {
    console.error(e);
    res.status(e.code && String(e.code).startsWith('auth/') ? 401 : 500).json({ error: String(e.message || e) });
  }
});

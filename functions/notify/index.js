// 플레르치과 직원 포털 — 휴대폰 알림 보내기 (Cloud Run functions, 진입점: notify)
// 포털에서 공지를 올린 사람이 호출해요. 로그인 정보를 확인하고, 공지 작성 권한이 있을 때만 보내요.
const functions = require('@google-cloud/functions-framework');
const admin = require('firebase-admin');
admin.initializeApp();
const db = admin.firestore();
const ORIGIN = 'https://plairedental.github.io';
const PORTAL = ORIGIN + '/staff-portal/';
const SENDERS = ['admin', 'chief', 'leader'];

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
    if (me.status !== 'active' || !SENDERS.includes(me.role)) return res.status(403).json({ error: 'forbidden' });

    const { kind, id, test } = req.body || {};
    let title, body, link = PORTAL, tag;
    if (test) { title = '🔔 알림 시험'; body = '포털 알림이 잘 도착했어요.'; tag = 'test'; }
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

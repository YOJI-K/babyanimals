// 会いに行ったよレポート：赤ちゃんページ下部の投稿一覧と投稿欄（受付側は worker/src/visits.ts）
(() => {
  const root = document.querySelector('[data-visits]');
  if (!root) return;
  const API = ['localhost', '127.0.0.1'].includes(location.hostname)
    ? 'http://localhost:8787/visits' : 'https://babyanimals-worker.co-az-mu.workers.dev/visits';
  const babyId = root.dataset.babyId;
  const list = root.querySelector('[data-visits-list]');
  const note = root.querySelector('[data-visits-note]');

  // 「赤ちゃんランキング」用に閲覧を数える（同じ端末では1頭につき1日1回。受付は worker/src/rank.ts）
  if (location.hostname.endsWith('zoobabies.jp')) {
    const SEEN = 'dbb_rank_seen', day = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    let seen = null;
    try { seen = JSON.parse(localStorage.getItem(SEEN)); } catch { /* 読めなければ数え直す */ }
    if (!seen || seen.day !== day || !Array.isArray(seen.ids)) seen = { day, ids: [] };
    if (!seen.ids.includes(babyId)) {
      seen.ids.push(babyId);
      try { localStorage.setItem(SEEN, JSON.stringify(seen)); } catch { /* 保存できなくても数える */ }
      fetch(API.replace(/visits$/, 'rank/view'), { method: 'POST', mode: 'no-cors', body: babyId, keepalive: true }).catch(() => {});
    }
  }

  const KEYS = 'dbb_visit_keys';           // 自分の投稿を消すための鍵（この端末だけに保存）
  const MAX_SIDE = 1280, MAX_BYTES = 1400000;

  const keys = () => { try { return JSON.parse(localStorage.getItem(KEYS)) || {}; } catch { return {}; } };
  const saveKeys = (k) => { try { localStorage.setItem(KEYS, JSON.stringify(k)); return true; } catch { return false; } };
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const say = (text, bad = false) => { note.textContent = text; note.hidden = !text; note.classList.toggle('is-error', bad); };
  const jstToday = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const ymd = (s) => { const [y, m, d] = s.split('-').map(Number); return `${y}年${m}月${d}日`; };

  async function api(path, init) {
    let res;
    try { res = await fetch(API + path, init); } catch { throw new Error('通信できませんでした。電波のよい場所でお試しください。'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'うまくいきませんでした。時間をおいてお試しください。');
    return data;
  }
  const postJson = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

  /** 1回目で確認の文に変わり、もう一度押すと実行するボタン */
  function twoStep(label, ask, run) {
    const b = el('button', { type: 'button', className: 'visits__link', textContent: label });
    let armed = false;
    b.addEventListener('click', async () => {
      if (!armed) { armed = true; b.textContent = ask; setTimeout(() => { armed = false; b.textContent = label; }, 5000); return; }
      b.disabled = true;
      try { await run(); } catch (e) { say(e.message, true); b.disabled = false; }
    });
    return b;
  }

  function card(v) {
    const mine = keys()[v.id];
    const li = el('li', { className: 'visits__item' });
    if (v.has_photo) li.append(el('img', { className: 'visits__photo', src: `${API}/photo/${v.id}`, alt: `${v.nickname}さんが撮った写真`, loading: 'lazy' }));
    li.append(
      el('p', { className: 'visits__body', textContent: v.body }),
      el('p', { className: 'visits__meta', textContent: `${v.nickname}さん${v.visited_on ? `｜${ymd(v.visited_on)}に来園` : ''}` }),
      mine
        ? twoStep('自分の投稿を削除', 'もう一度押すと削除します', async () => {
            await postJson(`/${v.id}/delete`, { key: mine });
            const k = keys(); delete k[v.id]; saveKeys(k);
            li.remove(); say('投稿を削除しました。');
          })
        : twoStep('問題を報告', 'もう一度押すと報告します', async () => {
            const r = await postJson(`/${v.id}/report`);
            if (r.hidden) li.remove();
            say(r.hidden ? 'ご報告ありがとうございます。この投稿を非表示にしました。' : 'ご報告ありがとうございます。運営者が確認します。');
          }),
    );
    return li;
  }

  /** 長辺を縮めて JPEG に作り直す。撮影場所などの情報はここで消える（受付側でももう一度消す） */
  async function shrink(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      try { await img.decode(); } catch { throw new Error('この写真は読み取れませんでした。別の写真でお試しください。'); }
      const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const c = el('canvas', { width: Math.max(1, Math.round(img.naturalWidth * scale)), height: Math.max(1, Math.round(img.naturalHeight * scale)) });
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      for (const q of [0.82, 0.65, 0.45]) {
        const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
        if (blob && blob.size <= MAX_BYTES) return blob;
      }
      throw new Error('写真が大きすぎます。別の写真でお試しください。');
    } finally { URL.revokeObjectURL(url); }
  }

  function form() {
    const box = el('details', { className: 'card visits__form' });
    box.innerHTML = `
      <summary>写真やひとことを投稿する</summary>
      <form novalidate>
        <label>写真（なくても投稿できます）<input type="file" name="file" accept="image/*"></label>
        <img class="visits__photo" alt="選んだ写真" hidden>
        <label>ひとこと（10〜400文字）<textarea name="body" rows="4" maxlength="400" required placeholder="会えた時間や、赤ちゃんの様子など"></textarea></label>
        <label>行った日<input type="date" name="visited_on"></label>
        <label>ニックネーム<input type="text" name="nickname" maxlength="20" autocomplete="off" placeholder="空欄なら「匿名」になります"></label>
        <label class="visits__trap" aria-hidden="true">ウェブサイト<input type="text" name="website" tabindex="-1" autocomplete="off"></label>
        <label class="visits__agree"><input type="checkbox" name="agree"><span>自分で撮った写真で、ほかの人の顔や個人情報は写っていません。<a href="/post-rules/" target="_blank" rel="noopener">投稿のルール</a>に同意します。</span></label>
        <p class="visits__error" role="alert" hidden></p>
        <button class="btn btn--primary" type="submit">投稿する</button>
      </form>`;
    const f = box.querySelector('form'), err = box.querySelector('.visits__error');
    const preview = box.querySelector('.visits__photo'), button = box.querySelector('[type=submit]');
    const fail = (m) => { err.textContent = m; err.hidden = !m; };
    let photo = null, picking = Promise.resolve();
    f.visited_on.max = jstToday();

    f.file.addEventListener('change', () => {
      const file = f.file.files[0];
      photo = null; preview.hidden = true; fail('');
      if (!file) return;
      picking = shrink(file).then(b => {
        if (f.file.files[0] !== file) return;      // 選び直されたら古い方は使わない
        photo = b; URL.revokeObjectURL(preview.src); preview.src = URL.createObjectURL(b); preview.hidden = false;
      }).catch(e => { if (f.file.files[0] === file) { f.file.value = ''; fail(e.message); } });
    });

    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      fail('');
      if ([...f.body.value.trim()].length < 10) return fail('ひとことは10文字以上で書いてください。');
      if (!f.agree.checked) return fail('投稿のルールへの同意にチェックを入れてください。');
      button.disabled = true; button.textContent = '送信中…';
      try {
        await picking;
        if (f.file.files[0] && !photo) throw new Error('写真を選び直してください。');
        const d = new FormData();
        for (const k of ['body', 'visited_on', 'nickname', 'website']) d.set(k, f[k].value);
        d.set('baby_id', babyId); d.set('agree', '1');
        if (photo) d.set('photo', photo, 'photo.jpg');
        const r = await api('', { method: 'POST', body: d });
        const saved = saveKeys({ ...keys(), [r.item.id]: r.delete_key });
        if (r.status === 'public') list.prepend(card(r.item));
        say((r.status === 'public' ? '投稿ありがとうございます！このページに載りました。' : '投稿ありがとうございます！確認のあとに載ります。')
          + (saved ? '' : 'この端末には記録を残せないため、削除したいときはお問い合わせください。'));
        box.remove();
        note.scrollIntoView({ block: 'center', behavior: 'smooth' });
        if (typeof gtag === 'function') gtag('event', 'visit_report_post', { has_photo: !!photo });
      } catch (e) { fail(e.message); button.disabled = false; button.textContent = '投稿する'; }
    });
    return box;
  }

  api(`?baby_id=${encodeURIComponent(babyId)}`).then(({ open, items }) => {
    list.replaceChildren(...items.map(card));       // 静的HTMLの分も最新の内容に置き換える（削除・非表示の反映）
    if (open) root.append(form());
    root.hidden = !open && !items.length;
  }).catch(() => { /* 受付側が使えないときは、ビルド時に入れた投稿だけを出す */ });
})();

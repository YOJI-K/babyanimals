/*!
 * baby-tile.js — 画像なし赤ちゃんの「動物タイル」と公式投稿判定（SSG / ブラウザ共通）
 *
 * - Node (scripts/ssg.js) からは require() で、ブラウザからは window.DBBTile で使う。
 * - thumbnail_url に X / Instagram の投稿URLが入っている場合は「写真」ではなく
 *   「公式投稿」とみなす（normalize で official_post_url へ移し、thumbnail_url は null に）。
 * - 一覧の並びは「生後 PHOTO_FIRST_DAYS 日以内は写真ありを先に」(sortPhotoFirst)。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DBBTile = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PHOTO_FIRST_DAYS = 120; // 生後約4か月

  var GROUP_LABEL = {
    cat:     'ネコのなかま',
    hoof:    'ひづめのなかま',
    primate: 'サルのなかま',
    bird:    '鳥のなかま',
    sea:     '水べのなかま',
    reptile: 'は虫類・両生類',
    other:   'けもののなかま'
  };

  // 自作イラスト（scripts/species-art.mjs で生成。レッサーパンダだけ手描き）。[ファイル名, キーワード]。
  // 部分一致なので「先に判定したいもの」を上に。ここに無い種類は下の SPECIES の絵文字になる。
  var ART = [
    ['red-panda', ['レッサーパンダ']], ['sealion', ['アシカ', 'オットセイ', 'アザラシ']],
    ['otter', ['カワウソ']], ['dolphin', ['イルカ']],
    ['king-penguin', ['オウサマペンギン']], ['rockhopper-penguin', ['イワトビペンギン']],
    ['little-penguin', ['コガタペンギン']], ['penguin', ['ペンギン']],
    ['flamingo', ['フラミンゴ']], ['crane', ['タンチョウ']],
    ['white-tiger', ['ホワイトタイガー']], ['wildcat', ['ヤマネコ']], ['manul', ['マヌルネコ']],
    ['cheetah', ['チーター']], ['jaguar', ['ジャガー']], ['leopard', ['ヒョウ']], ['lion', ['ライオン']],
    ['gorilla', ['ゴリラ']], ['orangutan', ['オランウータン']], ['chimpanzee', ['チンパンジー']],
    ['gibbon', ['テナガザル']], ['proboscis-monkey', ['テングザル']], ['spider-monkey', ['クモザル']],
    ['ring-tailed-lemur', ['ワオキツネザル']], ['macaque', ['ニホンザル', 'ヤクシマザル']],
    ['mandrill', ['マンドリル']], ['douc', ['ドゥクラングール']], ['slow-loris', ['スローロリス']],
    ['okapi', ['オカピ']], ['giraffe', ['キリン']], ['elephant', ['ゾウ']], ['rhino', ['インドサイ', 'シロサイ', 'クロサイ']],
    ['baird-tapir', ['アメリカバク']], ['tapir', ['マレーバク']], ['hippo', ['カバ']], ['pudu', ['プーズー']], ['deer', ['ヤクシカ', 'アクシスジカ', 'ニホンジカ']],
    ['eland', ['エランド']], ['bharal', ['バーラル']], ['bighorn', ['オオツノヒツジ']], ['takin', ['ターキン']],
    ['giant-anteater', ['オオアリクイ']], ['tamandua', ['コアリクイ']], ['armadillo', ['アルマジロ']], ['sloth', ['ナマケモノ']],
    ['grey-kangaroo', ['オオカンガルー']], ['kangaroo', ['カンガルー']], ['koala', ['コアラ']],
    ['polar-bear', ['ホッキョクグマ']], ['wolf', ['オオカミ']], ['meerkat', ['ミーアキャット']], ['binturong', ['ビントロング']],
    ['rock-hyrax', ['ハイラックス']], ['capybara', ['カピバラ']], ['beaver', ['ビーバー']],
    ['prairie-dog', ['プレーリードッグ']], ['momonga', ['モモンガ']],
    ['tiger', ['トラ']]
  ];

  /** 種名 → 自作イラストのURL（なければ null） */
  function artFor(species) {
    var s = String(species || '');
    if (!s) return null;
    for (var i = 0; i < ART.length; i++) {
      for (var k = 0; k < ART[i][1].length; k++) {
        if (s.indexOf(ART[i][1][k]) !== -1) return '/assets/img/species/' + ART[i][0] + '.svg';
      }
    }
    return null;
  }

  // [アイコン, グループ, キーワード]。部分一致なので「先に判定したいもの」を上に。
  var SPECIES = [
    // 誤マッチ防止を先に（アシカ⊃シカ、サイチョウ⊃サイ、レッサーパンダ⊃パンダ、シマウマ⊃ウマ）
    ['🦭', 'sea',     ['アシカ', 'アザラシ', 'オットセイ', 'セイウチ', 'トド', 'sea lion', 'seal', 'walrus']],
    ['🐦', 'bird',    ['サイチョウ', 'hornbill']],
    ['🐾', 'other', ['レッサーパンダ', 'lesser panda', 'red panda']],
    ['🦓', 'hoof',    ['シマウマ', 'zebra']],
    ['🦒', 'hoof',    ['オカピ', 'okapi']], // オカピはキリン科（縞模様でもシマウマではない）
    ['🐾', 'hoof',    ['アメリカバク']], // カバを含むので先に
    ['🐐', 'hoof',    ['カモシカ', 'ターキン']],
    ['🦝', 'other',   ['アライグマ', 'タヌキ', 'raccoon']],
    ['🦌', 'hoof',    ['ヤクシカ']],

    // 水べ
    ['🦦', 'sea',     ['カワウソ', 'ラッコ', 'otter']],
    ['🐬', 'sea',     ['イルカ', 'dolphin', 'シャチ', 'orca']],
    ['🐋', 'sea',     ['クジラ', 'ベルーガ', 'whale', 'beluga']],

    // 鳥
    ['🐧', 'bird',    ['ペンギン', 'penguin']],
    ['🦩', 'bird',    ['フラミンゴ', 'flamingo']],
    ['🦉', 'bird',    ['フクロウ', 'ミミズク', 'owl']],
    ['🦅', 'bird',    ['ワシ', 'タカ', 'eagle', 'hawk']],
    ['🦜', 'bird',    ['オウム', 'インコ', 'parrot', 'macaw']],
    ['🦚', 'bird',    ['クジャク', 'peacock']],
    ['🦢', 'bird',    ['ハクチョウ', '白鳥', 'swan']],
    ['🦆', 'bird',    ['カモ', 'duck']],
    ['🐦', 'bird',    ['ツル', 'タンチョウ', 'crane', 'エミュー', 'ダチョウ', 'ヒクイドリ', 'ペリカン', 'コウノトリ', 'トキ', 'bird']],

    // ネコ科
    ['🐯', 'cat',     ['トラ', 'タイガー', 'tiger']],
    ['🦁', 'cat',     ['ライオン', 'lion']],
    ['🐆', 'cat',     ['ヒョウ', 'レオパード', 'leopard', 'ジャガー', 'jaguar', 'チーター', 'cheetah']],
    ['🐱', 'cat',     ['ヤマネコ', 'マヌルネコ', 'サーバル', 'カラカル', 'オセロット', 'ネコ', 'cat']],

    // 霊長類
    ['🦍', 'primate', ['ゴリラ', 'gorilla']],
    ['🦧', 'primate', ['オランウータン', 'orangutan']],
    ['🐒', 'primate', ['サル', 'ザル', 'monkey', 'チンパンジー', 'ボノボ', 'テナガザル', 'マンドリル', 'ヒヒ', 'キツネザル', 'マーモセット', 'タマリン', 'ラングール', 'ロリス', 'lemur', 'chimpanzee']],

    // 有蹄類
    ['🦒', 'hoof',    ['キリン', 'giraffe']],
    ['🐘', 'hoof',    ['ゾウ', 'elephant']],
    ['🦏', 'hoof',    ['サイ', 'rhino']],
    ['🦛', 'hoof',    ['カバ', 'hippo']],
    ['🦬', 'hoof',    ['バイソン', 'bison', 'バッファロー']],
    ['🐫', 'hoof',    ['ラクダ', 'camel']],
    ['🦙', 'hoof',    ['アルパカ', 'ラマ', 'alpaca', 'llama']],
    ['🐐', 'hoof',    ['ヤギ', 'バーラル', 'アイベックス', 'カモシカ', 'goat']],
    ['🐏', 'hoof',    ['ヒツジ', 'sheep', 'ムフロン']],
    ['🐗', 'hoof',    ['イノシシ', 'ブタ', 'pig', 'boar', 'カワイノシシ']],
    ['🐮', 'hoof',    ['ウシ', 'cow', 'ヤク']],
    ['🐴', 'hoof',    ['ウマ', 'ポニー', 'ロバ', 'horse', 'pony']],
    ['🦌', 'hoof',    ['シカ', 'ジカ', '鹿', 'deer', 'プーズー', 'エランド', 'トナカイ', 'ヌー', 'ガゼル', 'インパラ', 'アンテロープ', 'eland']],
    ['🐾', 'hoof',    ['バク', 'tapir']],

    // その他のけもの
    ['🐼', 'other',   ['パンダ', 'panda']],
    ['🐻‍❄️', 'other', ['ホッキョクグマ', 'polar bear']],
    ['🐻', 'other',   ['クマ', 'グマ', 'bear']],
    ['🐨', 'other',   ['コアラ', 'koala']],
    ['🦘', 'other',   ['カンガルー', 'ワラビー', 'kangaroo', 'wallaby']],
    ['🐺', 'other',   ['オオカミ', 'wolf']],
    ['🦊', 'other',   ['キツネ', 'fox', 'フェネック']],
    ['🦥', 'other',   ['ナマケモノ', 'sloth']],
    ['🦔', 'other',   ['ハリネズミ', 'hedgehog']],
    ['🐰', 'other',   ['ウサギ', 'rabbit']],
    ['🐿️', 'other',   ['リス', 'プレーリードッグ', 'squirrel']],
    ['🦫', 'other',   ['ビーバー', 'beaver']],
    ['🦡', 'other',   ['アナグマ', 'ラーテル', 'badger']],

    // は虫類・両生類
    ['🐊', 'reptile', ['ワニ', 'crocodile', 'alligator']],
    ['🐢', 'reptile', ['カメ', 'turtle', 'tortoise']],
    ['🐍', 'reptile', ['ヘビ', 'snake', 'python']],
    ['🦎', 'reptile', ['トカゲ', 'イグアナ', 'lizard', 'gecko']],
    ['🐸', 'reptile', ['カエル', 'サンショウウオ', 'frog']]
  ];

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 種名 → { icon, group } */
  function speciesInfo(species) {
    var s = String(species || '').toLowerCase();
    var art = artFor(species);
    if (s) {
      for (var i = 0; i < SPECIES.length; i++) {
        var keys = SPECIES[i][2];
        for (var k = 0; k < keys.length; k++) {
          if (s.indexOf(String(keys[k]).toLowerCase()) !== -1) {
            return { icon: art ? { img: art } : SPECIES[i][0], emoji: SPECIES[i][0], group: SPECIES[i][1] };
          }
        }
      }
    }
    return { icon: art ? { img: art } : '🐾', emoji: '🐾', group: 'other' };
  }

  function iconHtml(icon) {
    if (icon && icon.img) return '<img class="ph-tile__img" src="' + esc(icon.img) + '" alt="" loading="lazy" decoding="async" data-allow-big>';
    if (icon === '🐾') return '<span class="ph-tile__paw"></span>';
    return esc(icon);
  }

  /** テキストしか入れられない場所向け（レッサーパンダは足あとで代用） */
  function emojiFor(species) {
    return speciesInfo(species).emoji;
  }

  /* ---------- 公式投稿 URL ---------- */
  var RE_X  = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,30})\/status(?:es)?\/(\d{5,25})/i;
  var RE_IG = /^https?:\/\/(?:www\.)?instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(p|reel|tv)\/([A-Za-z0-9_-]{5,40})/i;
  // 2026-12-16: 園の公式YouTube動画も「公式投稿」として埋め込む（Xの閲覧制限で写真付けが進まないため）
  var RE_YT = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i;

  /** URL が公式投稿なら { kind, url(正規化済み), account } を返す。そうでなければ null */
  function officialPost(url) {
    var u = String(url || '').trim();
    var m = u.match(RE_X);
    if (m) return { kind: 'x', url: 'https://twitter.com/' + m[1] + '/status/' + m[2], account: m[1] };
    m = u.match(RE_IG);
    if (m) return { kind: 'instagram', url: 'https://www.instagram.com/' + m[1] + '/' + m[2] + '/', account: '' };
    m = u.match(RE_YT);
    if (m) return { kind: 'youtube', url: 'https://www.youtube.com/watch?v=' + m[1], id: m[1], shorts: /\/shorts\//i.test(u), account: '' };
    return null;
  }

  /**
   * 写真の使用許可が取れた園のホスト名（例: 'www.example-zoo.jp'）。ここに足すと、その園の写真が元どおり表示される。
   * 2026-12-31: 許可の記録がない写真は表示せず、自作イラストに替える（よさん決定）。DBの thumbnail_url は消していない。
   */
  var PHOTO_PERMITTED_HOSTS = [];
  function photoPermitted(url) {
    var m = String(url || '').match(/^(?:https?:)?\/\/([^\/:?#]+)/i);
    return !m || PHOTO_PERMITTED_HOSTS.indexOf(m[1].toLowerCase()) !== -1; // 自サイト内の画像は対象外
  }

  /** thumbnail_url に投稿URLが入っていたら official_post_url へ移す（破壊的・同じ参照を返す） */
  function normalize(b) {
    if (!b || typeof b !== 'object') return b;
    var post = officialPost(b.thumbnail_url);
    if (post) {
      b.official_post_url = b.thumbnail_url;
      b.thumbnail_url = null;
    } else if (b.thumbnail_url && !photoPermitted(b.thumbnail_url)) {
      b.withheld_photo = true; // 園の公式サイトには写真がある、という印だけ残す
      b.thumbnail_url = null;
    }
    return b;
  }

  function normalizeAll(list) {
    if (Array.isArray(list)) for (var i = 0; i < list.length; i++) normalize(list[i]);
    return list;
  }

  function hasPhoto(b) {
    return !!(b && b.thumbnail_url && !officialPost(b.thumbnail_url));
  }

  function hasOfficialPost(b) {
    return !!(b && (officialPost(b.official_post_url) || officialPost(b.thumbnail_url)));
  }

  /* ---------- 公開状況 ---------- */
  // public 以外は data/visit-checks.json（園の発表を確認した記録）をもとに SSG が決める
  var STATUS = {
    'public': ['public', '公開中'],
    pre:      ['pre', '公開前'],
    paused:   ['paused', '展示休止中'],
    moved:    ['paused', 'ほかの施設へ'],
    memorial: ['memorial', '亡くなりました'],
    unknown:  ['unknown', '公開状況は未確認']
  };

  /** 公開状況バッジ（SSG / ブラウザ共通） */
  function statusBadgeHtml(status) {
    var s = STATUS[status] || STATUS['public'];
    return '<span class="dbb-badge dbb-badge--' + s[0] + '"><span class="dbb-badge__dot"></span>' + s[1] + '</span>';
  }

  /** ブラウザ用：確認済みの公開状況（SSG が出力する JSON）を一覧データに重ねる */
  var visitStatusPromise = null;
  function applyVisitStatus(list) {
    if (typeof fetch !== 'function' || !Array.isArray(list)) return Promise.resolve(list);
    if (!visitStatusPromise) {
      visitStatusPromise = fetch('/assets/data/visit-status.json')
        .then(function (r) { return r.ok ? r.json() : {}; })
        .catch(function () { return {}; });
    }
    return visitStatusPromise.then(function (m) {
      list.forEach(function (b) {
        if (b && m[b.id] && b.display_status !== 'hidden') b.display_status = m[b.id];
      });
      return list;
    });
  }

  /* ---------- 並び替え ---------- */
  /**
   * 生後 days 日以内の子だけ「写真あり → 写真なし」に並べ替える（各グループ内の順序は維持）。
   * それ以外の子は元の位置関係のまま後ろに続く。
   */
  function sortPhotoFirst(list, opts) {
    if (!Array.isArray(list)) return list;
    opts = opts || {};
    var days = opts.days != null ? opts.days : PHOTO_FIRST_DAYS;
    var now = opts.now ? new Date(opts.now) : new Date();
    var cutoff = now.getTime() - days * 86400000;
    var recentPhoto = [], recentNo = [], rest = [];
    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      var t = b && b.birthday ? Date.parse(b.birthday) : NaN;
      if (!isNaN(t) && t >= cutoff) (hasPhoto(b) ? recentPhoto : recentNo).push(b);
      else rest.push(b);
    }
    return recentPhoto.concat(recentNo, rest);
  }

  /* ---------- 公式動画の表紙画像 ---------- */
  /**
   * 一覧のカードで、イラストの代わりに見せる園の公式YouTube動画の表紙（2027-01-02 よさん決定。YouTubeから直接表示し、保存はしない）。
   * 表紙を目で見て、動物がはっきり写っているものだけ足す（人や文字が中心のもの、亡くなった子が写るかもしれないものは入れない）。
   * h: 横長の動画（hr は右側を見せる）、v: 縦長の動画（左右のぼかしを切り落とす）、vt / vb: 縦長で上／下のほうを見せる、vz: 縦長の中に横長の映像（上下の黒帯も切り落とす）
   */
  var YT_COVERS = {
    '0wLg-yIY3DY': 'h',         // てんむす-コアラ-東山動植物園
    'Eeee94CajRE': 'h',         // よよちゃん-コウテイペンギン-アドベンチャーワールド
    'skSCufYEWu4': 'h',         // アオ-マルミミゾウ-広島市安佐動物公園
    'RDqbUZKQiJ0': 'v',         // アマニ-チンパンジー-天王寺動物園
    '31BSpCRxyk4': 'v',         // アムールトラ-アドベンチャーワールド
    'SuitTpYmHVM': 'h',         // アメリカビーバー-長崎バイオパーク
    'mnVl50lswl4': 'vz',        // エランド-アドベンチャーワールド
    '3ke-m4lww1A': 'v',         // オウサマペンギン-アドベンチャーワールド
    'lIQ-MtOMkpY': 'h',         // カピバラ-長崎バイオパーク
    'FZ62PjX4Oaw': 'v',         // カンフー-バーバリーマカク-日本モンキーセンター
    '48wQAjzjWbE': 'v',         // キンカジュー-伊豆シャボテン動物公園
    'mDFcDBCx3c8': 'vz',        // クリハシ-ジェフロイクモザル-東武動物公園
    '9g7BjQ2uEO4': 'v',         // クロカンガルー-伊豆シャボテン動物公園
    'zoPDBYpGSFU': 'v',         // ケープハイラックス-富士サファリパーク-富士自然動物公園
    'Psc-7S0kbio': 'vb',        // コツメカワウソ-東武動物公園
    'DLtM07jqbD8': 'h',         // コロッケ-メンチ-ソース-アメリカビーバー-東武動物公園
    'wfrTEyzTzm0': 'vt',        // ジェンツーペンギン-アドベンチャーワールド
    'V2sgjvuK5Xg': 'v',         // スンダスローロリス-日本モンキーセンター
    'fKkrcmx8oss': 'v',         // スンダスローロリス-東山動植物園
    '2he9WuyG8_c': 'v',         // チカラ-チヨ-ワオキツネザル-日本モンキーセンター
    '1LjtxeQoP0U': 'h',         // ニホンザル-多摩動物公園
    'mpjguoV39nc': 'h',         // ノブ-マヌルネコ-上野動物園
    'RNesAhUYoKg': 'v',         // バンドウイルカ-アドベンチャーワールド
    '0JUzdBvAFoE': 'v',         // ヒデ-マヌルネコ-旭山動物園
    '3QvDkdE-4xg': 'v',         // ボリビアリスザル-日本モンキーセンター
    'H460_4TT7bE': 'h',         // ミナミコアリクイ-東山動植物園
    'G5rAkn8pRcc': 'hr',        // モナカ-レッサーパンダ-那須どうぶつ王国
    'VJONdg09qDI': 'vb',        // ヤス-マヌルネコ-東山動植物園
    'ZBIZzolWvUQ': 'vz',        // ライオン-富士サファリパーク-富士自然動物公園
    'KfXttuDl_CI': 'v',         // ワピチ-富士サファリパーク-富士自然動物公園
    'avroEp1KHVQ': 'h',         // ワピチ-群馬サファリパーク
  };
  function coverHtml(b) {
    var post = b && (officialPost(b.official_post_url) || officialPost(b.thumbnail_url));
    var fit = post && post.kind === 'youtube' && YT_COVERS[post.id];
    if (!fit || hasPhoto(b)) return '';
    // 動画が消えると小さな灰色の画像が返るので、そのときはイラストに戻す
    return '<img class="ph-tile__photo ph-tile__photo--' + fit + '" src="https://i.ytimg.com/vi/' + post.id + '/hq720.jpg" alt="" loading="lazy" decoding="async" data-allow-big ' +
      'onload="if(this.naturalWidth<200)this.remove()" onerror="this.remove()">';
  }

  /* ---------- タイル HTML ---------- */
  var CAMERA_SVG = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';

  /**
   * 動物タイル。親要素（position:relative）いっぱいに敷く。
   * variant: 'card'（一覧カード） | 'row'（小さい行サムネ） | 'hero'（詳細ページ）
   */
  function tileHtml(b, variant) {
    variant = variant || 'card';
    var info = speciesInfo(b && b.species);
    var ic = iconHtml(info.icon);
    var showLabel = variant !== 'row';
    var chip = (variant === 'card' && hasOfficialPost(b))
      ? '<span class="ph-tile__chip">' + CAMERA_SVG + ((officialPost(b.official_post_url) || officialPost(b.thumbnail_url)).kind === 'youtube' ? (coverHtml(b) ? '公式動画' : 'ページに公式動画') : 'ページに公式写真') + '</span>' : '';
    return '<span class="ph-tile ph-tile--' + info.group + ' ph-tile--' + variant + '" aria-hidden="true">' +
      (variant === 'row' || info.icon.img ? '' : '<span class="ph-tile__wm">' + ic + '</span>') +
      '<span class="ph-tile__icon' + (info.icon.img ? ' ph-tile__icon--art' : '') + '">' + ic + '</span>' +
      (showLabel ? '<span class="ph-tile__label">' + esc(GROUP_LABEL[info.group]) + '</span>' : '') +
      (variant === 'hero' ? '' : coverHtml(b)) +
      chip +
      '</span>';
  }

  /* ---------- 公式投稿の埋め込み HTML（詳細ページ用） ---------- */
  /**
   * パソコンのブラウザの「スマホ表示モード」では、他サイトの埋め込みが左上の一部しか描かれない（Chrome の不具合で、
   * ページ側では直せない）。スマホを名乗っているのに中身がパソコンのときだけ、投稿へのリンクのカードに替える。
   * 実機のスマホとパソコンの通常表示は、いままでどおり埋め込みを出す。
   */
  var EMULATION_GUARD = '<script>(function(s){var n=navigator;' +
    'if(!/Android|iPhone/.test(n.userAgent)||!/^(Win|Mac)/.test(n.platform)||window.devicePixelRatio<=1)return;' +
    'var e=s.previousElementSibling,a=e.querySelector("a[href]")||(s.parentNode.querySelector(".official-post__link a")),v=/youtu/.test(a.href)?"YouTube":/instagram/.test(a.href)?"Instagram":"X";' +
    'e.innerHTML=\'<div class="official-post__alt"><p></p><a class="btn" target="_blank" rel="noopener"></a><small>パソコンのスマホ表示モードでは投稿が途中で切れるため、リンクを表示しています。スマホの実機では、ここに投稿が表示されます。</small></div>\';' +
    'e.querySelector("p").textContent="公式の投稿は"+v+"で見られます。";' +
    'var b=e.querySelector("a");b.href=a.href;b.textContent=v+"で見る";' +
    '})(document.currentScript)</script>';

  /** placement: 'top'（詳細ページ最上部・写真の代わり） | 省略（本文下のセクション） */
  function officialEmbedHtml(b, zooName, placement) {
    var post = officialPost(b && (b.official_post_url || b.thumbnail_url));
    if (!post) return '';
    var src = zooName ? esc(zooName) + 'の公式投稿より' : '動物園の公式投稿より';
    var body;
    if (post.kind === 'x') {
      body = '<blockquote class="twitter-tweet" data-lang="ja" data-dnt="true">' +
        '<a href="' + esc(post.url) + '" target="_blank" rel="noopener">公式ポストを見る（X）</a></blockquote>' +
        '<script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>';
    } else if (post.kind === 'youtube') {
      body = '<div class="official-post__video' + (post.shorts ? ' official-post__video--shorts' : '') + '">' +
        '<iframe src="https://www.youtube-nocookie.com/embed/' + esc(post.id) + '" title="' + esc(src) + '（YouTube）" loading="lazy" ' +
        'allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>' +
        '<p class="official-post__link"><a href="' + esc(post.url) + '" target="_blank" rel="noopener">YouTubeで見る</a></p>';
    } else {
      body = '<blockquote class="instagram-media" data-instgrm-permalink="' + esc(post.url) + '" data-instgrm-version="14">' +
        '<a href="' + esc(post.url) + '" target="_blank" rel="noopener">公式投稿を見る（Instagram）</a></blockquote>' +
        '<script async src="https://www.instagram.com/embed.js"></script>';
    }
    var top = placement === 'top';
    return '<section class="official-post' + (top ? ' official-post--top' : '') + '" id="official-post" aria-labelledby="official-post-h">' +
      '<div class="official-post__head"><' + (top ? 'p' : 'h2') + ' class="official-post__title" id="official-post-h">' +
      (top ? CAMERA_SVG + ' 公式の写真' : '公式の写真・動画') + '</' + (top ? 'p' : 'h2') + '>' +
      '<span class="official-post__src">' + src + '</span></div>' +
      '<div class="official-post__embed">' + body + '</div>' + EMULATION_GUARD +
      '<p class="official-post__note">※ 各サービスの公式埋め込みで表示しています。写真・動画の権利は各動物園に帰属します。</p>' +
      '</section>';
  }

  /** 詳細ページのヒーロー（画像なし時）。公式投稿があれば「見る」ボタン付き */
  function heroHtml(b) {
    var btn = hasOfficialPost(b)
      ? '<a class="ph-hero__btn" href="#official-post">' + CAMERA_SVG + '公式の写真を見る ↓</a>' : '';
    return '<div class="ssg-detail__img ssg-detail__img--placeholder ph-hero">' +
      '<span class="ph-hero__a11y" role="img" aria-label="写真なし（' + esc((b && b.species) || '動物') + 'のイラスト）"></span>' +
      tileHtml(b, 'hero') + btn + '</div>';
  }

  return {
    PHOTO_FIRST_DAYS: PHOTO_FIRST_DAYS,
    statusBadgeHtml: statusBadgeHtml,
    applyVisitStatus: applyVisitStatus,
    speciesInfo: speciesInfo,
    artFor: artFor,
    emojiFor: emojiFor,
    officialPost: officialPost,
    normalize: normalize,
    normalizeAll: normalizeAll,
    hasPhoto: hasPhoto,
    hasOfficialPost: hasOfficialPost,
    sortPhotoFirst: sortPhotoFirst,
    tileHtml: tileHtml,
    heroHtml: heroHtml,
    officialEmbedHtml: officialEmbedHtml
  };
});

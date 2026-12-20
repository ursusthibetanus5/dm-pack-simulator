// ============================================================
// 開封シミュレーション本体
// ============================================================

function randInt(n) {
  return Math.floor(Math.random() * n);
}

function pickRandom(arr) {
  return arr[randInt(arr.length)];
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function sample(arr, n) {
  return shuffle([...arr]).slice(0, n);
}

function card(name, rarity) {
  return { name, rarity };
}

function configOf(set) {
  return { ...DEFAULT_CONFIG, ...(set.config || {}) };
}

function cartonSize(set) {
  const cfg = configOf(set);
  return cfg.boxesPerCarton * cfg.packsPerBox;
}

// パック内のスロット位置
const SLOT_C1 = 0;
const SLOT_C2 = 1;
const SLOT_R = 2;   // R枠(OR/SR/キャラプレミアム/銀/VR/シク と入れ替わる)
const SLOT_UC1 = 3; // UC枠(金トレジャーと入れ替わる。3C封入パックでは3枚目のC)
const SLOT_UC2 = 4; // UC枠(黒トレジャーと入れ替わる)

// counts(Map<カード名, 残り枚数>) から、同じ名前が重複しないよう k 種類を引いて
// 消費する(1パック内に同名カードが2枚以上入らないようにするための共通処理)。
// exclude に含まれる名前(そのパックに既に入っているシク札の元カード名など)は
// 対象から除外する。残り枚数が多い種類を優先して引くことで、終盤に特定の種類
// しか残らず引ける種類数が k に満たなくなる事態を避ける
function drawDistinct(counts, k, exclude) {
  const entries = [...counts.entries()].filter(
    ([name, c]) => c > 0 && !(exclude && exclude.has(name))
  );
  shuffle(entries); // 残り枚数が同じ種類同士の優先順位はランダムにする
  entries.sort((a, b) => b[1] - a[1]);
  const picked = entries.slice(0, k).map(([name]) => name);
  picked.forEach((name) => counts.set(name, counts.get(name) - 1));
  return picked;
}

// コモンの残り枚数マップを作る: 全種2枚を基本とし、余り枠は種類が被らないよう
// ランダムな種類に1枚ずつ追加(pool.C が25種なら「12種が3枚+13種が2枚」になる)
function buildCCounts(pool, totalSlots) {
  const counts = new Map();
  if (pool.length * 2 <= totalSlots) {
    pool.forEach((name) => counts.set(name, 2));
    let total = pool.length * 2;
    for (const name of sample(pool, Math.min(totalSlots - total, pool.length))) {
      counts.set(name, counts.get(name) + 1);
      total++;
    }
    while (total < totalSlots) { // 種類数が範囲外の場合の保険
      const name = pickRandom(pool);
      counts.set(name, (counts.get(name) || 0) + 1);
      total++;
    }
  } else {
    for (let i = 0; i < totalSlots; i++) {
      const name = pickRandom(pool);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  return counts;
}

// アンコモンの残り枚数マップを作る: 全種1枚を基本とし、残りを1種あたり
// 最大3枚までのランダムな種類で埋める
function buildUCCounts(pool, totalSlots) {
  if (pool.length > totalSlots) {
    return new Map(sample(pool, totalSlots).map((name) => [name, 1])); // 種類数が枠より多い場合の保険
  }
  const counts = new Map(pool.map((name) => [name, 1]));
  let total = pool.length;
  while (total < totalSlots) {
    const candidates = pool.filter((name) => counts.get(name) < 3);
    const name = candidates.length ? pickRandom(candidates) : pickRandom(pool);
    counts.set(name, counts.get(name) + 1);
    total++;
  }
  return counts;
}

// シク枠のカードを1枚抽選する
// レアリティを weights の重み付きで選び、そのレアリティの登録カードから1種選ぶ
function pickSecret(set) {
  const sec = set.secret;
  if (!sec) return null;
  const entries = Object.entries(sec.cards || {}).filter(
    ([rarity, list]) => list && list.length > 0 && (sec.weights[rarity] || 0) > 0
  );
  if (entries.length === 0) return null;

  const totalWeight = entries.reduce((sum, [rarity]) => sum + sec.weights[rarity], 0);
  let roll = Math.random() * totalWeight;
  for (const [rarity, list] of entries) {
    roll -= sec.weights[rarity];
    if (roll < 0) {
      return { name: pickRandom(list), rarity: "SEC", base: rarity };
    }
  }
  // 浮動小数の誤差対策(最後の候補にフォールバック)
  const [rarity, list] = entries[entries.length - 1];
  return { name: pickRandom(list), rarity: "SEC", base: rarity };
}

// 指定した弾の1箱ぶんのパックを生成する
// 仕様:
//   - 基本封入は C, C, R, UC, UC の5枚
//   - オーバーレア1枚・SR4枚(種類被りなし)・キャラプレミアムトレジャー1枚・
//     銀トレジャー1枚・VR6枚(種類被りなし)・シク枠1枚(レアリティは弾ごとの
//     重み付き抽選)は、それぞれ別のパックのR枠と入れ替わる(R枠を潰す)
//   - 残りのR枠には R が被りなく全種類入る(pool.R の種類数 = R枠数 = 16 が前提)
//   - 黒トレジャー12枚はUC1枚と入れ替わる(R以上と同じパックに共存し得る)
//   - コモンは1箱で全種が必ず2枚か3枚出る(4枚は揃わない)
//   - Cが3枚封入されるパックが箱に2つあり、そのパックはUCが1枚少ない。
//     3C封入パックはR枠が素のRのパックにのみ存在し、黒トレジャーも入らない
//     (=UCが1枚もないパックは存在しない)
//   - アンコモンは1箱で全種が最低1枚・最大3枚出る
//   - 同名カードが同じパック内に2枚以上入ることはない
//   - sprBox(DM26-RP4のSPRパック入り箱)の場合:
//     SPR全種が同一パックに入り、その枚数ぶんVRが減る(VR6枚→1枚)。
//     R枠の不足分は「レアすら入っていないパック」になり、R枠にはCが入る
//     (C62枚・UC46枚・R16種コンプ等の箱内総数は通常箱と同じに保つ)
function buildBox(set, boxNo, sprBox) {
  const cfg = configOf(set);
  const pool = set.pool;

  const packs = [];
  for (let p = 0; p < cfg.packsPerBox; p++) {
    packs.push({
      setName: set.name,
      boxNo,
      packNo: p + 1,
      cards: [null, null, null, null, null], // C, C, R, UC1, UC2(後で割り当て)
    });
  }

  // R枠の上位レア(各1パックずつ別のパックに)
  const upgrades = [];
  for (let i = 0; i < cfg.orPerBox; i++) {
    upgrades.push(card(pickRandom(pool.OR), "OR"));
  }
  for (const name of sample(pool.SR, cfg.srPerBox)) {
    upgrades.push(card(name, "SR"));
  }
  for (let i = 0; i < cfg.charPremiumPerBox; i++) {
    upgrades.push(card(pickRandom(pool.CPT), "CPT"));
  }
  for (let i = 0; i < cfg.silverPerBox; i++) {
    upgrades.push(card(pickRandom(pool.SILVER), "SILVER"));
  }
  // SPRパック入り箱ではSPRの枚数ぶんVR枠が減る
  const sprCards = sprBox && pool.SPR ? pool.SPR : [];
  const vrCount = Math.max(0, cfg.vrPerBox - sprCards.length);
  for (const name of sample(pool.VR, vrCount)) {
    upgrades.push(card(name, "VR"));
  }
  for (let i = 0; i < cfg.secretPerBox; i++) {
    const secret = pickSecret(set);
    if (secret) upgrades.push(secret);
  }
  const upgradePacks = sample(packs, upgrades.length);
  upgrades.forEach((c, i) => {
    upgradePacks[i].cards[SLOT_R] = c;
  });

  // SPRパックは上位レアの入っていないパックから1つ選ぶ(中身は最後に全枠SPRで埋める)
  const sprPack =
    sprCards.length > 0
      ? pickRandom(packs.filter((p) => p.cards[SLOT_R] === null))
      : null;

  // 残りのR枠にRを被りなく全種類割り当てる。
  // SPRパック入り箱ではR枠がRの種類数より多くなるため、余ったパックは
  // 「レアすら入っていないパック」として残し、後でR枠にCを入れる。
  // 通常箱でR枠が足りない場合(設定変更時)は従来通り繰り返しで埋める
  const rCards = shuffle([...pool.R]);
  const noRPacks = new Set();
  packs
    .filter((p) => p !== sprPack && p.cards[SLOT_R] === null)
    .forEach((p, i) => {
      if (sprPack && i >= rCards.length) {
        noRPacks.add(p);
      } else {
        p.cards[SLOT_R] = card(rCards[i % rCards.length], "R");
      }
    });

  // Cが3枚封入されるパック: R枠が素のRのパックにのみ存在する
  // (UC枠1に3枚目のCが入り、UCが1枚減る)。
  // SPRパック入り箱ではレアなしパックのR枠CでC総数が合うため、3C封入パックは作らない
  const plainRPacks = packs.filter(
    (p) => p.cards[SLOT_R] && p.cards[SLOT_R].rarity === "R"
  );
  const tripleCPacks = new Set(
    sprPack
      ? []
      : sample(plainRPacks, Math.min(cfg.tripleCPacksPerBox, plainRPacks.length))
  );

  // 黒トレジャーはUC1枚と入れ替え(R枠とは独立に選ぶので、SR等と共存し得る)
  // ただし3C封入パックとSPRパックには入れない(UCが1枚もないパックを作らない)
  const blackCandidates = packs.filter((p) => p !== sprPack && !tripleCPacks.has(p));
  sample(blackCandidates, Math.min(cfg.blackPerBox, blackCandidates.length)).forEach((p) => {
    p.cards[SLOT_UC2] = card(pickRandom(pool.BLACK), "BLACK");
  });

  // コモンをパックごとに重複なく割り当てる(1箱 60+3C封入パック数 = 62枚。
  // pool.C が25種なら「12種が3枚+13種が2枚」になる。3C封入パックはUC枠1に3枚目が入る)
  // シク札は元カードと同名のため、パック内の他の枠と被らないよう除外する。
  // シク札入りパックは種類の選択肢が豊富なうちに(先に)処理して、除外により
  // 選べる種類が尽きる事態を避ける
  const namesIn = (p) => new Set(p.cards.filter(Boolean).map((c) => c.name));
  const isSecretPack = (p) => p.cards[SLOT_R] && p.cards[SLOT_R].rarity === "SEC";
  const inPriorityOrder = (list) => [
    ...shuffle(list.filter(isSecretPack)),
    ...shuffle(list.filter((p) => !isSecretPack(p))),
  ];

  // C枠の総数: 通常箱は60+3C封入2=62枚。SPRパック入り箱はSPRパックを除く
  // 29パック×2枚+レアなしパックのR枠4枚=62枚で、どちらも箱内総数は同じ
  const normalPacks = packs.filter((p) => p !== sprPack);
  const cSlotTotal =
    2 * normalPacks.length + tripleCPacks.size + noRPacks.size;
  const cCounts = buildCCounts(pool.C, cSlotTotal);
  inPriorityOrder(normalPacks).forEach((p) => {
    const extraSlot = tripleCPacks.has(p)
      ? SLOT_UC1
      : noRPacks.has(p)
        ? SLOT_R
        : null;
    const need = extraSlot === null ? 2 : 3;
    const [c1, c2, c3] = drawDistinct(cCounts, need, namesIn(p));
    p.cards[SLOT_C1] = card(c1, "C");
    p.cards[SLOT_C2] = card(c2, "C");
    if (extraSlot !== null) p.cards[extraSlot] = card(c3, "C");
  });

  // アンコモンをパックごとに重複なく割り当てる(3C封入パックはUC枠1に3枚目のCが、
  // 黒トレジャー封入パックはUC枠2に黒トレジャーが入っているため、その分は埋めない)
  const ucSlotTotal =
    2 * normalPacks.length - tripleCPacks.size - cfg.blackPerBox;
  const ucCounts = buildUCCounts(pool.UC, ucSlotTotal);
  inPriorityOrder(normalPacks).forEach((p) => {
    const emptySlots = [SLOT_UC1, SLOT_UC2].filter((slot) => p.cards[slot] === null);
    drawDistinct(ucCounts, emptySlots.length, namesIn(p)).forEach((name, i) => {
      p.cards[emptySlots[i]] = card(name, "UC");
    });
  });

  // SPRパックは全枠SPR(5種が1組で封入される)
  if (sprPack) {
    sprPack.cards = sprCards.map((name) => card(name, "SPR"));
  }

  return packs;
}

// 1カートンを生成する(金トレジャーはカートン単位で封入)
function buildCarton(set) {
  const cfg = configOf(set);
  const pool = set.pool;

  // カートン単位の封入数: 整数部は確定、端数は確率で+1枚
  function perCartonCount(value) {
    let count = Math.floor(value);
    if (Math.random() < value - count) count++;
    return count;
  }

  // SPRパックが入る箱をカートン単位で決める(DM26-RP4は4箱/カートン)
  const sprBoxNos = new Set();
  if (cfg.sprPacksPerCarton > 0 && pool.SPR && pool.SPR.length > 0) {
    const boxNos = Array.from({ length: cfg.boxesPerCarton }, (_, i) => i + 1);
    sample(boxNos, Math.min(perCartonCount(cfg.sprPacksPerCarton), boxNos.length))
      .forEach((b) => sprBoxNos.add(b));
  }

  const carton = [];
  for (let b = 1; b <= cfg.boxesPerCarton; b++) {
    carton.push(...buildBox(set, b, sprBoxNos.has(b)));
  }

  // カートン内で種類が被らないように選ぶ(枚数が種類数を超えたら繰り返す)
  function distinctNames(list, count) {
    const names = [];
    while (names.length < count) {
      names.push(...sample(list, Math.min(count - names.length, list.length)));
    }
    return names;
  }

  // 箱ごとのUC種類カウント(金/ドリームが最後の1枚のUCを潰して
  // 「箱で0枚の種類」を作らないようにするため)
  const ucCountByBox = new Map();
  for (const p of carton) {
    if (!ucCountByBox.has(p.boxNo)) ucCountByBox.set(p.boxNo, new Map());
    const m = ucCountByBox.get(p.boxNo);
    for (const c of p.cards) {
      if (c.rarity === "UC") m.set(c.name, (m.get(c.name) || 0) + 1);
    }
  }

  // 金/ドリームを1枚ずつ封入する。条件:
  //   - UC枠1が通常のUC(3C封入パック・封入済みパックは除外)
  //   - UC枠2もUC(黒入りパックに入れるとUC0枚の当たりパックになるため除外)
  //   - そのUCの種類が箱に2枚以上残っている(潰しても箱で0枚にならない)
  // preferBoxNos が指定された場合は、その箱(SPRパック入り箱)へ優先して封入する。
  // DM26-RP4ではSPRパック入りの箱にドリームレアか金トレジャーが入るという
  // 報告があるため、金/ドリームをSPR箱から先に埋める(preferUsedBoxNosで
  // 同じSPR箱に2枚寄らないようにする)
  function placeCartonCards(names, rarity, excludeBoxNos, trackBoxNos, preferBoxNos, preferUsedBoxNos) {
    for (const name of names) {
      let candidates = carton.filter(
        (p) =>
          !excludeBoxNos.has(p.boxNo) &&
          p.cards[SLOT_UC1].rarity === "UC" &&
          p.cards[SLOT_UC2].rarity === "UC" &&
          ucCountByBox.get(p.boxNo).get(p.cards[SLOT_UC1].name) >= 2
      );
      if (candidates.length === 0) break;
      if (preferBoxNos && preferBoxNos.size > 0) {
        const preferred = candidates.filter(
          (p) => preferBoxNos.has(p.boxNo) && !preferUsedBoxNos.has(p.boxNo)
        );
        if (preferred.length > 0) candidates = preferred;
      }
      const p = pickRandom(candidates);
      const m = ucCountByBox.get(p.boxNo);
      m.set(p.cards[SLOT_UC1].name, m.get(p.cards[SLOT_UC1].name) - 1);
      p.cards[SLOT_UC1] = card(name, rarity);
      if (trackBoxNos) trackBoxNos.add(p.boxNo);
      if (preferBoxNos && preferBoxNos.has(p.boxNo)) preferUsedBoxNos.add(p.boxNo);
    }
  }

  // 金トレジャーとドリームレアの枚数を先に決める。
  // SPRパック入りの箱には必ずどちらかが入るため、合計がSPR箱数に
  // 足りない場合はドリームレアを補って全SPR箱を埋められるようにする
  const goldCount = perCartonCount(cfg.goldPerCarton);
  let dreamCount = perCartonCount(cfg.dreamPerCarton);
  if (sprBoxNos.size > 0 && goldCount + dreamCount < sprBoxNos.size) {
    dreamCount = sprBoxNos.size - goldCount;
  }

  const goldNames =
    goldCount > 0 && pool.GOLD && pool.GOLD.length > 0
      ? distinctNames(pool.GOLD, goldCount)
      : [];
  const dreamNames =
    dreamCount > 0 && pool.DREAM && pool.DREAM.length > 0
      ? distinctNames(pool.DREAM, dreamCount)
      : [];

  if (sprBoxNos.size > 0) {
    // SPRパック入りの箱には必ず金トレかドリームレアが入るが、逆に
    // 金トレ/ドリームレアが出た箱にSPRパックが入っているとは限らない。
    // そのため金トレとドリームレアを混ぜて順序をシャッフルしてから、
    // 未封入のSPR箱を優先して1箱に1枚ずつ封入する。SPR箱数を超えた分は
    // SPR箱以外の箱に入り、それが金トレになることもある
    const hits = shuffle([
      ...goldNames.map((name) => ({ name, rarity: "GOLD" })),
      ...dreamNames.map((name) => ({ name, rarity: "DM" })),
    ]);
    const hitBoxNos = new Set(); // 金/ドリームを封入済みの箱(1箱に1枚まで)
    const sprHitBoxNos = new Set(); // 金/ドリームを封入済みのSPR箱
    for (const hit of hits) {
      placeCartonCards([hit.name], hit.rarity, hitBoxNos, hitBoxNos, sprBoxNos, sprHitBoxNos);
    }
  } else {
    // 金トレジャー(どの箱に入るかもランダム)
    const goldBoxNos = new Set();
    placeCartonCards(goldNames, "GOLD", new Set(), goldBoxNos, sprBoxNos, new Set());

    // ドリームレア: 金トレジャーが入った箱には封入されない
    placeCartonCards(dreamNames, "DM", goldBoxNos, new Set(), sprBoxNos, new Set());
  }

  return carton;
}

// 弾ごとに1カートンを生成し、指定パック数を無作為に選ぶ
// selections: [{ set, count }]
function openPacks(selections) {
  const opened = [];
  for (const { set, count } of selections) {
    if (count <= 0) continue;
    const carton = buildCarton(set);
    opened.push(...sample(carton, Math.min(count, carton.length)));
  }
  return opened;
}

// ---- 表示 ----

const HIT_RARITIES = ["DM", "OR", "SR", "CPT", "SILVER", "GOLD", "SEC", "SPR"];

let lastOpened = null; // 直近の開封結果(コピー用)

// Discord等に貼り付けるためのテキストを組み立てる
function buildResultText(packs) {
  const lines = ["【デュエマ開封シミュ結果】"];

  const bySet = new Map();
  packs.forEach((p) => bySet.set(p.setName, (bySet.get(p.setName) || 0) + 1));
  lines.push([...bySet].map(([name, n]) => `${name}: ${n}パック`).join(" / "));
  lines.push(document.getElementById("summary").textContent);

  packs.forEach((p, i) => {
    lines.push("");
    lines.push(`▼パック${i + 1} (${p.setName} ${p.boxNo}箱目/${p.packNo}パック目)`);
    for (const c of p.cards) {
      const base = c.base ? `(${RARITY[c.base].label}枠)` : "";
      lines.push(`${RARITY[c.rarity].label}: ${c.name}${base}`);
    }
  });
  return lines.join("\n");
}

function copyResultText() {
  if (!lastOpened) return;
  const text = buildResultText(lastOpened);
  const btn = document.getElementById("copy-btn");
  const done = () => {
    const original = "結果をテキストでコピー(Discord用)";
    btn.textContent = "コピーしました!";
    setTimeout(() => (btn.textContent = original), 1500);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done);
  } else {
    // 古い環境向けフォールバック
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    done();
  }
}

// カード1行ぶんのHTML(シクは元のレアリティも表示する。例: シク(SR枠))
function cardRowHTML(c) {
  const meta = RARITY[c.rarity];
  const baseNote = c.base
    ? `<span class="sec-base">(${RARITY[c.base].label}枠)</span>`
    : "";
  return (
    `<span class="badge" title="${meta.name}">${meta.label}</span>` +
    `<span class="card-name">${c.name}${baseNote}</span>`
  );
}

function updateSummary(packs) {
  const counts = { DM: 0, OR: 0, SEC: 0, GOLD: 0, SR: 0, CPT: 0, SILVER: 0, BLACK: 0, VR: 0, SPR: 0 };
  packs.forEach((p) =>
    p.cards.forEach((c) => {
      if (c.rarity in counts) counts[c.rarity]++;
    })
  );

  const summary = document.getElementById("summary");
  const parts = [];
  if (counts.DM) parts.push(`ドリームレア ${counts.DM}枚`);
  if (counts.OR) parts.push(`オーバーレア ${counts.OR}枚`);
  if (counts.SEC) parts.push(`シークレット ${counts.SEC}枚`);
  if (counts.GOLD) parts.push(`金トレジャー ${counts.GOLD}枚`);
  if (counts.SR) parts.push(`SR ${counts.SR}枚`);
  if (counts.CPT) parts.push(`キャラプレミアムトレジャー ${counts.CPT}枚`);
  if (counts.SILVER) parts.push(`銀トレジャー ${counts.SILVER}枚`);
  if (counts.BLACK) parts.push(`黒トレジャー ${counts.BLACK}枚`);
  if (counts.VR) parts.push(`VR ${counts.VR}枚`);
  if (counts.SPR) parts.push(`SPR ${counts.SPR}枚`);
  summary.textContent = parts.length
    ? `${packs.length}パック開封 — 当たり: ${parts.join(" / ")}`
    : `${packs.length}パック開封 — 当たりなし……次のカートンに期待!`;
  summary.classList.toggle(
    "has-hit",
    counts.DM + counts.OR + counts.SEC + counts.GOLD + counts.SR + counts.CPT + counts.SILVER + counts.SPR > 0
  );
}

function render(packs, multiSet) {
  const result = document.getElementById("result");
  result.innerHTML = "";

  packs.forEach((pack, i) => {
    const packEl = document.createElement("section");
    packEl.className = "pack";
    packEl.style.animationDelay = `${Math.min(i, 20) * 0.08}s`;

    const origin =
      (multiSet ? `${pack.setName} ` : "") +
      `${pack.boxNo}箱目 / ${pack.packNo}パック目`;
    const head = document.createElement("header");
    head.className = "pack-head";
    head.innerHTML =
      `<span class="pack-title">パック ${i + 1}</span>` +
      `<span class="pack-origin">${origin}</span>`;
    packEl.appendChild(head);

    const list = document.createElement("ul");
    list.className = "card-list";
    for (const c of pack.cards) {
      const li = document.createElement("li");
      li.className = `card-row ${RARITY[c.rarity].cls}` + (HIT_RARITIES.includes(c.rarity) ? " hit" : "");
      li.innerHTML = cardRowHTML(c);
      list.appendChild(li);
    }
    packEl.appendChild(list);
    result.appendChild(packEl);
  });

  updateSummary(packs);
}

// ---- 脳汁モード(1枚ずつめくる) ----

let brainState = null;

// 演出の出現率(調整用)
const BRAIN_ODDS = {
  surprise: 0.2,     // 不意打ち: 当たりでもチャージなしでいきなり開放される確率
  fake: 0.06,        // ガセ: ハズレなのにチャージ演出が光る確率
  fakeRainbow: 0.25, // ガセのうち、虹色(メガ級)チャージになる確率
};

function startBrainReveal(packs) {
  brainState = { packs, index: 0 };
  const result = document.getElementById("result");
  result.innerHTML = "";
  const summary = document.getElementById("summary");
  summary.textContent = "好きなカードをタップしてめくろう!";
  summary.classList.remove("has-hit");
  renderBrainPack();
}

// 画面全体のフラッシュ演出
function flashScreen(mega) {
  const el = document.createElement("div");
  el.className = "screen-flash" + (mega ? " mega" : "");
  document.body.appendChild(el);
  setTimeout(() => el.remove(), mega ? 1200 : 700);
}

// 画面シェイク(DM/OR用)
function shakeScreen() {
  document.body.classList.add("shake");
  setTimeout(() => document.body.classList.remove("shake"), 600);
}

// カードから飛び散るパーティクル
function spawnParticles(li, mega) {
  const wrap = document.createElement("div");
  wrap.className = "particles";
  const count = mega ? 28 : 16;
  const colors = mega
    ? ["#ff5f6d", "#ffc371", "#7ee8fa", "#b06ab3", "#ffffff", "#ffd76a"]
    : ["#ffd76a", "#ffb347", "#fff2b0", "#ffffff"];
  for (let i = 0; i < count; i++) {
    const s = document.createElement("span");
    const angle = Math.random() * Math.PI * 2;
    const dist = 60 + Math.random() * (mega ? 160 : 90);
    s.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
    s.style.setProperty("--dy", `${Math.sin(angle) * dist}px`);
    s.style.background = colors[Math.floor(Math.random() * colors.length)];
    s.style.animationDelay = `${Math.random() * 0.12}s`;
    wrap.appendChild(s);
  }
  li.appendChild(wrap);
  setTimeout(() => wrap.remove(), 1400);
}

function renderBrainPack() {
  const { packs, index } = brainState;
  const pack = packs[index];
  const result = document.getElementById("result");

  const packEl = document.createElement("section");
  packEl.className = "pack brain-pack";

  const head = document.createElement("header");
  head.className = "pack-head";
  head.innerHTML =
    `<span class="pack-title">パック ${index + 1} / ${packs.length}</span>` +
    `<span class="pack-origin">${pack.setName} ${pack.boxNo}箱目 / ${pack.packNo}パック目</span>`;
  packEl.appendChild(head);

  const list = document.createElement("ul");
  list.className = "card-list";

  let revealedCount = 0;
  let busy = false; // チャージ演出中は他のカードをめくれない

  // 脳汁モードでは並び順をシャッフルし、どこがレア枠か分からなくする
  // (元データは変えないので、コピー機能や通常表示は封入順のまま)
  const displayOrder = shuffle([...pack.cards]);
  for (const c of displayOrder) {
    const li = document.createElement("li");
    li.className = "card-row face-down";
    li.innerHTML = `<span class="badge badge-back">?</span><span class="card-name card-back-name">???</span>`;

    li.addEventListener("click", () => {
      if (busy || !li.classList.contains("face-down")) return;
      const isHit = HIT_RARITIES.includes(c.rarity);
      const isMega = ["DM", "OR"].includes(c.rarity);

      const doReveal = () => {
        li.className =
          `card-row revealed ${RARITY[c.rarity].cls}` +
          (isHit ? " hit" : "") +
          (isMega ? " mega-burst" : isHit ? " hit-burst" : "");
        li.innerHTML = cardRowHTML(c);
        if (isHit) {
          spawnParticles(li, isMega);
          flashScreen(isMega);
          if (isMega) shakeScreen();
        }
        busy = false;
        revealedCount++;
        if (revealedCount >= displayOrder.length) showNextPackButton(packEl);
      };

      // 不意打ち: 当たりでもたまにチャージなしでいきなり開放
      const surprise = isHit && Math.random() < BRAIN_ODDS.surprise;
      // ガセ演出: ハズレなのにチャージだけ光る(たまに虹色まで行く)
      const fake = !isHit && Math.random() < BRAIN_ODDS.fake;
      const fakeMega = fake && Math.random() < BRAIN_ODDS.fakeRainbow;

      if (isHit && !surprise) {
        // 当たりはワンテンポ溜めてから開放(チャージ演出)
        busy = true;
        li.classList.add(isMega ? "mega-charging" : "charging");
        setTimeout(doReveal, isMega ? 1400 : 900);
      } else if (fake) {
        // ガセ: 光って期待させてからハズレが出る
        busy = true;
        li.classList.add(fakeMega ? "mega-charging" : "charging");
        setTimeout(doReveal, fakeMega ? 1400 : 900);
      } else {
        doReveal();
      }
    });

    list.appendChild(li);
  }

  packEl.appendChild(list);
  result.appendChild(packEl);
  packEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function showNextPackButton(packEl) {
  const { packs, index } = brainState;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "next-pack-btn";
  btn.textContent =
    index + 1 < packs.length ? `次のパックへ (${index + 2}/${packs.length})` : "結果まとめを見る";
  btn.addEventListener("click", () => {
    btn.remove();
    if (brainState && brainState.index + 1 < brainState.packs.length) {
      brainState.index++;
      renderBrainPack();
    } else {
      finishBrainReveal();
    }
  });
  packEl.appendChild(btn);
  btn.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function finishBrainReveal() {
  updateSummary(brainState.packs);
  document.getElementById("actions").hidden = false;
  brainState = null;
}

// ---- 出現履歴(localStorageに累積保存) ----

const HISTORY_KEY = "dm-pack-sim-history-v1";

function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY)) || { packs: {}, cards: {} };
  } catch (e) {
    return { packs: {}, cards: {} };
  }
}

function saveHistory(hist) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(hist));
  } catch (e) {
    // localStorageが使えない環境では履歴なしで動作
  }
}

function recordHistory(packs) {
  const hist = loadHistory();
  for (const p of packs) {
    hist.packs[p.setName] = (hist.packs[p.setName] || 0) + 1;
    if (!hist.cards[p.setName]) hist.cards[p.setName] = {};
    const m = hist.cards[p.setName];
    for (const c of p.cards) {
      const key = `${c.rarity}|${c.base || ""}|${c.name}`;
      m[key] = (m[key] || 0) + 1;
    }
  }
  saveHistory(hist);
}

const RARITY_ORDER = ["DM", "OR", "SPR", "SEC", "GOLD", "CPT", "SILVER", "SR", "VR", "BLACK", "R", "UC", "C"];

function renderHistory() {
  const body = document.getElementById("history-body");
  const hist = loadHistory();
  const setNames = Object.keys(hist.packs);
  if (setNames.length === 0) {
    body.innerHTML = '<p class="history-empty">まだ履歴がありません。開封すると自動で記録されます。</p>';
    return;
  }

  body.innerHTML = "";
  for (const setName of setNames) {
    const total = hist.packs[setName];
    const heading = document.createElement("h2");
    heading.className = "history-set";
    heading.textContent = `${setName} — 累計 ${total}パック`;
    body.appendChild(heading);

    const entries = Object.entries(hist.cards[setName] || {}).map(([key, count]) => {
      const [rarity, base, name] = key.split("|");
      return { rarity, base, name, count };
    });
    entries.sort((a, b) => {
      const d = RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity);
      if (d !== 0) return d;
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name, "ja");
    });

    const list = document.createElement("ul");
    list.className = "history-list";
    for (const e of entries) {
      const meta = RARITY[e.rarity];
      const baseNote = e.base ? `<span class="sec-base">(${RARITY[e.base].label}枠)</span>` : "";
      const pct = ((e.count / total) * 100).toFixed(2);
      const li = document.createElement("li");
      li.className = `history-row ${meta.cls}`;
      li.innerHTML =
        `<span class="badge" title="${meta.name}">${meta.label}</span>` +
        `<span class="history-name">${e.name}${baseNote}</span>` +
        `<span class="history-stat">${e.count}枚 / ${pct}%</span>`;
      list.appendChild(li);
    }
    body.appendChild(list);
  }
}

// ---- 弾選択UI ----

function buildSetSelector() {
  const container = document.getElementById("set-select");
  SETS.forEach((set, i) => {
    const row = document.createElement("div");
    row.className = "set-option";
    row.dataset.setId = set.id;

    const label = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "set-check";
    cb.checked = i === 0; // 初期状態は先頭の弾のみ選択
    label.appendChild(cb);
    label.appendChild(document.createTextNode(set.name));

    const num = document.createElement("input");
    num.type = "number";
    num.className = "set-count";
    num.min = "1";
    num.max = String(Math.min(MAX_TOTAL_PACKS, cartonSize(set)));
    num.value = String(DEFAULT_PACKS_TO_OPEN);
    num.disabled = !cb.checked;
    num.setAttribute("aria-label", `${set.name} の開封パック数`);

    const unit = document.createElement("span");
    unit.className = "set-unit";
    unit.textContent = "パック";

    cb.addEventListener("change", () => {
      num.disabled = !cb.checked;
    });

    row.appendChild(label);
    row.appendChild(num);
    row.appendChild(unit);
    container.appendChild(row);
  });
}

function getSelections() {
  const selections = [];
  for (const row of document.querySelectorAll("#set-select .set-option")) {
    const cb = row.querySelector(".set-check");
    if (!cb.checked) continue;
    const set = SETS.find((s) => s.id === row.dataset.setId);
    const max = Math.min(MAX_TOTAL_PACKS, cartonSize(set));
    let count = parseInt(row.querySelector(".set-count").value, 10);
    if (isNaN(count)) count = 0;
    count = Math.max(0, Math.min(count, max));
    if (count > 0) selections.push({ set, count });
  }
  return selections;
}

if (typeof document !== "undefined" && document.getElementById("set-select")) {
  buildSetSelector();

  document.getElementById("open-btn").addEventListener("click", () => {
    const selections = getSelections();
    const summary = document.getElementById("summary");
    if (selections.length === 0) {
      summary.textContent = "開封する弾にチェックを入れ、パック数を1以上にしてください";
      summary.classList.remove("has-hit");
      return;
    }
    const total = selections.reduce((sum, s) => sum + s.count, 0);
    if (total > MAX_TOTAL_PACKS) {
      summary.textContent = `開封できるのは合計${MAX_TOTAL_PACKS}パックまでです(現在 ${total}パック)`;
      summary.classList.remove("has-hit");
      return;
    }
    const opened = openPacks(selections);
    lastOpened = opened;
    recordHistory(opened);
    if (!document.getElementById("history-body").hidden) renderHistory();

    if (document.getElementById("brain-toggle").checked) {
      // 脳汁モード: 1枚ずつめくる(コピー等は全部めくり終わってから)
      document.getElementById("actions").hidden = true;
      startBrainReveal(opened);
    } else {
      render(opened, selections.length > 1);
      document.getElementById("actions").hidden = false;
    }
    document.getElementById("open-btn").textContent = "もう一度開封する(新しいカートン)";
  });

  document.getElementById("copy-btn").addEventListener("click", copyResultText);

  document.getElementById("compact-toggle").addEventListener("change", (e) => {
    document.getElementById("result").classList.toggle("compact", e.target.checked);
  });

  document.getElementById("history-toggle").addEventListener("click", () => {
    const body = document.getElementById("history-body");
    const show = body.hidden;
    body.hidden = !show;
    document.getElementById("history-reset").hidden = !show;
    document.getElementById("history-note").hidden = !show;
    document.getElementById("history-toggle").textContent = show ? "出現履歴を隠す" : "出現履歴を表示";
    if (show) renderHistory();
  });

  document.getElementById("history-reset").addEventListener("click", () => {
    if (confirm("出現履歴をすべて削除しますか?")) {
      try {
        localStorage.removeItem(HISTORY_KEY);
      } catch (e) {}
      renderHistory();
    }
  });
}

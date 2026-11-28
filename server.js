// 변동성 돌파 스캐너 - 로컬 서버 (의존성 없음, Node 18+)
// 데이터: 네이버 금융 (시세 지연 없음, 비공식 API)
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3050;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const PUBLIC_DIR = path.join(__dirname, 'public');
const CACHE_DIR = path.join(__dirname, 'cache');
const { CATEGORIES, OVERRIDES, BY_NO } = require('./categories');
const { extractKeywords, parseSummary, parseProducts } = require('./profile');

// ---------- 유틸 ----------
async function getRaw(url, { tries = 3, timeout = 8000, as = 'json' } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Referer: 'https://m.stock.naver.com/' },
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return as === 'json' ? await res.json() : await res.text();
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await new Promise(r => setTimeout(r, 300 * (i + 1)));
    }
  }
  throw lastErr;
}
const getJSON = (url, tries = 3) => getRaw(url, { tries });
const getText = url => getRaw(url, { tries: 1, timeout: 5000, as: 'text' });

const kstToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date()).replace(/-/g, '');
const CODE_RE = /^[0-9A-Z]{6}$/;

const num = v => {
  if (v == null) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

function ymdShift(ymd, days) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

async function pool(items, size, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      try { await fn(item); } catch (e) { /* 개별 종목 실패는 무시 */ }
    }
  });
  await Promise.all(workers);
}

// ---------- 종목 유니버스 (시가총액 상위) ----------
const universeCache = new Map(); // key -> { at, data }
const UNIVERSE_TTL = 10 * 60 * 1000;

async function fetchMarketTop(market, count, includeEtf) {
  const out = [];
  let marketStatus = null;
  let tradedAt = null;
  for (let page = 1; out.length < count && page <= 20; page++) {
    const j = await getJSON(`https://m.stock.naver.com/api/stocks/marketValue/${market}?page=${page}&pageSize=100`);
    marketStatus = marketStatus || j.marketStatus;
    if (!j.stocks || !j.stocks.length) break;
    for (const s of j.stocks) {
      if (!includeEtf && s.stockEndType !== 'stock') continue;
      if (!tradedAt && s.localTradedAt) tradedAt = s.localTradedAt;
      out.push({ code: s.itemCode, name: s.stockName, market, type: s.stockEndType });
      if (out.length >= count) break;
    }
  }
  return { stocks: out, marketStatus, tradedAt };
}

async function getUniverse(kospi, kosdaq, includeEtf) {
  const key = `${kospi}|${kosdaq}|${includeEtf}`;
  const hit = universeCache.get(key);
  if (hit && Date.now() - hit.at < UNIVERSE_TTL) return hit.data;
  const [a, b] = await Promise.all([
    kospi > 0 ? fetchMarketTop('KOSPI', kospi, includeEtf) : { stocks: [], marketStatus: null, tradedAt: null },
    kosdaq > 0 ? fetchMarketTop('KOSDAQ', kosdaq, includeEtf) : { stocks: [], marketStatus: null, tradedAt: null },
  ]);
  const tradedAt = a.tradedAt || b.tradedAt; // 예: 2026-11-27T15:30:00+09:00 (KST)
  const data = {
    stocks: [...a.stocks, ...b.stocks],
    marketStatus: a.marketStatus || b.marketStatus,
    sessionDate: tradedAt ? tradedAt.slice(0, 10).replace(/-/g, '') : null,
  };
  universeCache.set(key, { at: Date.now(), data });
  return data;
}

// ---------- 전일 캔들 (기준일별 캐시) ----------
// code -> { sessionDate, prevDate, prevHigh, prevLow, prevClose, ma5, vol20 }
const prevCache = new Map();
const inflight = new Set();
let fetchQueue = Promise.resolve();

const dayChartUrl = (code, kind, start, end) => {
  const base = kind === 'us' ? 'foreign/item' : kind === 'kr-index' ? 'domestic/index' : kind === 'us-index' ? 'foreign/index' : 'domestic/item';
  return `https://api.stock.naver.com/chart/${base}/${encodeURIComponent(code)}/day?startDateTime=${start}0000&endDateTime=${end}2359`;
};

// 기준일 이전 일봉 요약: 전일 고가/저가, 5·20일 평균, 20일 평균 변동성(일중 고저폭 / 전일 종가)
function summarizePrior(candles, sessionDate) {
  const prior = (candles || []).filter(c => c.localDate < sessionDate).sort((x, y) => x.localDate.localeCompare(y.localDate));
  if (!prior.length) return null;
  const p = prior[prior.length - 1];
  const avg = (arr, f) => arr.length ? arr.reduce((s, c) => s + f(c), 0) / arr.length : null;
  const ranges = [];
  for (let i = Math.max(1, prior.length - 20); i < prior.length; i++) {
    const pc = prior[i - 1].closePrice;
    if (pc > 0) ranges.push((prior[i].highPrice - prior[i].lowPrice) / pc * 100);
  }
  return {
    sessionDate,
    prevDate: p.localDate,
    prevHigh: p.highPrice,
    prevLow: p.lowPrice,
    prevClose: p.closePrice,
    ma5: prior.length >= 5 ? avg(prior.slice(-5), c => c.closePrice) : null,
    ma20: prior.length >= 20 ? avg(prior.slice(-20), c => c.closePrice) : null,
    vol20: ranges.length >= 5 ? ranges.reduce((a, b) => a + b, 0) / ranges.length : null,
  };
}

async function fetchPrev(code, sessionDate, kind = 'kr') {
  const candles = await getJSON(dayChartUrl(code, kind, ymdShift(sessionDate, -45), sessionDate));
  const s = summarizePrior(candles, sessionDate);
  if (s) prevCache.set(code, s);
}

function ensurePrev(stocks, sessionDate, kind = 'kr') {
  const missing = stocks.filter(s => {
    const c = prevCache.get(s.code);
    return (!c || c.sessionDate !== sessionDate) && !inflight.has(s.code);
  });
  if (!missing.length) return;
  missing.forEach(s => inflight.add(s.code));
  fetchQueue = fetchQueue.then(() =>
    pool(missing, 8, async s => {
      try { await fetchPrev(s.code, sessionDate, kind); } finally { inflight.delete(s.code); }
    })
  );
}

// ---------- 업종 카테고리 (하루 1번 갱신, 디스크 캐시) ----------
// code -> 네이버 업종 번호
let industry = new Map();
const INDUSTRY_FILE = path.join(CACHE_DIR, 'industry.json');
const INDUSTRY_TTL = 24 * 60 * 60 * 1000;
let industryAt = 0;
let industryLoading = null;

function categoryOf(code) {
  if (OVERRIDES[code]) return OVERRIDES[code];
  const no = industry.get(code);
  if (no == null) return industryAt ? '기타' : null; // 아직 못 불러왔으면 표시 안 함
  return BY_NO.get(no)?.name || '기타';
}

async function refreshIndustry() {
  const nos = [...BY_NO.keys()];
  const next = new Map();
  await pool(nos, 6, async no => {
    for (let p = 1; p <= 5; p++) {
      const j = await getJSON(`https://m.stock.naver.com/api/stocks/industry/${no}?page=${p}&pageSize=100`);
      for (const s of j.stocks || []) next.set(s.itemCode, no);
      if (!j.stocks || j.stocks.length < 100) break;
    }
  });
  if (next.size < 500) throw new Error(`업종 데이터가 너무 적습니다 (${next.size})`);
  industry = next;
  industryAt = Date.now();
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(INDUSTRY_FILE, JSON.stringify({ at: industryAt, map: Object.fromEntries(next) }));
  } catch (e) { console.warn('업종 캐시 저장 실패:', e.message); }
  console.log(`업종 분류 갱신: ${next.size}종목`);
}

function ensureIndustry() {
  if (Date.now() - industryAt < INDUSTRY_TTL || industryLoading) return;
  industryLoading = refreshIndustry()
    .catch(e => console.warn('업종 분류 갱신 실패:', e.message))
    .finally(() => { industryLoading = null; });
}

try {
  const saved = JSON.parse(fs.readFileSync(INDUSTRY_FILE, 'utf8'));
  industry = new Map(Object.entries(saved.map).map(([k, v]) => [k, Number(v)]));
  industryAt = saved.at;
} catch { /* 첫 실행 */ }
ensureIndustry();

// ---------- 회사 개요 · 제품 키워드 (WiseReport, 7일 캐시) ----------
// code -> { at, summary: [문장], products: [{name, pct}], keywords: [..] }
const profiles = new Map();
const PROFILE_FILE = path.join(CACHE_DIR, 'profile.json');
const PROFILE_TTL = 7 * 24 * 60 * 60 * 1000;
const profileInflight = new Map();
let profileSaveTimer = null;

try {
  const saved = JSON.parse(fs.readFileSync(PROFILE_FILE, 'utf8'));
  // 원문(개요·매출구성)은 그대로 두고 키워드만 최신 규칙으로 다시 뽑음
  for (const [k, v] of Object.entries(saved)) profiles.set(k, { ...v, keywords: extractKeywords(v.summary || [], v.products || [], v.name || '') });
} catch { /* 첫 실행 */ }

function saveProfilesSoon() {
  clearTimeout(profileSaveTimer);
  profileSaveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(PROFILE_FILE, JSON.stringify(Object.fromEntries(profiles)));
    } catch (e) { console.warn('회사 개요 캐시 저장 실패:', e.message); }
  }, 3000);
}

const freshProfile = code => {
  const p = profiles.get(code);
  return p && Date.now() - p.at < PROFILE_TTL ? p : null;
};

function fetchProfile(code, name) {
  if (profileInflight.has(code)) return profileInflight.get(code);
  const job = (async () => {
    const base = 'https://navercomp.wisereport.co.kr/v2/company';
    const [c1, c2] = await Promise.all([
      getRaw(`${base}/c1010001.aspx?cmp_cd=${code}`, { tries: 2, as: 'text' }),
      getRaw(`${base}/c1020001.aspx?cmp_cd=${code}`, { tries: 2, as: 'text' }),
    ]);
    const summary = parseSummary(c1);
    const products = parseProducts(c2);
    const p = { at: Date.now(), name, summary, products, keywords: extractKeywords(summary, products, name) };
    profiles.set(code, p);
    saveProfilesSoon();
    return p;
  })().finally(() => profileInflight.delete(code));
  profileInflight.set(code, job);
  return job;
}

// 스캔 대상 중 아직 개요가 없는 종목을 천천히 채움 (동시 3개)
let profileQueue = Promise.resolve();
const profileQueued = new Set();
function ensureProfiles(stocks) {
  // 이름 없이 저장된 예전 캐시는 이름을 채우고 키워드 다시 계산 (자기 회사명 제외용)
  for (const s of stocks) {
    const p = profiles.get(s.code);
    if (p && !p.name) { p.name = s.name; p.keywords = extractKeywords(p.summary, p.products, s.name); saveProfilesSoon(); }
  }
  const missing = stocks.filter(s => s.type === 'stock' && !freshProfile(s.code) && !profileQueued.has(s.code));
  if (!missing.length) return;
  missing.forEach(s => profileQueued.add(s.code));
  profileQueue = profileQueue.then(() =>
    pool(missing, 3, async s => {
      try { await fetchProfile(s.code, s.name); } finally { profileQueued.delete(s.code); }
    })
  );
}

async function handleProfile(query) {
  const code = String(query.get('code') || '').toUpperCase();
  if (!CODE_RE.test(code)) throw new Error('종목 코드가 올바르지 않습니다');
  const name = String(query.get('name') || '').slice(0, 40);
  const p = freshProfile(code) || await fetchProfile(code, name);
  return {
    code,
    summary: p.summary,
    keywords: p.keywords,
    // 매출구성: 의미 있는 항목만, 비중 큰 순
    products: p.products.filter(x => x.pct != null && x.pct > 0 && !/^기타/.test(x.name)).sort((a, b) => b.pct - a.pct).slice(0, 6),
  };
}

// ---------- 실시간 시세 ----------
async function fetchQuotes(codes) {
  const map = new Map();
  const chunks = [];
  for (let i = 0; i < codes.length; i += 100) chunks.push(codes.slice(i, i + 100));
  await Promise.all(chunks.map(async chunk => {
    const j = await getJSON(`https://polling.finance.naver.com/api/realtime?query=SERVICE_ITEM:${chunk.join(',')}`);
    const datas = j?.result?.areas?.[0]?.datas || [];
    for (const d of datas) map.set(d.cd, d);
  }));
  return map;
}

// ---------- 해외(미국) 시가총액 상위 100 ----------
// 로이터 업종명 → 국내와 같은 카테고리 이름 (순서대로 처음 맞는 것)
const US_SECTOR_RULES = [
  [/반도체/, '반도체주'], [/소프트웨어/, '소프트웨어주'], [/IT 서비스|컨설팅/, 'IT서비스주'],
  [/가정용 전자|가전/, '가전주'], [/생활 필수|개인 생활|개인용품/, '생활용품주'], [/의료 관리/, '의료서비스주'],
  [/대출/, '금융주'], [/채굴|광산/, '비철금속주'],
  [/온라인 서비스|인터넷|소셜|검색/, '플랫폼주'], [/전화|소형 장치|컴퓨터|하드웨어|저장/, '하드웨어주'],
  [/통신 장비|네트워킹/, '통신장비주'], [/통신 서비스|무선|통신사/, '통신주'], [/전자 부품|전자 장비|전자 기기/, '전자부품주'],
  [/게임/, '게임주'], [/제약/, '제약주'], [/생명공학|바이오/, '바이오주'], [/의료 장비|의료 기기|의료용품/, '의료기기주'],
  [/의료 서비스|관리형 의료|의료 시설|헬스케어/, '의료서비스주'], [/투자 은행|증권|자산 관리|투자 관리|거래소/, '증권주'],
  [/은행/, '은행주'], [/보험/, '보험주'], [/경영 지원|소비자 금융|금융 서비스|결제|신용/, '금융주'],
  [/오일|가스|석유|정제/, '정유주'], [/자동차|트럭 제조/, '자동차주'], [/항공우주|방위/, '방산주'], [/항공사/, '항공주'],
  [/중장비|기계|산업 장비|공구/, '기계주'], [/전기 장비|전력 장비|전기 부품/, '전력기기주'], [/유틸리티|전력 생산/, '유틸리티주'],
  [/건설|엔지니어링/, '건설주'], [/화학/, '화학주'], [/금속|광업|철강|금 /, '비철금속주'], [/음료|식품|담배|농산/, '식음료주'],
  [/할인점|백화점|소매|전자상거래|식료품|유통/, '유통주'], [/레스토랑|호텔|카지노|레저|크루즈|여행/, '레저·여행주'],
  [/엔터테인먼트|방송|미디어|영화/, '엔터주'], [/광고|출판/, '미디어주'], [/의류|신발|섬유|사치/, '패션주'],
  [/개인용품|가정용품|화장품|생활용품/, '생활용품주'], [/철도|화물|물류|운송/, '물류주'], [/부동산|리츠|REIT/, '부동산주'],
  [/대기업|복합기업|지주/, '지주사'],
];
const usSector = ind => (US_SECTOR_RULES.find(([re]) => re.test(ind || '')) || [null, ind || '기타'])[1];

let usUniverse = null; // { at, stocks }
async function getUsUniverse() {
  if (usUniverse && Date.now() - usUniverse.at < UNIVERSE_TTL) return usUniverse.stocks;
  const lists = await Promise.all(['NASDAQ', 'NYSE'].map(ex =>
    getJSON(`https://api.stock.naver.com/stock/exchange/${ex}/marketValue?page=1&pageSize=100`).then(j => (j.stocks || []).map(s => ({ ...s, ex })))));
  const seen = new Set();
  const stocks = lists.flat()
    .filter(s => s.stockEndType === 'stock' && s.reutersCode)
    .sort((a, b) => (num(b.marketValueRaw) || 0) - (num(a.marketValueRaw) || 0))
    .filter(s => {
      // 같은 회사 다른 주식(Class A/B, GOOG/GOOGL)은 하나만
      const base = String(s.stockName).replace(/\s*(Class\s*[A-C]|클래스\s*[A-C]|보통주|우선주)\s*$/i, '').trim();
      if (seen.has(base)) return false;
      seen.add(base);
      return true;
    })
    .slice(0, 100)
    .map(s => {
      const ind = s.industryCodeType?.industryGroupKor || '';
      return { code: s.reutersCode, symbol: s.symbolCode, name: s.stockName, nameEng: s.stockNameEng, market: s.ex, type: 'stock', industry: ind, sector: usSector(ind) };
    });
  usUniverse = { at: Date.now(), stocks };
  return stocks;
}

async function fetchUsQuotes(codes) {
  const map = new Map();
  for (let i = 0; i < codes.length; i += 100) {
    const chunk = codes.slice(i, i + 100);
    const j = await getJSON(`https://polling.finance.naver.com/api/realtime/worldstock/stock/${chunk.map(encodeURIComponent).join(',')}`);
    for (const d of j.datas || []) map.set(d.reutersCode, d);
  }
  return map;
}

async function handleScanUs() {
  const stocks = await getUsUniverse();
  const quotes = await fetchUsQuotes(stocks.map(s => s.code));
  // 기준일 = 미국 현지 거래일 (예: 2026-11-27T16:00:00-05:00 → 20261127)
  const dates = [...quotes.values()].map(q => String(q.localTradedAt || '').slice(0, 10).replace(/-/g, '')).filter(Boolean).sort();
  const sessionDate = dates[dates.length - 1];
  if (!sessionDate) throw new Error('해외 기준일을 확인할 수 없습니다');
  ensurePrev(stocks, sessionDate, 'us');

  let ready = 0;
  let marketStatus = null;
  const rows = [];
  for (const s of stocks) {
    const prev = prevCache.get(s.code);
    const q = quotes.get(s.code);
    const hasPrev = prev && prev.sessionDate === sessionDate;
    if (hasPrev) ready++;
    if (!q) continue;
    marketStatus = marketStatus || q.marketStatus;
    const now = num(q.closePriceRaw ?? q.closePrice);
    const cr = num(q.fluctuationsRatioRaw ?? q.fluctuationsRatio);
    rows.push({
      code: s.code, name: s.name, symbol: s.symbol, nameEng: s.nameEng, market: s.market, type: 'stock',
      sector: s.sector, kw: [s.industry].filter(Boolean),
      now,
      open: num(q.openPriceRaw ?? q.openPrice),
      high: num(q.highPriceRaw ?? q.highPrice),
      low: num(q.lowPriceRaw ?? q.lowPrice),
      prevCloseQuote: now != null && cr != null ? now / (1 + cr / 100) : null,
      changeRate: cr,
      volume: num(q.accumulatedTradingVolumeRaw),
      value: num(q.accumulatedTradingValueKrwRaw),
      status: q.marketStatus,
      prevDate: hasPrev ? prev.prevDate : null,
      prevHigh: hasPrev ? prev.prevHigh : null,
      prevLow: hasPrev ? prev.prevLow : null,
      ma5: hasPrev ? prev.ma5 : null,
      vol20: hasPrev ? prev.vol20 : null,
    });
  }
  return {
    market: 'us', currency: 'USD', sessionDate, marketStatus,
    updatedAt: new Date().toISOString(),
    progress: { done: ready, total: stocks.length },
    categories: CATEGORIES.map(c => ({ name: c.name, family: c.family })),
    rows,
  };
}

// ---------- API ----------
async function handleScan(query) {
  if (query.get('market') === 'us') return handleScanUs();
  const clamp = (v, def, max) => Math.max(0, Math.min(max, Number.isFinite(+v) ? Math.floor(+v) : def));
  const kospi = clamp(query.get('kospi'), 200, 1000);
  const kosdaq = clamp(query.get('kosdaq'), 100, 1000);
  const includeEtf = query.get('etf') === '1';

  const uni = await getUniverse(kospi, kosdaq, includeEtf);
  if (!uni.sessionDate) throw new Error('기준일을 확인할 수 없습니다');
  ensurePrev(uni.stocks, uni.sessionDate);
  ensureIndustry();
  ensureProfiles(uni.stocks);
  const quotes = await fetchQuotes(uni.stocks.map(s => s.code));

  let ready = 0;
  const rows = [];
  for (const s of uni.stocks) {
    const prev = prevCache.get(s.code);
    const q = quotes.get(s.code);
    const hasPrev = prev && prev.sessionDate === uni.sessionDate;
    if (hasPrev) ready++;
    if (!q) continue;
    rows.push({
      code: s.code,
      name: s.name,
      market: s.market,
      type: s.type,
      sector: s.type === 'stock' ? categoryOf(s.code) : 'ETF',
      kw: (profiles.get(s.code)?.keywords || []).slice(0, 4),
      now: num(q.nv),
      open: num(q.ov),
      high: num(q.hv),
      low: num(q.lv),
      prevCloseQuote: num(q.pcv),
      // cr 은 부호가 없음 → 현재가/전일종가로 직접 계산 (rf: 4 하한, 5 하락)
      changeRate: num(q.pcv) > 0 && num(q.nv) > 0
        ? Math.round((num(q.nv) / num(q.pcv) - 1) * 10000) / 100
        : (['4', '5'].includes(String(q.rf)) ? -Math.abs(num(q.cr)) : num(q.cr)),
      volume: num(q.aq),
      value: num(q.aa),
      status: q.ms,
      prevDate: hasPrev ? prev.prevDate : null,
      prevHigh: hasPrev ? prev.prevHigh : null,
      prevLow: hasPrev ? prev.prevLow : null,
      ma5: hasPrev ? prev.ma5 : null,
      vol20: hasPrev ? prev.vol20 : null,
    });
  }

  return {
    market: 'kr', currency: 'KRW',
    sessionDate: uni.sessionDate,
    marketStatus: uni.marketStatus,
    updatedAt: new Date().toISOString(),
    progress: { done: ready, total: uni.stocks.length },
    categories: CATEGORIES.map(c => ({ name: c.name, family: c.family })),
    rows,
  };
}

// ---------- 차트 ----------
const chartCache = new Map(); // key -> { at, data }

const US_CODE_RE = /^[0-9A-Za-z.]{1,12}$/;

async function handleChart(query) {
  const us = query.get('market') === 'us';
  const code = us ? String(query.get('code') || '') : String(query.get('code') || '').toUpperCase();
  // 해외 분봉은 제공되지 않아 일봉만
  const tf = query.get('tf') === 'day' || us ? 'day' : 'minute';
  if (!(us ? US_CODE_RE : CODE_RE).test(code)) throw new Error('종목 코드가 올바르지 않습니다');
  let date = query.get('date');
  if (!/^\d{8}$/.test(date || '')) date = kstToday();

  const key = `${us ? 'us' : 'kr'}|${code}|${tf}|${date}`;
  const ttl = tf === 'day' ? 60 * 1000 : 5 * 1000;
  const hit = chartCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;

  let candles;
  if (tf === 'day') {
    const raw = await getJSON(dayChartUrl(code, us ? 'us' : 'kr', ymdShift(date, -420), date));
    candles = (raw || []).map(c => ({
      time: `${c.localDate.slice(0, 4)}-${c.localDate.slice(4, 6)}-${c.localDate.slice(6, 8)}`,
      open: c.openPrice, high: c.highPrice, low: c.lowPrice, close: c.closePrice,
      volume: c.accumulatedTradingVolume,
    }));
  } else {
    const raw = await getJSON(`https://api.stock.naver.com/chart/domestic/item/${code}/minute?startDateTime=${date}0900&endDateTime=${date}1530`);
    // KST 벽시계 시각을 UTC 초로 넣어서 차트에 한국 시간이 그대로 보이게 함
    candles = (raw || []).filter(c => c.openPrice > 0).map(c => {
      const t = c.localDateTime;
      return {
        time: Date.UTC(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6, 8), +t.slice(8, 10), +t.slice(10, 12)) / 1000,
        open: c.openPrice, high: c.highPrice, low: c.lowPrice, close: c.currentPrice,
        volume: c.accumulatedTradingVolume,
      };
    });
  }
  const data = { code, tf, date, candles, minuteSupported: !us };
  chartCache.set(key, { at: Date.now(), data });
  if (chartCache.size > 300) chartCache.delete(chartCache.keys().next().value);
  return data;
}

// ---------- 뉴스 (회사명 검색 → 상위 3개) ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
function decode(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return ENT[e.toLowerCase()] ?? m;
    });
}
const stripTags = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const clean = s => stripTags(decode(decode(s)));

function rssItems(xml) {
  return String(xml).split('<item>').slice(1).map(it => {
    const g = t => {
      const m = it.match(new RegExp('<' + t + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + t + '>'));
      return m ? m[1] : '';
    };
    return { title: g('title'), link: g('link'), description: g('description'), pubDate: g('pubDate'), source: g('source') || g('News:Source'), image: g('News:Image') };
  });
}

async function newsNaver(code) {
  const j = await getRaw(`https://m.stock.naver.com/api/news/stock/${code}?pageSize=20&page=1`, { tries: 1, timeout: 5000 });
  return (j || []).flatMap(c => {
    const it = c.items && c.items[0];
    if (!it || !it.datetime) return [];
    const dt = it.datetime;
    return [{
      src: 'naver',
      title: clean(it.titleFull || it.title),
      snippet: clean(it.body),
      link: it.mobileNewsUrl || `https://n.news.naver.com/mnews/article/${it.officeId}/${it.articleId}`,
      press: it.officeName || '',
      date: new Date(`${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}T${dt.slice(8, 10)}:${dt.slice(10, 12)}:00+09:00`),
      image: it.imageOriginLink || null,
      related: c.total || 1,
    }];
  });
}

async function newsBing(q) {
  const xml = await getText(`https://www.bing.com/news/search?q=${encodeURIComponent('"' + q + '"')}&format=rss&setlang=ko&cc=KR`);
  return rssItems(xml).map(it => {
    let link = decode(it.link);
    try { const real = new URL(link).searchParams.get('url'); if (real) link = real; } catch {}
    return {
      src: 'bing',
      title: clean(it.title),
      snippet: clean(it.description).replace(/Google 검색에서 .{0,30}?볼 수 있습니다\.?\s*/g, ''),
      link,
      press: clean(it.source).replace(/\s+on MSN$/i, ''),
      date: new Date(it.pubDate),
      image: it.image ? decode(it.image).replace(/^http:/, 'https:') : null,
      related: 1,
    };
  });
}

async function newsGoogle(q) {
  const xml = await getText(`https://news.google.com/rss/search?q=${encodeURIComponent('"' + q + '" when:7d')}&hl=ko&gl=KR&ceid=KR:ko`);
  return rssItems(xml).map(it => {
    const press = clean(it.source);
    let title = clean(it.title);
    if (press && title.endsWith(' - ' + press)) title = title.slice(0, -(press.length + 3));
    return { src: 'google', title, snippet: '', link: decode(it.link), press, date: new Date(it.pubDate), image: null, related: 1 };
  });
}

const HOT = /(특징주|상한가|하한가|급등|급락|공시|실적|수주|계약|인수|합병|임상|승인|목표가|신고가|흑자|적자|배당|자사주|유상증자)/;
const JUNK = /(\[포토\]|\[사진\]|\[인사\]|\[부고\]|운세|게시판|오늘의 날씨|\[알림\])/;
const normTitle = t => t.replace(/\[[^\]]*\]|\([^)]*\)/g, '').replace(/[^0-9a-z가-힣]/gi, '').toLowerCase();
function bigrams(s) { const set = new Set(); for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2)); return set; }
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let n = 0; for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
}

// 점수 = 관련도(회사명 위치) + 최신성(36시간 감쇠) + 보도량(언론사 수) + 시세 키워드 − 잡기사
function rankNews(cands, name) {
  const now = Date.now();
  const nm = name.toLowerCase();
  const esc = nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cited = new RegExp(`${esc}\\s*,\\s*[^\\s,'"‘“]+\\s*(목표가|목표주가|투자의견)|[-–]\\s*${esc}\\s*$|${esc}(에 따르면|는 .*?보고서)`, 'i');
  const multi = new RegExp(`[·ㆍ]\\s*${esc}|${esc}\\s*[·ㆍ]|\\bvs\\.?\\s*${esc}|${esc}\\s*vs`, 'i');
  const items = cands.filter(c => c.title && c.link && !isNaN(c.date) && now - c.date < 14 * 864e5);

  // 1) 비슷한 제목끼리 묶기 (글자 2-gram 자카드 유사도)
  const clusters = [];
  // 같은 금액·수치(4만원, 30조 등)를 다루고 제목도 어느 정도 비슷하면 같은 사건으로 봄
  const moneyTokens = t => new Set((t.replace(/\s/g, '').match(/\d[\d,.]*(만원|만|원|조|억)/g) || []).map(s => s.replace(/,/g, '').replace(/만원$/, '만')));
  // 회사명을 뺀 제목에서 가장 긴 공통 구절 길이 (예: "자사주매수주문량")
  const lcs = (a, b) => {
    let best = 0;
    const prev = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      let diag = 0;
      for (let k = 1; k <= b.length; k++) {
        const tmp = prev[k];
        prev[k] = a[i - 1] === b[k - 1] && a[i - 1] !== '|' ? diag + 1 : 0;
        if (prev[k] > best) best = prev[k];
        diag = tmp;
      }
    }
    return best;
  };
  const sameStory = (x, c) => {
    if (x.link === c.link) return true;
    const j = jaccard(x.bg, c.bg);
    if (j >= 0.45) return true;
    if (j >= 0.2 && lcs(x.core, c.core) >= 7) return true;
    if (j >= 0.08) for (const t of x.money) if (c.money.has(t)) return true;
    return false;
  };
  for (const c of items) {
    c.bg = bigrams(normTitle(c.title));
    c.money = moneyTokens(c.title);
    c.core = normTitle(c.title).split(normTitle(name)).join('|');
    const cl = clusters.find(k => k.items.some(x => sameStory(x, c)));
    if (cl) cl.items.push(c); else clusters.push({ items: [c] });
  }

  // 2) 묶음마다 점수 매기기
  return clusters.map(({ items: g }) => {
    const has = (x, f) => x[f].toLowerCase().includes(nm);
    const best = g.slice().sort((a, b) =>
      (has(b, 'title') - has(a, 'title')) || (!!b.snippet - !!a.snippet) || (b.date - a.date))[0];
    const newest = Math.max(...g.map(x => +x.date));
    const presses = new Set(g.map(x => x.press).filter(Boolean));
    const coverage = Math.max(presses.size, ...g.map(x => x.related || 1));
    const inTitle = g.some(x => has(x, 'title'));
    const inBody = g.some(x => has(x, 'snippet'));
    const ageH = Math.max(0, (now - newest) / 36e5);

    let score = 0;
    const reasons = [];
    if (inTitle) {
      score += 40; reasons.push('제목에 회사명');
      const pos = best.title.toLowerCase().indexOf(nm);
      if (pos >= 0 && pos <= 12) score += 8; // 회사가 기사 주인공
      // 증권사가 다른 회사 리포트의 출처로만 언급된 경우 (예: "키움증권, 펄어비스 목표가↓", "... - 키움증권")
      if (cited.test(best.title)) score -= 35;
      // 여러 회사를 나열한 기사 ("삼성전자·SK하이닉스")는 단독 기사보다 낮게
      if (multi.test(best.title)) score -= 12;
    } else if (inBody) {
      score += 15; reasons.push('본문 언급');
    } else {
      score -= 40; // 시황 등 회사와 직접 관련 없는 기사
    }
    score += 35 * Math.exp(-ageH / 36);
    if (coverage > 1) { score += Math.min(20, 8 * Math.log2(1 + coverage)); reasons.push(`${coverage}곳 보도`); }
    const hot = best.title.match(HOT);
    if (hot) { score += 6; reasons.push(hot[0]); }
    if (JUNK.test(best.title)) score -= 30;
    const snippet = best.snippet || (g.find(x => x.snippet) || {}).snippet || '';
    if (snippet) score += 10; // 요약 내용을 보여줄 수 있는 기사 우대

    return {
      title: best.title,
      link: best.link,
      press: best.press,
      date: new Date(newest).toISOString(),
      snippet,
      image: best.image || (g.find(x => x.image) || {}).image || null,
      score: Math.round(score * 10) / 10,
      reasons,
      sources: [...new Set(g.map(x => x.src))],
    };
  }).sort((a, b) => b.score - a.score);
}

const newsCache = new Map();
async function handleNews(query) {
  const us = query.get('market') === 'us';
  const code = us ? String(query.get('code') || '') : String(query.get('code') || '').toUpperCase();
  let name = String(query.get('name') || '').trim().slice(0, 40);
  if (!(us ? US_CODE_RE : CODE_RE).test(code) || !name) throw new Error('종목 정보가 올바르지 않습니다');
  // 우선주(코드 끝자리가 0이 아님)는 본주 이름으로 검색: 삼성전자우 → 삼성전자
  if (!us && !code.endsWith('0')) name = name.replace(/(\d?우[BC]?|\(전환\))$/, '') || name;
  // 해외: "Class B", "ADR" 같은 꼬리 제거 (버크셔 해서웨이 Class B → 버크셔 해서웨이)
  if (us) name = name.replace(/\s*(Class\s*[A-C]|ADR|보통주)\s*$/i, '').trim() || name;

  const key = `${us ? 'us' : 'kr'}|${code}|${name}`;
  const hit = newsCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.data;

  // 네이버 종목 뉴스는 국내 종목만
  const results = await Promise.allSettled([newsBing(name), newsGoogle(name), us ? Promise.resolve([]) : newsNaver(code)]);
  const labels = ['bing', 'google', 'naver'];
  const sources = {};
  const cands = [];
  results.forEach((r, i) => {
    sources[labels[i]] = r.status === 'fulfilled' ? r.value.length : 'error';
    if (r.status === 'fulfilled') cands.push(...r.value);
  });
  const ranked = rankNews(cands, name);
  const data = { query: name, candidates: cands.length, clusters: ranked.length, sources, items: ranked.slice(0, 3) };
  newsCache.set(key, { at: Date.now(), data });
  if (newsCache.size > 200) newsCache.delete(newsCache.keys().next().value);
  return data;
}

// ---------- 시장 추세 (지수) ----------
const INDICES = { kr: [['KOSPI', '코스피'], ['KOSDAQ', '코스닥']], us: [['.IXIC', '나스닥'], ['.INX', 'S&P 500']] };
const idxPrior = new Map(); // `${code}|${sessionDate}` -> { at, s }

async function indexPrior(code, kind, sessionDate) {
  const key = `${code}|${sessionDate}`;
  const hit = idxPrior.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.s;
  const s = summarizePrior(await getJSON(dayChartUrl(code, kind, ymdShift(sessionDate, -45), sessionDate)), sessionDate);
  idxPrior.set(key, { at: Date.now(), s });
  return s;
}

async function handleMarket(query) {
  const market = query.get('market') === 'us' ? 'us' : 'kr';
  const k = Math.max(0.05, Math.min(2, parseFloat(query.get('k')) || 0.5));
  const list = INDICES[market];
  let quotes;
  if (market === 'us') {
    const j = await getJSON(`https://polling.finance.naver.com/api/realtime/worldstock/index/${list.map(x => encodeURIComponent(x[0])).join(',')}`);
    quotes = j.datas || [];
  } else {
    quotes = (await Promise.all(list.map(([c]) => getJSON(`https://polling.finance.naver.com/api/realtime/domestic/index/${c}`)))).map(j => (j.datas || [])[0]).filter(Boolean);
  }

  const out = [];
  for (const [code, label] of list) {
    const q = quotes.find(x => (x.reutersCode || x.itemCode) === code);
    if (!q) continue;
    const now = num(q.closePriceRaw ?? q.closePrice);
    const open = num(q.openPriceRaw ?? q.openPrice);
    const high = num(q.highPriceRaw ?? q.highPrice);
    const low = num(q.lowPriceRaw ?? q.lowPrice);
    let cr = num(q.fluctuationsRatioRaw ?? q.fluctuationsRatio);
    if (q.compareToPreviousPrice?.name === 'FALLING' && cr > 0) cr = -cr;
    const sessionDate = String(q.localTradedAt || '').slice(0, 10).replace(/-/g, '') || kstToday();
    const p = await indexPrior(code, market === 'us' ? 'us-index' : 'kr-index', sessionDate).catch(() => null);

    // 점수: +면 오르는 쪽, −면 내리는 쪽
    let score = 0;
    const reasons = [];
    const add = (pt, text, good) => { score += pt; reasons.push({ text, good }); };
    if (cr != null) {
      if (cr >= 1) add(2, `전일 대비 ${cr.toFixed(2)}%`, true);
      else if (cr > 0) add(1, `전일 대비 +${cr.toFixed(2)}%`, true);
      else if (cr <= -1) add(-2, `전일 대비 ${cr.toFixed(2)}%`, false);
      else if (cr < 0) add(-1, `전일 대비 ${cr.toFixed(2)}%`, false);
    }
    if (now != null && open) now > open ? add(1, '시가 위에서 거래', true) : add(-1, '시가 아래에서 거래', false);
    let target = null;
    if (p && open) {
      target = open + (p.prevHigh - p.prevLow) * k;
      if (now >= target) add(1, '지수도 변동성 돌파', true);
    }
    if (p?.ma5) now > p.ma5 ? add(1, '5일선 위', true) : add(-1, '5일선 아래', false);
    if (p?.ma5 && p?.ma20) p.ma5 > p.ma20 ? add(1, '5일선 > 20일선 (상승 배열)', true) : add(-1, '5일선 < 20일선 (하락 배열)', false);
    if (high > low) {
      const pos = (now - low) / (high - low);
      if (pos >= 0.7) add(1, '오늘 고가권', true);
      else if (pos <= 0.3) add(-1, '오늘 저가권', false);
    }
    const verdict = score >= 3 ? 'up' : score <= -3 ? 'down' : 'flat';
    out.push({ code, name: label, now, open, high, low, changeRate: cr, target, ma5: p?.ma5 ?? null, ma20: p?.ma20 ?? null, score, verdict, reasons, status: q.marketStatus, sessionDate });
  }
  return { market, k, indices: out, updatedAt: new Date().toISOString() };
}

// ---------- 세계 주요 뉴스 2개 ----------
const SHOCK = /(속보|긴급|전쟁|공습|폭격|침공|미사일|핵|테러|총격|사망|사상자|참사|지진|쓰나미|폭발|붕괴|쿠데타|계엄|탄핵|암살|사퇴|폭락|폭등|사상 최대|사상 최고|역대 최대|역대급|최악|충격|파격|비상|봉쇄|제재|관세|디폴트|파산|금리|휴전|정전|체포|대선|당선)/g;
let worldCache = null;

async function handleWorldNews() {
  if (worldCache && Date.now() - worldCache.at < 10 * 60 * 1000) return worldCache.data;
  const xml = await getRaw('https://news.google.com/rss/headlines/section/topic/WORLD?hl=ko&gl=KR&ceid=KR:ko', { tries: 2, timeout: 7000, as: 'text' });
  const raw = rssItems(xml);
  const now = Date.now();
  const items = raw.map((it, i) => {
    const press = clean(it.source);
    let title = clean(it.title);
    if (press && title.endsWith(' - ' + press)) title = title.slice(0, -(press.length + 3));
    const desc = decode(it.description);
    // 묶음 기사: <li><a ...>제목</a>&nbsp;<font>언론사</font></li>
    const related = [...desc.matchAll(/<li>[\s\S]*?<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<font[^>]*>([\s\S]*?)<\/font>/g)]
      .map(m => ({ link: decode(m[1]), title: clean(m[2]), press: clean(m[3]) }));
    const date = new Date(it.pubDate);
    const ageH = Math.max(0, (now - date) / 36e5);
    const shock = [...new Set((title.match(SHOCK) || []))];
    // 점수: 구글 편집 순서(중요도) + 묶인 보도 수 + 충격성 키워드 + 최신성(12시간 감쇠)
    const score = (raw.length - i) * 1.5 + related.length * 2 + shock.length * 8 + 20 * Math.exp(-ageH / 12);
    return { title, press, link: decode(it.link), date: isNaN(date) ? null : date.toISOString(), ageH, related: related.slice(1, 4), coverage: related.length, shock, score: Math.round(score * 10) / 10 };
  }).filter(x => x.title && x.ageH < 48);
  items.sort((a, b) => b.score - a.score);
  const data = { items: items.slice(0, 2), candidates: items.length, updatedAt: new Date().toISOString() };
  worldCache = { at: Date.now(), data };
  return data;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const api = { '/api/scan': handleScan, '/api/chart': handleChart, '/api/news': handleNews, '/api/profile': handleProfile, '/api/market': handleMarket, '/api/worldnews': handleWorldNews }[url.pathname];
  if (api) {
    try {
      const data = await api(url.searchParams);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    } catch (e) {
      console.error(`[${new Date().toLocaleTimeString('ko-KR', { hour12: false })}] ${url.pathname} 실패:`, e.message || e);
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: String(e.message || e) }));
    }
    return;
  }
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
  fs.readFile(full, (err, buf) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(buf);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`변동성 돌파 스캐너 실행 중 → http://localhost:${PORT}`);
});

// 네이버 업종(79개) → 보기 쉬운 카테고리(51개) 매핑
// family: 배지 색상 묶음 (tech, industry, materials, finance, health, consumer, etc)
// nos: 네이버 업종 번호 (https://m.stock.naver.com/api/stocks/industry)
const CATEGORIES = [
  // ---- 기술 ----
  { name: '반도체주', family: 'tech', nos: [278] },
  { name: '디스플레이주', family: 'tech', nos: [269, 327] },
  { name: '전자부품주', family: 'tech', nos: [282] },
  { name: '가전주', family: 'tech', nos: [307, 298] },
  { name: '스마트폰주', family: 'tech', nos: [292] },
  { name: '통신장비주', family: 'tech', nos: [294] },
  { name: '하드웨어주', family: 'tech', nos: [293, 338] },
  { name: '소프트웨어주', family: 'tech', nos: [287] },
  { name: 'IT서비스주', family: 'tech', nos: [267] },
  { name: '플랫폼주', family: 'tech', nos: [300] },
  { name: '게임주', family: 'tech', nos: [263] },
  { name: '통신주', family: 'tech', nos: [333, 336] },
  { name: '2차전지주', family: 'tech', nos: [283] },

  // ---- 산업재 ----
  { name: '자동차주', family: 'industry', nos: [273] },
  { name: '자동차부품주', family: 'industry', nos: [270] },
  { name: '조선주', family: 'industry', nos: [291] },
  { name: '방산주', family: 'industry', nos: [284] },
  { name: '기계주', family: 'industry', nos: [299] },
  { name: '전력기기주', family: 'industry', nos: [306] },
  { name: '건설주', family: 'industry', nos: [279] },
  { name: '건자재주', family: 'industry', nos: [289, 320] },
  { name: '해운주', family: 'industry', nos: [323] },
  { name: '항공주', family: 'industry', nos: [305] },
  { name: '물류주', family: 'industry', nos: [326, 329, 296] },
  { name: '지주사', family: 'industry', nos: [276] },
  { name: '상업서비스주', family: 'industry', nos: [324] },

  // ---- 소재·에너지 ----
  { name: '화학주', family: 'materials', nos: [272] },
  { name: '철강주', family: 'materials', nos: [304] },
  { name: '비철금속주', family: 'materials', nos: [322] },
  { name: '정유주', family: 'materials', nos: [313] },
  { name: '에너지장비주', family: 'materials', nos: [295] },
  { name: '유틸리티주', family: 'materials', nos: [312, 325, 331] },
  { name: '종이·포장주', family: 'materials', nos: [318, 311] },

  // ---- 금융 ----
  { name: '은행주', family: 'finance', nos: [301] },
  { name: '증권주', family: 'finance', nos: [321] },
  { name: '보험주', family: 'finance', nos: [315, 330] },
  { name: '금융주', family: 'finance', nos: [319, 337] },
  { name: '창투주', family: 'finance', nos: [277] },
  { name: '부동산주', family: 'finance', nos: [280] },

  // ---- 헬스케어 ----
  { name: '제약주', family: 'health', nos: [261] },
  { name: '바이오주', family: 'health', nos: [286, 262] },
  { name: '의료기기주', family: 'health', nos: [281, 288] },
  { name: '의료서비스주', family: 'health', nos: [316] },

  // ---- 소비재 ----
  { name: '화장품주', family: 'consumer', nos: [266] },
  { name: '패션주', family: 'consumer', nos: [274] },
  { name: '식음료주', family: 'consumer', nos: [268, 309, 275] },
  { name: '유통주', family: 'consumer', nos: [264, 265, 302, 308, 328, 334] },
  { name: '엔터주', family: 'consumer', nos: [285] },
  { name: '미디어주', family: 'consumer', nos: [310, 314] },
  { name: '레저·여행주', family: 'consumer', nos: [317, 271, 339] },
  { name: '교육주', family: 'consumer', nos: [290] },
  { name: '생활용품주', family: 'consumer', nos: [297, 303, 332] },
];

// 네이버 업종과 시장 인식이 다른 대형주 보정 (종목코드 → 카테고리 이름)
const OVERRIDES = {
  '028300': '바이오주',   // HLB (네이버: 건강관리장비)
  '003670': '2차전지주',  // 포스코퓨처엠 (네이버: 화학)
  '086520': '2차전지주',  // 에코프로
};

const BY_NO = new Map();
for (const c of CATEGORIES) for (const no of c.nos) BY_NO.set(no, c);

module.exports = { CATEGORIES, OVERRIDES, BY_NO };

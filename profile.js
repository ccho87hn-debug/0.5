// 회사 개요(WiseReport) → "무엇을 만들고 파는지" 키워드 추출
// 1) 개요 문장 중 생산·제조·판매 같은 동사가 들어간 문장에서 제품 명사를 뽑고
//    (생산·제조·판매처럼 제품을 직접 말하는 문장을 먼저, 영위·제공 같은 문장은 나중에)
// 2) 자회사·고객사 이름은 뒤로 미루고, 지명·숫자·문장 조각은 버림
// 3) 3개가 안 되면 주요제품 매출구성 표의 제품명으로 채움

const STRONG = /(생산|제조|판매|공급|건조|제작|수출|양산)/;
const WEAK = /(연구개발|개발|영위|제공|운영|서비스|시공|유통)/;
const SOFT = /(통해|담당|소통|도모|협력|제휴|구축|보유|설립|상장|편입|인수)/;

// 동사구를 구분자로 바꿈. 뒤에 용/업/사 등이 붙으면 명사의 일부이므로 제외 (예: "제조용 장비", "생산능력")
const VERB_PHRASE = /(?:을|를)?\s*(?:주력으로|주로|직접|자체|주요)?\s*(?:연구개발|생산·판매|제조·판매|설계·제작|설계·시공|생산|제조|판매|공급|건조|제작|시공|개발|영위|제공|운영|유통|수출|양산)(?![용업사원품물능력라인기지시설설비공장자입])(?:하며|하고|하는|하여|하고\s*있음|하고\s*있으며|함|중|을|를|및|·)?/g;

const STOP = /(동사|설립|상장|종속|보유|통해|목적|기반|중심|글로벌|지배|계열|바탕|이후|현재|주요|다양한|최초|최대|점유율|구조|고객|확대|강화|기술력|경쟁력|포트폴리오|업계|수준|역량|성장|전략|시장|위치|거점|개국|노력|추진|도모|확보|진출|분야|영역|기업|회사|그룹|사업부문|사업군|목표|매출|비중|수익성|효율|협력|파트너|체결|계약|인수|합병|투자|지분|자회사|법인|본사|공장|라인|설비투자|생산능력|규모|연간|자체|전반|요소|지점|시설|구분|대상|경영|갖추고|수직통합|구축|담당|소통|임상개발)/;
const PLACE = /^(미국|중국|대만|일본|베트남|인도|인도네시아|유럽|독일|프랑스|영국|멕시코|브라질|말레이시아|태국|필리핀|싱가포르|홍콩|캐나다|호주|러시아|폴란드|헝가리|체코|튀르키예|터키|중동|사우디|UAE|아프리카|북미|남미|동남아|국내|해외|서울|부산|인천|대구|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주|화성|평택|천안|오창|진천|구미|창원|거제|여수|포항|당진|아산|청주|오산|용인|이천|파주|김포|안산|시흥)(\s|$|시|도|군|공장|법인|지역)/;
// 끝의 조사 제거. 이/가/로 는 "디스플레이", "회로" 같은 명사 끝과 겹쳐서 제외
const PARTICLE_END = /(을|를|은|는|의|으로|에서|등의|등을|등)$/;
const GENERIC_PRODUCT = /^(기타.*|상품.*|제품|제품매출|용역.*|임대.*|내부거래|연결조정|중단사업.*|기타매출|역매출|수수료.*|.*매출|.*(평가|처분|거래|운용)?(이익|수익|손익)|.*조정|합계|소계)$/;
// 자회사·고객사로 보이는 이름 (그룹명 + 회사명, 금융사 접미어)
const ENTITY = /^(HD현대|현대|삼성|LG|LS|SK|한화|롯데|CJ|GS|두산|포스코|POSCO|효성|KB|신한|하나|우리|NH|미래에셋|카카오|네이버|셀트리온|코오롱|에코프로|DB|KT|HL|OCI|DL|HDC|영원|대한|한국)[A-Za-z가-힣]{1,}|.+(은행|증권|캐피탈|카드|생명|화재|자산운용|저축은행|홀딩스|지주|Inc\.?|Corp\.?|Ltd\.?|㈜)$/;

function cleanItem(s) {
  let t = s.replace(/\([^)]*\)/g, '').replace(/\[[^\]]*\]/g, '').replace(/['"‘’“”]/g, '').trim();
  t = t.replace(/(을|를)\s*(주된|주력|주요|핵심)\s*(사업|업무)\s*(으로|으로서)?\s*$/, '');   // "~사업을 주된 사업으로"
  // "~에 반도체 제조용 장비", "~을 통해 X" → 마지막 조사 뒤만 남김
  const cut = t.split(/(?:에게|에|으로써|으로|통해|하여|기반으로|바탕으로|부터)\s+/);
  t = cut[cut.length - 1];
  t = t.replace(/^.*?(?:부문|사업)\s?에서(?:는)?\s+/, '');                       // "중공업 부문에서 변압기"
  t = t.replace(/^[A-Za-z가-힣0-9&.]+\s?(?:부문|사업부|사업|법인)?(?:은|는)\s+/, ''); // "DX 부문은 TV"
  t = t.replace(/^(및|또한|그리고|각종|기타|부터|까지|에서|으로)\s*/, '').replace(/^(용|중|와|과)\s+/, '');
  t = t.replace(/^[가-힣]+(한|된|하는|되는)\s+(?=\S{2,})/, '');                   // "필요한 건식 식각장비"
  for (let i = 0; i < 3; i++) {
    t = t.replace(PARTICLE_END, '').replace(/[.·/,\s]+$/, '').trim();
    t = t.replace(/\s*(사업|부문|분야|관련|설계|제작|생산|제조|판매|공급|개발)$/, '').trim();
  }
  return t.replace(/\s+/g, ' ');
}

function isGood(t) {
  if (!t) return false;
  const len = [...t].length;
  if (len < 2 || len > 16) return false;
  if (!/[가-힣A-Za-z]/.test(t)) return false;
  if (/\d+\s*(개|곳|만|천|억|조|배럴|년|월|일|%|대|명|톤)/.test(t)) return false; // 숫자 표현
  if (t.split(' ').length > 3) return false;                                  // 서술형 조각
  if (/(의|을|를)\s/.test(t)) return false;                                    // "정비의 차량", "VLCC를 포함한 선대"
  if (/^(사업|서비스|상품|위탁|설치|탐사|유지보수|대형|중형|소형|체제|역매출|지중|해저|전환|부품|제품|기타|국내외|국내|해외|수출|내수|주물|조립|검사|설계|가공|도장|용접|배기)$/.test(t)) return false;
  if (/(전환|체제|독점)$/.test(t)) return false;
  if (STOP.test(t) || PLACE.test(t)) return false;
  if (/(하며|하고|있음|하였|되어|됨|함$|임$|음$|있으며|으로써|위해|위한|하는|있는|하여|하다)/.test(t)) return false;
  return true;
}

// "에너지·화학" → 에너지, 화학 (양쪽 모두 2글자 이상일 때만)
function splitDots(t) {
  if (!t.includes('·')) return [t];
  const parts = t.split('·').map(x => x.trim());
  return parts.every(p => [...p].length >= 2) ? parts : [t.replace(/·/g, '')];
}

function keywordsFromSummary(summary) {
  const score = s => (STRONG.test(s) ? 3 : WEAK.test(s) ? 1 : -9) - (SOFT.test(s) ? 2 : 0);
  const sentences = summary
    .map((s, i) => ({ s, i, sc: score(s) }))
    .filter(x => x.sc > -5)
    .sort((a, b) => b.sc - a.sc || a.i - b.i);
  const out = [];
  for (const { s: raw } of sentences) {
    const s = raw.replace(/\([^)]*\)/g, ' ');
    const parts = s
      .replace(VERB_PHRASE, '|')
      .split(/[|,，;]|\s및\s|\s또는\s|(?<=[가-힣A-Za-z])(?:와|과)\s/);
    for (const p of parts) {
      for (const q of p.split(/\s등의?\s?/)) {
        for (const t of splitDots(cleanItem(q))) if (isGood(t)) out.push(t);
      }
    }
  }
  return out;
}

function keywordsFromProducts(products) {
  return products
    .filter(p => !GENERIC_PRODUCT.test(p.name.trim()))
    .flatMap(p => p.name.replace(/\s*등$/, '').split(/\s및\s|,\s*/))
    .map(cleanItem)
    .filter(t => isGood(t) && !GENERIC_PRODUCT.test(t));
}

function uniq(list) {
  const seen = [];
  for (const t of list) {
    const k = t.replace(/\s/g, '').toLowerCase();
    // 이미 있는 키워드와 같거나 그 안에 들어가면 중복 (예: "엔진" vs "선박용 저속엔진")
    if (seen.some(x => { const y = x.replace(/\s/g, '').toLowerCase(); return y === k || (k.length >= 3 && y.includes(k)); })) continue;
    seen.push(t);
  }
  return seen;
}

function extractKeywords(summary, products, companyName = '') {
  let kw = uniq(keywordsFromSummary(summary));
  if (kw.length < 3) kw = uniq([...kw, ...keywordsFromProducts(products)]);
  // 자기 회사 이름은 빼고, 자회사·고객사 이름은 뒤로
  const own = companyName.replace(/\s/g, '');
  kw = kw.filter(t => t.replace(/\s/g, '') !== own);
  const ent = t => ENTITY.test(t);
  kw = [...kw.filter(t => !ent(t)), ...kw.filter(ent)];
  return kw.slice(0, 8);
}

// ---------- WiseReport 파싱 ----------
const decode = s => String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
const strip = s => decode(String(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function parseSummary(html) {
  return [...String(html).matchAll(/<li class="dot_cmp"[^>]*>([\s\S]*?)<\/li>/g)].map(m => strip(m[1])).filter(Boolean);
}
function parseProducts(html) {
  const tb = (String(html).match(/<table id="cTB203"[\s\S]*?<\/table>/) || [''])[0];
  return [...tb.matchAll(/<th scope="row"[^>]*title="([^"]*)"[\s\S]*?<td[^>]*>([^<]*)<\/td>/g)]
    .map(m => ({ name: decode(m[1]).trim(), pct: Number.isFinite(parseFloat(m[2])) ? parseFloat(m[2]) : null }))
    .filter(p => p.name);
}

module.exports = { extractKeywords, parseSummary, parseProducts, GENERIC_PRODUCT };

export const NUTRITION_NAMES = ["비타민A", "비타민B1", "비타민B2", "비타민B6", "비타민B12", "비타민C", "비타민D", "비타민E", "비타민K", "티아민", "리보플라빈", "나이아신", "엽산", "폴산", "비오틴", "판토텐산", "칼슘", "인", "마그네슘", "철", "철분", "아연", "구리", "셀레늄", "망간", "요오드", "크롬", "몰리브덴", "칼륨", "나트륨", "루테인", "지아잔틴", "아스타잔틴", "EPA", "DHA", "카테킨", "테아닌", "실리마린", "진세노사이드", "코엔자임Q10"];
export const FOOD_SAFETY_NUTRITION_SOURCE = "foodsafetykorea:C003" as const;
export interface VerifiedNutritionFact {
  name: string; amount: number; unit: string; percent_dv: number | null;
  source: typeof FOOD_SAFETY_NUTRITION_SOURCE; raw_text: string; basis: string;
}
export function isNutritionName(value: string): boolean {
  return NUTRITION_NAMES.includes(value.replace(/\s/g, ""));
}
// A narrow allowlist intentionally withholds unknown functional compounds.
// A source may repeat a value, but conflicting values are not a single fact.
export function extractSourceNutrition(raw: string): VerifiedNutritionFact[] {
  const basisPattern = /(?:1일\s*섭취량\s*당|일일\s*섭취량\s*중|1회\s*섭취량\s*당|100\s*(?:g|ml)\s*당)/gi;
  const basisMatches = Array.from(raw.matchAll(basisPattern), match => match[0]);
  const basis = basisMatches[0] || "";
  if (new Set(basisMatches.map(value => value.replace(/\s/g, "").toLowerCase())).size > 1) return [];

  const names = [...NUTRITION_NAMES].sort((a, b) => b.length - a.length).join("|");
  const pattern = new RegExp(
    `(?:^|[\\s,:;\\(])(${names})\\s*([0-9]+(?:,[0-9]{3})*(?:\\.[0-9]+)?)\\s*` +
    `(mg\\s*α-TE|mg\\s*NE|mg|μg|mcg|ug|㎍|IU|g)(?![A-Za-z0-9αμ㎍])` +
    `(?:\\s*\\((?:영양성분\\s*기준치\\s*)?([0-9]+(?:\\.[0-9]+)?)\\s*%\\))?`,
    "gi",
  );
  const results = new Map<string, VerifiedNutritionFact>();
  const rejected = new Set<string>();
  const counts = new Map<string, number>();
  for (const match of raw.matchAll(pattern)) {
    const name = NUTRITION_NAMES.find(value => value.toLowerCase() === match[1].toLowerCase())!;
    counts.set(name, (counts.get(name) || 0) + 1);
    const amount = Number(match[2].replace(/,/g, ""));
    const percent = match[4] === undefined ? null : Number(match[4]);
    const unitKey = match[3].replace(/\s/g, "").toLowerCase();
    const unit = ({ mcg: "μg", ug: "μg", "㎍": "μg", iu: "IU", "mgα-te": "mgα-TE", mgne: "mgNE" } as Record<string, string>)[unitKey] || unitKey;
    const tail = raw.slice(match.index! + match[0].length);
    // Concentrations, ranges, tolerance and inequality limits are not exact amounts.
    const compactDigitName = /\d$/.test(name) && new RegExp(`${name}\\d`, "i").test(match[0]);
    const qualified = /^\s*(?:[-\/／~∼〜～–—±<>=≤≥(]|이상|이하|초과|미만|내외|정도)/.test(tail);
    if (!Number.isFinite(amount) || amount <= 0 || (percent !== null && !Number.isFinite(percent)) || qualified || compactDigitName) {
      rejected.add(name);
      continue;
    }
    const previous = results.get(name);
    if (previous && (previous.amount !== amount || previous.unit !== unit || previous.percent_dv !== percent)) {
      rejected.add(name);
      continue;
    }
    results.set(name, { name, amount, unit, percent_dv: percent, source: FOOD_SAFETY_NUTRITION_SOURCE, raw_text: raw, basis });
  }
  // Do not keep the first exact amount when another occurrence was unparseable.
  const mentions = new RegExp(`(?:^|[\\s,:;\\(])(${names})(?![A-Za-z가-힣])`, "gi");
  const mentionCounts = new Map<string, number>();
  for (const match of raw.matchAll(mentions)) {
    const name = NUTRITION_NAMES.find(value => value.toLowerCase() === match[1].toLowerCase())!;
    mentionCounts.set(name, (mentionCounts.get(name) || 0) + 1);
  }
  return Array.from(results.values()).filter(fact => !rejected.has(fact.name) && (mentionCounts.get(fact.name) || 0) <= (counts.get(fact.name) || 0));
}
export function getVerifiedNutritionFacts(value: unknown): VerifiedNutritionFact[] {
  if (!Array.isArray(value)) return [];
  const sourceFacts = new Map<string, VerifiedNutritionFact[]>();
  const verified = new Map<string, VerifiedNutritionFact>();
  const conflicting = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const fact = item as Record<string, unknown>;
    if (fact.source !== FOOD_SAFETY_NUTRITION_SOURCE || typeof fact.raw_text !== "string" || typeof fact.basis !== "string" || !fact.basis) continue;
    let parsed = sourceFacts.get(fact.raw_text);
    if (!parsed) {
      parsed = extractSourceNutrition(fact.raw_text);
      sourceFacts.set(fact.raw_text, parsed);
    }
    const match = parsed.find(source => source.name === fact.name && source.amount === fact.amount && source.unit === fact.unit && source.percent_dv === fact.percent_dv && source.basis === fact.basis);
    if (!match) continue;
    const previous = verified.get(match.name);
    if (previous && (previous.amount !== match.amount || previous.unit !== match.unit || previous.percent_dv !== match.percent_dv || previous.basis.replace(/\s/g, "") !== match.basis.replace(/\s/g, ""))) conflicting.add(match.name);
    else verified.set(match.name, match);
  }
  return Array.from(verified.values()).filter(fact => !conflicting.has(fact.name));
}
export function hasVerifiedNutritionFacts(value: unknown): boolean {
  return getVerifiedNutritionFacts(value).length > 0;
}

import assert from 'node:assert/strict';
import { extractSourceNutrition, getVerifiedNutritionFacts } from '../../src/lib/wiki-nutrition';

assert.deepEqual(extractSourceNutrition('1일 섭취량당: 비타민C 100mg, 비타민C 200mg'), [], 'conflicting quantities cannot pick the first');
assert.equal(extractSourceNutrition('1일 섭취량당: 비타민C 100mg, 비타민C 100mg').length, 1);
for (const value of ['100mg/kg', '100mg/100g', '100mg ~ 200mg', '100mg-200mg', '100mg～200mg', '100mg–200mg', '100~200mg', '100mg 이상', '100mg 미만', '100mg ± 20mg']) {
 assert.deepEqual(extractSourceNutrition(`1일 섭취량당: 비타민C ${value}`), [], value);
}
assert.equal(extractSourceNutrition('1일 섭취량당: 비타민C 100MG')[0].unit, 'mg');
assert.equal(extractSourceNutrition('1일 섭취량당: 비타민D 10MCG')[0].unit, 'μg');
assert.equal(extractSourceNutrition('1일 섭취량당: 비타민C 1,000mg(100%)')[0].amount, 1000);
assert.deepEqual(extractSourceNutrition(`1일 섭취량당: 비타민C 100mg(${'9'.repeat(400)}%)`), []);
const valid=extractSourceNutrition('1일 섭취량당: 비타민C 100mg(100%), 아연 8.5mg(100%)');
assert.equal(getVerifiedNutritionFacts(valid).length,2);
assert.deepEqual(getVerifiedNutritionFacts([{...valid[0], raw_text:'1일 섭취량당: 비타민C 100mg, 비타민C 200mg'}]),[]);
assert.deepEqual(extractSourceNutrition('1일 섭취량당: 비타민C100mg, 비타민C200~300mg'), []);
assert.deepEqual(extractSourceNutrition('1일 섭취량당: 비타민B123mg'), []);
assert.equal(getVerifiedNutritionFacts([valid[0], valid[0]]).length, 1);
assert.deepEqual(getVerifiedNutritionFacts([valid[0], ...extractSourceNutrition('1일 섭취량당: 비타민C 200mg')]), []);
console.log('PASS nutrition evidence: contradictory quantities, concentrations, ranges, canonical units and finite percentages');

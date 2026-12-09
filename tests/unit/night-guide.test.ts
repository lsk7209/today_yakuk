import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import NightGuide from '../../src/app/(public)/blog/night-pharmacy-3steps/page';

const html=renderToStaticMarkup(createElement(NightGuide));
assert.doesNotMatch(html,/24,000|250여|2\.3배|40%|60%|검토를 거쳤|야간·24시간 필터/);
assert.match(html,/href="\/nearby"/);
assert.match(html,/전화/);
const raw=Array.from(html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g),m=>JSON.parse(m[1]));
const visible = html.replace(/<script[\s\S]*?<\/script>/g, "");
const faq=raw.find(item=>item['@type']==='FAQPage');
assert.ok(faq && faq.mainEntity.length>0);
for(const item of faq.mainEntity) {
 assert.ok(visible.includes(item.name));
 assert.ok(visible.includes(item.acceptedAnswer.text));
}
console.log('PASS night guide: no unverified statistics/reviewer claims, preserved nearby flow and visible FAQ/schema agreement');

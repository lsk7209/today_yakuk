import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { createClient, type Client } from "@libsql/client";
import { readSupplementSitemapEntries, SUPPLEMENT_SITEMAP_READ_BATCH_SIZE } from "../../src/lib/supplement-sitemap";
import { isIndexableSupplement } from "../../src/lib/wiki-indexability";

async function run(db: Client) {
  await db.execute(`CREATE TABLE supplements (id TEXT PRIMARY KEY, name TEXT, created_at TEXT, nutrition_facts TEXT, tags TEXT)`);
  const fact = { name: "비타민C", amount: 100, unit: "mg", percent_dv: null, source: "foodsafetykorea:C003", raw_text: "1일 섭취량당 비타민C 100mg", basis: "1일 섭취량당" };
  const rows = [
    { id: "a", name: "원문 불일치", nutrition_facts: [{ ...fact, amount: 999 }], tags: [] },
    { id: "b", name: "검증 성분", nutrition_facts: [fact], tags: [] },
    { id: "c", name: "숫자 문자열", nutrition_facts: [{ ...fact, amount: "100" }], tags: [] },
    { id: "d", name: "단위 불일치", nutrition_facts: [{ ...fact, unit: "g" }], tags: [] },
    { id: "e", name: "성분명 불일치", nutrition_facts: [{ ...fact, name: "불명성분" }], tags: [] },
    { id: "f", name: "태그 분류", nutrition_facts: [], tags: ["영양"] },
    { id: "g", name: "TEST 제외", nutrition_facts: [fact], tags: [] },
    { id: "h", name: "대문자 원문 단위", nutrition_facts: [{ ...fact, unit: "MG", raw_text: "1일 섭취량당 비타민C 100MG" }], tags: [] },
    { id: "i", name: "공백 기준", nutrition_facts: [{ ...fact, basis: "" }], tags: [] },
  ];
  for (const row of rows) await db.execute({sql:"INSERT INTO supplements VALUES (?, ?, ?, ?, ?)", args:[row.id,row.name,"2026-11-10",JSON.stringify(row.nutrition_facts),JSON.stringify(row.tags)]});
  await db.execute({sql:"INSERT INTO supplements VALUES (?, ?, ?, ?, ?)",args:["malformed","잘못된 JSON","2026-11-11","{broken",'{"not":"an array"}']});
  await db.batch(Array.from({length:1001},(_,index)=>({
    sql:"INSERT INTO supplements VALUES (?, ?, ?, ?, ?)",
    args:[`invalid-${String(index).padStart(4,"0")}`,"원문 불일치 후보","2026-11-11",JSON.stringify([{...fact,amount:999}]),"[]"],
  })));
  const batchSizes: number[] = [];
  let transactionStarts = 0;
  const trackedDb = {transaction:async (mode: "read")=> {
    assert.equal(mode,"read");
    transactionStarts++;
    const transaction=await db.transaction(mode);
    return {
      execute:async(statement:{sql:string;args:[number,number]})=> {
        assert.match(statement.sql,/SELECT id, name, created_at, nutrition_facts, tags/);
        assert.match(statement.sql,/ORDER BY created_at DESC, id ASC/);
        const result=await transaction.execute(statement);
        batchSizes.push(result.rows.length);
        return result;
      },
      commit:()=>transaction.commit(),rollback:()=>transaction.rollback(),close:()=>transaction.close(),
    };
  }};
  let activeDb: unknown = trackedDb;
  const expected = rows.filter(isIndexableSupplement).map(row => ({id:row.id,name:row.name,created_at:"2026-11-10"}));
  const cache = new Map<string, Promise<unknown>>();
  const sandboxModule = { exports: {} as {
    getSupplementCount: () => Promise<number>;
    getSupplementSitemapChunk: (offset:number,limit:number) => Promise<typeof expected>;
  }};
  const code = ts.transpileModule(fs.readFileSync("src/lib/data/pharmacies.ts", "utf8"), { compilerOptions: { module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022 } }).outputText;
  const requireMock = (name:string): unknown => {
    if (name === "server-only") return {};
    if (name === "@/lib/turso") return {getTursoClient:()=>activeDb,parseJson:(value:unknown,fallback:unknown)=> {try {return JSON.parse(String(value));}catch{return fallback;}}};
    if (name === "@/lib/db-read-cache") return {cacheDbRead:(key:readonly string[],load:()=>Promise<unknown>) => {const id=JSON.stringify(key);if(!cache.has(id))cache.set(id,load().catch(error=>{cache.delete(id);throw error;}));return cache.get(id);}};
    if (name === "@/lib/wiki-indexability") return {isIndexableSupplement};
    if (name === "@/lib/supplement-sitemap") return {readSupplementSitemapEntries};
    return {};
  };
  vm.runInNewContext(`(function(require,module,exports){${code}\n})`)(requireMock,sandboxModule,sandboxModule.exports);
  const count = await sandboxModule.exports.getSupplementCount();
  const first = await sandboxModule.exports.getSupplementSitemapChunk(0,2);
  const second = await sandboxModule.exports.getSupplementSitemapChunk(2,2);
  assert.equal(count,expected.length,"sitemap count must use detail eligibility, not SQL candidate count");
  assert.equal(JSON.stringify([...first,...second]),JSON.stringify(expected),"eligible records must be paginated after validation");
  assert.deepEqual(await sandboxModule.exports.getSupplementSitemapChunk(4,2),[]);
  assert.equal(cache.size,1,"count and pages must share the same validated projection");
  assert.ok(batchSizes.length >= 3,"invalid candidates must not end the scan before later valid records");
  assert.ok(batchSizes.every(size=>size<=SUPPLEMENT_SITEMAP_READ_BATCH_SIZE));
  assert.equal(transactionStarts,1,"all chunk reads should reuse one validated snapshot");
  await assert.rejects(()=>sandboxModule.exports.getSupplementSitemapChunk(-1,2),/Invalid supplement sitemap pagination/);
  const failure = new Error("local database unavailable");
  let rollbacks=0;
  let closes=0;
  const brokenDb={transaction:async()=>({
    execute:async()=>{throw failure;},commit:async()=>{throw new Error("Unexpected commit");},
    rollback:async()=>{rollbacks++;},close:()=>{closes++;},
  })};
  await assert.rejects(()=>readSupplementSitemapEntries(brokenDb as never),error=>error===failure);
  assert.equal(rollbacks,1);
  assert.equal(closes,1);
  activeDb=brokenDb;
  cache.clear();
  await assert.rejects(()=>sandboxModule.exports.getSupplementCount(),error=>error===failure);
  assert.equal(cache.size,0,"a database outage must not be cached as a zero count");
  activeDb=trackedDb;
  assert.equal(await sandboxModule.exports.getSupplementCount(),expected.length);
  console.log("PASS supplement sitemap: source/name/unit/type validation, exact count, stable page boundaries and shared cache");
}
async function main() {
  // libSQL opens a new connection after a transaction; a temp file preserves
  // the fixture across the independent read snapshots used for retry checks.
  const directory=fs.mkdtempSync(path.join(tmpdir(),"supplement-sitemap-"));
  const db=createClient({url:pathToFileURL(path.join(directory,"fixture.db")).href});
  try { await run(db); }
  finally {
    db.close();
    try {
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // Ignore temporary file locking on Windows cleanup
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

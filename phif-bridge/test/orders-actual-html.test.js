import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "node-html-parser";
import { parsePhifOrderDetails, readCompletePhifOrders } from "../phif/orders.js";

// Fixtures retain actual supplied tables only; scripts and action URLs are removed.
// Environment overrides exercise the original attachments directly, offline.
const html = id => readFileSync(process.env[`PHIF_ORDER_${id}_HTML`] ||
  new URL(`./fixtures/order-${id}-actual.html`, import.meta.url), "utf8");
const clean = text => text.replace(/\s+/g, " ").trim();
const stages = { "تم الاستلام بنجاح": "received", "قيد الانتظار": "not_approved",
  "قيد التوصيل (في انتظار تسليم المورد)": "in_delivery", "تم تسليم المورد (جاهز للاستلام)": "ready" };
function date(text) {
  const m = text.match(/(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) (AM|PM)/);
  return m ? new Date(Date.UTC(+m[1], +m[2]-1, +m[3], +m[4]%12 + (m[6]==="PM" ? 12 : 0)-2, +m[5])).toISOString() : null;
}
for (const [id, count, counts] of [[10972,17,{received:3,not_approved:1,in_delivery:5,ready:8}],
  [10542,14,{received:7,not_approved:3,ready:4}]]) {
  test(`actual ${id}: every row identity, batch, quantity, name, state and date agrees`, () => {
    const source = html(id), doc = parse(source), lines = parsePhifOrderDetails(source);
    for (const e of doc.querySelectorAll('input,meta').filter(e => /token|password|csrf|session/i.test(e.getAttribute("name") || "")))
      assert.match(e.getAttribute("value") || e.getAttribute("content") || "", /^\[?REDACTED\]?$/i);
    assert.doesNotMatch(source, /eyJpdiI6|Bearer\s|data-cfemail|document\.cookie/i);
    const tables = doc.querySelectorAll("table");
    assert.equal(tables.length,count); assert.equal(lines.length,count);
    assert.equal(new Set(lines.map(l=>l.id)).size,count);
    const actualCounts={};
    tables.forEach((t,i) => {
      const cells=t.querySelectorAll("tbody tr")[0].querySelectorAll("td"), l=lines[i];
      assert.equal(cells.length,8);
      const med=cells[0].querySelector("div"), state=cells[3].querySelector("div");
      assert.equal(med.id,`med_container_${l.id}`);
      assert.equal(state.id,`status_container_${l.id}`);
      assert.equal(cells[7].id,`action_container_${l.id}`);
      assert.equal(l.medicine,clean(med.querySelector("h5,label").textContent));
      assert.equal(l.batch,clean(cells[1].querySelector("strong").textContent));
      assert.equal(l.batchId,cells[1].querySelector("input").getAttribute("value"));
      const q=cells[6].querySelector("input");
      assert.equal(q.id,`qun_${l.id}`);
      assert.equal(l.requestedQuantity,Number(clean(cells[5].textContent)));
      assert.equal(l.supplierQuantity,Number(q.getAttribute("value")));
      assert.equal(l.receivedQuantity,null);
      const stage=stages[clean(state.querySelector(".badge").textContent)];
      assert.ok(stage); assert.equal(l.fulfillmentStage,stage);
      actualCounts[stage]=(actualCounts[stage]||0)+1;
      assert.equal(l.approvedAt,stage==='not_approved' ? null : date(cells[4].textContent));
      assert.equal(l.receivedAt,stage==='received' ? date(state.textContent) : null);
      assert.equal(l.deliveredAt,stage==='ready' ? date(state.textContent) : null);
    });
    assert.deepEqual(actualCounts,counts);
  });
  test(`actual ${id}: mismatched identity and duplicate tables remain rejected`, () => {
    const source=html(id), first=parsePhifOrderDetails(source)[0].id;
    assert.throws(()=>parsePhifOrderDetails(source.replace(`action_container_${first}`,"action_container_999999")));
    assert.throws(()=>parsePhifOrderDetails(source+source));
  });
}
test("real details mixed with pending orders: only exact overall pending state skips details", async () => {
  const rows=[{id:11730,status:"قيد الانتظار"},{id:10972,status:"تم القبول"},{id:10542,status:"تم القبول"}]
    .map(o=>({...o,order_id:String(o.id),pharmacies_id:242,pharmacy_branch_id:266}));
  const paths=[];
  const client={getJson:async()=>({ok:true,json:{data:rows,recordsTotal:3,recordsFiltered:3}}),
    getHtml:async path=>{paths.push(path);return {ok:true,text:html(path.split('/').at(-1))};}};
  const report=await readCompletePhifOrders(client,"242");
  assert.equal(report.complete,true); assert.equal(report.totalOrders,3);
  assert.equal(paths.length,2); assert.ok(!paths.some(p=>p.endsWith('/11730')));
  assert.deepEqual(report.orders[0].lines,[]);
  assert.equal(report.orders[1].lines.filter(l=>l.fulfillmentStage==='not_approved').length,1);
  assert.equal(report.orders[2].lines.filter(l=>l.fulfillmentStage==='not_approved').length,3);
  // Existing approved-zero filtering is intentionally unchanged.
  assert.equal(report.excludedZero,12);
  client.getHtml=async()=>({ok:true,text:'<h1>Incomplete</h1>'});
  assert.equal((await readCompletePhifOrders(client,"242")).complete,false);
});

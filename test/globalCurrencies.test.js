import assert from "node:assert/strict";
import test from "node:test";
import { currencies, currencyCodes, amountPlaceholder } from "../src/domain/currencies.ts";
import { parseAmount, formatAmount } from "../src/domain/money.ts";
import { splitEqual, splitIndividual, splitCustom, splitMultiTreat, splitItemized } from "../src/domain/split.ts";
import { calculateCharges } from "../src/domain/charges.ts";
import { createRecentCurrencyStore, searchCurrencies } from "../src/services/appPreferences.ts";
const value = (r) => { assert.equal(r.ok, true, JSON.stringify(r)); return r.value; };
test("global frozen catalog has 154 unique bilingual definitions and exact ISO precision distribution", () => {
  assert.equal(new Set(currencyCodes).size, 154);
  assert.deepEqual([0, 2, 3].map((d) => currencyCodes.filter((c) => currencies[c].minorDigits === d).length), [16, 131, 7]);
  for (const c of currencyCodes) {
    assert.match(c, /^[A-Z]{3}$/); assert.ok(currencies[c].en && currencies[c]["zh-HK"]);
    const digits = currencies[c].minorDigits;
    const input = digits ? `1.${"0".repeat(digits - 1)}1` : "1";
    assert.equal(value(formatAmount(value(parseAmount(input, c)))), input);
    assert.equal(parseAmount(`1.${"1".repeat(digits + 1)}`, c).error.code, "INVALID_AMOUNT_PRECISION");
    assert.equal(searchCurrencies(c)[0], c);
    assert.ok(searchCurrencies(currencies[c]["zh-HK"]).includes(c));
    assert.ok(searchCurrencies(currencies[c].en).includes(c));
    assert.equal(amountPlaceholder(c), digits ? `0.${"0".repeat(digits)}` : "0");
  }
  for (const c of ["VED", "XAU", "XXX", "BOV", "CLF", "BGN", "ANG"]) assert.equal(parseAmount("1", c).error.code, "UNSUPPORTED_CURRENCY");
});
test("three-decimal splits, advanced methods and half-up charges conserve minor units without floats", () => {
  const total = value(parseAmount("1.001", "KWD")); assert.equal(total.amountMinor, 1001);
  const even = value(splitEqual(value(parseAmount("1.000", "KWD")), ["z", "a", "b"]));
  assert.deepEqual(even.allocations.map((a) => a.amountMinor), [334,333,333]);
  const sum = (r) => assert.equal(value(r).allocations.reduce((n,a)=>n+a.amountMinor,0),1001);
  sum(splitCustom(total, {kind:"fixed",members:[{memberId:"z",amountMinor:501},{memberId:"a",amountMinor:500}]}));
  sum(splitIndividual(total,[{memberId:"z",personalMinor:1},{memberId:"a",personalMinor:0}],{amountMinor:1000,memberIds:["z","a"]}));
  sum(splitCustom(total, {kind:"percentage",members:[{memberId:"z",basisPoints:3333},{memberId:"a",basisPoints:6667}]}));
  sum(splitCustom(total, {kind:"shares",members:[{memberId:"z",shares:2},{memberId:"a",shares:1}]}));
  sum(splitMultiTreat(total,["z","a","b"],[{hostId:"z",cover:{kind:"fixed",amountMinor:200}},{hostId:"a",cover:{kind:"percentage",basisPoints:2000}}]));
  sum(splitItemized(total,["z","a"],[{name:"item",quantity:1,amountMinor:1001,memberIds:["z","a"]}]));
  assert.equal(value(calculateCharges({kind:"details",subtotal:{currency:"BHD",amountMinor:5},serviceFee:{kind:"quick10"}})).serviceFeeMinor,1);
  const max=value(parseAmount("9007199254740.991","KWD")); assert.equal(max.amountMinor,Number.MAX_SAFE_INTEGER);
  assert.equal(value(formatAmount(max)),"9007199254740.991");
  assert.equal(parseAmount("9007199254740.992","KWD").error.code,"AMOUNT_OVERFLOW");
});
test("recent currencies are device-only, serialized, deduplicated, bounded and survive reopening", async () => {
  const data=new Map(); const storage={getItem:async k=>data.get(k)??null,setItem:async(k,v)=>{data.set(k,v);}};
  const store=createRecentCurrencyStore(storage);
  await Promise.all(["EUR","KWD","BHD","USD","JPY","CHF","KWD"].map(c=>store.remember(c)));
  assert.deepEqual(await createRecentCurrencyStore(storage).load(),["KWD","CHF","JPY","USD","BHD"]);
  assert.equal(data.has("app-preferences"),false);
  assert.deepEqual(searchCurrencies("nothing-matches-this"),[]);
});
